// The judging flow: list clips, record a play, save a score.
import { json, fail, readJson, nowIso, clean, wordCount, getSettings, pastDueFor } from './lib.js';
import { requireRole } from './auth.js';
import { loadSet, invitationFor } from './sets.js';
import { judgeMeasures } from './stats.js';

// Each judge gets their own fixed, shuffled order, so song order doesn't skew the panel.
function seededShuffle(items, seedText) {
  let h = 2166136261;
  for (const ch of seedText) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  const rand = () => { h += 0x6D2B79F5; let t = h; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

async function access(env, setId, person) {
  requireRole(person);
  const set = await loadSet(env, setId);
  const inv = await invitationFor(env, setId, person.id);
  if (!inv) fail(403, 'You weren’t invited to this set.');
  return { set, inv };
}
function requireOpen(set, person) {
  if (set.status !== 'open') fail(400, 'This set isn’t open for judging.');
  if (pastDueFor(set.due_date, person.tz)) fail(400, 'The due date for this set has passed.');
}

// GET /api/judge/:setId
export async function judgeView(setId, person, env) {
  const { set, inv } = await access(env, setId, person);
  const settings = await getSettings(env);
  const { results: clips } = await env.DB.prepare(
    `SELECT sc.id AS set_clip_id, c.video_id, c.start_s, c.len_s, v.available,
       (SELECT 1 FROM plays pl WHERE pl.set_clip_id = sc.id AND pl.person_id = ?) AS played,
       (SELECT 1 FROM scores s WHERE s.set_clip_id = sc.id AND s.person_id = ?) AS done
     FROM set_clips sc JOIN clips c ON c.id = sc.clip_id JOIN videos v ON v.id = c.video_id
     WHERE sc.set_id = ?`
  ).bind(person.id, person.id, setId).all();
  const items = seededShuffle(clips.sort((a, b) => a.set_clip_id - b.set_clip_id), `${setId}:${person.id}`)
    .map((c, i) => ({ n: i + 1, ...c, played: !!c.played, done: !!c.done, available: !!c.available }));
  // Prompts follow the judge's own category (in a panel set, each category sees its own wording).
  const promptCategory = set.panel ? person.category : set.category;
  const prompts = (promptCategory && await env.DB.prepare('SELECT * FROM category_prompts WHERE category = ?').bind(promptCategory).first())
    || { did_well_prompt: 'What they did well', work_on_prompt: 'The most important thing to work on' };
  return json({
    set: { id: set.id, name: set.name, category: set.category, panel: !!set.panel, due_date: set.due_date, status: set.status },
    your_category: person.category,
    past_due: set.status === 'open' && pastDueFor(set.due_date, person.tz),
    reminders_off: !!inv.reminders_off,
    items, prompts, max_words: settings.comment_max_words,
  });
}

// POST /api/judge/:setId/play { set_clip_id } — called when the clip actually starts playing
export async function recordPlay(setId, request, person, env) {
  const { set } = await access(env, setId, person);
  requireOpen(set, person);
  const { set_clip_id } = await readJson(request);
  const sc = await env.DB.prepare('SELECT id FROM set_clips WHERE id = ? AND set_id = ?').bind(set_clip_id, setId).first();
  if (!sc) fail(404, 'Clip not found.');
  const r = await env.DB.prepare('INSERT OR IGNORE INTO plays (set_clip_id, person_id) VALUES (?, ?)').bind(set_clip_id, person.id).run();
  return json({ first_time: r.meta.changes === 1 });
}

// POST /api/judge/:setId/score { set_clip_id, score, did_well, work_on } or { set_clip_id, skip: true, reason }
export async function saveScore(setId, request, person, env) {
  const { set } = await access(env, setId, person);
  requireOpen(set, person);
  const body = await readJson(request);
  const sc = await env.DB.prepare('SELECT id FROM set_clips WHERE id = ? AND set_id = ?').bind(body.set_clip_id, setId).first();
  if (!sc) fail(404, 'Clip not found.');
  const settings = await getSettings(env);
  const existing = await env.DB.prepare('SELECT 1 FROM scores WHERE set_clip_id = ? AND person_id = ?').bind(sc.id, person.id).first();
  if (existing) fail(409, 'You’ve already scored this clip. Scores can’t be changed once saved.');

  if (body.skip) {
    await env.DB.prepare('INSERT INTO scores (set_clip_id, person_id, skipped, skip_reason, category) VALUES (?, ?, 1, ?, ?)')
      .bind(sc.id, person.id, clean(body.reason, 200), person.category || null).run();
  } else {
    const played = await env.DB.prepare('SELECT 1 FROM plays WHERE set_clip_id = ? AND person_id = ?').bind(sc.id, person.id).first();
    if (!played) fail(400, 'Listen to the clip before scoring it.');
    const score = Number(body.score);
    if (!Number.isInteger(score) || score < 1 || score > 100) fail(400, 'Enter a whole-number score from 1 to 100.');
    const didWell = clean(body.did_well, 400), workOn = clean(body.work_on, 400);
    if (!didWell || !workOn) fail(400, 'Both comments are required.');
    const max = settings.comment_max_words;
    if (wordCount(didWell) > max || wordCount(workOn) > max) fail(400, `Keep each comment to ${max} words or fewer.`);
    // The score records the category it was judged in, for per-category benchmarks.
    await env.DB.prepare('INSERT INTO scores (set_clip_id, person_id, score, did_well, work_on, category) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(sc.id, person.id, score, didWell, workOn, person.category || null).run();
  }
  // Mark the invitation finished once every clip has a score or a skip.
  const left = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM set_clips sc WHERE sc.set_id = ?
       AND NOT EXISTS (SELECT 1 FROM scores s WHERE s.set_clip_id = sc.id AND s.person_id = ?)`
  ).bind(setId, person.id).first();
  if (left.n === 0) await env.DB.prepare('UPDATE invitations SET finished_at = ? WHERE set_id = ? AND person_id = ?').bind(nowIso(), setId, person.id).run();
  return json({ ok: true, finished: left.n === 0 });
}

// POST /api/judge/:setId/reminders { off: true|false }
export async function setReminders(setId, request, person, env) {
  await access(env, setId, person);
  const { off } = await readJson(request);
  await env.DB.prepare('UPDATE invitations SET reminders_off = ? WHERE set_id = ? AND person_id = ?').bind(off ? 1 : 0, setId, person.id).run();
  return json({ ok: true });
}

// GET /api/me/measures
export async function myMeasures(person, env) {
  requireRole(person);
  return json(await judgeMeasures(env, person.id, await getSettings(env)));
}

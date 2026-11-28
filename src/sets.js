// Song sets: building, inviting, publishing, closing, results.
import {
  json, fail, readJson, nowIso, clean, isEmail, isDate, CATEGORIES, getSettings, sendEmail,
  appName, appUrl, prettyDate, localNow, pastDueFor,
} from './lib.js';
import { requireRole } from './auth.js';
import { benchmark, scoresByClip, judgeMeasures, median, round1 } from './stats.js';

// ---------- access ----------
export async function loadSet(env, id) {
  const set = await env.DB.prepare('SELECT * FROM sets WHERE id = ?').bind(id).first();
  if (!set) fail(404, 'Set not found.');
  return set;
}
// Panel (all-categories) sets can be managed by any category leader, so leaders can run joint sessions.
export const canManage = (person, set) =>
  person.role === 'admin' || (person.role === 'leader' && (!!set.panel || person.category === set.category));
export const categoryLabel = (set) => set.panel ? 'All categories' : set.category;
function requireManage(person, set) {
  requireRole(person);
  if (!canManage(person, set)) fail(403, 'Only this category’s leader can do that.');
}
export async function invitationFor(env, setId, personId) {
  return env.DB.prepare('SELECT * FROM invitations WHERE set_id = ? AND person_id = ?').bind(setId, personId).first();
}

// ---------- listing ----------
// GET /api/sets
export async function listSets(person, env) {
  requireRole(person);
  const { results: invited } = await env.DB.prepare(
    `SELECT st.id, st.name, st.category, st.panel, st.due_date, st.status, i.finished_at, i.reminders_off,
       (SELECT COUNT(*) FROM set_clips sc WHERE sc.set_id = st.id) AS clip_count,
       (SELECT COUNT(*) FROM scores s JOIN set_clips sc ON sc.id = s.set_clip_id WHERE sc.set_id = st.id AND s.person_id = i.person_id) AS done_count
     FROM invitations i JOIN sets st ON st.id = i.set_id
     WHERE i.person_id = ? AND st.status IN ('open','closed')
     ORDER BY st.status = 'closed', st.due_date DESC`
  ).bind(person.id).all();
  for (const s of invited) s.past_due = s.status === 'open' && pastDueFor(s.due_date, person.tz);

  let managed = [];
  if (person.role !== 'judge') {
    const where = person.role === 'admin' ? '' : 'WHERE (st.category = ? OR st.panel = 1)';
    const stmt = env.DB.prepare(
      `SELECT st.*, p.name AS leader_name,
         (SELECT COUNT(*) FROM set_clips sc WHERE sc.set_id = st.id) AS clip_count,
         (SELECT COUNT(*) FROM invitations i WHERE i.set_id = st.id) AS invited_count,
         (SELECT COUNT(*) FROM invitations i WHERE i.set_id = st.id AND i.finished_at IS NOT NULL) AS finished_count
       FROM sets st JOIN people p ON p.id = st.leader_id ${where}
       ORDER BY CASE st.status WHEN 'draft' THEN 0 WHEN 'open' THEN 1 ELSE 2 END, st.due_date DESC`
    );
    managed = (await (where ? stmt.bind(person.category) : stmt).all()).results;
  }
  return json({ invited, managed });
}

// POST /api/sets  { name, category?, due_date }  — category "All" makes a panel set
export async function createSet(request, person, env) {
  requireRole(person, 'admin', 'leader');
  const body = await readJson(request);
  const name = clean(body.name, 120);
  const panel = body.category === 'All';
  // A panel set keeps a valid placeholder category (see migrations/0002_panel_sets.sql).
  const category = panel ? (person.category || CATEGORIES[0]) : (person.role === 'admin' ? body.category : person.category);
  if (!name) fail(400, 'Give the set a name.');
  if (!CATEGORIES.includes(category)) fail(400, 'Choose a category.');
  if (!isDate(body.due_date)) fail(400, 'Choose a due date.');
  const r = await env.DB.prepare('INSERT INTO sets (name, category, panel, leader_id, due_date) VALUES (?, ?, ?, ?, ?)')
    .bind(name, category, panel ? 1 : 0, person.id, body.due_date).run();
  return json({ id: r.meta.last_row_id });
}

// GET /api/sets/:id  (leader view — no scores or clip positions until the set closes)
export async function getSet(id, person, env) {
  const set = await loadSet(env, id);
  requireManage(person, set);
  const closed = set.status === 'closed';
  const { results: clips } = await env.DB.prepare(
    `SELECT sc.id AS set_clip_id, sc.position, c.id AS clip_id, c.video_id, c.start_s, c.len_s, c.note, v.title, v.available
     FROM set_clips sc JOIN clips c ON c.id = sc.clip_id JOIN videos v ON v.id = c.video_id
     WHERE sc.set_id = ? ORDER BY sc.position`
  ).bind(id).all();
  if (!closed) for (const c of clips) { delete c.start_s; } // leaders judge blind too
  const { results: invitations } = await env.DB.prepare(
    `SELECT p.id AS person_id, p.name, p.email, p.certified, p.role, p.category, i.finished_at, i.emailed_at,
       (SELECT COUNT(*) FROM scores s JOIN set_clips sc ON sc.id = s.set_clip_id WHERE sc.set_id = i.set_id AND s.person_id = p.id) AS done_count
     FROM invitations i JOIN people p ON p.id = i.person_id WHERE i.set_id = ? ORDER BY p.name, p.email`
  ).bind(id).all();
  const self = invitations.find(i => i.person_id === person.id);
  return json({ set, clips, invitations, youAreInvited: !!self });
}

// POST /api/sets/:id  { name?, due_date? }
export async function updateSet(id, request, person, env) {
  const set = await loadSet(env, id);
  requireManage(person, set);
  if (set.status === 'closed') fail(400, 'This set is closed.');
  const body = await readJson(request);
  const name = body.name != null ? clean(body.name, 120) : set.name;
  const due = body.due_date != null ? body.due_date : set.due_date;
  if (!name) fail(400, 'Give the set a name.');
  if (!isDate(due)) fail(400, 'Choose a due date.');
  await env.DB.prepare('UPDATE sets SET name = ?, due_date = ? WHERE id = ?').bind(name, due, id).run();
  return json({ ok: true });
}

// DELETE /api/sets/:id (drafts only)
export async function deleteSet(id, person, env) {
  const set = await loadSet(env, id);
  requireManage(person, set);
  if (set.status !== 'draft') fail(400, 'Only draft sets can be deleted.');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM invitations WHERE set_id = ?').bind(id),
    env.DB.prepare('DELETE FROM set_clips WHERE set_id = ?').bind(id),
    env.DB.prepare('DELETE FROM sets WHERE id = ?').bind(id),
  ]);
  return json({ ok: true });
}

// ---------- videos & clips ----------
// Checks a video with YouTube's public oEmbed service: exists, embeddable, and its title.
export async function checkVideo(videoId, env = {}) {
  if (env.SKIP_VIDEO_CHECK === 'true') return { ok: true, title: `Test video ${videoId}` }; // local testing only
  try {
    const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent('https://www.youtube.com/watch?v=' + videoId)}`);
    if (res.status === 200) { const d = await res.json(); return { ok: true, title: String(d.title || '').slice(0, 200) }; }
    if (res.status === 401 || res.status === 403) return { ok: false, reason: 'The owner doesn’t allow this video to be played on other sites.' };
    return { ok: false, reason: 'Video not found — it may be private or removed.' };
  } catch { return { ok: false, reason: 'Couldn’t reach YouTube to check this video.' }; }
}
function randomStart(duration, len) {
  const margin = Math.min(8, duration * 0.08); // skip intros and applause at the very ends
  const maxStart = duration - len - margin;
  if (maxStart <= margin) return 0;
  const r = crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
  return Math.floor(margin + r * (maxStart - margin));
}

// POST /api/sets/:id/clips  { videos: [{ id, duration, note }] }
// The leader's browser measures each video's length (YouTube only reveals it to a player);
// the server checks the video and picks the random start, which the leader never sees.
export async function addClips(id, request, person, env) {
  const set = await loadSet(env, id);
  requireManage(person, set);
  if (set.status === 'closed') fail(400, 'This set is closed.');
  const { videos } = await readJson(request);
  if (!Array.isArray(videos) || !videos.length) fail(400, 'No videos to add.');
  if (videos.length > 40) fail(400, 'Add at most 40 videos at a time.');
  const settings = await getSettings(env);
  let pos = (await env.DB.prepare('SELECT COALESCE(MAX(position), 0) AS p FROM set_clips WHERE set_id = ?').bind(id).first()).p;
  const added = [], problems = [];
  for (const v of videos) {
    const vid = String(v.id || '');
    const duration = Math.floor(Number(v.duration));
    if (!/^[A-Za-z0-9_-]{11}$/.test(vid)) { problems.push({ id: vid, reason: 'Not a YouTube video link.' }); continue; }
    if (!(duration >= settings.clip_seconds + 5 && duration <= 4 * 3600)) { problems.push({ id: vid, reason: 'Couldn’t read the video’s length, or it’s too short.' }); continue; }
    const check = await checkVideo(vid, env);
    if (!check.ok) { problems.push({ id: vid, reason: check.reason }); continue; }
    await env.DB.prepare(
      `INSERT INTO videos (id, title, duration_s, available, checked_at) VALUES (?, ?, ?, 1, ?)
       ON CONFLICT(id) DO UPDATE SET title = excluded.title, duration_s = excluded.duration_s, available = 1, checked_at = excluded.checked_at`
    ).bind(vid, check.title, duration, nowIso()).run();
    const len = settings.clip_seconds;
    const clip = await env.DB.prepare('INSERT INTO clips (video_id, start_s, len_s, note, created_by) VALUES (?, ?, ?, ?, ?)')
      .bind(vid, randomStart(duration, len), len, clean(v.note, 200), person.id).run();
    pos += 1;
    await env.DB.prepare('INSERT INTO set_clips (set_id, clip_id, position) VALUES (?, ?, ?)').bind(id, clip.meta.last_row_id, pos).run();
    added.push({ id: vid, title: check.title });
  }
  return json({ added, problems });
}

// POST /api/sets/:id/reuse { from_set_id } — copy the clips (same start points) from an earlier set
export async function reuseClips(id, request, person, env) {
  const set = await loadSet(env, id);
  requireManage(person, set);
  if (set.status !== 'draft') fail(400, 'Clips can only be copied into a draft set.');
  const { from_set_id } = await readJson(request);
  const from = await loadSet(env, from_set_id);
  // Benchmarks are per category, so clips can be shared between category sets and panel sets
  // without mixing scores. Leaders can copy from any set they manage.
  if (!canManage(person, from)) fail(403, 'You can only reuse sets you manage.');
  let pos = (await env.DB.prepare('SELECT COALESCE(MAX(position), 0) AS p FROM set_clips WHERE set_id = ?').bind(id).first()).p;
  const { results } = await env.DB.prepare('SELECT clip_id FROM set_clips WHERE set_id = ? ORDER BY position').bind(from_set_id).all();
  let n = 0;
  for (const r of results) {
    pos += 1;
    const res = await env.DB.prepare('INSERT OR IGNORE INTO set_clips (set_id, clip_id, position) VALUES (?, ?, ?)').bind(id, r.clip_id, pos).run();
    n += res.meta.changes;
  }
  return json({ added: n });
}

// DELETE /api/sets/:id/clips/:setClipId
export async function removeClip(id, setClipId, person, env) {
  const set = await loadSet(env, id);
  requireManage(person, set);
  if (set.status !== 'draft') fail(400, 'Clips can only be removed while the set is a draft.');
  await env.DB.prepare('DELETE FROM set_clips WHERE id = ? AND set_id = ?').bind(setClipId, id).run();
  return json({ ok: true });
}

// ---------- invitations ----------
// POST /api/sets/:id/invite { people: [{ email, name, certified, category? }] }
// In a panel set, judges from any category can be invited; a new person needs their category.
export async function invite(id, request, person, env) {
  const set = await loadSet(env, id);
  requireManage(person, set);
  if (set.status === 'closed') fail(400, 'This set is closed.');
  const { people } = await readJson(request);
  if (!Array.isArray(people) || !people.length) fail(400, 'Add at least one judge.');
  const added = [], problems = [];
  for (const p of people.slice(0, 200)) {
    const email = String(p.email || '').trim().toLowerCase();
    if (!isEmail(email)) { problems.push({ email, reason: 'Not a valid email address.' }); continue; }
    let row = await env.DB.prepare('SELECT * FROM people WHERE email = ?').bind(email).first();
    if (!row) {
      const category = set.panel ? p.category : set.category;
      if (!CATEGORIES.includes(category)) { problems.push({ email, reason: 'New judge — say which category (Singing, Music or Performance).' }); continue; }
      const r = await env.DB.prepare(`INSERT INTO people (email, name, role, category, certified) VALUES (?, ?, 'judge', ?, ?)`)
        .bind(email, clean(p.name, 100), category, p.certified ? 1 : 0).run();
      row = { id: r.meta.last_row_id, email, role: 'judge', category, active: 1 };
    } else if (!set.panel && row.role !== 'admin' && row.category && row.category !== set.category) {
      problems.push({ email, reason: `Already a ${row.category} judge — each judge belongs to one category.` }); continue;
    } else if (!row.active) {
      problems.push({ email, reason: 'This person has been removed. An admin can restore them.' }); continue;
    }
    const r = await env.DB.prepare('INSERT OR IGNORE INTO invitations (set_id, person_id) VALUES (?, ?)').bind(id, row.id).run();
    if (r.meta.changes) added.push(email);
  }
  if (set.status === 'open') await sendInvites(env, set, request);
  return json({ added, problems });
}

// DELETE /api/sets/:id/invite/:personId
export async function uninvite(id, personId, person, env) {
  const set = await loadSet(env, id);
  requireManage(person, set);
  if (set.status === 'closed') fail(400, 'This set is closed.');
  const scored = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM scores s JOIN set_clips sc ON sc.id = s.set_clip_id WHERE sc.set_id = ? AND s.person_id = ?`
  ).bind(id, personId).first();
  if (scored.n) fail(400, 'This judge has already started scoring, so they can’t be removed from the set.');
  await env.DB.prepare('DELETE FROM invitations WHERE set_id = ? AND person_id = ?').bind(id, personId).run();
  return json({ ok: true });
}

async function sendInvites(env, set, request) {
  const { results } = await env.DB.prepare(
    `SELECT i.id, p.email, p.name FROM invitations i JOIN people p ON p.id = i.person_id
     WHERE i.set_id = ? AND i.emailed_at IS NULL AND p.active = 1`
  ).bind(set.id).all();
  const count = (await env.DB.prepare('SELECT COUNT(*) AS n FROM set_clips WHERE set_id = ?').bind(set.id).first()).n;
  const url = appUrl(env, request);
  for (const r of results) {
    await sendEmail(env, {
      to: r.email,
      subject: `You're invited to judge: ${set.name}`,
      text: `Hi${r.name ? ' ' + r.name : ''},\n\nYou've been invited to judge "${set.name}" (${set.panel ? 'all categories — score it through your own category' : set.category + ' category'}) on ${appName(env)}: ${count} clips of ${await clipSeconds(env)} seconds, each heard once.\n\nPlease finish by ${prettyDate(set.due_date)} (11:59 pm your time).\n\nSign in with this email address here:\n${url}/?email=${encodeURIComponent(r.email)}\n\nYou'll get a one-time sign-in link by email — no password needed.`,
    });
    await env.DB.prepare('UPDATE invitations SET emailed_at = ? WHERE id = ?').bind(nowIso(), r.id).run();
  }
}
const clipSeconds = async (env) => (await getSettings(env)).clip_seconds;

// POST /api/sets/:id/publish
export async function publish(id, request, person, env) {
  const set = await loadSet(env, id);
  requireManage(person, set);
  if (set.status !== 'draft') fail(400, 'This set is already published.');
  const clips = (await env.DB.prepare('SELECT COUNT(*) AS n FROM set_clips WHERE set_id = ?').bind(id).first()).n;
  const judges = (await env.DB.prepare('SELECT COUNT(*) AS n FROM invitations WHERE set_id = ?').bind(id).first()).n;
  if (!clips) fail(400, 'Add at least one video first.');
  if (!judges) fail(400, 'Invite at least one judge first.');
  if (set.due_date < localNow('Pacific/Auckland').date) fail(400, 'The due date has already passed.');
  await env.DB.prepare(`UPDATE sets SET status = 'open', published_at = ? WHERE id = ?`).bind(nowIso(), id).run();
  set.status = 'open';
  await sendInvites(env, set, request);
  return json({ ok: true });
}

// POST /api/sets/:id/nudge — remind unfinished judges now
export async function nudge(id, request, person, env) {
  const set = await loadSet(env, id);
  requireManage(person, set);
  if (set.status !== 'open') fail(400, 'Only open sets can be nudged.');
  const n = await remindUnfinished(env, set, 'A reminder from your category leader', request);
  return json({ sent: n });
}
export async function remindUnfinished(env, set, heading, request, onlyPersonIds = null) {
  const { results } = await env.DB.prepare(
    `SELECT i.id, i.person_id, p.email, p.name,
       (SELECT COUNT(*) FROM set_clips sc WHERE sc.set_id = i.set_id) -
       (SELECT COUNT(*) FROM scores s JOIN set_clips sc ON sc.id = s.set_clip_id WHERE sc.set_id = i.set_id AND s.person_id = i.person_id) AS left_count
     FROM invitations i JOIN people p ON p.id = i.person_id
     WHERE i.set_id = ? AND i.finished_at IS NULL AND p.active = 1`
  ).bind(set.id).all();
  let n = 0;
  for (const r of results) {
    if (onlyPersonIds && !onlyPersonIds.includes(r.person_id)) continue;
    if (r.left_count <= 0) continue;
    await sendEmail(env, {
      to: r.email,
      subject: `Reminder: ${set.name} is due ${prettyDate(set.due_date)}`,
      text: `Hi${r.name ? ' ' + r.name : ''},\n\n${heading}: you have ${r.left_count} clip${r.left_count === 1 ? '' : 's'} left to judge in "${set.name}". It's due by 11:59 pm your time on ${prettyDate(set.due_date)}.\n\n${appUrl(env, request)}/?email=${encodeURIComponent(r.email)}\n\nYou can turn off reminders for this set on its judging page.`,
    });
    n++;
  }
  return n;
}

// POST /api/sets/:id/close
export async function closeNow(id, request, person, env) {
  const set = await loadSet(env, id);
  requireManage(person, set);
  if (set.status !== 'open') fail(400, 'Only open sets can be closed.');
  await closeSet(env, set, request);
  return json({ ok: true });
}
export async function closeSet(env, set, request = null) {
  await env.DB.prepare(`UPDATE sets SET status = 'closed', closed_at = ? WHERE id = ? AND status = 'open'`).bind(nowIso(), set.id).run();
  const { results } = await env.DB.prepare(
    `SELECT p.email, p.name, i.finished_at,
       (SELECT COUNT(*) FROM scores s JOIN set_clips sc ON sc.id = s.set_clip_id WHERE sc.set_id = i.set_id AND s.person_id = p.id) AS done_count
     FROM invitations i JOIN people p ON p.id = i.person_id WHERE i.set_id = ?`
  ).bind(set.id).all();
  const url = appUrl(env, request);
  for (const r of results.filter(r => r.done_count > 0)) {
    await sendEmail(env, {
      to: r.email,
      subject: `Results are ready: ${set.name}`,
      text: `Hi${r.name ? ' ' + r.name : ''},\n\n"${set.name}" has closed. You can now see the song names, where each clip came from, and how your scores sat against the panel.\n\n${url}/`,
    });
  }
  const leader = await env.DB.prepare('SELECT email, name FROM people WHERE id = ?').bind(set.leader_id).first();
  if (leader) {
    const done = results.filter(r => r.finished_at).map(r => r.name || r.email);
    const notDone = results.filter(r => !r.finished_at).map(r => `${r.name || r.email} (${r.done_count} done)`);
    await sendEmail(env, {
      to: leader.email,
      subject: `Closed: ${set.name} — ${done.length} of ${results.length} finished`,
      text: `"${set.name}" has closed.\n\nFinished (${done.length}): ${done.join(', ') || 'none'}\n\nNot finished (${notDone.length}): ${notDone.join(', ') || 'none'}\n\nResults and the presenter view: ${url}/`,
    });
  }
}

// ---------- results ----------
// GET /api/sets/:id/results — leaders see names and comments; judges see an anonymous spread.
export async function results(id, person, env) {
  requireRole(person);
  const set = await loadSet(env, id);
  const manager = canManage(person, set);
  const inv = await invitationFor(env, id, person.id);
  if (!manager && !inv) fail(403, 'You weren’t invited to this set.');
  if (set.status !== 'closed') fail(400, 'Results are shown once the set closes.');
  const settings = await getSettings(env);

  const { results: clips } = await env.DB.prepare(
    `SELECT sc.id AS set_clip_id, sc.position, c.id AS clip_id, c.video_id, c.start_s, c.len_s, c.note, v.title
     FROM set_clips sc JOIN clips c ON c.id = sc.clip_id JOIN videos v ON v.id = c.video_id
     WHERE sc.set_id = ? ORDER BY sc.position`
  ).bind(id).all();
  const { results: rows } = await env.DB.prepare(
    `SELECT s.set_clip_id, s.person_id, s.score, s.did_well, s.work_on, s.skipped, s.skip_reason, s.category,
            p.name, p.email, p.certified, p.role
     FROM scores s JOIN set_clips sc ON sc.id = s.set_clip_id JOIN people p ON p.id = s.person_id
     WHERE sc.set_id = ?`
  ).bind(id).all();
  const allTime = await scoresByClip(env, clips.map(c => c.clip_id));
  const summary = (scores) => ({
    count: scores.length,
    min: scores.length ? Math.min(...scores) : null,
    max: scores.length ? Math.max(...scores) : null,
    median: scores.length ? median(scores) : null,
  });
  // Category blocks for panel sets: each category's scores and benchmark, kept apart.
  // Scores with no category (e.g. an administrator testing) are grouped as "Other".
  const blockOrder = [...CATEGORIES, null];
  const blocksFor = (clipId, here, excludeId) => blockOrder
    .map(cat => {
      const inCat = here.filter(r => (r.category || null) === cat);
      const bm = benchmark(allTime.get(clipId) || [], settings.benchmark_min_scores, excludeId, cat);
      return { category: cat || 'Other', ...summary(inCat.filter(r => !r.skipped).map(r => r.score)), benchmark: bm.value, benchmark_count: bm.count, _rows: inCat };
    })
    .filter(b => b._rows.length || b.benchmark != null);

  const myCategory = person.category || null;
  const out = clips.map(c => {
    const here = rows.filter(r => r.set_clip_id === c.set_clip_id);
    const scored = here.filter(r => !r.skipped).map(r => r.score);
    // Single-category set: the set's category. Panel set: the viewer's category (managers see every block).
    const headlineCat = set.panel ? (manager ? null : myCategory) : set.category;
    const bm = benchmark(allTime.get(c.clip_id) || [], settings.benchmark_min_scores, manager ? null : person.id, headlineCat);
    const base = {
      position: c.position, video_id: c.video_id, title: c.title, start_s: c.start_s, len_s: c.len_s,
      ...summary(scored),
      benchmark: bm.value, benchmark_count: bm.count,
    };
    const blocks = set.panel ? blocksFor(c.clip_id, here, manager ? null : person.id) : null;
    if (manager) {
      const scoreRow = (r) => ({
        person_id: r.person_id, name: r.name || r.email, certified: !!r.certified, leader: r.person_id === set.leader_id,
        category: r.category || 'Other',
        score: r.score, did_well: r.did_well, work_on: r.work_on, skipped: !!r.skipped, skip_reason: r.skip_reason,
      });
      return {
        ...base, note: c.note,
        scores: here.map(scoreRow),
        by_category: blocks ? blocks.map(({ _rows, ...b }) => b) : null,
      };
    }
    const mine = here.find(r => r.person_id === person.id);
    const dot = (r) => ({ score: r.score, certified: !!r.certified, mine: r.person_id === person.id, category: r.category || 'Other' });
    return {
      ...base,
      dots: here.filter(r => !r.skipped).map(dot),
      by_category: blocks ? blocks.map(({ _rows, ...b }) => b) : null,
      mine: mine ? { score: mine.score, did_well: mine.did_well, work_on: mine.work_on, skipped: !!mine.skipped } : null,
    };
  });

  let judges = null;
  if (manager) {
    const ids = [...new Set(rows.map(r => r.person_id))];
    judges = [];
    for (const pid of ids) {
      const r0 = rows.find(r => r.person_id === pid);
      const gaps = [];
      for (const c of clips) {
        const s = rows.find(r => r.person_id === pid && r.set_clip_id === c.set_clip_id && !r.skipped);
        if (!s) continue;
        const bm = benchmark(allTime.get(c.clip_id) || [], settings.benchmark_min_scores, pid, s.category);
        if (bm.value != null) gaps.push(s.score - bm.value);
      }
      judges.push({
        person_id: pid, name: r0.name || r0.email, certified: !!r0.certified, leader: pid === set.leader_id,
        category: r0.category || 'Other',
        set_lean: gaps.length ? round1(gaps.reduce((a, g) => a + g, 0) / gaps.length) : null,
        set_benchmarked: gaps.length,
        long_term: await judgeMeasures(env, pid, settings),
      });
    }
  }
  return json({ set: { ...set, panel: !!set.panel }, manager, settings, your_category: myCategory, clips: out, judges, measures: manager ? null : await judgeMeasures(env, person.id, settings) });
}

// GET /api/sets/:id/csv
export async function csv(id, person, env) {
  const set = await loadSet(env, id);
  requireManage(person, set);
  if (set.status !== 'closed') fail(400, 'The CSV is available once the set closes.');
  const { results: rows } = await env.DB.prepare(
    `SELECT sc.position, v.title, c.video_id, c.start_s, c.len_s, c.note, p.name, p.email, p.certified, s.category,
            s.score, s.did_well, s.work_on, s.skipped, s.skip_reason, s.submitted_at
     FROM set_clips sc JOIN clips c ON c.id = sc.clip_id JOIN videos v ON v.id = c.video_id
     LEFT JOIN scores s ON s.set_clip_id = sc.id LEFT JOIN people p ON p.id = s.person_id
     WHERE sc.set_id = ? ORDER BY sc.position, p.name`
  ).bind(id).all();
  const q = (v) => { v = v == null ? '' : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const head = ['Clip', 'Song', 'YouTube link', 'Clip start (s)', 'Clip length (s)', 'Leader note', 'Judge', 'Email', 'Category', 'Certified', 'Score', 'Did well', 'Work on', 'Skipped', 'Skip reason', 'Submitted (UTC)'];
  const lines = [head, ...rows.map(r => [
    r.position, r.title, `https://www.youtube.com/watch?v=${r.video_id}&t=${r.start_s}s`, r.start_s, r.len_s, r.note,
    r.name, r.email, r.category || (r.email ? 'Other' : ''), r.certified ? 'yes' : (r.email ? 'no' : ''), r.score, r.did_well, r.work_on, r.skipped ? 'yes' : '', r.skip_reason, r.submitted_at,
  ])].map(l => l.map(q).join(','));
  const filename = `${set.name.replace(/[^A-Za-z0-9 _-]/g, '').trim() || 'set'}.csv`;
  return new Response('﻿' + lines.join('\r\n'), {
    headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${filename}"`, 'cache-control': 'no-store' },
  });
}

// People, settings, category wording, profile, feedback.
import { json, fail, readJson, clean, isEmail, CATEGORIES, TIMEZONES, getSettings, nowIso, appList, appName } from './lib.js';
import { requireRole } from './auth.js';

const publicPerson = (p) => ({
  id: p.id, email: p.email, name: p.name, role: p.role, category: p.category,
  certified: !!p.certified, country: p.country, tz: p.tz, active: !!p.active,
  agreed_conduct: !!p.agreed_conduct_at, apps: appList(p),
});

// GET /api/me
export async function me(person, env) {
  if (!person) return json({ person: null });
  return json({ person: publicPerson(person), settings: await getSettings(env), timezones: TIMEZONES, categories: CATEGORIES, app_name: appName(env) });
}

// POST /api/me { name, country, tz, agree_conduct }
export async function updateMe(request, person, env) {
  requireRole(person);
  const b = await readJson(request);
  const name = clean(b.name, 100);
  if (!name) fail(400, 'Enter your name.');
  if (!['AU', 'NZ'].includes(b.country)) fail(400, 'Choose Australia or New Zealand.');
  if (!TIMEZONES[b.tz]) fail(400, 'Choose your time zone.');
  if (!person.agreed_conduct_at && !b.agree_conduct) fail(400, 'Please agree to the code of conduct.');
  await env.DB.prepare('UPDATE people SET name = ?, country = ?, tz = ?, agreed_conduct_at = COALESCE(agreed_conduct_at, ?) WHERE id = ?')
    .bind(name, b.country, b.tz, nowIso(), person.id).run();
  return json({ ok: true });
}

// GET /api/people — admin: everyone; leader: their category.
// GET /api/people?all=1 — leaders also see active people in every category, to invite them to a
// panel (all-categories) set. Editing is still limited to their own category's judges.
export async function listPeople(person, env, all = false) {
  requireRole(person, 'admin', 'leader');
  if (all && person.role === 'leader') {
    const { results } = await env.DB.prepare('SELECT * FROM people WHERE active = 1 ORDER BY category, name').all();
    return json({ people: results.map(publicPerson) });
  }
  const stmt = person.role === 'admin'
    ? env.DB.prepare('SELECT * FROM people ORDER BY active DESC, role, category, name')
    : env.DB.prepare('SELECT * FROM people WHERE category = ? ORDER BY active DESC, name').bind(person.category);
  return json({ people: (await stmt.all()).results.map(publicPerson) });
}

// POST /api/people { email, name, role, category, certified } — admin adds anyone; leaders add judges to their category
export async function addPerson(request, person, env) {
  requireRole(person, 'admin', 'leader');
  const b = await readJson(request);
  const email = String(b.email || '').trim().toLowerCase();
  if (!isEmail(email)) fail(400, 'Enter a valid email address.');
  const role = person.role === 'admin' ? b.role : 'judge';
  const category = person.role === 'admin' ? b.category : person.category;
  if (!['admin', 'leader', 'judge'].includes(role)) fail(400, 'Choose a role.');
  if (role !== 'admin' && !CATEGORIES.includes(category)) fail(400, 'Choose a category.');
  const exists = await env.DB.prepare('SELECT id FROM people WHERE email = ?').bind(email).first();
  if (exists) fail(400, 'That email is already in the app — edit the existing person instead.');
  await env.DB.prepare('INSERT INTO people (email, name, role, category, certified) VALUES (?, ?, ?, ?, ?)')
    .bind(email, clean(b.name, 100), role, role === 'admin' ? null : category, b.certified ? 1 : 0).run();
  return json({ ok: true });
}

// POST /api/people/:id { name?, role?, category?, certified?, active?, apps? }  (apps: admin only, e.g. ["judging"])
export async function updatePerson(id, request, person, env) {
  requireRole(person, 'admin', 'leader');
  const target = await env.DB.prepare('SELECT * FROM people WHERE id = ?').bind(id).first();
  if (!target) fail(404, 'Person not found.');
  const b = await readJson(request);
  if (person.role === 'leader') {
    // Leaders can only change judges in their own category, and only these fields.
    if (target.role !== 'judge' || target.category !== person.category) fail(403, 'You can only edit judges in your category.');
    await env.DB.prepare('UPDATE people SET name = COALESCE(?, name), certified = COALESCE(?, certified) WHERE id = ?')
      .bind(b.name != null ? clean(b.name, 100) : null, b.certified != null ? (b.certified ? 1 : 0) : null, id).run();
    return json({ ok: true });
  }
  if (target.id === person.id && (b.role && b.role !== 'admin' || b.active === false)) fail(400, 'You can’t remove your own admin access.');
  const role = b.role ?? target.role;
  const category = role === 'admin' ? (b.category ?? target.category) : (b.category ?? target.category);
  if (!['admin', 'leader', 'judge'].includes(role)) fail(400, 'Choose a role.');
  if (role !== 'admin' && !CATEGORIES.includes(category)) fail(400, 'Choose a category.');
  const apps = Array.isArray(b.apps)
    ? b.apps.map(a => String(a).trim().toLowerCase()).filter(a => /^[a-z0-9-]{1,30}$/.test(a)).join(',')
    : target.apps;
  await env.DB.prepare('UPDATE people SET name = ?, role = ?, category = ?, certified = ?, active = ?, apps = ? WHERE id = ?').bind(
    b.name != null ? clean(b.name, 100) : target.name, role, category || null,
    b.certified != null ? (b.certified ? 1 : 0) : target.certified,
    b.active != null ? (b.active ? 1 : 0) : target.active, apps, id).run();
  if (b.active === false) await env.DB.prepare('DELETE FROM sessions WHERE person_id = ?').bind(id).run();
  return json({ ok: true });
}

// GET /api/settings ; POST /api/settings (admin)
export async function getSettingsRoute(person, env) {
  requireRole(person);
  return json(await getSettings(env));
}
export async function saveSettings(request, person, env) {
  requireRole(person, 'admin');
  const b = await readJson(request);
  const limits = { benchmark_min_scores: [2, 50], judge_min_clips: [3, 200], clip_seconds: [10, 60], comment_max_words: [10, 100] };
  for (const [k, [lo, hi]] of Object.entries(limits)) {
    if (b[k] == null) continue;
    const v = Number(b[k]);
    if (!Number.isInteger(v) || v < lo || v > hi) fail(400, `${k.replace(/_/g, ' ')} must be between ${lo} and ${hi}.`);
    await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(k, String(v)).run();
  }
  return json(await getSettings(env));
}

// GET /api/prompts ; POST /api/prompts/:category { did_well_prompt, work_on_prompt }
export async function listPrompts(person, env) {
  requireRole(person);
  return json({ prompts: (await env.DB.prepare('SELECT * FROM category_prompts').all()).results });
}
export async function savePrompts(category, request, person, env) {
  requireRole(person, 'admin', 'leader');
  if (!CATEGORIES.includes(category)) fail(404, 'Unknown category.');
  if (person.role === 'leader' && person.category !== category) fail(403, 'You can only edit your own category’s wording.');
  const b = await readJson(request);
  const dw = clean(b.did_well_prompt, 200), wo = clean(b.work_on_prompt, 200);
  if (!dw || !wo) fail(400, 'Both prompts are needed.');
  await env.DB.prepare('UPDATE category_prompts SET did_well_prompt = ?, work_on_prompt = ? WHERE category = ?').bind(dw, wo, category).run();
  return json({ ok: true });
}

// POST /api/feedback { set_id, answers }
export async function saveFeedback(request, person, env) {
  requireRole(person);
  const b = await readJson(request);
  const answers = JSON.stringify(b.answers || {}).slice(0, 5000);
  await env.DB.prepare('INSERT INTO feedback (person_id, set_id, answers) VALUES (?, ?, ?)').bind(person.id, b.set_id || null, answers).run();
  return json({ ok: true });
}
// GET /api/feedback (admin)
export async function listFeedback(person, env) {
  requireRole(person, 'admin');
  const { results } = await env.DB.prepare(
    `SELECT f.*, p.name, p.email, p.category, s.name AS set_name FROM feedback f
     JOIN people p ON p.id = f.person_id LEFT JOIN sets s ON s.id = f.set_id ORDER BY f.created_at DESC`
  ).all();
  return json({ feedback: results.map(r => ({ ...r, answers: JSON.parse(r.answers) })) });
}

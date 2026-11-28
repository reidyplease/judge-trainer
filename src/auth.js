// Sign-in by emailed one-time link. No passwords are stored.
// On cantavoci.com the session cookie is shared by every Cantavoci app (one login per person);
// each app then checks the person's `apps` list to decide whether they may use it.
import { json, fail, readJson, randomToken, sha256, nowIso, addMinutes, isEmail, sendEmail, appName, appUrl,
  hasAppAccess, onSharedDomain, devModeOn } from './lib.js';

const SESSION_DAYS = 30;
const LINK_MINUTES = 15;
const COOKIE = 'cantavoci_session';

// Cookie attributes. Domain is added only on the shared Cantavoci domain, so test copies
// (workers.dev, localhost) keep their own separate cookie.
function cookieAttrs(env, request) {
  const domain = onSharedDomain(env, request) ? `; Domain=${String(env.COOKIE_DOMAIN).replace(/^\./, '')}` : '';
  return `Path=/; HttpOnly; Secure; SameSite=Lax${domain}`;
}

export async function currentPerson(request, env) {
  const cookie = request.headers.get('cookie') || '';
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (!m) return null;
  const hash = await sha256(m[1]);
  const row = await env.DB.prepare(
    `SELECT p.* FROM sessions s JOIN people p ON p.id = s.person_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND p.active = 1`
  ).bind(hash, nowIso()).first();
  return row || null;
}

export function requireRole(person, ...roles) {
  if (!person) fail(401, 'Please sign in.');
  if (!hasAppAccess(person)) fail(403, 'Your Cantavoci account doesn’t have access to Judge Training. Please contact the administrator.');
  if (roles.length && !roles.includes(person.role)) fail(403, 'You don’t have access to this.');
  return person;
}

// POST /api/auth/request  { email }
export async function requestLink(request, env) {
  const { email: raw } = await readJson(request);
  if (!isEmail(raw)) fail(400, 'Enter a valid email address.');
  const email = raw.trim().toLowerCase();
  const generic = { ok: true, message: 'If that email has been invited, a sign-in link is on its way. It works once and expires in 15 minutes.' };

  // The first admin is created automatically from the ADMIN_EMAIL setting.
  let person = await env.DB.prepare('SELECT * FROM people WHERE email = ? AND active = 1').bind(email).first();
  if (!person && env.ADMIN_EMAIL && email === env.ADMIN_EMAIL.toLowerCase()) {
    await env.DB.prepare(`INSERT INTO people (email, role) VALUES (?, 'admin')`).bind(email).run();
    person = { email };
  }
  if (!person) return json(generic); // don't reveal who is invited

  // Rate limit: at most 5 links per email per hour.
  const recent = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM login_tokens WHERE email = ? AND created_at > ?`
  ).bind(email, new Date(Date.now() - 3600000).toISOString()).first();
  if (recent.n >= 5) return json(generic);

  const token = randomToken();
  await env.DB.prepare('INSERT INTO login_tokens (token_hash, email, expires_at) VALUES (?, ?, ?)')
    .bind(await sha256(token), email, addMinutes(LINK_MINUTES)).run();

  const link = `${appUrl(env, request)}/auth/verify?t=${encodeURIComponent(token)}`;
  const sent = await sendEmail(env, {
    to: email,
    subject: `Your ${appName(env)} sign-in link`,
    text: `Click the link below to sign in to ${appName(env)}. It works once and expires in ${LINK_MINUTES} minutes.\n\n${link}\n\nIf you didn't ask for this, you can ignore this email.`,
  });
  // Test mode only: show the link on screen when email isn't set up.
  if (devModeOn(env, request) && !sent.ok) return json({ ...generic, devLink: link });
  return json(generic);
}

// GET /auth/verify?t=...  — a small page with a button. Email security scanners open links
// automatically; requiring a click stops them using up the one-time link.
export function verifyPage(request, env) {
  const t = new URL(request.url).searchParams.get('t') || '';
  const safe = t.replace(/[^A-Za-z0-9_-]/g, '');
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in — ${appName(env)}</title><link rel="stylesheet" href="/styles.css"></head>
<body><main class="narrow"><div class="card center"><h1>${appName(env)}</h1><p>Press the button to finish signing in.</p>
<button class="primary big" id="go">Sign in</button><p id="msg" class="msg"></p></div></main>
<script>
document.getElementById('go').onclick = async () => {
  const b = document.getElementById('go'); b.disabled = true; b.textContent = 'Signing in…';
  const r = await fetch('/api/auth/verify', {method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({token: ${JSON.stringify(safe)}})});
  if (r.ok) { location.href = '/'; return; }
  const d = await r.json().catch(() => ({}));
  document.getElementById('msg').textContent = d.error || 'That link didn’t work.';
  document.getElementById('msg').className = 'msg err';
  b.textContent = 'Request a new link'; b.disabled = false; b.onclick = () => location.href = '/';
};
</script></body></html>`;
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
}

// POST /api/auth/verify { token }
export async function verify(request, env) {
  const { token } = await readJson(request);
  if (!token) fail(400, 'Missing sign-in code.');
  const hash = await sha256(token);
  const row = await env.DB.prepare('SELECT * FROM login_tokens WHERE token_hash = ?').bind(hash).first();
  if (!row || row.used_at || row.expires_at < nowIso()) fail(400, 'That link has expired or was already used. Request a new one.');
  await env.DB.prepare('UPDATE login_tokens SET used_at = ? WHERE token_hash = ?').bind(nowIso(), hash).run();
  const person = await env.DB.prepare('SELECT * FROM people WHERE email = ? AND active = 1').bind(row.email).first();
  if (!person) fail(400, 'This account is no longer active.');

  const session = randomToken();
  const expires = new Date(Date.now() + SESSION_DAYS * 86400000);
  await env.DB.prepare('INSERT INTO sessions (token_hash, person_id, expires_at) VALUES (?, ?, ?)')
    .bind(await sha256(session), person.id, expires.toISOString()).run();
  // Tidy up old tokens and sessions.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM login_tokens WHERE expires_at < ?').bind(new Date(Date.now() - 86400000).toISOString()),
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(nowIso()),
  ]);
  return json({ ok: true }, 200, {
    'set-cookie': `${COOKIE}=${session}; ${cookieAttrs(env, request)}; Expires=${expires.toUTCString()}`,
  });
}

// POST /api/auth/logout
export async function logout(request, env) {
  const cookie = request.headers.get('cookie') || '';
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (m) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(m[1])).run();
  return json({ ok: true }, 200, { 'set-cookie': `${COOKIE}=; ${cookieAttrs(env, request)}; Max-Age=0` });
}

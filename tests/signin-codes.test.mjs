// Tests sign-in by 6-digit code against a local copy (see README: local testing).
const BASE = 'http://localhost:8787';
let failures = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) failures++; };
const post = async (path, body, cookie) => {
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
  let d; try { d = await r.json(); } catch { d = null; }
  return { status: r.status, data: d, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
};
const email = 'reidyplease@gmail.com'; // ADMIN_EMAIL in wrangler.toml, always allowed to sign in

// 1. Right code signs in, and the same email's link then no longer works
let r = await post('/api/auth/request', { email });
ok(/^\d{6}$/.test(r.data.devCode), 'Request returns a 6-digit code in local test mode');
const token = new URL(r.data.devLink).searchParams.get('t');
r = await post('/api/auth/verify-code', { email, code: `${r.data.devCode.slice(0, 3)} ${r.data.devCode.slice(3)}` });
ok(r.status === 200 && r.cookie.startsWith('cantavoci_session='), 'Correct code (typed with a space) signs in and sets the session cookie');
const me = await fetch(BASE + '/api/me', { headers: { cookie: r.cookie } }).then(x => x.json());
ok(me.person && me.person.email === email, 'Session from a code works for /api/me');
r = await post('/api/auth/verify', { token });
ok(r.status === 400, 'The link from the same email no longer works once its code was used');

// 2. A used code can't be reused
r = await post('/api/auth/request', { email });
const code2 = r.data.devCode;
await post('/api/auth/verify-code', { email, code: code2 });
r = await post('/api/auth/verify-code', { email, code: code2 });
ok(r.status === 400, 'A code works only once');

// 3. Wrong guesses: after 5, even the right code stops working
r = await post('/api/auth/request', { email });
const code3 = r.data.devCode;
const wrong = code3 === '000000' ? '111111' : '000000';
for (let i = 0; i < 5; i++) await post('/api/auth/verify-code', { email, code: wrong });
r = await post('/api/auth/verify-code', { email, code: code3 });
ok(r.status === 400, 'After 5 wrong guesses the code is locked, even the right one');
r = await post('/api/auth/verify', { token: new URL((await post('/api/auth/request', { email })).data.devLink).searchParams.get('t') });
ok(r.status === 200, 'A fresh link still works after a locked code');

// 4. Code for one email can't sign in another
r = await post('/api/auth/request', { email });
r = await post('/api/auth/verify-code', { email: 'someone.else@example.com', code: r.data.devCode });
ok(r.status === 400, 'A code is tied to the email it was sent to');

// 5. Uninvited email gets the same generic message and no code
r = await post('/api/auth/request', { email: 'stranger@example.com' });
ok(r.status === 200 && !r.data.devCode, 'Uninvited email: generic message, no code issued');

// 6. Malformed input
r = await post('/api/auth/verify-code', { email, code: '12ab' });
ok(r.status === 400, 'Malformed code is refused');

console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');

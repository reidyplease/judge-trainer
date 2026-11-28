// End-to-end test of panel (all-categories) sets against a local copy of the app.
const BASE = 'http://localhost:8787';
let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) failures++; };

async function call(cookie, method, path, body) {
  const res = await fetch(BASE + path, {
    method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}
async function signIn(email, name) {
  const r = await call(null, 'POST', '/api/auth/request', { email });
  const link = r.data.devLink;
  if (!link) throw new Error('No dev link for ' + email + ' ' + JSON.stringify(r.data));
  const token = new URL(link).searchParams.get('t');
  const v = await call(null, 'POST', '/api/auth/verify', { token });
  const cookie = v.headers.get('set-cookie').split(';')[0];
  await call(cookie, 'POST', '/api/me', { name, country: 'AU', tz: 'Australia/Brisbane', agree_conduct: true });
  return cookie;
}
const due = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);

const admin = await signIn('reidyplease@gmail.com', 'David Reid');

// People: a leader per category, and judges across categories
for (const [email, name, cat] of [['lead.sing@test.com', 'Sing Leader', 'Singing'], ['lead.music@test.com', 'Music Leader', 'Music'], ['lead.perf@test.com', 'Perf Leader', 'Performance']]) {
  await call(admin, 'POST', '/api/people', { email, name, role: 'leader', category: cat, certified: true });
}

// --- Create a panel set as the Music leader (leaders can create panel sets)
const musicLead = await signIn('lead.music@test.com', 'Music Leader');
let r = await call(musicLead, 'POST', '/api/sets', { name: 'Panel warm-up', due_date: due, category: 'All' });
ok(r.status === 200 && r.data.id, 'Music leader can create a panel set');
const setId = r.data.id;

r = await call(musicLead, 'GET', '/api/sets');
const listed = r.data.managed.find(s => s.id === setId);
ok(listed && listed.panel === 1, 'Panel set listed with panel flag');

// Singing leader can manage the same panel set
const singLead = await signIn('lead.sing@test.com', 'Sing Leader');
r = await call(singLead, 'GET', `/api/sets/${setId}`);
ok(r.status === 200, 'Singing leader can open a panel set created by the Music leader');

// Clips
r = await call(musicLead, 'POST', `/api/sets/${setId}/clips`, { videos: [{ id: 'AAAAAAAAAAA', duration: 200 }, { id: 'BBBBBBBBBBB', duration: 240 }] });
ok(r.data.added.length === 2, 'Two clips added');

// Invite: new judges in three categories, plus one with no category (should be refused)
const judges = [
  ['s1@test.com', 'Singing', true], ['s2@test.com', 'Singing', true], ['s3@test.com', 'Singing', true], ['s4@test.com', 'Singing', true],
  ['m1@test.com', 'Music', true], ['m2@test.com', 'Music', true], ['m3@test.com', 'Music', true],
  ['p1@test.com', 'Performance', false],
];
r = await call(musicLead, 'POST', `/api/sets/${setId}/invite`, {
  people: [...judges.map(([email, category, certified]) => ({ email, name: email.split('@')[0], category, certified })), { email: 'nocat@test.com', name: 'No Cat' }],
});
ok(r.data.added.length === 8, `8 judges invited across categories (got ${r.data.added.length})`);
ok(r.data.problems.length === 1 && /category/.test(r.data.problems[0].reason), 'New judge without a category is refused with a clear reason');

// People list for leaders: ?all=1 shows other categories
r = await call(musicLead, 'GET', '/api/people?all=1');
ok(r.data.people.some(p => p.category === 'Singing'), 'Leader sees other categories with ?all=1');
r = await call(musicLead, 'GET', '/api/people');
ok(r.data.people.every(p => p.category === 'Music'), 'Leader still sees only own category without ?all=1');

r = await call(musicLead, 'POST', `/api/sets/${setId}/publish`);
ok(r.status === 200, 'Panel set published');

// --- Judging: each judge sees their own category prompts; scores record category
const scorePlan = { // clip index -> score by judge
  's1@test.com': [70, 60], 's2@test.com': [72, 62], 's3@test.com': [74, 64], 's4@test.com': [90, 80],
  'm1@test.com': [50, 85], 'm2@test.com': [52, 87], 'm3@test.com': [54, 89],
  'p1@test.com': [40, 40],
};
const cookies = {};
for (const [email, category] of judges) {
  const c = cookies[email] = await signIn(email, email.split('@')[0]);
  const v = await call(c, 'GET', `/api/judge/${setId}`);
  const expect = { Singing: 'singing', Music: 'musical', Performance: 'performance' }[category];
  ok(v.data.prompts.work_on_prompt.toLowerCase().includes(expect), `${email} sees ${category} prompts`);
  ok(v.data.set.panel === true && v.data.your_category === category, `${email} judge view knows panel + own category`);
  // score clips in the set's stored order (by set_clip_id) so scorePlan lines up
  const items = v.data.items.slice().sort((a, b) => a.set_clip_id - b.set_clip_id);
  for (let k = 0; k < items.length; k++) {
    await call(c, 'POST', `/api/judge/${setId}/play`, { set_clip_id: items[k].set_clip_id });
    const s = await call(c, 'POST', `/api/judge/${setId}/score`, { set_clip_id: items[k].set_clip_id, score: scorePlan[email][k], did_well: 'Good ring', work_on: 'Tuning in the tag' });
    if (s.status !== 200) ok(false, `${email} score failed: ${JSON.stringify(s.data)}`);
  }
}

// Close
r = await call(singLead, 'POST', `/api/sets/${setId}/close`);
ok(r.status === 200, 'Singing leader can close the panel set');

// --- Results as a leader: per-category blocks, benchmarks kept apart
r = await call(musicLead, 'GET', `/api/sets/${setId}/results`);
const c1 = r.data.clips[0];
const block = (c, cat) => c.by_category.find(b => b.category === cat);
ok(Array.isArray(c1.by_category) && c1.by_category.length === 3, `Leader results have 3 category blocks (got ${c1.by_category && c1.by_category.length})`);
ok(block(c1, 'Singing').benchmark === 73, `Clip 1 Singing benchmark = median(70,72,74,90) = 73 (got ${block(c1, 'Singing').benchmark})`);
ok(block(c1, 'Music').benchmark === 52, `Clip 1 Music benchmark = median(50,52,54) = 52 (got ${block(c1, 'Music').benchmark})`);
ok(block(c1, 'Performance').benchmark === null, 'Performance has no benchmark (only a candidate scored)');
ok(c1.scores.every(s => ['Singing', 'Music', 'Performance'].includes(s.category)), 'Every score row carries its category');
const m1row = r.data.judges.find(j => j.name === 'm1');
ok(m1row && m1row.category === 'Music' && m1row.set_benchmarked === 0, `Music judge m1 (3 certified incl. self → 2 others) has no benchmark yet, as expected (benchmarked ${m1row && m1row.set_benchmarked})`);
const s4row = r.data.judges.find(j => j.name === 's4');
// s4 compared with median of OTHER Singing judges: clip1 median(70,72,74)=72 → +18; clip2 median(60,62,64)=62 → +18
ok(s4row && s4row.set_lean === 18, `Singing judge s4 lean vs other Singing judges = +18 (got ${s4row && s4row.set_lean})`);

// --- Results as a Singing judge: own-category benchmark, own score excluded
r = await call(cookies['s1@test.com'], 'GET', `/api/sets/${setId}/results`);
const j1 = r.data.clips[0];
ok(j1.benchmark === 74, `s1 headline benchmark = median of other Singing (72,74,90) = 74 (got ${j1.benchmark})`);
ok(j1.by_category && j1.dots.every(d => d.category), 'Judge sees per-category blocks and category on each dot');
ok(!JSON.stringify(r.data).includes('m1@test.com'), 'Judge results contain no other judge emails');

// --- CSV includes the category column
const csv = await fetch(`${BASE}/api/sets/${setId}/csv`, { headers: { cookie: musicLead } }).then(x => x.text());
ok(csv.split('\n')[0].includes('Category') && csv.includes(',Music,'), 'CSV has a Category column with values');

// --- Single-category set still enforces one category
r = await call(singLead, 'POST', '/api/sets', { name: 'Singing only', due_date: due, category: 'Singing' });
const singSet = r.data.id;
r = await call(singLead, 'POST', `/api/sets/${singSet}/invite`, { people: [{ email: 'm1@test.com' }] });
ok(r.data.problems.length === 1, 'A Music judge cannot be invited to a Singing-only set');
r = await call(musicLead, 'GET', `/api/sets/${singSet}`);
ok(r.status === 403, 'Music leader cannot manage a Singing-only set');

// Reuse: copy panel clips into the Singing set (allowed — benchmarks are per category)
r = await call(singLead, 'POST', `/api/sets/${singSet}/reuse`, { from_set_id: setId });
ok(r.status === 200 && r.data.added === 2, 'Clips from the panel set can be reused in a Singing set');

// A judge cannot create sets
r = await call(cookies['s1@test.com'], 'POST', '/api/sets', { name: 'x', due_date: due, category: 'All' });
ok(r.status === 403, 'A judge cannot create a panel set');

console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');

/* Cantavoci Judge Training — browser app. Plain JavaScript, no build step.
   Screens are chosen by the part of the address after # (e.g. #/judge/12). */
'use strict';

// ---------------- helpers ----------------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const app = () => $('#app');
const fmtTime = (s) => { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const words = (s) => (String(s || '').trim().match(/\S+/g) || []).length;
const prettyDate = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const todayLocal = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

async function api(method, path, body) {
  const res = await fetch(path, {
    method, credentials: 'same-origin',
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { state.person = null; render(); throw new Error(data.error || 'Please sign in.'); }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
function showMsg(el, text, ok = false) { el.textContent = text; el.className = 'msg ' + (ok ? 'ok' : 'err'); }
function busy(btn, on, label) { if (on) { btn.dataset.label = btn.textContent; btn.textContent = label || 'Working…'; btn.disabled = true; } else { btn.textContent = btn.dataset.label || btn.textContent; btn.disabled = false; } }

function extractId(s) {
  s = String(s || '').trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  const m = s.match(/(?:youtu\.be\/|[?&]v=|\/embed\/|\/shorts\/|\/live\/|\/v\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}

// ---------------- state & routing ----------------
const state = { person: null, settings: null, timezones: {}, categories: [], appName: 'Cantavoci Judge Training' };
let cleanup = null; // called when leaving a screen (stops players and timers)

window.addEventListener('hashchange', render);
start();

async function start() {
  try {
    const d = await api('GET', '/api/me');
    Object.assign(state, { person: d.person, settings: d.settings, timezones: d.timezones || {}, categories: d.categories || [], appName: d.app_name || state.appName });
  } catch { state.person = null; }
  document.title = state.appName;
  $('#brand').textContent = state.appName;
  render();
}

function render() {
  if (cleanup) { try { cleanup(); } catch {} cleanup = null; }
  document.body.classList.remove('present');
  window.scrollTo(0, 0);
  renderNav();
  const p = state.person;
  if (!p) return viewSignIn();
  if (!p.name || !p.agreed_conduct) return viewProfile(true);
  const parts = (location.hash.replace(/^#\/?/, '') || '').split('/');
  const [page, id] = parts;
  const routes = {
    '': viewHome, profile: () => viewProfile(false), judge: () => viewJudge(+id), results: () => viewResults(+id),
    set: () => viewSet(+id), present: () => viewPresent(+id), admin: viewAdmin, category: viewCategory,
  };
  (routes[page] || viewHome)().catch(err => { app().innerHTML = `<div class="card"><p class="msg err">${esc(err.message)}</p><a href="#/">Back to home</a></div>`; });
}

function renderNav() {
  const p = state.person;
  if (!p) { $('#nav').innerHTML = '<a href="/help.html">Help</a>'; return; }
  $('#nav').innerHTML = `
    <a href="#/">Home</a>
    ${p.role !== 'judge' ? '<a href="#/category">My category</a>' : ''}
    ${p.role === 'admin' ? '<a href="#/admin">Admin</a>' : ''}
    <a href="/help.html${p.role === 'judge' ? '#judges' : '#leaders'}">Help</a>
    <a href="#/profile">${esc(p.name || 'Profile')}</a>
    <a href="#" id="signout">Sign out</a>`;
  $('#signout').onclick = async (e) => { e.preventDefault(); await api('POST', '/api/auth/logout'); state.person = null; location.hash = '#/'; render(); };
}

// ---------------- sign in ----------------
// Two ways in, from one email: click the link, or type the 6-digit code here. The code matters for the
// home-screen app on iPhone, which keeps its own sign-in separate from Safari (where email links open).
function viewSignIn() {
  const pre = new URLSearchParams(location.search).get('email') || '';
  app().innerHTML = `
  <div class="narrow" style="max-width:460px;margin:8vh auto 0">
    <div class="card">
      <h1>${esc(state.appName)}</h1>
      <p class="meta">Practice judging for the Australasian Guild of Barbershop Judges.</p>
      <form id="f">
        <label for="email">Your email address</label>
        <input id="email" type="email" autocomplete="email" required value="${esc(pre)}">
        <div class="actions"><button class="primary" id="go">Email me a sign-in code</button></div>
        <p id="msg" class="msg"></p>
      </form>
      <form id="cf" class="hidden">
        <label for="code">6-digit code from the email</label>
        <input id="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="7" pattern="[0-9 ]*" placeholder="123 456" style="font-size:1.4rem;letter-spacing:.2em;max-width:220px">
        <div class="actions"><button class="primary" id="cgo">Sign in</button><button type="button" class="secondary" id="again">Use a different email</button></div>
        <p id="cmsg" class="msg"></p>
        <p class="meta">Or click the link in the same email.</p>
      </form>
      <p class="meta">No password needed. You need to have been invited first.</p>
      <p class="meta"><a href="/help.html">Help</a> · <a href="/privacy.html">Privacy notice</a></p>
    </div>
  </div>`;
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('#go'); busy(btn, true, 'Sending…');
    try {
      const d = await api('POST', '/api/auth/request', { email: $('#email').value });
      showMsg($('#msg'), d.message, true);
      if (d.devLink) $('#msg').insertAdjacentHTML('beforeend', `<br><b>Test mode:</b> code ${esc(d.devCode)} · <a href="${esc(d.devLink)}">or sign in here</a>`);
      $('#cf').classList.remove('hidden'); $('#code').focus();
    } catch (err) { showMsg($('#msg'), err.message); }
    busy(btn, false);
  };
  $('#cf').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('#cgo'); busy(btn, true, 'Signing in…');
    try {
      await api('POST', '/api/auth/verify-code', { email: $('#email').value, code: $('#code').value });
      location.hash = '#/'; location.reload();
    } catch (err) { showMsg($('#cmsg'), err.message); busy(btn, false); }
  };
  $('#again').onclick = () => { $('#cf').classList.add('hidden'); $('#msg').textContent = ''; $('#email').focus(); };
}

// ---------------- profile ----------------
async function viewProfile(firstTime) {
  const p = state.person;
  const tzOptions = Object.entries(state.timezones).map(([k, v]) => `<option value="${k}" ${p.tz === k ? 'selected' : ''}>${esc(v)}</option>`).join('');
  app().innerHTML = `
  <div class="card">
    <h1>${firstTime ? 'Welcome' : 'Your details'}</h1>
    ${firstTime ? '<p>Before you start, tell us who you are and where you’re judging from. Your time zone sets when due dates end for you.</p>' : ''}
    <form id="f">
      <label for="name">Your name</label><input id="name" type="text" required value="${esc(p.name)}">
      <div class="row">
        <div><label for="country">Country</label>
          <select id="country"><option value="AU" ${p.country === 'AU' ? 'selected' : ''}>Australia</option><option value="NZ" ${p.country === 'NZ' ? 'selected' : ''}>New Zealand</option></select></div>
        <div><label for="tz">Time zone</label><select id="tz">${tzOptions}</select></div>
      </div>
      <p class="meta">Signed in as ${esc(p.email)} · ${esc(roleLabel(p))}</p>
      ${p.agreed_conduct ? '' : `
      <div class="card" style="background:var(--tint);margin-top:14px">
        <h3>Code of conduct</h3>
        <p>This app uses real performances by real quartets and choruses. By continuing you agree to:</p>
        <ul>
          <li>keep comments respectful and constructive, as you would on a contest score sheet;</li>
          <li>keep everything in the app private — don't share scores, comments or song lists outside it;</li>
          <li>judge independently — don't discuss clips with other judges until a set has closed.</li>
        </ul>
        <p class="meta">See the <a href="/privacy.html" target="_blank" rel="noopener">privacy notice</a> for how your information is used.</p>
        <label class="check"><input type="checkbox" id="agree"> I agree</label>
      </div>`}
      <div class="actions"><button class="primary" id="save">${firstTime ? 'Continue' : 'Save'}</button></div>
      <p id="msg" class="msg"></p>
    </form>
  </div>
  <div class="card"><h2>Privacy</h2><p class="meta">The app stores your name, email, country, time zone, and the scores and comments you enter. Category leaders see your scores and comments; other judges never see your name next to a score. To have your details removed, ask the app's administrator. Your scores then stay in clip benchmarks but are no longer linked to you. <a href="/privacy.html">Read the full privacy notice</a>.</p></div>`;
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('POST', '/api/me', { name: $('#name').value, country: $('#country').value, tz: $('#tz').value, agree_conduct: $('#agree') ? $('#agree').checked : true });
      const d = await api('GET', '/api/me'); state.person = d.person;
      if (firstTime) { location.hash = '#/'; render(); } else showMsg($('#msg'), 'Saved.', true);
    } catch (err) { showMsg($('#msg'), err.message); }
  };
}
const catLabel = (s) => s.panel ? 'All categories' : s.category;
const roleLabel = (p) => p.role === 'admin' ? 'Administrator' : p.role === 'leader' ? `${p.category} category leader` : `${p.category} ${p.certified ? 'judge (certified)' : 'candidate judge'}`;

// ---------------- home ----------------
async function viewHome() {
  const p = state.person;
  const [d, m] = await Promise.all([api('GET', '/api/sets'), api('GET', '/api/me/measures')]);
  const invitedHtml = d.invited.length ? d.invited.map(s => {
    const pct = s.clip_count ? Math.round(s.done_count / s.clip_count * 100) : 0;
    let action;
    if (s.status === 'closed') action = `<a class="btn secondary small" href="#/results/${s.id}">See results</a>`;
    else if (s.done_count >= s.clip_count) action = `<span class="badge">Finished — results after ${prettyDate(s.due_date)}</span>`;
    else if (s.past_due) action = `<span class="badge">Past due</span>`;
    else action = `<a class="btn primary small" href="#/judge/${s.id}">${s.done_count ? 'Continue' : 'Start'} judging</a>`;
    return `<div class="item"><div class="grow"><b>${esc(s.name)}</b> <span class="badge ${s.status}">${s.status}</span>
      <div class="meta">${esc(catLabel(s))} · ${s.done_count} of ${s.clip_count} clips · due ${prettyDate(s.due_date)}</div>
      <div class="bar" style="margin-top:6px"><div style="width:${pct}%"></div></div></div>${action}</div>`;
  }).join('') : '<p class="meta">No sets yet. You’ll get an email when your category leader invites you.</p>';

  const managedHtml = p.role === 'judge' ? '' : `
  <div class="card">
    <h2>Sets you manage</h2>
    <div class="list">${d.managed.length ? d.managed.map(s => `
      <div class="item"><div class="grow"><a href="#/set/${s.id}"><b>${esc(s.name)}</b></a> <span class="badge ${s.status}">${s.status}</span>
        <div class="meta">${esc(catLabel(s))} · ${s.clip_count} clips · ${s.finished_count}/${s.invited_count} judges finished · due ${prettyDate(s.due_date)}${p.role === 'admin' ? ' · ' + esc(s.leader_name) : ''}</div></div>
        <a class="btn secondary small" href="#/set/${s.id}">Open</a></div>`).join('') : '<p class="meta">No sets yet.</p>'}</div>
    <details style="margin-top:12px"><summary><b>New set</b></summary>
      <form id="newset">
        <div class="row">
          <div><label for="ns-name">Name</label><input id="ns-name" type="text" placeholder="e.g. ${esc(p.category || 'Singing')} practice — December" required></div>
          <div><label for="ns-due">Due date</label><input id="ns-due" type="date" min="${todayLocal()}" required></div>
          <div><label for="ns-cat">Category</label><select id="ns-cat">${(p.role === 'admin' ? state.categories : [p.category]).map(c => `<option value="${c}">${c}</option>`).join('')}<option value="All">All categories (panel)</option></select></div>
        </div>
        <p class="meta">A panel set is judged by all three categories at once: everyone hears the same 20-second clips and scores through their own category. Any category leader can manage it.</p>
        <div class="actions"><button class="primary">Create set</button></div><p id="ns-msg" class="msg"></p>
      </form></details>
  </div>`;

  app().innerHTML = `
  <div class="card"><h2>Your sets to judge</h2><div class="list">${invitedHtml}</div></div>
  ${measuresCard(m)}
  ${managedHtml}`;

  const f = $('#newset');
  if (f) f.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await api('POST', '/api/sets', { name: $('#ns-name').value, due_date: $('#ns-due').value, category: $('#ns-cat').value });
      location.hash = `#/set/${r.id}`;
    } catch (err) { showMsg($('#ns-msg'), err.message); }
  };
}

function measuresCard(m) {
  if (!m) return '';
  if (!m.ready) return `<div class="card"><h2>Your long-term figures</h2>
    <p class="meta">These appear once ${m.needed} of your scored clips have a benchmark (a clip needs ${state.settings.benchmark_min_scores} certified judges' scores). So far: ${m.benchmarkedClips} of ${m.needed}.</p></div>`;
  const leanTxt = Math.abs(m.lean) < 0.5 ? 'no clear lean' : m.lean > 0 ? 'you tend to score high' : 'you tend to score low';
  return `<div class="card"><h2>Your long-term figures</h2>
    <div class="stats">
      <div class="stat"><b>${m.averageGap}</b><span>average gap from the certified median (points)</span></div>
      <div class="stat"><b>${m.lean > 0 ? '+' : ''}${m.lean}</b><span>lean: ${leanTxt}</span></div>
      <div class="stat"><b>${m.benchmarkedClips}</b><span>benchmarked clips</span></div>
    </div>
    <p class="meta">For coaching only. The benchmark is the middle score of certified judges — a guide, not the “right answer”.</p></div>`;
}

// ---------------- YouTube player ----------------
let ytReady = null;
function loadYT() {
  if (ytReady) return ytReady;
  ytReady = new Promise((resolve, reject) => {
    if (window.YT && window.YT.Player) return resolve(window.YT);
    window.onYouTubeIframeAPIReady = () => resolve(window.YT);
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => reject(new Error('Couldn’t load the YouTube player.'));
    document.head.appendChild(s);
  });
  return ytReady;
}
function makePlayer(elId, events = {}) {
  return loadYT().then(YT => new Promise(resolve => {
    const pl = new YT.Player(elId, {
      width: '100%', height: '100%',
      playerVars: { playsinline: 1, controls: 0, disablekb: 1, rel: 0, fs: 0, iv_load_policy: 3, modestbranding: 1, origin: location.origin },
      events: { onReady: () => resolve(pl), onError: e => events.onError && events.onError(e.data), onStateChange: e => events.onStateChange && events.onStateChange(e.data) },
    });
  }));
}
const ytErrors = {
  2: 'This video link is invalid.', 5: 'This video can’t play here.', 100: 'Video not found — it may be private or removed.',
  101: 'The owner doesn’t allow this video to play on other sites.', 150: 'The owner doesn’t allow this video to play on other sites.',
  153: 'YouTube refused to play this video here.',
};

// Measures a video's length by playing it silently in a hidden player (leaders' browsers only).
let probePlayer = null;
async function probeVideo(id) {
  if (!probePlayer) {
    probePlayer = await makePlayer('probe', {
      onError: (code) => probePlayer._pending && probePlayer._pending({ error: ytErrors[code] || 'Can’t play this video.' }),
      onStateChange: (st) => {
        if (st === 1 && probePlayer._pending) {
          const d = probePlayer.getDuration();
          if (d > 0) { probePlayer.stopVideo(); probePlayer._pending({ duration: Math.floor(d) }); }
        }
      },
    });
  }
  return new Promise(resolve => {
    const timer = setTimeout(() => { probePlayer._pending = null; try { probePlayer.stopVideo(); } catch {} resolve({ error: 'Timed out reading the video.' }); }, 20000);
    probePlayer._pending = (r) => { clearTimeout(timer); probePlayer._pending = null; resolve(r); };
    probePlayer.mute();
    probePlayer.loadVideoById(id);
  });
}

// ---------------- judging ----------------
async function viewJudge(setId) {
  const d = await api('GET', `/api/judge/${setId}`);
  if (d.set.status === 'closed') { location.hash = `#/results/${setId}`; return; }
  const maxW = d.max_words;
  app().innerHTML = `
  <div class="card">
    <div class="row" style="align-items:center"><div><h1 style="margin:0">${esc(d.set.name)}</h1>
      <div class="meta">${d.set.panel ? `All categories — you’re scoring as ${esc(d.your_category || 'administrator')}` : esc(d.set.category)} · due ${prettyDate(d.set.due_date)}, 11:59 pm your time</div></div></div>
    <div class="actions" style="justify-content:space-between"><span id="prog" class="meta"></span>
      <label class="check" style="margin:0"><input type="checkbox" id="remoff" ${d.reminders_off ? 'checked' : ''}> No reminder emails for this set</label></div>
    <div class="bar"><div id="progbar"></div></div>
  </div>
  <div id="work"></div>`;
  $('#remoff').onchange = () => api('POST', `/api/judge/${setId}/reminders`, { off: $('#remoff').checked });

  const items = d.items;
  const updateProgress = () => {
    const done = items.filter(i => i.done).length;
    $('#prog').textContent = `${done} of ${items.length} clips done`;
    $('#progbar').style.width = (items.length ? done / items.length * 100 : 0) + '%';
  };
  updateProgress();

  if (d.past_due) { $('#work').innerHTML = '<div class="card"><p>The due date for this set has passed, so it’s closed for scoring. Your completed clips still count.</p></div>'; return; }

  let player = null, poll = null;
  cleanup = () => { if (poll) clearInterval(poll); try { player && player.destroy(); } catch {} };

  const next = () => {
    const it = items.find(i => !i.done);
    if (!it) {
      $('#work').innerHTML = `<div class="card center"><h2>All done — thank you</h2><p>Results, song names and the panel spread appear once the set closes on ${prettyDate(d.set.due_date)}.</p><a class="btn primary" href="#/">Back to home</a></div>`;
      return;
    }
    showItem(it);
  };

  function showItem(it) {
    if (poll) clearInterval(poll);
    $('#work').innerHTML = `
    <div class="card">
      <h2>Clip ${it.n} of ${items.length}</h2>
      <div class="stage"><div class="yt" id="yt"></div>
        <div class="cover" id="cover"><div class="bigtxt" id="coverBig">▶</div><div id="coverTxt">Press “Play clip” when you’re ready. You’ll hear it once.</div></div></div>
      <div class="clipbar"><button class="primary big" id="play" disabled>Loading player…</button><span class="countdown" id="cd"></span><span class="meta" id="status"></span></div>
    </div>
    <div class="card">
      <fieldset id="form" ${it.played ? '' : 'disabled'}>
        <label for="num">Score out of 100</label>
        <div class="scorebox"><input id="rng" type="range" min="1" max="100" value="70"><input id="num" type="number" min="1" max="100" inputmode="numeric" placeholder="–"></div>
        <label for="dw">${esc(d.prompts.did_well_prompt)} <span class="wc" id="dw-wc">0/${maxW}</span></label>
        <textarea id="dw"></textarea>
        <label for="wo">${esc(d.prompts.work_on_prompt)} <span class="wc" id="wo-wc">0/${maxW}</span></label>
        <textarea id="wo"></textarea>
        <div class="actions"><button class="primary" id="save">Save &amp; next clip</button></div>
        <p id="fmsg" class="msg"></p>
      </fieldset>
      <details style="margin-top:14px"><summary class="meta">The clip won’t play?</summary>
        <p class="meta">Try tapping the black video box once. If it still won't play, skip it — your leader will be told.</p>
        <input id="skipwhy" type="text" placeholder="What happened? (optional)">
        <div class="actions"><button class="danger small" id="skip">Skip this clip</button></div></details>
      <p class="meta">Scores can’t be changed once saved.</p>
    </div>`;

    // Form behaviour
    const num = $('#num'), rng = $('#rng');
    rng.oninput = () => { num.value = rng.value; };
    num.oninput = () => { const v = parseInt(num.value, 10); if (v >= 1 && v <= 100) rng.value = v; };
    for (const id of ['dw', 'wo']) {
      $('#' + id).oninput = () => { const n = words($('#' + id).value); const el = $(`#${id}-wc`); el.textContent = `${n}/${maxW}`; el.classList.toggle('over', n > maxW); };
    }
    $('#save').onclick = async (e) => {
      e.preventDefault();
      const score = parseInt(num.value, 10);
      if (!(score >= 1 && score <= 100)) return showMsg($('#fmsg'), 'Enter a score from 1 to 100.');
      if (!$('#dw').value.trim() || !$('#wo').value.trim()) return showMsg($('#fmsg'), 'Both comments are needed.');
      if (words($('#dw').value) > maxW || words($('#wo').value) > maxW) return showMsg($('#fmsg'), `Keep each comment to ${maxW} words or fewer.`);
      busy($('#save'), true, 'Saving…');
      try {
        await api('POST', `/api/judge/${setId}/score`, { set_clip_id: it.set_clip_id, score, did_well: $('#dw').value, work_on: $('#wo').value });
        it.done = true; updateProgress(); next();
      } catch (err) { showMsg($('#fmsg'), err.message); busy($('#save'), false); }
    };
    $('#skip').onclick = async () => {
      try { await api('POST', `/api/judge/${setId}/score`, { set_clip_id: it.set_clip_id, skip: true, reason: $('#skipwhy').value }); it.done = true; updateProgress(); next(); }
      catch (err) { showMsg($('#fmsg'), err.message); }
    };

    if (!it.available) { setCover('!', 'This video is no longer available. Please skip it.'); $('#play').textContent = 'Unavailable'; return; }
    if (it.played) { setCover('✓', 'You’ve already heard this clip — enter your score.'); $('#play').textContent = 'Clip heard'; return; }

    // Player behaviour
    const startAt = it.start_s, endAt = it.start_s + it.len_s;
    let phase = 'idle', t0 = 0;
    const onError = (code) => { if (poll) clearInterval(poll); setCover('!', (ytErrors[code] || 'This clip can’t play.') + ' Please skip it.'); $('#status').textContent = ''; };
    const build = async () => {
      if (player) { try { player.destroy(); } catch {} }
      player = await makePlayer('yt', { onError });
      $('#play').disabled = false; $('#play').textContent = 'Play clip';
    };
    build().catch(err => setCover('!', err.message));

    $('#play').onclick = () => {
      $('#play').disabled = true;
      setCover('…', 'Loading the clip');
      phase = 'loading'; t0 = Date.now();
      player.loadVideoById({ videoId: it.video_id, startSeconds: startAt, endSeconds: endAt });
      poll = setInterval(tick, 200);
    };
    async function tick() {
      let st, t;
      try { st = player.getPlayerState(); t = player.getCurrentTime(); } catch { return; }
      if (phase === 'loading') {
        if (Date.now() - t0 > 6000) $('#status').textContent = 'Not starting? Tap the video box once.';
        // An ad may play first; the clip only counts once the real video is at the start point.
        if (st === 1 && t >= startAt - 1 && t < endAt) {
          phase = 'playing';
          $('#status').textContent = '';
          $('#cover').classList.add('hidden');
          api('POST', `/api/judge/${setId}/play`, { set_clip_id: it.set_clip_id }).catch(() => {});
          it.played = true;
        } else if (st === 1 && t < startAt - 1 && player.getDuration() > 0 && Date.now() - t0 > 2500) {
          player.seekTo(startAt, true); // some phones ignore the start time
        }
        return;
      }
      if (phase === 'playing') {
        const left = endAt - t;
        $('#cd').textContent = Math.max(0, Math.ceil(left)) + 's';
        if (left <= 0.15 || st === 0 || (st === 2 && left < 1.5)) finish();
      }
    }
    function finish() {
      clearInterval(poll); phase = 'done';
      try { player.pauseVideo(); } catch {}
      setCover('✓', 'Clip finished — enter your score');
      $('#cd').textContent = ''; $('#play').textContent = 'Clip heard';
      $('#form').disabled = false; $('#num').focus({ preventScroll: true });
    }
  }
  function setCover(big, txt) { const c = $('#cover'); if (!c) return; c.classList.remove('hidden'); $('#coverBig').textContent = big; $('#coverTxt').textContent = txt; }
  next();
}

// ---------------- spread chart ----------------
// Dots on a 0–100 line. Filled = certified judge, hollow = candidate, gold ring = you.
// Diamond = benchmark (certified median). Bar = range, tick = middle score of this panel.
function spreadSvg(dots, { median, benchmark, min, max, big = false } = {}) {
  const W = 640, padL = 20, padR = 20, axisY = big ? 96 : 84, r = big ? 9 : 6;
  const X = v => padL + (v / 100) * (W - padL - padR);
  const stacks = {};
  const placed = dots.slice().sort((a, b) => a.score - b.score).map(d => {
    const k = Math.round(d.score); const level = stacks[k] = (stacks[k] || 0) + 1;
    return { ...d, x: X(d.score), y: axisY - 16 - (level - 1) * (r * 2 + 2) };
  });
  const H = axisY + 34;
  const ticks = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
  const fs = big ? 15 : 11;
  return `<svg class="spread" viewBox="0 0 ${W} ${H}" role="img" aria-label="Spread of scores">
    <line x1="${X(0)}" x2="${X(100)}" y1="${axisY}" y2="${axisY}" stroke="currentColor" opacity=".35"/>
    ${ticks.map(t => `<line x1="${X(t)}" x2="${X(t)}" y1="${axisY}" y2="${axisY + 5}" stroke="currentColor" opacity=".35"/><text x="${X(t)}" y="${axisY + 8 + fs}" font-size="${fs}" text-anchor="middle" fill="currentColor" opacity=".6">${t}</text>`).join('')}
    ${min != null ? `<rect x="${X(min)}" y="${axisY - 3}" width="${Math.max(2, X(max) - X(min))}" height="6" rx="3" fill="var(--accent)" opacity=".35"/>` : ''}
    ${median != null ? `<line x1="${X(median)}" x2="${X(median)}" y1="${axisY - 10}" y2="${axisY + 10}" stroke="var(--accent)" stroke-width="3"/>` : ''}
    ${placed.map(p => `<circle cx="${p.x}" cy="${p.y}" r="${r}" fill="${p.certified ? 'var(--brand)' : 'none'}" stroke="var(--brand)" stroke-width="2"/>${p.mine ? `<circle cx="${p.x}" cy="${p.y}" r="${r + 4}" fill="none" stroke="var(--accent)" stroke-width="3"/>` : ''}`).join('')}
    ${benchmark != null ? `<path d="M${X(benchmark)} ${axisY - 9} l9 9 l-9 9 l-9 -9z" fill="var(--good)" stroke="#fff" stroke-width="1.5"/>` : ''}
  </svg>
  <div class="legend"><span><i style="background:var(--brand)"></i>certified judge</span><span><i style="border:2px solid var(--brand)"></i>candidate</span>
  ${dots.some(d => d.mine) ? '<span><i style="border:3px solid var(--accent)"></i>you</span>' : ''}
  <span><i style="background:var(--accent);border-radius:2px"></i>range and middle score</span>${benchmark != null ? '<span><i style="background:var(--good);transform:rotate(45deg);border-radius:1px"></i>benchmark</span>' : ''}</div>`;
}
const ytLink = (c) => `https://www.youtube.com/watch?v=${c.video_id}&t=${c.start_s}s`;

// ---------------- results ----------------
async function viewResults(setId) {
  const d = await api('GET', `/api/sets/${setId}/results`);
  if (d.manager) return renderLeaderResults(d, setId);
  const bmTxt = (b) => b.benchmark != null ? ` · benchmark ${b.benchmark}` : b.benchmark_count ? ` · benchmark needs ${d.settings.benchmark_min_scores} certified scores (${b.benchmark_count} so far)` : '';
  // Panel sets: one spread per category, the judge's own category first.
  const blocks = (c) => {
    const mine = d.your_category || 'Other';
    const order = c.by_category.slice().sort((a, b) => (b.category === mine) - (a.category === mine));
    return order.map(b => `<h3 style="margin-top:12px">${esc(b.category)}${b.category === mine ? ' <span class="badge">your category</span>' : ''}</h3>
      <div class="meta">${b.count} scores${b.count ? ` · middle ${b.median}` : ''}${bmTxt(b)}</div>
      ${spreadSvg(c.dots.filter(x => x.category === b.category), b)}`).join('');
  };
  app().innerHTML = `
  <div class="card"><h1>${esc(d.set.name)} — results</h1><p class="meta">${esc(catLabel(d.set))} · closed. Other judges are anonymous. The benchmark leaves your own score out${d.set.panel ? ' and only compares you with your own category' : ''}.</p></div>
  ${measuresCard(d.measures)}
  ${d.clips.map(c => `
  <div class="card">
    <h3>${c.position}. ${esc(c.title)}</h3>
    <div class="meta">Clip ${fmtTime(c.start_s)}–${fmtTime(c.start_s + c.len_s)} · <a href="${ytLink(c)}" target="_blank" rel="noopener">watch on YouTube</a> · ${c.count} scores${bmTxt(c)}</div>
    ${c.by_category ? blocks(c) : spreadSvg(c.dots, c)}
    ${c.mine ? (c.mine.skipped ? '<p class="meta">You skipped this clip.</p>' : `<p><b>Your score: ${c.mine.score}</b>${c.benchmark != null ? ` (${c.mine.score - c.benchmark > 0 ? '+' : ''}${Math.round((c.mine.score - c.benchmark) * 10) / 10} from benchmark)` : ''}</p>
      <p class="meta"><b>Did well:</b> ${esc(c.mine.did_well)}<br><b>Work on:</b> ${esc(c.mine.work_on)}</p>`) : '<p class="meta">You didn’t score this clip.</p>'}
  </div>`).join('')}`;
}

function renderLeaderResults(d, setId) {
  const leanTxt = (v) => v == null ? '–' : (v > 0 ? '+' : '') + v;
  app().innerHTML = `
  <div class="card">
    <h1>${esc(d.set.name)} — results</h1>
    <p class="meta">${esc(catLabel(d.set))} · closed · names and comments are visible to category leaders only.</p>
    <div class="actions">
      <a class="btn primary" href="#/present/${setId}">Presenter view</a>
      <a class="btn secondary" href="/api/sets/${setId}/csv">Download CSV</a>
      <a class="btn secondary" href="#/set/${setId}">Set details</a>
    </div>
  </div>
  <div class="card"><h2>Judges</h2><div class="tablewrap"><table>
    <tr><th>Judge</th>${d.set.panel ? '<th>Category</th>' : ''}<th>Lean in this set</th><th>Long-term gap</th><th>Long-term lean</th></tr>
    ${d.judges.slice().sort((a, b) => a.category.localeCompare(b.category)).map(j => `<tr><td>${esc(j.name)} ${j.certified ? '<span class="badge cert">certified</span>' : '<span class="badge">candidate</span>'} ${j.leader ? '<span class="badge">leader</span>' : ''}</td>${d.set.panel ? `<td>${esc(j.category)}</td>` : ''}
      <td>${j.set_benchmarked ? leanTxt(j.set_lean) + ` <span class="meta">(${j.set_benchmarked} clips)</span>` : '<span class="meta">no benchmarks yet</span>'}</td>
      <td>${j.long_term.ready ? j.long_term.averageGap : `<span class="meta">${j.long_term.benchmarkedClips}/${j.long_term.needed} clips</span>`}</td>
      <td>${j.long_term.ready ? leanTxt(j.long_term.lean) : '–'}</td></tr>`).join('')}
  </table></div><p class="meta">Lean = average of (judge's score − benchmark). Positive means they score higher than the certified median${d.set.panel ? ' of their own category' : ''}.</p></div>
  ${d.clips.map(c => `
  <div class="card">
    <h3>${c.position}. ${esc(c.title)}</h3>
    <div class="meta">Clip ${fmtTime(c.start_s)}–${fmtTime(c.start_s + c.len_s)} · <a href="${ytLink(c)}" target="_blank" rel="noopener">watch on YouTube</a>${c.note ? ' · ' + esc(c.note) : ''}
      · ${c.count} scores · range ${c.min ?? '–'}–${c.max ?? '–'} · middle ${c.median ?? '–'}${c.benchmark != null ? ` · benchmark ${c.benchmark}` : ''}</div>
    ${c.by_category ? c.by_category.map(b => `<h3 style="margin-top:12px">${esc(b.category)}</h3>
      <div class="meta">${b.count} scores · range ${b.min ?? '–'}–${b.max ?? '–'} · middle ${b.median ?? '–'}${b.benchmark != null ? ` · benchmark ${b.benchmark}` : ''}</div>
      ${spreadSvg(c.scores.filter(s => !s.skipped && s.category === b.category).map(s => ({ score: s.score, certified: s.certified })), b)}`).join('')
      : spreadSvg(c.scores.filter(s => !s.skipped).map(s => ({ score: s.score, certified: s.certified })), c)}
    <div class="tablewrap"><table><tr><th>Judge</th>${d.set.panel ? '<th>Category</th>' : ''}<th>Score</th><th>Did well</th><th>Work on</th></tr>
      ${c.scores.sort((a, b) => (d.set.panel ? a.category.localeCompare(b.category) : 0) || (b.score ?? -1) - (a.score ?? -1)).map(s => `<tr><td>${esc(s.name)}${s.certified ? ' <span class="badge cert">C</span>' : ''}</td>${d.set.panel ? `<td>${esc(s.category)}</td>` : ''}
        <td><b>${s.skipped ? 'skipped' : s.score}</b></td><td>${esc(s.skipped ? s.skip_reason : s.did_well)}</td><td>${esc(s.work_on)}</td></tr>`).join('')}
    </table></div>
  </div>`).join('')}
  ${feedbackCard(setId)}`;
  wireFeedback(setId);
}

function feedbackCard(setId) {
  const q = (id, text, opts) => `<label>${text}</label>${opts ? `<select id="${id}"><option value="">–</option>${opts.map(o => `<option>${o}</option>`).join('')}</select>` : `<textarea id="${id}"></textarea>`}`;
  return `<div class="card"><h2>Pilot feedback</h2><p class="meta">Two minutes, please — it shapes the next version.</p>
    <form id="fb">
      ${q('fb1', 'How easy was it to set up this set and invite judges? (1 = hard, 5 = easy)', ['1', '2', '3', '4', '5'])}
      ${q('fb2', 'Were 20-second clips long enough to judge your category fairly?', ['Yes', 'Mostly', 'No — too short', 'Too long'])}
      ${q('fb3', 'Did the spread chart give you something useful to discuss?', ['Yes', 'Somewhat', 'No'])}
      ${q('fb4', 'How do you run discussion sessions?', ['Zoom', 'Teams', 'In person', 'A mix'])}
      ${q('fb5', 'What’s the one thing you’d change?')}
      <div class="actions"><button class="primary">Send feedback</button></div><p id="fbmsg" class="msg"></p>
    </form></div>`;
}
function wireFeedback(setId) {
  const f = $('#fb'); if (!f) return;
  f.onsubmit = async (e) => {
    e.preventDefault();
    const answers = { setup_ease: $('#fb1').value, clip_length: $('#fb2').value, spread_useful: $('#fb3').value, sessions: $('#fb4').value, change: $('#fb5').value };
    try { await api('POST', '/api/feedback', { set_id: setId, answers }); f.innerHTML = '<p class="msg ok">Thank you — feedback sent.</p>'; }
    catch (err) { showMsg($('#fbmsg'), err.message); }
  };
}

// ---------------- presenter view ----------------
async function viewPresent(setId) {
  const d = await api('GET', `/api/sets/${setId}/results`);
  if (!d.manager) throw new Error('The presenter view is for category leaders.');
  document.body.classList.add('present');
  let i = 0, showComments = false, player = null, poll = null;
  cleanup = () => { document.removeEventListener('keydown', onKey); if (poll) clearInterval(poll); try { player && player.destroy(); } catch {} };
  const draw = () => {
    const c = d.clips[i];
    const sc = c.scores.filter(s => !s.skipped);
    app().innerHTML = `
    <div class="actions" style="justify-content:space-between;margin:0 0 14px">
      <a class="btn secondary" href="#/results/${setId}" style="color:#eef1f6">Exit</a>
      <span class="meta">${esc(d.set.name)} · clip ${i + 1} of ${d.clips.length} · use ← → keys</span>
      <span><button class="secondary" id="prev" style="color:#eef1f6">←</button> <button class="secondary" id="nextb" style="color:#eef1f6">→</button></span>
    </div>
    <div class="card">
      <h1>${esc(c.title)}</h1>
      <div class="meta">Clip ${fmtTime(c.start_s)}–${fmtTime(c.start_s + c.len_s)} · ${sc.length} scores</div>
      ${c.by_category ? `
      <div class="tablewrap" style="margin-top:14px"><table>
        <tr><th>Category</th><th>Scores</th><th>Lowest</th><th>Middle</th><th>Highest</th><th>Benchmark</th></tr>
        ${c.by_category.map(b => `<tr><td><b>${esc(b.category)}</b></td><td>${b.count}</td><td>${b.min ?? '–'}</td><td><b>${b.median ?? '–'}</b></td><td>${b.max ?? '–'}</td><td>${b.benchmark ?? '–'}</td></tr>`).join('')}
      </table></div>
      ${c.by_category.map(b => `<h3 style="margin-top:16px">${esc(b.category)}</h3>${spreadSvg(sc.filter(s => s.category === b.category).map(s => ({ score: s.score, certified: s.certified })), b)}`).join('')}` : `
      <div class="row" style="margin-top:14px">
        <div class="stat"><span>lowest</span><div class="bignum">${c.min ?? '–'}</div></div>
        <div class="stat"><span>middle</span><div class="bignum">${c.median ?? '–'}</div></div>
        <div class="stat"><span>highest</span><div class="bignum">${c.max ?? '–'}</div></div>
        <div class="stat"><span>benchmark</span><div class="bignum">${c.benchmark ?? '–'}</div></div>
      </div>
      <div style="margin-top:18px">${spreadSvg(sc.map(s => ({ score: s.score, certified: s.certified })), { ...c, big: true })}</div>`}
      <div class="actions"><button class="primary" id="replay">Play the clip</button><button class="secondary" id="tc" style="color:#eef1f6">${showComments ? 'Hide' : 'Show'} comments</button></div>
      <div class="stage hidden" id="pstage" style="margin-top:14px;max-width:640px"><div class="yt" id="pyt"></div></div>
    </div>
    ${showComments ? `<div class="card"><h2>Did well</h2><div class="comments">${sc.map(s => `<div>${esc(s.did_well)} <span class="meta">(${d.set.panel ? esc(s.category) + ' · ' : ''}${s.score})</span></div>`).join('')}</div>
      <h2 style="margin-top:18px">Work on</h2><div class="comments">${sc.map(s => `<div>${esc(s.work_on)} <span class="meta">(${d.set.panel ? esc(s.category) + ' · ' : ''}${s.score})</span></div>`).join('')}</div></div>` : ''}`;
    $('#prev').onclick = () => go(-1); $('#nextb').onclick = () => go(1);
    $('#tc').onclick = () => { showComments = !showComments; draw(); };
    $('#replay').onclick = async () => {
      $('#pstage').classList.remove('hidden');
      if (poll) clearInterval(poll);
      try { player && player.destroy(); } catch {}
      player = await makePlayer('pyt', {});
      player.loadVideoById({ videoId: c.video_id, startSeconds: c.start_s, endSeconds: c.start_s + c.len_s });
    };
  };
  const go = (step) => { i = Math.max(0, Math.min(d.clips.length - 1, i + step)); try { player && player.destroy(); } catch {} player = null; draw(); };
  const onKey = (e) => { if (e.key === 'ArrowRight') go(1); if (e.key === 'ArrowLeft') go(-1); };
  document.addEventListener('keydown', onKey);
  if (!d.clips.length) { app().innerHTML = '<div class="card">No clips in this set.</div>'; return; }
  draw();
}

// ---------------- leader: manage a set ----------------
async function viewSet(setId) {
  const d = await api('GET', `/api/sets/${setId}`);
  const s = d.set, draft = s.status === 'draft', open = s.status === 'open', closed = s.status === 'closed';
  // A panel set can invite anyone with a category, so leaders need the full people list for it.
  const [peopleRes, list] = await Promise.all([api('GET', s.panel ? '/api/people?all=1' : '/api/people'), api('GET', '/api/sets')]);
  const invitedIds = new Set(d.invitations.map(i => i.person_id));
  const candidates = peopleRes.people.filter(p => p.active && !invitedIds.has(p.id) && (s.panel ? (p.category || p.role === 'admin') : (p.category === s.category || p.role === 'admin')))
    .sort((a, b) => (a.category || '').localeCompare(b.category || '') || (a.name || a.email).localeCompare(b.name || b.email));
  // Benchmarks are per category, so clips can be reused from any set you manage.
  const reusable = list.managed.filter(m => m.id !== s.id && m.clip_count > 0);

  app().innerHTML = `
  <div class="card">
    <h1>${esc(s.name)} <span class="badge ${s.status}">${s.status}</span></h1>
    <p class="meta">${esc(catLabel(s))} · due ${prettyDate(s.due_date)} · ${d.clips.length} clips · ${d.invitations.length} judges</p>
    ${s.panel ? '<p class="meta">Panel set: judges from every category hear the same clips and score through their own category. Results and benchmarks are shown per category.</p>' : ''}
    ${!closed ? `<details><summary class="meta">Edit name or due date</summary>
      <div class="row"><div><label>Name</label><input id="e-name" type="text" value="${esc(s.name)}"></div>
      <div><label>Due date</label><input id="e-due" type="date" value="${s.due_date}"></div></div>
      <div class="actions"><button class="secondary" id="e-save">Save</button></div></details>` : ''}
    <div class="actions">
      ${draft ? '<button class="primary" id="publish">Publish and email judges</button><button class="danger" id="del">Delete draft</button>' : ''}
      ${open ? '<button class="secondary" id="nudge">Send a reminder now</button><button class="danger" id="close">Close now</button>' : ''}
      ${open && d.youAreInvited ? `<a class="btn primary" href="#/judge/${s.id}">Judge this set yourself</a>` : ''}
      ${closed ? `<a class="btn primary" href="#/results/${s.id}">Results</a><a class="btn secondary" href="#/present/${s.id}">Presenter view</a><a class="btn secondary" href="/api/sets/${s.id}/csv">Download CSV</a>` : ''}
    </div>
    <p id="smsg" class="msg"></p>
    ${draft ? '<p class="meta">Publishing emails every invited judge. Each clip’s random ${state.settings.clip_seconds} seconds is chosen when the video is added, and stays hidden from you too until the set closes.</p>' : ''}
  </div>

  <div class="card">
    <h2>Videos</h2>
    <div class="list">${d.clips.length ? d.clips.map(c => `
      <div class="item"><div class="grow"><b>${c.position}. ${esc(c.title)}</b> ${c.available ? '' : '<span class="badge warn">unavailable</span>'}
        <div class="meta">${c.note ? esc(c.note) + ' · ' : ''}<a href="https://www.youtube.com/watch?v=${c.video_id}" target="_blank" rel="noopener">YouTube</a>${closed ? ` · clip ${fmtTime(c.start_s)}–${fmtTime(c.start_s + c.len_s)}` : ''}</div></div>
        ${draft ? `<button class="danger small" data-rmclip="${c.set_clip_id}">Remove</button>` : ''}</div>`).join('') : '<p class="meta">No videos yet.</p>'}</div>
    ${!closed ? `
    <label for="vids">Add YouTube links, one per line <span class="hint">— optional private note after a |, e.g. <code>https://youtu.be/abc123xyz00 | 2025 BHA Quartet Final</code></span></label>
    <textarea id="vids" class="code"></textarea>
    <div class="actions"><button class="primary" id="addvids">Check and add videos</button></div>
    <p class="meta">Your browser plays each video silently for a moment to measure its length. Keep this page open until it finishes.</p>
    <div id="vmsg" class="msg"></div>` : ''}
    ${draft && reusable.length ? `<details style="margin-top:12px"><summary class="meta">Reuse the clips from an earlier set (same moments of each song, so benchmarks build up — kept separate per category)</summary>
      <div class="row"><select id="reuse">${reusable.map(r => `<option value="${r.id}">${esc(r.name)} — ${esc(catLabel(r))} (${r.clip_count} clips)</option>`).join('')}</select>
      <button class="secondary" id="reusebtn" style="flex:0 0 auto">Copy clips</button></div></details>` : ''}
  </div>

  <div class="card">
    <h2>Judges</h2>
    <div class="list">${d.invitations.length ? d.invitations.map(i => `
      <div class="item"><div class="grow"><b>${esc(i.name || i.email)}</b> ${i.certified ? '<span class="badge cert">certified</span>' : '<span class="badge">candidate</span>'}
        <div class="meta">${esc(i.email)}${s.panel ? ' · ' + esc(i.category || i.role) : ''} · ${i.done_count}/${d.clips.length} done${i.finished_at ? ' · finished' : ''}${!draft && !i.emailed_at ? ' · not emailed yet' : ''}</div></div>
        ${!closed && !i.done_count ? `<button class="danger small" data-uninv="${i.person_id}">Remove</button>` : ''}</div>`).join('') : '<p class="meta">No judges invited yet.</p>'}</div>
    ${!closed ? `
    ${candidates.length ? `<label>Invite people already in ${s.panel ? 'the app' : esc(s.category)}</label>
      <div>${candidates.map(p => `<label class="check"><input type="checkbox" data-cand="${esc(p.email)}"> ${esc(p.name || p.email)} <span class="meta">${s.panel && p.category ? esc(p.category) + ' · ' : ''}${p.role === 'judge' ? (p.certified ? 'certified' : 'candidate') : p.role}${p.id === state.person.id ? ' (you)' : ''}</span></label>`).join('')}</div>` : ''}
    <label for="newjudges">Invite new judges, one per line <span class="hint">— email, name, and “certified” if they are${s.panel ? ', plus their category' : ''}, e.g. <code>jo@example.com, Jo Smith, certified${s.panel ? ', Music' : ''}</code></span></label>
    <textarea id="newjudges" class="code"></textarea>
    <div class="actions"><button class="primary" id="invite">Invite</button></div>
    <p class="meta">${open ? 'New judges are emailed straight away.' : 'Judges are emailed when you publish.'}</p>
    <div id="imsg" class="msg"></div>` : ''}
  </div>`;

  const reload = () => viewSet(setId);
  const act = (sel, fn) => { const el = $(sel); if (el) el.onclick = async () => { try { busy(el, true); await fn(); } catch (err) { showMsg($('#smsg'), err.message); busy(el, false); } }; };
  act('#e-save', async () => { await api('POST', `/api/sets/${setId}`, { name: $('#e-name').value, due_date: $('#e-due').value }); reload(); });
  act('#publish', async () => { await api('POST', `/api/sets/${setId}/publish`); reload(); });
  act('#del', async () => { await api('DELETE', `/api/sets/${setId}`); location.hash = '#/'; });
  act('#nudge', async () => { const r = await api('POST', `/api/sets/${setId}/nudge`); showMsg($('#smsg'), `Reminder sent to ${r.sent} judge${r.sent === 1 ? '' : 's'}.`, true); busy($('#nudge'), false); });
  const closeBtn = $('#close');
  if (closeBtn) closeBtn.onclick = async () => {
    if (!closeBtn.dataset.armed) { closeBtn.dataset.armed = 1; closeBtn.textContent = 'Click again to close the set'; return; }
    try { await api('POST', `/api/sets/${setId}/close`); reload(); } catch (err) { showMsg($('#smsg'), err.message); }
  };
  $$('[data-rmclip]').forEach(b => b.onclick = async () => { await api('DELETE', `/api/sets/${setId}/clips/${b.dataset.rmclip}`); reload(); });
  $$('[data-uninv]').forEach(b => b.onclick = async () => { try { await api('DELETE', `/api/sets/${setId}/invite/${b.dataset.uninv}`); reload(); } catch (err) { showMsg($('#imsg'), err.message); } });
  act('#reusebtn', async () => { await api('POST', `/api/sets/${setId}/reuse`, { from_set_id: +$('#reuse').value }); reload(); });

  const addBtn = $('#addvids');
  if (addBtn) addBtn.onclick = async () => {
    const lines = $('#vids').value.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const vids = [], bad = [];
    for (const l of lines) { const [link, ...rest] = l.split('|'); const id = extractId(link); if (id) vids.push({ id, note: rest.join('|').trim() }); else bad.push(l); }
    if (!vids.length) return showMsg($('#vmsg'), bad.length ? 'Those don’t look like YouTube links.' : 'Paste at least one YouTube link.');
    busy(addBtn, true, 'Checking…');
    const ready = [], problems = bad.map(l => `${l}: not a YouTube link`);
    for (let k = 0; k < vids.length; k++) {
      $('#vmsg').className = 'msg'; $('#vmsg').textContent = `Measuring video ${k + 1} of ${vids.length}…`;
      const r = await probeVideo(vids[k].id);
      if (r.error) problems.push(`${vids[k].id}: ${r.error}`); else ready.push({ ...vids[k], duration: r.duration });
    }
    try {
      if (ready.length) {
        $('#vmsg').textContent = 'Saving…';
        const res = await api('POST', `/api/sets/${setId}/clips`, { videos: ready });
        res.problems.forEach(p => problems.push(`${p.id}: ${p.reason}`));
      }
      if (problems.length) { await reload(); showMsg($('#vmsg'), 'Not added — ' + problems.join(' · ')); }
      else reload();
    } catch (err) { showMsg($('#vmsg'), err.message); busy(addBtn, false); }
  };

  const invBtn = $('#invite');
  if (invBtn) invBtn.onclick = async () => {
    const people = $$('[data-cand]').filter(c => c.checked).map(c => ({ email: c.dataset.cand }));
    for (const line of $('#newjudges').value.split(/\r?\n/).map(l => l.trim()).filter(Boolean)) {
      const parts = line.split(/[,\t;]/).map(x => x.trim());
      const isCat = (x) => state.categories.some(c => c.toLowerCase() === x.toLowerCase());
      const category = state.categories.find(c => parts.slice(1).some(x => x.toLowerCase() === c.toLowerCase()));
      const name = (parts[1] && !isCat(parts[1]) && !/^(certified|yes|y)$/i.test(parts[1])) ? parts[1] : '';
      people.push({ email: parts[0], name, certified: parts.slice(1).some(x => /^(certified|yes|y)$/i.test(x)), category });
    }
    if (!people.length) return showMsg($('#imsg'), 'Tick someone or add an email address.');
    busy(invBtn, true, 'Inviting…');
    try {
      const r = await api('POST', `/api/sets/${setId}/invite`, { people });
      if (r.problems.length) { await reload(); showMsg($('#imsg'), 'Not invited — ' + r.problems.map(p => `${p.email}: ${p.reason}`).join(' · ')); }
      else reload();
    } catch (err) { showMsg($('#imsg'), err.message); busy(invBtn, false); }
  };
}

// ---------------- leader: my category ----------------
async function viewCategory() {
  const p = state.person;
  if (p.role === 'judge') throw new Error('This page is for category leaders.');
  const [{ prompts }, { people }] = await Promise.all([api('GET', '/api/prompts'), api('GET', '/api/people')]);
  const cats = p.role === 'admin' ? state.categories : [p.category];
  app().innerHTML = `
  ${cats.map(cat => { const pr = prompts.find(x => x.category === cat); return `
  <div class="card"><h2>${esc(cat)}: comment wording</h2>
    <p class="meta">Judges in this category see these prompts above the two comment boxes.</p>
    <label>“Did well” prompt</label><input type="text" id="dw-${cat}" value="${esc(pr.did_well_prompt)}">
    <label>“Work on” prompt</label><input type="text" id="wo-${cat}" value="${esc(pr.work_on_prompt)}">
    <div class="actions"><button class="secondary" data-savep="${cat}">Save wording</button></div><p class="msg" id="pm-${cat}"></p></div>`; }).join('')}
  <div class="card"><h2>${p.role === 'admin' ? 'All judges' : esc(p.category) + ' judges'}</h2>
    <p class="meta">Only certified judges' scores set the benchmark. Tick to mark someone as certified.</p>
    <div class="list">${people.filter(x => x.role === 'judge').map(x => `
      <div class="item"><div class="grow"><b>${esc(x.name || x.email)}</b> <span class="meta">${esc(x.email)} · ${esc(x.category)}${x.active ? '' : ' · removed'}</span></div>
        <label class="check" style="margin:0"><input type="checkbox" data-cert="${x.id}" ${x.certified ? 'checked' : ''}> certified</label></div>`).join('') || '<p class="meta">No judges yet. Invite them from a set.</p>'}</div>
    <p id="cmsg" class="msg"></p></div>`;
  $$('[data-savep]').forEach(b => b.onclick = async () => {
    const cat = b.dataset.savep;
    try { await api('POST', `/api/prompts/${cat}`, { did_well_prompt: $(`#dw-${cat}`).value, work_on_prompt: $(`#wo-${cat}`).value }); showMsg($(`#pm-${cat}`), 'Saved.', true); }
    catch (err) { showMsg($(`#pm-${cat}`), err.message); }
  });
  $$('[data-cert]').forEach(c => c.onchange = async () => {
    try { await api('POST', `/api/people/${c.dataset.cert}`, { certified: c.checked }); showMsg($('#cmsg'), 'Saved.', true); }
    catch (err) { showMsg($('#cmsg'), err.message); c.checked = !c.checked; }
  });
}

// ---------------- admin ----------------
async function viewAdmin() {
  if (state.person.role !== 'admin') throw new Error('Admins only.');
  const [{ people }, settings, { feedback }] = await Promise.all([api('GET', '/api/people'), api('GET', '/api/settings'), api('GET', '/api/feedback')]);
  const catOpts = (sel) => `<option value="">–</option>` + state.categories.map(c => `<option ${c === sel ? 'selected' : ''}>${c}</option>`).join('');
  const roleOpts = (sel) => ['judge', 'leader', 'admin'].map(r => `<option ${r === sel ? 'selected' : ''}>${r}</option>`).join('');
  app().innerHTML = `
  <div class="card"><h2>People</h2>
    <div class="tablewrap"><table><tr><th>Name / email</th><th>Role</th><th>Category</th><th>Certified</th><th>Active</th><th></th></tr>
    ${people.map(x => `<tr data-pid="${x.id}"><td><b>${esc(x.name || '–')}</b><br><span class="meta">${esc(x.email)}</span></td>
      <td><select data-f="role">${roleOpts(x.role)}</select></td><td><select data-f="category">${catOpts(x.category)}</select></td>
      <td><input type="checkbox" data-f="certified" ${x.certified ? 'checked' : ''}></td><td><input type="checkbox" data-f="active" ${x.active ? 'checked' : ''}></td>
      <td><button class="secondary small" data-saveperson>Save</button></td></tr>`).join('')}
    </table></div><p id="pmsg" class="msg"></p>
    <h3 style="margin-top:16px">Add a person</h3>
    <div class="row"><div><label>Email</label><input id="np-email" type="email"></div><div><label>Name</label><input id="np-name" type="text"></div></div>
    <div class="row"><div><label>Role</label><select id="np-role">${roleOpts('leader')}</select></div><div><label>Category</label><select id="np-cat">${catOpts('')}</select></div>
      <div><label class="check" style="margin-top:34px"><input type="checkbox" id="np-cert"> certified judge</label></div></div>
    <div class="actions"><button class="primary" id="np-add">Add</button></div><p id="npmsg" class="msg"></p>
    <p class="meta">Category leaders: add them here with the role “leader”. They then sign in with their email and can build sets for their category.</p>
  </div>
  <div class="card"><h2>Settings</h2>
    <div class="row">
      <div><label>Certified scores needed for a benchmark</label><input type="number" id="s1" value="${settings.benchmark_min_scores}"></div>
      <div><label>Benchmarked clips before judge figures show</label><input type="number" id="s2" value="${settings.judge_min_clips}"></div>
      <div><label>Clip length (seconds)</label><input type="number" id="s3" value="${settings.clip_seconds}"></div>
      <div><label>Comment word limit</label><input type="number" id="s4" value="${settings.comment_max_words}"></div>
    </div>
    <div class="actions"><button class="secondary" id="ssave">Save settings</button></div><p id="smsg" class="msg"></p>
    <p class="meta">Clip length only affects videos added from now on.</p>
  </div>
  <div class="card"><h2>Pilot feedback (${feedback.length})</h2>
    ${feedback.map(f => `<div class="item" style="border-top:1px solid var(--line);padding:10px 0"><b>${esc(f.name || f.email)}</b> <span class="meta">${esc(f.category || '')} · ${esc(f.set_name || '')} · ${esc(f.created_at.slice(0, 10))}</span>
      <div class="meta">${Object.entries(f.answers).map(([k, v]) => `<b>${esc(k.replace(/_/g, ' '))}:</b> ${esc(v)}`).join(' · ')}</div></div>`).join('') || '<p class="meta">None yet.</p>'}
  </div>`;
  $$('[data-saveperson]').forEach(b => b.onclick = async () => {
    const tr = b.closest('tr'); const f = (n) => tr.querySelector(`[data-f="${n}"]`);
    try {
      await api('POST', `/api/people/${tr.dataset.pid}`, { role: f('role').value, category: f('category').value || null, certified: f('certified').checked, active: f('active').checked });
      showMsg($('#pmsg'), 'Saved.', true);
    } catch (err) { showMsg($('#pmsg'), err.message); }
  });
  $('#np-add').onclick = async () => {
    try {
      await api('POST', '/api/people', { email: $('#np-email').value, name: $('#np-name').value, role: $('#np-role').value, category: $('#np-cat').value, certified: $('#np-cert').checked });
      viewAdmin();
    } catch (err) { showMsg($('#npmsg'), err.message); }
  };
  $('#ssave').onclick = async () => {
    try {
      const s = await api('POST', '/api/settings', { benchmark_min_scores: +$('#s1').value, judge_min_clips: +$('#s2').value, clip_seconds: +$('#s3').value, comment_max_words: +$('#s4').value });
      state.settings = s; showMsg($('#smsg'), 'Saved.', true);
    } catch (err) { showMsg($('#smsg'), err.message); }
  };
}

// ---------------- installable app ----------------
// Registering the service worker lets phones and computers install the app to the home screen.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

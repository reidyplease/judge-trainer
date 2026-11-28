// Cantavoci Judge Training — Cloudflare Worker entry point.
// Static screens are served from /public; this file handles /api/* and /auth/* and the hourly job.
import { json, HttpError } from './lib.js';
import * as auth from './auth.js';
import * as sets from './sets.js';
import * as judge from './judge.js';
import * as admin from './admin.js';
import { hourly } from './cron.js';

// [method, pattern, handler(params, request, person, env)]
const routes = [
  ['POST', '/api/auth/request', (p, r, me, env) => auth.requestLink(r, env)],
  ['POST', '/api/auth/verify', (p, r, me, env) => auth.verify(r, env)],
  ['POST', '/api/auth/verify-code', (p, r, me, env) => auth.verifyCode(r, env)],
  ['POST', '/api/auth/logout', (p, r, me, env) => auth.logout(r, env)],

  ['GET', '/api/me', (p, r, me, env) => admin.me(me, env)],
  ['POST', '/api/me', (p, r, me, env) => admin.updateMe(r, me, env)],
  ['GET', '/api/me/measures', (p, r, me, env) => judge.myMeasures(me, env)],

  ['GET', '/api/people', (p, r, me, env) => admin.listPeople(me, env, new URL(r.url).searchParams.get('all') === '1')],
  ['POST', '/api/people', (p, r, me, env) => admin.addPerson(r, me, env)],
  ['POST', '/api/people/:id', (p, r, me, env) => admin.updatePerson(+p.id, r, me, env)],
  ['GET', '/api/settings', (p, r, me, env) => admin.getSettingsRoute(me, env)],
  ['POST', '/api/settings', (p, r, me, env) => admin.saveSettings(r, me, env)],
  ['GET', '/api/prompts', (p, r, me, env) => admin.listPrompts(me, env)],
  ['POST', '/api/prompts/:category', (p, r, me, env) => admin.savePrompts(p.category, r, me, env)],
  ['POST', '/api/feedback', (p, r, me, env) => admin.saveFeedback(r, me, env)],
  ['GET', '/api/feedback', (p, r, me, env) => admin.listFeedback(me, env)],

  ['GET', '/api/sets', (p, r, me, env) => sets.listSets(me, env)],
  ['POST', '/api/sets', (p, r, me, env) => sets.createSet(r, me, env)],
  ['GET', '/api/sets/:id', (p, r, me, env) => sets.getSet(+p.id, me, env)],
  ['POST', '/api/sets/:id', (p, r, me, env) => sets.updateSet(+p.id, r, me, env)],
  ['DELETE', '/api/sets/:id', (p, r, me, env) => sets.deleteSet(+p.id, me, env)],
  ['POST', '/api/sets/:id/clips', (p, r, me, env) => sets.addClips(+p.id, r, me, env)],
  ['POST', '/api/sets/:id/reuse', (p, r, me, env) => sets.reuseClips(+p.id, r, me, env)],
  ['DELETE', '/api/sets/:id/clips/:sc', (p, r, me, env) => sets.removeClip(+p.id, +p.sc, me, env)],
  ['POST', '/api/sets/:id/invite', (p, r, me, env) => sets.invite(+p.id, r, me, env)],
  ['DELETE', '/api/sets/:id/invite/:pid', (p, r, me, env) => sets.uninvite(+p.id, +p.pid, me, env)],
  ['POST', '/api/sets/:id/publish', (p, r, me, env) => sets.publish(+p.id, r, me, env)],
  ['POST', '/api/sets/:id/nudge', (p, r, me, env) => sets.nudge(+p.id, r, me, env)],
  ['POST', '/api/sets/:id/close', (p, r, me, env) => sets.closeNow(+p.id, r, me, env)],
  ['GET', '/api/sets/:id/results', (p, r, me, env) => sets.results(+p.id, me, env)],
  ['GET', '/api/sets/:id/csv', (p, r, me, env) => sets.csv(+p.id, me, env)],

  ['GET', '/api/judge/:id', (p, r, me, env) => judge.judgeView(+p.id, me, env)],
  ['POST', '/api/judge/:id/play', (p, r, me, env) => judge.recordPlay(+p.id, r, me, env)],
  ['POST', '/api/judge/:id/score', (p, r, me, env) => judge.saveScore(+p.id, r, me, env)],
  ['POST', '/api/judge/:id/reminders', (p, r, me, env) => judge.setReminders(+p.id, r, me, env)],
].map(([method, pattern, handler]) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  return { method, re, keys, handler };
});

async function handleApi(request, env) {
  const url = new URL(request.url);
  // Block cross-site form posts: a changing request must come from this site.
  if (request.method !== 'GET') {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return json({ error: 'Cross-site request blocked.' }, 403);
  }
  for (const r of routes) {
    if (r.method !== request.method) continue;
    const m = url.pathname.match(r.re);
    if (!m) continue;
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const person = await auth.currentPerson(request, env);
    return r.handler(params, request, person, env);
  }
  return json({ error: 'Not found.' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/auth/verify') return auth.verifyPage(request, env);
      if (url.pathname.startsWith('/api/')) return await handleApi(request, env);
      return env.ASSETS.fetch(request);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      console.error(err);
      return json({ error: 'Something went wrong. Please try again.' }, 500);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(hourly(env));
  },
};

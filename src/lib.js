// Shared helpers: responses, errors, time zones, hashing, email, settings.

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const fail = (status, message) => { throw new HttpError(status, message); };

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

export const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
export const addMinutes = (min) => new Date(Date.now() + min * 60000).toISOString();

export async function readJson(request) {
  try { return await request.json(); } catch { fail(400, 'Expected a JSON body.'); }
}

// ---------- hashing / tokens ----------
export function randomToken(bytes = 32) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
// A 6-digit sign-in code, e.g. "042917".
export function randomCode() {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1000000;
  return String(n).padStart(6, '0');
}
export async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(x => x.toString(16).padStart(2, '0')).join('');
}

// ---------- validation ----------
export const CATEGORIES = ['Singing', 'Music', 'Performance'];
export const TIMEZONES = {
  'Australia/Brisbane': 'Brisbane (QLD)',
  'Australia/Sydney': 'Sydney, Melbourne, Canberra',
  'Australia/Hobart': 'Hobart (TAS)',
  'Australia/Adelaide': 'Adelaide (SA)',
  'Australia/Darwin': 'Darwin (NT)',
  'Australia/Perth': 'Perth (WA)',
  'Pacific/Auckland': 'New Zealand',
};
export const isEmail = (s) => typeof s === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim()) && s.length <= 200;
export const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z'));
export const wordCount = (s) => (String(s || '').trim().match(/\S+/g) || []).length;
export const clean = (s, max = 500) => String(s ?? '').trim().slice(0, max);

// ---------- time zones ----------
// Offset (ms) of a time zone from UTC at a given instant.
function tzOffsetMs(date, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(date).map(p => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}
// The UTC instant of 11:59:59 pm on `dateStr` in time zone `tz`.
export function endOfDayUtc(dateStr, tz) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d, 23, 59, 59);
  let t = guess - tzOffsetMs(new Date(guess), tz);
  t = guess - tzOffsetMs(new Date(t), tz); // second pass handles daylight-saving edges
  return new Date(t);
}
// Local calendar date (YYYY-MM-DD) and hour in a time zone.
export function localNow(tz, at = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
  }).formatToParts(at).map(p => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: +parts.hour };
}
export function daysBetween(fromDate, toDate) {
  return Math.round((Date.parse(toDate + 'T00:00:00Z') - Date.parse(fromDate + 'T00:00:00Z')) / 86400000);
}
// A set is past its due date for a judge once 11:59 pm local time has passed.
export const pastDueFor = (dueDate, tz) => Date.now() > endOfDayUtc(dueDate, tz).getTime();
// Sets close once the due date has ended everywhere (Perth is the last zone).
export const pastDueEverywhere = (dueDate) => pastDueFor(dueDate, 'Australia/Perth');

export function prettyDate(dateStr) {
  const d = new Date(dateStr + 'T12:00:00Z');
  return d.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

// ---------- settings ----------
export async function getSettings(env) {
  const { results } = await env.DB.prepare('SELECT key, value FROM settings').all();
  const s = Object.fromEntries(results.map(r => [r.key, Number(r.value)]));
  return {
    benchmark_min_scores: s.benchmark_min_scores || 3,
    judge_min_clips: s.judge_min_clips || 10,
    clip_seconds: s.clip_seconds || 20,
    comment_max_words: s.comment_max_words || 25,
  };
}

// ---------- email ----------
// Sends through Resend when RESEND_API_KEY is set; otherwise logs the email (for testing).
export async function sendEmail(env, { to, subject, text, html }) {
  if (!env.RESEND_API_KEY) {
    console.log(`[email not sent: no RESEND_API_KEY] To: ${to}\nSubject: ${subject}\n${text}`);
    return { ok: false, logged: true };
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: env.EMAIL_FROM, to: [to], subject, text, html: html || textToHtml(text) }),
  });
  if (!res.ok) console.log('Email failed', res.status, await res.text());
  return { ok: res.ok };
}
function textToHtml(text) {
  const esc = (s) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return `<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;font-size:15px;line-height:1.5;color:#1d2433">` +
    esc(text).split('\n\n').map(p => `<p>${p.replace(/\n/g, '<br>').replace(/(https:\/\/\S+)/g, '<a href="$1">$1</a>')}</p>`).join('') +
    `</div>`;
}
export const appName = (env) => env.APP_NAME || 'Cantavoci Judge Training';

// ---------- Cantavoci shared sign-in ----------
// This app's key in a person's `apps` list. Admins can use every app.
export const APP_KEY = 'judging';
export const appList = (p) => String(p?.apps || '').split(',').map(s => s.trim()).filter(Boolean);
export const hasAppAccess = (p) => p?.role === 'admin' || appList(p).includes(APP_KEY);

// True when the request came in on the shared Cantavoci domain (cantavoci.com or a subdomain).
// The sign-in cookie is then shared across all Cantavoci apps.
export function onSharedDomain(env, request) {
  const domain = String(env.COOKIE_DOMAIN || '').toLowerCase().replace(/^\./, '');
  if (!domain || !request) return false;
  const host = new URL(request.url).hostname.toLowerCase();
  return host === domain || host.endsWith('.' + domain);
}

// Test mode (sign-in links shown on screen) only ever works on your own computer.
// On any real address it is ignored, even if DEV_MODE is left as "true" by mistake,
// because it would let anyone sign in as anyone.
export function devModeOn(env, request) {
  if (env.DEV_MODE !== 'true' || !request) return false;
  const host = new URL(request.url).hostname;
  return host === 'localhost' || host === '127.0.0.1';
}
export const appUrl = (env, request) => (env.APP_URL || (request ? new URL(request.url).origin : '')).replace(/\/$/, '');

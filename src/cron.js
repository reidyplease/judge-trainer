// Runs every hour (Cloudflare Cron Trigger): close sets, send reminders, re-check videos.
import { localNow, daysBetween, pastDueEverywhere, nowIso, sendEmail, appUrl } from './lib.js';
import { closeSet, remindUnfinished, checkVideo } from './sets.js';

export async function hourly(env) {
  await closeDueSets(env);
  await sendReminders(env);
  if (new Date().getUTCHours() === 18) await recheckVideos(env); // about 4 am in Brisbane
}

async function closeDueSets(env) {
  const { results } = await env.DB.prepare(`SELECT * FROM sets WHERE status = 'open'`).all();
  for (const set of results) if (pastDueEverywhere(set.due_date)) await closeSet(env, set);
}

// Reminders 7 days and 2 days before, and on the morning of the due date, in each judge's own time zone.
async function sendReminders(env) {
  const { results: sets } = await env.DB.prepare(`SELECT * FROM sets WHERE status = 'open'`).all();
  for (const set of sets) {
    const { results: invs } = await env.DB.prepare(
      `SELECT i.id, i.person_id, i.reminders_sent, p.tz FROM invitations i JOIN people p ON p.id = i.person_id
       WHERE i.set_id = ? AND i.finished_at IS NULL AND i.reminders_off = 0 AND p.active = 1`
    ).bind(set.id).all();
    for (const inv of invs) {
      const { date, hour } = localNow(inv.tz);
      const days = daysBetween(date, set.due_date);
      const kind = days === 7 && hour >= 9 ? 'd7' : days === 2 && hour >= 9 ? 'd2' : days === 0 && hour >= 8 ? 'd0' : null;
      if (!kind) continue;
      const sent = JSON.parse(inv.reminders_sent || '[]');
      if (sent.includes(kind)) continue;
      const heading = kind === 'd0' ? 'Final reminder — this set is due today' : 'Friendly reminder';
      await remindUnfinished(env, set, heading, null, [inv.person_id]);
      sent.push(kind);
      await env.DB.prepare('UPDATE invitations SET reminders_sent = ? WHERE id = ?').bind(JSON.stringify(sent), inv.id).run();
    }
  }
}

// Videos in open or draft sets: mark any that have been removed or blocked, and tell the leader.
async function recheckVideos(env) {
  const { results } = await env.DB.prepare(
    `SELECT DISTINCT v.id, v.title, v.available, st.id AS set_id, st.name AS set_name, p.email AS leader_email
     FROM videos v JOIN clips c ON c.video_id = v.id JOIN set_clips sc ON sc.clip_id = c.id
     JOIN sets st ON st.id = sc.set_id JOIN people p ON p.id = st.leader_id
     WHERE st.status IN ('draft','open')`
  ).all();
  const checked = new Map();
  for (const r of results) {
    if (!checked.has(r.id)) {
      const c = await checkVideo(r.id, env);
      checked.set(r.id, c.ok);
      await env.DB.prepare('UPDATE videos SET available = ?, checked_at = ? WHERE id = ?').bind(c.ok ? 1 : 0, nowIso(), r.id).run();
    }
    if (r.available && !checked.get(r.id)) {
      await sendEmail(env, {
        to: r.leader_email,
        subject: `A video in "${r.set_name}" is no longer available`,
        text: `"${r.title}" (https://www.youtube.com/watch?v=${r.id}) can no longer be played — it may have been removed, made private or blocked from other sites.\n\nJudges will be able to skip it. You may want to replace it.\n\n${appUrl(env)}/`,
      });
    }
  }
}

// Benchmarks and judge measures. Nothing here is stored: it's calculated from scores each time,
// so it can never drift out of step with the scores themselves.

export function median(values) {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

// Benchmark for one clip in one category: the median of certified judges' scores given in that
// category, leaving out `excludePersonId` (a judge is never compared with a benchmark that includes
// their own score). Scores from different categories on the same clip are never mixed.
export function benchmark(clipScores, minScores, excludePersonId = null, category = null) {
  if (!category) return { value: null, count: 0 };
  const certified = clipScores
    .filter(s => s.certified && s.score != null && s.person_id !== excludePersonId && s.category === category)
    .map(s => s.score);
  if (certified.length < minScores) return { value: null, count: certified.length };
  return { value: median(certified), count: certified.length };
}

// All scores (every set, closed sets only) for the given clips, grouped by clip.
export async function scoresByClip(env, clipIds) {
  if (!clipIds.length) return new Map();
  const map = new Map(clipIds.map(id => [id, []]));
  // D1 limits bound parameters per query, so query in chunks.
  for (let i = 0; i < clipIds.length; i += 80) {
    const chunk = clipIds.slice(i, i + 80);
    const { results } = await env.DB.prepare(
      `SELECT sc.clip_id, s.person_id, s.score, s.category, p.certified
       FROM scores s
       JOIN set_clips sc ON sc.id = s.set_clip_id
       JOIN sets st ON st.id = sc.set_id
       JOIN people p ON p.id = s.person_id
       WHERE st.status = 'closed' AND s.skipped = 0 AND sc.clip_id IN (${chunk.map(() => '?').join(',')})`
    ).bind(...chunk).all();
    for (const r of results) map.get(r.clip_id).push(r);
  }
  return map;
}

// Long-term measures for one judge, from closed sets only.
export async function judgeMeasures(env, personId, settings) {
  const { results: mine } = await env.DB.prepare(
    `SELECT sc.clip_id, s.score, s.category, st.closed_at
     FROM scores s JOIN set_clips sc ON sc.id = s.set_clip_id JOIN sets st ON st.id = sc.set_id
     WHERE s.person_id = ? AND s.skipped = 0 AND st.status = 'closed'
     ORDER BY st.closed_at`
  ).bind(personId).all();
  const byClip = await scoresByClip(env, [...new Set(mine.map(r => r.clip_id))]);
  const gaps = [];
  for (const r of mine) {
    const b = benchmark(byClip.get(r.clip_id) || [], settings.benchmark_min_scores, personId, r.category);
    if (b.value != null) gaps.push(r.score - b.value);
  }
  const n = gaps.length;
  const ready = n >= settings.judge_min_clips;
  return {
    scoredClips: mine.length,
    benchmarkedClips: n,
    needed: settings.judge_min_clips,
    ready,
    averageGap: ready ? round1(gaps.reduce((a, g) => a + Math.abs(g), 0) / n) : null,
    lean: ready ? round1(gaps.reduce((a, g) => a + g, 0) / n) : null,
  };
}

export const round1 = (x) => Math.round(x * 10) / 10;

/**
 * 聚合与统计纯函数：兴趣漂移三段法、时长分桶、StatsPayload（供 store/db.js 使用）。
 */
export const DURATION_BUCKETS = [
  { bucket: '<15s', max: 15000 },
  { bucket: '15-60s', max: 60000 },
  { bucket: '1-3min', max: 180000 },
  { bucket: '>3min', max: Infinity }
];
export const UNCATEGORIZED_COLOR = '#9aa0a6';

/**
 * 按 list_order 升序（越小越新）均分三段：前 1/3 recent，中间 mid，其余 early。
 * @param {object[]} videos
 * @returns {Map<string, 'recent'|'mid'|'early'>}
 */
export function segmentOfRanks(videos) {
  const ordered = videos.slice().sort((a, b) => a.list_order - b.list_order);
  const n = ordered.length;
  const map = new Map();
  ordered.forEach((v, i) => {
    let seg = 'early';
    if (i < n / 3) seg = 'recent';
    else if (i < (2 * n) / 3) seg = 'mid';
    map.set(v.aweme_id, seg);
  });
  return map;
}

/**
 * 时长（毫秒）→ 分桶名。
 * @param {number} duration
 * @returns {string}
 */
export function durationBucketOf(duration) {
  const dur = Number(duration) || 0;
  const hit = DURATION_BUCKETS.find((b) => dur < b.max);
  return (hit || DURATION_BUCKETS[DURATION_BUCKETS.length - 1]).bucket;
}

function bump(map, key) {
  map.set(key, (map.get(key) || 0) + 1);
}

/**
 * 计算洞察面板 StatsPayload（入参已过滤为 normal 记录）。
 * @param {object[]} videos
 * @param {object[]} rules
 * @returns {object}
 */
export function computeStats(videos, rules) {
  const colorMap = new Map((rules || []).map((r) => [r.name, r.color]));
  const total = videos.length;
  const catCount = new Map();
  const segCount = { early: new Map(), mid: new Map(), recent: new Map() };
  const authorMap = new Map();
  const yearMap = new Map();
  const durCount = new Map(DURATION_BUCKETS.map((b) => [b.bucket, 0]));
  const typeMap = new Map();
  const tagMap = new Map();
  const rankSeg = segmentOfRanks(videos);
  for (const v of videos) {
    const cat = v.category || 'uncategorized';
    bump(catCount, cat);
    bump(segCount[rankSeg.get(v.aweme_id)], cat);
    const uid = String(v.author_uid || '');
    const a = authorMap.get(uid) || { uid, name: v.author_name || '', count: 0 };
    a.count += 1;
    if (!a.name && v.author_name) a.name = v.author_name;
    authorMap.set(uid, a);
    if (v.create_time > 0) bump(yearMap, new Date(v.create_time * 1000).getFullYear());
    const bucket = durationBucketOf(v.duration);
    durCount.set(bucket, durCount.get(bucket) + 1);
    bump(typeMap, v.media_type || 'video');
    (v.hashtags || []).forEach((t) => bump(tagMap, t));
  }
  const uncategorized = catCount.get('uncategorized') || 0;
  const byCategory = [...catCount.entries()]
    .map(([name, count]) => ({
      name,
      count,
      color: colorMap.get(name) || (name === 'uncategorized' ? UNCATEGORIZED_COLOR : '#8a8f98')
    }))
    .sort((a, b) => (b.count - a.count) || a.name.localeCompare(b.name));
  const toObj = (m) => Object.fromEntries([...m.entries()].sort((a, b) => b[1] - a[1]));
  const segments = {
    early: { byCategory: toObj(segCount.early) },
    mid: { byCategory: toObj(segCount.mid) },
    recent: { byCategory: toObj(segCount.recent) }
  };
  const topAuthors = [...authorMap.values()]
    .sort((a, b) => (b.count - a.count) || a.uid.localeCompare(b.uid)).slice(0, 20);
  const byYear = [...yearMap.entries()]
    .map(([year, count]) => ({ year: Number(year), count })).sort((a, b) => a.year - b.year);
  const byDuration = DURATION_BUCKETS.map((b) => ({ bucket: b.bucket, count: durCount.get(b.bucket) || 0 }));
  const byMediaType = [...typeMap.entries()].map(([type, count]) => ({ type, count }))
    .sort((a, b) => (b.count - a.count) || a.type.localeCompare(b.type));
  const topHashtags = [...tagMap.entries()].map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => (b.count - a.count) || a.tag.localeCompare(b.tag)).slice(0, 30);
  return {
    total,
    uncategorized,
    coverage: total ? (total - uncategorized) / total : 0,
    byCategory,
    segments,
    topAuthors,
    byYear,
    byDuration,
    byMediaType,
    topHashtags
  };
}

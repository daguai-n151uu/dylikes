/**
 * JSON 完整备份：schema=1，剔除 settings.ai.apiKey（P16）。
 */

function sanitizeMeta(meta) {
  const records = Array.isArray(meta)
    ? meta
    : (meta && typeof meta === 'object' ? Object.entries(meta).map(([key, value]) => ({ key, value })) : []);
  return records.map((rec) => {
    if (!rec || rec.key !== 'settings' || !rec.value || typeof rec.value !== 'object') return rec;
    const value = JSON.parse(JSON.stringify(rec.value));
    if (value.ai) delete value.ai.apiKey;
    return { key: rec.key, value };
  });
}

/**
 * 组装备份对象（videos/rules/tombstones/meta）。
 * @param {object[]} videos
 * @param {object[]} rules
 * @param {object[]} tombstones
 * @param {object[]|object} meta
 * @returns {{schema:number, exportedAt:number, videos:object[], rules:object[], tombstones:object[], meta:object[]}}
 */
export function toBackup(videos, rules, tombstones, meta) {
  return {
    schema: 1,
    exportedAt: Date.now(),
    videos: Array.isArray(videos) ? videos : [],
    rules: Array.isArray(rules) ? rules : [],
    tombstones: Array.isArray(tombstones) ? tombstones : [],
    meta: sanitizeMeta(meta)
  };
}

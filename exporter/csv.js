/**
 * CSV 导出：固定列顺序、UTF-8 BOM、RFC4180 转义，数组以 ; 拼接。
 * @param {object[]} records
 * @returns {string}
 */
export const CSV_COLUMNS = [
  'aweme_id', 'desc', 'hashtags', 'author_name', 'author_uid', 'category', 'tags',
  'create_time', 'like_order', 'duration', 'media_type', 'share_url', 'cover_url',
  'stats_digg', 'stats_comment', 'stats_collect', 'stats_share', 'first_seen', 'status', 'note'
];

function escapeField(value) {
  const s = value == null ? '' : String(value);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** @param {object[]} records @returns {string} */
export function toCSV(records) {
  const rows = [CSV_COLUMNS.join(',')];
  for (const v of Array.isArray(records) ? records : []) {
    const stats = v.stats || {};
    const row = [
      v.aweme_id, v.desc, (v.hashtags || []).join(';'), v.author_name, v.author_uid, v.category,
      (v.tags || []).join(';'), v.create_time, v.list_order, v.duration, v.media_type, v.share_url,
      v.cover_url, stats.digg == null ? 0 : stats.digg, stats.comment == null ? 0 : stats.comment,
      stats.collect == null ? 0 : stats.collect, stats.share == null ? 0 : stats.share,
      v.first_seen, v.status, v.note
    ];
    rows.push(row.map(escapeField).join(','));
  }
  return `\uFEFF${rows.join('\r\n')}\r\n`;
}

/**
 * 浏览器下载文本文件。
 * @param {string} filename
 * @param {string} text
 * @param {string} mime
 */
export function download(filename, text, mime) {
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('当前环境不支持浏览器下载');
  }
  const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

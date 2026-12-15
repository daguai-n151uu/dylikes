/**
 * IndexedDB 封装：抖音喜欢内容库的数据层（唯一数据入口）。
 * 数据库 dylikes，schemaVersion = 1，表：videos / rules / jobs / meta / tombstones。
 */
import { DURATION_BUCKETS, computeStats, segmentOfRanks } from './stats.js';

const DB_NAME = 'dylikes';
const DB_VERSION = 1;

let dbPromise = null;

/**
 * 打开（或升级）数据库连接。
 * @returns {Promise<IDBDatabase>}
 */
export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('videos')) {
        const store = db.createObjectStore('videos', { keyPath: 'aweme_id' });
        ['list_order', 'create_time', 'category', 'author_uid', 'media_type', 'status'].forEach((name) => {
          store.createIndex(name, name, { unique: false });
        });
      }
      if (!db.objectStoreNames.contains('rules')) db.createObjectStore('rules', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('jobs')) db.createObjectStore('jobs', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('tombstones')) db.createObjectStore('tombstones', { keyPath: 'aweme_id' });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

/** 关闭当前缓存连接（测试用）。 */
export async function closeDB() {
  if (!dbPromise) return;
  const pending = dbPromise;
  dbPromise = null;
  const db = await pending.catch(() => null);
  if (db) db.close();
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('transaction aborted'));
  });
}

const toArray = (v) => (Array.isArray(v) ? v.slice() : []);

function withDefaults(rec, listOrder, now) {
  const id = String(rec.aweme_id);
  const stats = rec.stats && typeof rec.stats === 'object' ? rec.stats : {};
  return {
    aweme_id: id,
    desc: typeof rec.desc === 'string' ? rec.desc : '',
    hashtags: toArray(rec.hashtags),
    create_time: Number.isFinite(Number(rec.create_time)) ? Number(rec.create_time) : 0,
    duration: Number.isFinite(Number(rec.duration)) ? Number(rec.duration) : 0,
    media_type: rec.media_type || 'video',
    author_uid: rec.author_uid != null ? String(rec.author_uid) : '',
    author_name: rec.author_name != null ? String(rec.author_name) : '',
    cover_url: rec.cover_url || '',
    share_url: rec.share_url || `https://www.douyin.com/video/${id}`,
    stats: {
      digg: Number(stats.digg) || 0,
      comment: Number(stats.comment) || 0,
      collect: Number(stats.collect) || 0,
      share: Number(stats.share) || 0
    },
    list_order: listOrder,
    first_seen: Number(rec.first_seen) || now,
    last_seen: now,
    category: rec.category || 'uncategorized',
    tags: toArray(rec.tags),
    source: rec.source || 'none',
    confidence: typeof rec.confidence === 'number' ? rec.confidence : 0,
    category_history: toArray(rec.category_history),
    status: rec.status || 'normal',
    note: typeof rec.note === 'string' ? rec.note : ''
  };
}

/**
 * 批量写入视频：单事务内过滤墓碑与已存在记录，新记录带 list_order 插入。
 * @param {object[]} records
 * @param {{listOrderBase?: number}} [opts]
 * @returns {Promise<{inserted:number, existing:number, failed:number, results:string[]}>}
 */
export async function putVideos(records, opts = {}) {
  const list = Array.isArray(records) ? records : [];
  const db = await openDB();
  const tx = db.transaction(['videos', 'tombstones'], 'readwrite');
  const store = tx.objectStore('videos');
  const tombStore = tx.objectStore('tombstones');
  const [existingKeys, tombKeys, maxOrder] = await Promise.all([
    reqToPromise(store.getAllKeys()),
    reqToPromise(tombStore.getAllKeys()),
    new Promise((resolve) => {
      const req = store.index('list_order').openKeyCursor(null, 'prev');
      req.onsuccess = () => resolve(req.result ? req.result.key : undefined);
      req.onerror = () => resolve(undefined);
    })
  ]);
  const existingSet = new Set(existingKeys.map(String));
  const tombSet = new Set(tombKeys.map(String));
  const useBase = Number.isFinite(opts.listOrderBase);
  const base = useBase ? opts.listOrderBase : (typeof maxOrder === 'number' ? maxOrder + 1 : 0);
  const now = Date.now();
  let inserted = 0;
  let existing = 0;
  let failed = 0;
  const results = [];
  list.forEach((rec, index) => {
    const id = rec && rec.aweme_id != null ? String(rec.aweme_id) : '';
    if (!/^\d+$/.test(id)) {
      failed += 1;
      results.push('failed');
      return;
    }
    if (existingSet.has(id) || tombSet.has(id)) {
      existing += 1;
      results.push('existing');
      return;
    }
    existingSet.add(id);
    store.put(withDefaults(rec, base + index, now));
    inserted += 1;
    results.push('inserted');
  });
  await txDone(tx);
  return { inserted, existing, failed, results };
}

/**
 * 条件查询视频（支持筛选、排序、分页、兴趣漂移分段、时长分桶）。
 * @param {object} [q]
 * @returns {Promise<{total:number, items:object[]}>}
 */
export async function queryVideos(q = {}) {
  const db = await openDB();
  const tx = db.transaction('videos', 'readonly');
  const all = await reqToPromise(tx.objectStore('videos').getAll());
  const status = q.status === undefined ? 'normal' : q.status;
  let items = status === 'all' ? all : all.filter((v) => v.status === status);
  const keyword = typeof q.keyword === 'string' ? q.keyword.trim().toLowerCase() : '';
  const segmentMap = q.segment ? segmentOfRanks(items) : null;
  items = items.filter((v) => {
    if (q.category && v.category !== q.category) return false;
    if (q.tag && !(v.tags || []).includes(q.tag)) return false;
    if (q.mediaType && v.media_type !== q.mediaType) return false;
    if (q.year && new Date((v.create_time || 0) * 1000).getFullYear() !== Number(q.year)) return false;
    if (q.author) {
      const author = String(q.author);
      const byUid = String(v.author_uid) === author;
      const byName = typeof q.author === 'string' && !/^\d+$/.test(author) && v.author_name === author;
      if (!byUid && !byName) return false;
    }
    if (keyword) {
      const hay = [v.desc, v.author_name, ...(v.hashtags || [])].map((s) => String(s || '').toLowerCase());
      if (!hay.some((s) => s.includes(keyword))) return false;
    }
    if (q.durationBucket) {
      const bucket = DURATION_BUCKETS.find((b) => b.bucket === q.durationBucket);
      if (!bucket) return false;
      const dur = Number(v.duration) || 0;
      const prevMax = DURATION_BUCKETS[DURATION_BUCKETS.indexOf(bucket) - 1]?.max ?? -Infinity;
      if (!(dur >= prevMax && dur < bucket.max)) return false;
    }
    if (q.segment) {
      if (!segmentMap || segmentMap.get(v.aweme_id) !== q.segment) return false;
    }
    return true;
  });
  const sort = q.sort || 'like_desc';
  items.sort((a, b) => {
    if (sort === 'publish_desc') return (b.create_time - a.create_time) || (a.list_order - b.list_order) || (a.aweme_id < b.aweme_id ? -1 : 1);
    if (sort === 'publish_asc') return (a.create_time - b.create_time) || (a.list_order - b.list_order) || (a.aweme_id < b.aweme_id ? -1 : 1);
    return (a.list_order - b.list_order) || (b.create_time - a.create_time) || (a.aweme_id < b.aweme_id ? -1 : 1);
  });
  const total = items.length;
  const offset = Math.max(0, Number(q.offset) || 0);
  const hasLimit = q.limit !== undefined && q.limit !== null && Number.isFinite(Number(q.limit));
  const sliced = hasLimit ? items.slice(offset, offset + Math.max(0, Number(q.limit))) : items.slice(offset);
  return { total, items: sliced };
}

/**
 * 更新单条视频；改分类时自动追加 category_history，缺省 source 记为 manual。
 * @param {string} id
 * @param {object} patch
 * @returns {Promise<object|null>}
 */
export async function updateVideo(id, patch = {}) {
  const db = await openDB();
  const tx = db.transaction('videos', 'readwrite');
  const store = tx.objectStore('videos');
  const current = await reqToPromise(store.get(String(id)));
  if (!current) return null;
  const next = { ...current, ...patch, aweme_id: current.aweme_id };
  const nextCategory = patch.category;
  if (nextCategory !== undefined && nextCategory !== current.category) {
    const source = patch.source || 'manual';
    next.source = source;
    next.category_history = [...(current.category_history || []), {
      from: current.category, to: nextCategory, source, at: Date.now()
    }];
  }
  store.put(next);
  await txDone(tx);
  return next;
}

/**
 * 删除视频并写入墓碑，避免再次采集复活。
 * @param {string[]} ids
 * @returns {Promise<{deleted:number}>}
 */
export async function deleteVideos(ids) {
  const list = Array.isArray(ids) ? ids : [];
  const db = await openDB();
  const tx = db.transaction(['videos', 'tombstones'], 'readwrite');
  const vStore = tx.objectStore('videos');
  const tStore = tx.objectStore('tombstones');
  let deleted = 0;
  const now = Date.now();
  for (const rawId of list) {
    const id = String(rawId);
    const hit = await reqToPromise(vStore.getKey(id));
    if (hit !== undefined) {
      vStore.delete(id);
      deleted += 1;
    }
    tStore.put({ aweme_id: id, deleted_at: now });
  }
  await txDone(tx);
  return { deleted };
}

/**
 * 洞察面板聚合数据（唯一数据源），形状严格按 StatsPayload。
 * @returns {Promise<object>}
 */
export async function getStats() {
  const db = await openDB();
  const tx = db.transaction(['videos', 'rules'], 'readonly');
  const [all, rules] = await Promise.all([
    reqToPromise(tx.objectStore('videos').getAll()),
    reqToPromise(tx.objectStore('rules').getAll())
  ]);
  return computeStats(all.filter((v) => v.status === 'normal'), rules || []);
}

/** @returns {Promise<object[]>} */
export async function getRules() {
  const db = await openDB();
  return reqToPromise(db.transaction('rules', 'readonly').objectStore('rules').getAll());
}

/** 覆盖保存全部规则。@param {object[]} rules */
export async function saveRules(rules) {
  const db = await openDB();
  const tx = db.transaction('rules', 'readwrite');
  const store = tx.objectStore('rules');
  store.clear();
  (rules || []).forEach((r) => store.put(r));
  await txDone(tx);
}

/** @param {string} key @returns {Promise<any>} */
export async function getMeta(key) {
  const db = await openDB();
  const rec = await reqToPromise(db.transaction('meta', 'readonly').objectStore('meta').get(String(key)));
  return rec === undefined ? undefined : rec.value;
}

/** @param {string} key @param {any} value */
export async function setMeta(key, value) {
  const db = await openDB();
  const tx = db.transaction('meta', 'readwrite');
  tx.objectStore('meta').put({ key: String(key), value });
  await txDone(tx);
}

/** @param {string} id @returns {Promise<object|undefined>} */
export async function getJob(id) {
  const db = await openDB();
  return reqToPromise(db.transaction('jobs', 'readonly').objectStore('jobs').get(String(id)));
}

/** @param {object} job 覆盖保存任务记录。 */
export async function saveJob(job) {
  const db = await openDB();
  const tx = db.transaction('jobs', 'readwrite');
  tx.objectStore('jobs').put(job);
  await txDone(tx);
}

/** @returns {Promise<object[]>} 全部墓碑，按删除时间降序。 */
export async function getTombstones() {
  const db = await openDB();
  const all = await reqToPromise(db.transaction('tombstones', 'readonly').objectStore('tombstones').getAll());
  return all.sort((a, b) => b.deleted_at - a.deleted_at);
}

/** 恢复（移除）墓碑；@param {string} id @returns {Promise<boolean>} */
export async function removeTombstone(id) {
  const db = await openDB();
  const tx = db.transaction('tombstones', 'readwrite');
  const store = tx.objectStore('tombstones');
  const hit = await reqToPromise(store.getKey(String(id)));
  if (hit !== undefined) store.delete(String(id));
  await txDone(tx);
  return hit !== undefined;
}

function sanitizeMeta(metaRecords) {
  return (metaRecords || []).map((rec) => {
    if (rec.key !== 'settings' || !rec.value || typeof rec.value !== 'object') return rec;
    const value = JSON.parse(JSON.stringify(rec.value));
    if (value.ai) delete value.ai.apiKey;
    return { key: rec.key, value };
  });
}

/**
 * 导出完整备份对象（剔除 settings.ai.apiKey）。
 * @returns {Promise<{schema:number, exportedAt:number, videos:object[], rules:object[], tombstones:object[], meta:object[]}>}
 */
export async function exportAll() {
  const db = await openDB();
  const tx = db.transaction(['videos', 'rules', 'tombstones', 'meta'], 'readonly');
  const [videos, rules, tombstones, meta] = await Promise.all([
    reqToPromise(tx.objectStore('videos').getAll()),
    reqToPromise(tx.objectStore('rules').getAll()),
    reqToPromise(tx.objectStore('tombstones').getAll()),
    reqToPromise(tx.objectStore('meta').getAll())
  ]);
  return { schema: 1, exportedAt: Date.now(), videos, rules, tombstones, meta: sanitizeMeta(meta) };
}

/**
 * 覆盖式导入备份；校验 schema===1，导入后保留本机现有 AI apiKey。
 * @param {object} backup
 * @returns {Promise<{ok:boolean, error?:string}>}
 */
export async function importAll(backup) {
  if (!backup || backup.schema !== 1 || !Array.isArray(backup.videos)) {
    return { ok: false, error: '备份文件格式不正确或 schema 版本不支持（需要 schema=1）' };
  }
  const db = await openDB();
  const currentSettings = (await getMeta('settings')) || {};
  const currentKey = currentSettings.ai?.apiKey || '';
  const metaRecords = Array.isArray(backup.meta) ? sanitizeMeta(backup.meta).map((r) => ({ ...r })) : [];
  if (currentKey) {
    const settingsRec = metaRecords.find((r) => r.key === 'settings');
    if (settingsRec && settingsRec.value) {
      settingsRec.value.ai = { ...(settingsRec.value.ai || {}), apiKey: currentKey };
    } else if (!settingsRec) {
      metaRecords.push({ key: 'settings', value: { ai: { apiKey: currentKey } } });
    }
  }
  const tx = db.transaction(['videos', 'rules', 'tombstones', 'meta', 'jobs'], 'readwrite');
  try {
    ['videos', 'rules', 'tombstones', 'meta', 'jobs'].forEach((name) => tx.objectStore(name).clear());
    backup.videos.forEach((v) => { if (v && v.aweme_id != null) tx.objectStore('videos').put(withDefaults(v, Number(v.list_order) || 0, Number(v.first_seen) || Date.now())); });
    (Array.isArray(backup.rules) ? backup.rules : []).forEach((r) => r && r.id != null && tx.objectStore('rules').put(r));
    (Array.isArray(backup.tombstones) ? backup.tombstones : []).forEach((t) => t && t.aweme_id != null && tx.objectStore('tombstones').put(t));
    metaRecords.forEach((r) => r && r.key != null && tx.objectStore('meta').put(r));
    await txDone(tx);
  } catch (err) {
    return { ok: false, error: `导入失败：${err && err.message ? err.message : err}` };
  }
  return { ok: true };
}

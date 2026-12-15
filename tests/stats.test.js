import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { resetDB, makeRecord } from './helpers.js';
import { putVideos, getStats, saveRules, deleteVideos } from '../store/db.js';

beforeEach(async () => { await resetDB(); });

test('getStats: 空库返回全零/空数组不抛错', async () => {
  const s = await getStats();
  assert.equal(s.total, 0);
  assert.equal(s.uncategorized, 0);
  assert.equal(s.coverage, 0);
  assert.deepEqual(s.byCategory, []);
  assert.deepEqual(s.topAuthors, []);
  assert.deepEqual(s.byYear, []);
  assert.deepEqual(s.byMediaType, []);
  assert.deepEqual(s.topHashtags, []);
  assert.equal(s.byDuration.length, 4);
  assert.ok(s.byDuration.every((b) => b.count === 0));
  assert.deepEqual(s.segments, { early: { byCategory: {} }, mid: { byCategory: {} }, recent: { byCategory: {} } });
});

test('getStats: 手算核对 6 条样本', async () => {
  await saveRules([
    { id: 'r_food', name: '美食', color: '#f00', include: [], enabled: true },
    { id: 'r_travel', name: '旅行', color: '#0f0', include: [], enabled: true }
  ]);
  // list_order 0..5（越小越新）→ recent: 0,1；mid: 2,3；early: 4,5
  const recs = [
    makeRecord({ aweme_id: '9001', category: '美食', author_uid: 'a1', author_name: '甲', create_time: new Date(2024, 5, 1).getTime() / 1000, duration: 5000, media_type: 'video', hashtags: ['美食', '探店'] }),
    makeRecord({ aweme_id: '9002', category: '美食', author_uid: 'a1', author_name: '甲', create_time: new Date(2024, 6, 1).getTime() / 1000, duration: 14999, media_type: 'image', hashtags: ['美食'] }),
    makeRecord({ aweme_id: '9003', category: '旅行', author_uid: 'a2', author_name: '乙', create_time: new Date(2023, 0, 1).getTime() / 1000, duration: 15000, media_type: 'video', hashtags: ['旅行', '美食'] }),
    makeRecord({ aweme_id: '9004', category: 'uncategorized', author_uid: 'a2', author_name: '乙', create_time: new Date(2023, 5, 1).getTime() / 1000, duration: 59999, media_type: 'video', hashtags: ['未知'] }),
    makeRecord({ aweme_id: '9005', category: '美食', author_uid: 'a3', author_name: '丙', create_time: new Date(2022, 0, 1).getTime() / 1000, duration: 60000, media_type: 'live_photo', hashtags: ['美食'] }),
    makeRecord({ aweme_id: '9006', category: '旅行', author_uid: 'a3', author_name: '丙', create_time: new Date(2025, 0, 1).getTime() / 1000, duration: 180000, media_type: 'video', hashtags: [] })
  ];
  await putVideos(recs);
  await deleteVideos(['9002']); // 墓碑记录不参与统计
  const s = await getStats();
  // 有效 5 条：9001 美食, 9003 旅行, 9004 uncategorized, 9005 美食, 9006 旅行
  assert.equal(s.total, 5);
  assert.equal(s.uncategorized, 1);
  assert.equal(s.coverage, 4 / 5);
  const byCatSorted = s.byCategory.slice().sort((a, b) => a.name.localeCompare(b.name));
  assert.deepEqual(byCatSorted, [
    { name: 'uncategorized', count: 1, color: '#9aa0a6' },
    { name: '旅行', count: 2, color: '#0f0' },
    { name: '美食', count: 2, color: '#f00' }
  ].sort((a, b) => a.name.localeCompare(b.name)));
  assert.equal(s.byCategory[0].count, 2);
  // 有效记录排 rank：9001(recent), 9003(recent), 9004(mid), 9005(mid), 9006(early)
  assert.deepEqual(s.segments.recent.byCategory, { 美食: 1, 旅行: 1 });
  assert.deepEqual(s.segments.mid.byCategory, { uncategorized: 1, 美食: 1 });
  assert.deepEqual(s.segments.early.byCategory, { 旅行: 1 });
  // 每段分母含未分类，求和为 100%
  for (const seg of ['recent', 'mid', 'early']) {
    const obj = s.segments[seg].byCategory;
    const segTotal = Object.values(obj).reduce((a, b) => a + b, 0);
    const pct = Object.values(obj).reduce((a, b) => a + b / segTotal, 0);
    assert.ok(Math.abs(pct - 1) < 1e-9, `${seg} 占比应为 100%`);
  }
  assert.deepEqual(s.topAuthors, [
    { uid: 'a2', name: '乙', count: 2 },
    { uid: 'a3', name: '丙', count: 2 },
    { uid: 'a1', name: '甲', count: 1 }
  ]);
  assert.deepEqual(s.byYear, [
    { year: 2022, count: 1 },
    { year: 2023, count: 2 },
    { year: 2024, count: 1 },
    { year: 2025, count: 1 }
  ]);
  assert.deepEqual(s.byDuration, [
    { bucket: '<15s', count: 1 },
    { bucket: '15-60s', count: 2 },
    { bucket: '1-3min', count: 1 },
    { bucket: '>3min', count: 1 }
  ]);
  assert.deepEqual(s.byMediaType, [
    { type: 'video', count: 4 },
    { type: 'live_photo', count: 1 }
  ]);
  assert.deepEqual(s.topHashtags, [
    { tag: '美食', count: 3 },
    { tag: '旅行', count: 1 },
    { tag: '探店', count: 1 },
    { tag: '未知', count: 1 }
  ]);
});

test('getStats: 仅 1 条记录不报错，落在 recent 段', async () => {
  await putVideos([makeRecord({ aweme_id: '9100', category: '美食' })]);
  const s = await getStats();
  assert.equal(s.total, 1);
  assert.deepEqual(s.segments.recent.byCategory, { 美食: 1 });
  assert.deepEqual(s.segments.mid.byCategory, {});
  assert.deepEqual(s.segments.early.byCategory, {});
});

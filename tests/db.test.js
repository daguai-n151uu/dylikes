import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { resetDB, makeRecord } from './helpers.js';
import {
  putVideos, queryVideos, updateVideo, deleteVideos, getTombstones, removeTombstone,
  getRules, saveRules, getMeta, setMeta, exportAll, importAll
} from '../store/db.js';

beforeEach(async () => { await resetDB(); });

test('putVideos: 插入、重复跳过、非法记录计入 failed、list_order 递增', async () => {
  const r1 = await putVideos([makeRecord({ aweme_id: '1001' }), makeRecord({ aweme_id: '1002' }), { aweme_id: 'abc' }, {}]);
  assert.equal(r1.inserted, 2);
  assert.equal(r1.existing, 0);
  assert.equal(r1.failed, 2);
  const r2 = await putVideos([makeRecord({ aweme_id: '1001' }), makeRecord({ aweme_id: '1003' })]);
  assert.equal(r2.inserted, 1);
  assert.equal(r2.existing, 1);
  const { items } = await queryVideos({});
  assert.equal(items.length, 3);
  assert.deepEqual(items.map((v) => v.aweme_id).sort(), ['1001', '1002', '1003']);
  const v1 = items.find((v) => v.aweme_id === '1001');
  const v3 = items.find((v) => v.aweme_id === '1003');
  assert.ok(v3.list_order > v1.list_order, '新记录 list_order 应大于已有最大值');
});

test('putVideos: 缺省字段填默认值，listOrderBase 生效', async () => {
  await putVideos([{ aweme_id: '2001' }], { listOrderBase: 50 });
  const { items } = await queryVideos({});
  const v = items[0];
  assert.equal(v.list_order, 50);
  assert.equal(v.category, 'uncategorized');
  assert.equal(v.source, 'none');
  assert.equal(v.status, 'normal');
  assert.deepEqual(v.tags, []);
  assert.deepEqual(v.hashtags, []);
  assert.deepEqual(v.stats, { digg: 0, comment: 0, collect: 0, share: 0 });
  assert.equal(v.share_url, 'https://www.douyin.com/video/2001');
});

test('墓碑过滤：删除后写墓碑，再次采集被跳过且不计 inserted', async () => {
  await putVideos([makeRecord({ aweme_id: '3001' }), makeRecord({ aweme_id: '3002' })]);
  const del = await deleteVideos(['3001']);
  assert.equal(del.deleted, 1);
  const tombs = await getTombstones();
  assert.equal(tombs.length, 1);
  assert.equal(tombs[0].aweme_id, '3001');
  const again = await putVideos([makeRecord({ aweme_id: '3001' })]);
  assert.equal(again.inserted, 0);
  assert.equal(again.existing, 1);
  const { items } = await queryVideos({});
  assert.deepEqual(items.map((v) => v.aweme_id), ['3002']);
  assert.equal(await removeTombstone('3001'), true);
  assert.equal(await removeTombstone('3001'), false);
  const after = await putVideos([makeRecord({ aweme_id: '3001' })]);
  assert.equal(after.inserted, 1);
});

test('queryVideos: 分类/关键词/作者/标签/类型/年份/分页/排序', async () => {
  await putVideos([
    makeRecord({ aweme_id: '4001', desc: '红烧肉 做法', hashtags: ['美食', '下饭菜'], author_uid: 'u1', author_name: '小王', media_type: 'video', create_time: 1704067200, category: '美食', tags: ['美食', '生活'], duration: 30000, list_order: 0 }),
    makeRecord({ aweme_id: '4002', desc: '川西自驾旅行', hashtags: ['旅行'], author_uid: 'u2', author_name: '阿杰', media_type: 'image', create_time: 1672531200, category: '旅行', tags: ['旅行'], duration: 10000, list_order: 1 }),
    makeRecord({ aweme_id: '4003', desc: '猫猫搞笑视频', hashtags: ['萌宠'], author_uid: 'u1', author_name: '小王', media_type: 'video', create_time: new Date(2025, 5, 1).getTime() / 1000, category: '宠物', tags: ['萌宠'], duration: 120000 })
  ]);
  assert.equal((await queryVideos({ category: '美食' })).total, 1);
  assert.equal((await queryVideos({ keyword: '红烧肉' })).items[0].aweme_id, '4001');
  assert.equal((await queryVideos({ keyword: '自驾' })).items[0].aweme_id, '4002');
  assert.equal((await queryVideos({ keyword: '阿杰' })).items[0].aweme_id, '4002');
  assert.equal((await queryVideos({ keyword: '下饭菜' })).items[0].aweme_id, '4001');
  assert.equal((await queryVideos({ author: 'u1' })).total, 2);
  assert.equal((await queryVideos({ author: '阿杰' })).items[0].aweme_id, '4002');
  assert.equal((await queryVideos({ tag: '萌宠' })).items[0].aweme_id, '4003');
  assert.equal((await queryVideos({ mediaType: 'image' })).total, 1);
  assert.equal((await queryVideos({ year: 2025 })).items[0].aweme_id, '4003');
  const pubAsc = await queryVideos({ sort: 'publish_asc' });
  assert.deepEqual(pubAsc.items.map((v) => v.aweme_id), ['4002', '4001', '4003']);
  const pubDesc = await queryVideos({ sort: 'publish_desc' });
  assert.deepEqual(pubDesc.items.map((v) => v.aweme_id), ['4003', '4001', '4002']);
  const likeAsc = await queryVideos({});
  assert.deepEqual(likeAsc.items.map((v) => v.aweme_id), ['4001', '4002', '4003']);
  const page = await queryVideos({ limit: 2, offset: 1, sort: 'publish_asc' });
  assert.equal(page.total, 3);
  assert.deepEqual(page.items.map((v) => v.aweme_id), ['4001', '4003']);
  const dur = await queryVideos({ durationBucket: '1-3min' });
  assert.deepEqual(dur.items.map((v) => v.aweme_id), ['4003']);
});

test('queryVideos: segment 三段筛选与排序', async () => {
  const recs = [];
  for (let i = 0; i < 9; i++) recs.push(makeRecord({ aweme_id: `50${i}` }));
  await putVideos(recs);
  const recent = await queryVideos({ segment: 'recent' });
  const mid = await queryVideos({ segment: 'mid' });
  const early = await queryVideos({ segment: 'early' });
  assert.equal(recent.total, 3);
  assert.equal(mid.total, 3);
  assert.equal(early.total, 3);
  assert.deepEqual(recent.items.map((v) => v.aweme_id), ['500', '501', '502']);
  assert.deepEqual(early.items.map((v) => v.aweme_id), ['506', '507', '508']);
});

test('updateVideo: 改分类写历史与 manual，不改分类不改历史', async () => {
  await putVideos([makeRecord({ aweme_id: '6001' })]);
  const updated = await updateVideo('6001', { category: '美食' });
  assert.equal(updated.category, '美食');
  assert.equal(updated.source, 'manual');
  assert.equal(updated.category_history.length, 1);
  assert.deepEqual({ from: updated.category_history[0].from, to: updated.category_history[0].to, source: updated.category_history[0].source }, { from: 'uncategorized', to: '美食', source: 'manual' });
  const updated2 = await updateVideo('6001', { note: '备注' });
  assert.equal(updated2.category_history.length, 1);
  assert.equal(updated2.note, '备注');
  assert.equal(await updateVideo('not-exist', { note: 'x' }), null);
});

test('rules / meta 读写', async () => {
  assert.deepEqual(await getRules(), []);
  await saveRules([{ id: 'r1', name: '美食', include: ['美食'], enabled: true }]);
  assert.equal((await getRules()).length, 1);
  await saveRules([]);
  assert.deepEqual(await getRules(), []);
  assert.equal(await getMeta('k1'), undefined);
  await setMeta('k1', { a: 1 });
  assert.deepEqual(await getMeta('k1'), { a: 1 });
});

test('exportAll / importAll: 覆盖式恢复、剔除 apiKey、保留本机 Key', async () => {
  await putVideos([makeRecord({ aweme_id: '7001', category: '美食', source: 'rule' })]);
  await saveRules([{ id: 'r1', name: '美食', color: '#123456', include: ['美食'], enabled: true }]);
  await deleteVideos(['7002']);
  await setMeta('settings', { autoSync: true, ai: { enabled: true, baseUrl: 'https://x.test/v1', apiKey: 'SECRET', model: 'm' } });
  await setMeta('schemaVersion', 1);
  const backup = await exportAll();
  assert.equal(backup.schema, 1);
  assert.equal(backup.videos.length, 1);
  assert.equal(backup.rules.length, 1);
  assert.equal(backup.tombstones.length, 1);
  const settings = backup.meta.find((m) => m.key === 'settings');
  assert.equal(settings.value.ai.apiKey, undefined, '备份不含 apiKey');
  assert.equal(settings.value.ai.enabled, true);
  assert.equal(JSON.stringify(backup).includes('SECRET'), false);

  // 清空后导入
  await putVideos([makeRecord({ aweme_id: '7003' })]);
  await saveRules([]);
  const res = await importAll(JSON.parse(JSON.stringify(backup)));
  assert.equal(res.ok, true);
  const { items } = await queryVideos({});
  assert.deepEqual(items.map((v) => v.aweme_id), ['7001']);
  assert.equal(items[0].category, '美食');
  assert.deepEqual((await getRules()).map((r) => r.id), ['r1']);
  assert.equal((await getTombstones())[0].aweme_id, '7002');
  const afterSettings = await getMeta('settings');
  assert.equal(afterSettings.ai.apiKey, 'SECRET', '导入后保留本机现值 apiKey');
  assert.equal(afterSettings.ai.model, 'm');

  const bad = await importAll({ schema: 2, videos: [] });
  assert.equal(bad.ok, false);
  const bad2 = await importAll(null);
  assert.equal(bad2.ok, false);
});

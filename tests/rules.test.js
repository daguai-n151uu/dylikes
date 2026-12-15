import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { resetDB, makeRecord } from './helpers.js';
import { putVideos, queryVideos, getRules, saveRules } from '../store/db.js';
import { match, applyAll, ensureDefaultRules, loadDefaultRules } from '../classifier/rules.js';

beforeEach(async () => { await resetDB(); });

const R = {
  food: { id: 'r_food', name: '美食', color: '#f00', order: 1, include: ['美食', '红烧肉', '下饭菜'], exclude: ['美食荒漠'], regex: [], weight: 1, enabled: true },
  travel: { id: 'r_travel', name: '旅行', color: '#0f0', order: 2, include: ['旅行', '风景'], exclude: [], regex: [], weight: 1, enabled: true },
  life: { id: 'r_life', name: '生活', color: '#00f', order: 3, include: ['日常', '红烧肉'], exclude: [], regex: [], weight: 2, enabled: true },
  heavy: { id: 'r_travel_heavy', name: '旅行', color: '#0f0', order: 9, include: ['旅行'], exclude: [], regex: [], weight: 5, enabled: true }
};

test('match: hashtag 优先于 desc，confidence 计算正确', () => {
  const rec = makeRecord({ hashtags: ['美食', '下饭菜'], desc: '随便记录' });
  const res = match(rec, [R.food, R.travel]);
  assert.equal(res.category, '美食');
  assert.equal(res.matchedRuleId, 'r_food');
  assert.deepEqual(res.tags, ['美食']);
  assert.equal(res.confidence, 0.7); // 2 个 hashtag 命中 → 0.5+0.2
  const res2 = match(makeRecord({ hashtags: [], desc: '今天做红烧肉' }), [R.food]);
  assert.equal(res2.category, '美食');
  assert.equal(res2.confidence, 0.6);
  const none = match(makeRecord({ hashtags: [], desc: '毫无关系的内容', author_name: '路人' }), [R.food]);
  assert.deepEqual(none, { category: 'uncategorized', tags: [], confidence: 0, matchedRuleId: null });
});

test('match: 排除词生效（覆盖 hashtags/desc/作者）', () => {
  const rec = makeRecord({ hashtags: ['美食'], desc: '打卡美食荒漠' });
  assert.equal(match(rec, [R.food]).matchedRuleId, null);
  const rec2 = makeRecord({ hashtags: ['美食荒漠'], desc: '美食' });
  assert.equal(match(rec2, [R.food]).matchedRuleId, null);
});

test('match: 权重排序、并列取 order 小、多标签、regex', () => {
  const rec = makeRecord({ hashtags: ['美食', '旅行'], desc: '' });
  // food: 1*1=1; travel_heavy: 5*1=5 → 旅行胜出；两个规则名都进 tags
  const res = match(rec, [R.food, R.travel, R.heavy]);
  assert.equal(res.category, '旅行');
  assert.equal(res.matchedRuleId, 'r_travel_heavy');
  assert.deepEqual(res.tags, ['旅行', '美食']);
  // desc 含 红烧肉：food 命中 1 次 (1*1=1)，life 命中 1 次 (2*1=2) → 生活胜出
  const res2 = match(makeRecord({ hashtags: [], desc: '红烧肉教程' }), [R.food, R.life]);
  assert.equal(res2.category, '生活');
  assert.deepEqual(res2.tags, ['生活', '美食']);
  // 并列取 order 小
  const a = { id: 'a', name: 'A', order: 2, include: ['同名'], exclude: [], regex: [], weight: 1, enabled: true };
  const b = { id: 'b', name: 'B', order: 1, include: ['同名'], exclude: [], regex: [], weight: 1, enabled: true };
  assert.equal(match(makeRecord({ desc: '同名内容', hashtags: [] }), [a, b]).category, 'B');
  // 禁用规则不参与
  const off = { ...b, enabled: false };
  assert.equal(match(makeRecord({ desc: '同名内容', hashtags: [] }), [a, off]).category, 'A');
  // regex
  const rx = { id: 'rx', name: '教程', order: 1, include: [], exclude: [], regex: ['^第\\d+集'], weight: 1, enabled: true };
  const rxRes = match(makeRecord({ desc: '第3集 上', hashtags: [] }), [rx]);
  assert.equal(rxRes.category, '教程');
  assert.equal(rxRes.confidence, 0.6);
});

test('applyAll: 写入分类/标签/来源，规则重跑幂等，跳过 manual', async () => {
  await saveRules([R.food, R.travel]);
  await putVideos([
    makeRecord({ aweme_id: '8001', hashtags: ['美食'], desc: '好吃' }),
    makeRecord({ aweme_id: '8002', hashtags: ['旅行'], desc: '出发' }),
    makeRecord({ aweme_id: '8003', hashtags: [], desc: '无关内容' }),
    makeRecord({ aweme_id: '8004', hashtags: ['美食'], desc: '人工改过的' })
  ]);
  // 先手动改 8004 为旅行
  const { updateVideo } = await import('../store/db.js');
  await updateVideo('8004', { category: '旅行', source: 'manual' });
  const r1 = await applyAll();
  assert.equal(r1.skippedManual, 1);
  assert.equal(r1.changed, 2);
  const { items } = await queryVideos({});
  const byId = Object.fromEntries(items.map((v) => [v.aweme_id, v]));
  assert.equal(byId['8001'].category, '美食');
  assert.equal(byId['8001'].source, 'rule');
  assert.deepEqual(byId['8001'].tags, ['美食']);
  assert.equal(byId['8001'].confidence, 0.6);
  assert.equal(byId['8002'].category, '旅行');
  assert.equal(byId['8003'].category, 'uncategorized');
  assert.equal(byId['8004'].category, '旅行');
  assert.equal(byId['8004'].source, 'manual');
  const r2 = await applyAll();
  assert.equal(r2.changed, 0, '第二次重跑幂等');
  // 规则删除后重跑：rule 来源回退未分类，manual 保留
  await saveRules([R.travel]);
  const r3 = await applyAll();
  assert.equal(r3.changed, 1);
  const after = Object.fromEntries((await queryVideos({})).items.map((v) => [v.aweme_id, v]));
  assert.equal(after['8001'].category, 'uncategorized');
  assert.equal(after['8001'].source, 'none');
  assert.equal(after['8004'].category, '旅行');
  assert.equal(after['8004'].source, 'manual');
});

test('默认规则种子: 13 类、每类 ≥5 关键词、带配色与 order，空库自动写入', async () => {
  const defaults = await loadDefaultRules();
  assert.equal(defaults.length, 13);
  const expected = ['美食', '旅行', '知识', '音乐', '影视', '搞笑', '生活', '科技', '健身', '宠物', '穿搭', '三农', '情感'];
  assert.deepEqual(defaults.map((r) => r.name), expected);
  for (const r of defaults) {
    assert.ok(r.include.length >= 5, `${r.name} 至少 5 个关键词`);
    assert.match(r.color, /^#[0-9a-f]{6}$/i);
    assert.equal(r.enabled, true);
    assert.ok(r.id && r.order > 0);
  }
  const rules = await ensureDefaultRules();
  assert.equal(rules.length, 13);
  assert.equal((await getRules()).length, 13);
  // 不覆盖已有规则
  await saveRules([R.food]);
  assert.equal((await ensureDefaultRules()).length, 1);
});

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { resetDB, makeRecord } from './helpers.js';
import { putVideos, saveRules, queryVideos, getRules } from '../store/db.js';
import { requestJSON, classifyUncategorized, parseJSONLoose } from '../classifier/ai.js';
import { suggestTaxonomy, adoptTaxonomy } from '../classifier/suggester.js';

const realFetch = globalThis.fetch;
let calls = [];

function mockFetch(handler) {
  calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body), headers: init.headers });
    return handler(url, init, calls.length);
  };
}

const okResp = (content) => ({
  ok: true, status: 200,
  json: async () => ({ choices: [{ message: { content } }] })
});

beforeEach(async () => {
  await resetDB();
  await saveRules([
    { id: 'r_food', name: '美食', color: '#f00', include: ['美食'], enabled: true },
    { id: 'r_travel', name: '旅行', color: '#0f0', include: ['旅行'], enabled: true }
  ]);
});
afterEach(() => { globalThis.fetch = realFetch; });

const CFG = { enabled: true, baseUrl: 'https://ai.example/v1/', apiKey: 'sk-test', model: 'test-model' };

test('parseJSONLoose: 纯 JSON / 代码围栏 / 前后废话', () => {
  assert.deepEqual(parseJSONLoose('{"a":1}'), { a: 1 });
  assert.deepEqual(parseJSONLoose('```json\n{"a":2}\n```'), { a: 2 });
  assert.deepEqual(parseJSONLoose('好的，结果是：{"items":[]} 以上'), { items: [] });
  assert.equal(parseJSONLoose('完全没有 JSON'), null);
  assert.equal(parseJSONLoose(''), null);
});

test('requestJSON: 请求 URL/头/体正确（response_format=json_object），错误状态抛错', async () => {
  mockFetch(() => okResp('{"items":[{"id":"1","category":"美食"}]}'));
  const out = await requestJSON(CFG, [{ role: 'user', content: 'hi' }]);
  assert.equal(out.items[0].category, '美食');
  assert.equal(calls[0].url, 'https://ai.example/v1/chat/completions');
  assert.equal(calls[0].headers.Authorization, 'Bearer sk-test');
  assert.equal(calls[0].body.model, 'test-model');
  assert.deepEqual(calls[0].body.response_format, { type: 'json_object' });
  mockFetch(() => ({ ok: false, status: 500, json: async () => ({}) }));
  await assert.rejects(() => requestJSON(CFG, []), /HTTP 500/);
  await assert.rejects(() => requestJSON({ baseUrl: '', model: '' }, []), /配置不完整/);
});

test('classifyUncategorized: 解析格式B(items 数组)，非法类名落回未分类，仅发送纯文本字段', async () => {
  await putVideos([
    makeRecord({ aweme_id: '8101', desc: '红烧肉', hashtags: ['美食'], cover_url: 'https://secret.cover', share_url: 'https://www.douyin.com/video/8101' }),
    makeRecord({ aweme_id: '8102', desc: '川西', hashtags: ['旅行'] }),
    makeRecord({ aweme_id: '8103', desc: '奇怪', hashtags: [] })
  ]);
  mockFetch(() => okResp(JSON.stringify({
    items: [
      { id: '8101', category: '美食', confidence: 0.9 },
      { id: '8102', category: '瞎编分类', confidence: 0.8 },
      { id: '8103', category: '旅行' }
    ]
  })));
  const res = await classifyUncategorized(CFG, { intervalMs: 0, onProgress: (p) => assert.equal(p.total, 3) });
  assert.equal(res.ok, 2);
  assert.equal(res.failed, 1);
  assert.equal(res.skipped, 0);
  const items = Object.fromEntries((await queryVideos({})).items.map((v) => [v.aweme_id, v]));
  assert.equal(items['8101'].category, '美食');
  assert.equal(items['8101'].source, 'ai');
  assert.equal(items['8101'].confidence, 0.9);
  assert.equal(items['8102'].category, 'uncategorized', '非法类名落回未分类');
  assert.equal(items['8103'].category, '旅行');
  assert.equal(items['8103'].confidence, 0.6, '缺省 confidence 0.6');
  // 发送内容只含 id/desc/hashtags/author_name
  const sent = JSON.parse(calls[0].body.messages[1].content);
  assert.deepEqual(Object.keys(sent[0]).sort(), ['author_name', 'desc', 'hashtags', 'id']);
  assert.equal(JSON.stringify(calls[0].body).includes('secret.cover'), false);
  assert.equal(JSON.stringify(calls[0].body).includes('douyin.com'), false);
  assert.ok(calls[0].body.messages[0].content.includes('美食'));
});

test('classifyUncategorized: 解析格式A(顶级 id→类名 map)，不覆盖 manual，不发送 manual 记录', async () => {
  await putVideos([makeRecord({ aweme_id: '8201', desc: '红烧肉' }), makeRecord({ aweme_id: '8202', desc: '不要动', source: 'none' })]);
  const { updateVideo } = await import('../store/db.js');
  await updateVideo('8202', { category: 'uncategorized', source: 'manual' });
  mockFetch(() => okResp(JSON.stringify({ '8201': '美食', '8202': '旅行' })));
  const res = await classifyUncategorized(CFG, { intervalMs: 0 });
  assert.equal(res.ok, 1);
  assert.equal(res.skipped, 1);
  const items = Object.fromEntries((await queryVideos({})).items.map((v) => [v.aweme_id, v]));
  assert.equal(items['8201'].category, '美食');
  assert.equal(items['8201'].source, 'ai');
  assert.equal(items['8202'].category, 'uncategorized');
  assert.equal(items['8202'].source, 'manual');
  const sent = JSON.parse(calls[0].body.messages[1].content);
  assert.deepEqual(sent.map((s) => s.id), ['8201']);
});

test('classifyUncategorized: 失败重试 1 次成功；持续失败不抛错、保留未分类、计入 failed', async () => {
  await putVideos([makeRecord({ aweme_id: '8301', desc: 'a' })]);
  mockFetch((url, init, n) => {
    if (n === 1) return { ok: false, status: 503, json: async () => ({}) };
    return okResp('{"items":[{"id":"8301","category":"旅行"}]}');
  });
  const r1 = await classifyUncategorized(CFG, { intervalMs: 0 });
  assert.equal(r1.ok, 1);
  assert.equal(r1.failed, 0);
  assert.equal(calls.length, 2);
  await putVideos([makeRecord({ aweme_id: '8302', desc: 'b' })]);
  mockFetch(() => ({ ok: false, status: 500, json: async () => ({}) }));
  const r2 = await classifyUncategorized(CFG, { intervalMs: 0 });
  assert.equal(r2.ok, 0);
  assert.equal(r2.failed, 1);
  assert.equal(calls.length, 2, '失败批次共重试 1 次');
  const v = (await queryVideos({})).items.find((x) => x.aweme_id === '8302');
  assert.equal(v.category, 'uncategorized');
});

test('classifyUncategorized: 无规则时返回 error 不请求接口', async () => {
  await saveRules([]);
  await putVideos([makeRecord({ aweme_id: '8401', desc: 'x' })]);
  mockFetch(() => okResp('{}'));
  const res = await classifyUncategorized(CFG, { intervalMs: 0 });
  assert.match(res.error, /没有可用/);
  assert.equal(calls.length, 0);
});

test('suggester: 生成建议分类并一键采纳为规则、重算生效', async () => {
  await putVideos([
    makeRecord({ aweme_id: '8501', desc: '红烧肉教程', hashtags: ['美食'] }),
    makeRecord({ aweme_id: '8502', desc: '川西自驾', hashtags: ['旅行'] }),
    makeRecord({ aweme_id: '8503', desc: '猫咪日常', hashtags: ['萌宠'] })
  ]);
  mockFetch(() => okResp(JSON.stringify({
    categories: [
      { name: '吃喝', keywords: ['红烧肉', '美食'], sampleCount: 1, samples: ['红烧肉教程'] },
      { name: '出游', keywords: ['自驾', '旅行'], sampleCount: 1, samples: ['川西自驾'] },
      { name: '毛孩子', keywords: ['猫咪', '萌宠'], sampleCount: 1, samples: ['猫咪日常'] },
      { name: '', keywords: ['x'] },
      { name: '无关键词类', keywords: [] }
    ]
  })));
  const sug = await suggestTaxonomy(CFG);
  assert.deepEqual(sug.categories.map((c) => c.name), ['吃喝', '出游', '毛孩子']);
  assert.deepEqual(sug.categories[0].keywords, ['红烧肉', '美食']);
  const sent = JSON.parse(calls[0].body.messages[1].content);
  assert.equal(sent.length, 3);
  assert.deepEqual(Object.keys(sent[0]).sort(), ['desc', 'hashtags']);
  const applied = await adoptTaxonomy(sug.categories);
  assert.equal(applied.rules, 3);
  assert.equal(applied.changed, 3);
  const rules = await getRules();
  assert.deepEqual(rules.map((r) => r.id), ['r_1', 'r_2', 'r_3']);
  assert.ok(rules.every((r) => /^#[0-9a-f]{6}$/i.test(r.color) && r.order > 0));
  const items = Object.fromEntries((await queryVideos({})).items.map((v) => [v.aweme_id, v]));
  assert.equal(items['8501'].category, '吃喝');
  assert.equal(items['8502'].category, '出游');
  assert.equal(items['8503'].category, '毛孩子');
  assert.equal(items['8501'].source, 'rule');
  await assert.rejects(() => adoptTaxonomy([]), /没有可采纳/);
  // 空库生成返回空分类
  await resetDB();
  assert.deepEqual(await suggestTaxonomy(CFG), { categories: [] });
});

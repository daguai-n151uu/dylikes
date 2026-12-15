import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT, loadClassic } from './classic.js';

const plain = (x) => JSON.parse(JSON.stringify(x));
const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/sample-favorite-response.json'), 'utf8'));

function getParser() {
  return loadClassic(['collector/endpoints.js', 'collector/selectors.js', 'collector/parser.js']).DYL.parser;
}

test('parseResponse: fixture 4 条，字段归一化正确（含图集与实况）', () => {
  const parser = getParser();
  const recs = parser.parseResponse(fixture);
  assert.equal(recs.length, 4);
  const [a, b, c, d] = recs;
  assert.equal(a.aweme_id, '7300000000000000001');
  assert.equal(a.desc, '红烧肉家常做法 一口下去太满足 #美食 #下饭菜');
  assert.deepEqual(plain(a.hashtags), ['美食', '下饭菜']);
  assert.equal(a.create_time, 1708992000);
  assert.equal(a.duration, 45000);
  assert.equal(a.media_type, 'video');
  assert.equal(a.author_uid, '10001');
  assert.equal(a.author_name, '爱做饭的小王');
  assert.equal(a.cover_url, 'https://p3-pc-sign.douyinpic.com/cover1.jpg');
  assert.equal(a.share_url, 'https://www.douyin.com/video/7300000000000000001');
  assert.deepEqual(plain(a.stats), { digg: 12000, comment: 300, collect: 800, share: 90 });
  assert.equal(a.category, 'uncategorized');
  assert.equal(a.source, 'none');
  assert.equal(a.status, 'normal');
  assert.equal(b.media_type, 'video');
  // 第三条：13 位毫秒时间戳归一到秒；images 存在 → image；hashtag 去 #
  assert.equal(c.create_time, 1708980000);
  assert.equal(c.media_type, 'image');
  assert.equal(c.duration, 15000);
  assert.deepEqual(plain(c.hashtags), ['萌宠', '猫咪']);
  assert.equal(c.cover_url, 'https://p3-pc-sign.douyinpic.com/img1.jpg');
  // 第四条：live_photo 标记 → live_photo；缺失统计填 0
  assert.equal(d.media_type, 'live_photo');
  assert.equal(d.duration, 9000);
  assert.deepEqual(plain(d.stats), { digg: 0, comment: 0, collect: 0, share: 0 });
  assert.equal(d.author_uid, '10002');
});

test('parseResponse: 非法输入/无 aweme_list 返回空数组，重复 id 去重', () => {
  const parser = getParser();
  assert.deepEqual(plain(parser.parseResponse(null)), []);
  assert.deepEqual(plain(parser.parseResponse({ status_code: 0 })), []);
  assert.deepEqual(plain(parser.parseResponse('x')), []);
  const dedup = parser.parseResponse({ aweme_list: [fixture.aweme_list[0], fixture.aweme_list[0]] });
  assert.equal(dedup.length, 1);
  const withBad = parser.parseResponse({ aweme_list: [{ aweme_id: 'abc' }, { desc: '无id' }] });
  assert.equal(withBad.length, 0);
});

test('normalizeAweme: 缺 id 或非数字串返回 null；duration 秒转毫秒；时间秒保持不变', () => {
  const parser = getParser();
  assert.equal(parser.normalizeAweme({ desc: 'x' }, 0), null);
  assert.equal(parser.normalizeAweme({ aweme_id: '123abc' }, 0), null);
  assert.equal(parser.normalizeAweme(null, 0), null);
  const rec = parser.normalizeAweme({ aweme_id: '123', desc: 'hi', duration: 45, create_time: 1700000000 }, 7);
  assert.equal(rec.duration, 45000);
  assert.equal(rec.create_time, 1700000000);
  assert.equal(rec.list_order, 7);
  assert.equal(parser.toShareUrl('999'), 'https://www.douyin.com/video/999');
});

test('scanDOM: 用 stub DOM 从已渲染卡片提取 id/标题/作者/封面，缺字段补默认', () => {
  const parser = getParser();
  const makeNode = (opts = {}) => ({
    querySelector(sel) {
      if (opts.map && sel in opts.map) return opts.map[sel];
      return null;
    },
    querySelectorAll() { return []; }
  });
  const attrNode = (value) => ({ getAttribute: () => value, textContent: '' });
  const textNode = (text) => ({ getAttribute: () => '', textContent: text });
  const card1 = makeNode({
    map: {
      'a[href*="/video/"], a[href*="/note/"]': attrNode('/video/7300000000000000001?x=1'),
      '[data-e2e="user-post-item-desc"]': textNode('红烧肉教程'),
      '[data-e2e="user-post-item-author"]': textNode('小王'),
      'img[src]': attrNode('https://img.test/1.jpg')
    }
  });
  const card2 = makeNode({
    map: {
      'a[href*="/video/"], a[href*="/note/"]': attrNode('/note/7300000000000000003'),
      'img[alt]': attrNode('图文标题'),
      'img[src]': attrNode('https://img.test/3.jpg')
    }
  });
  const badCard = makeNode({ map: { 'a[href*="/video/"], a[href*="/note/"]': attrNode('/user/abc') } });
  const root = { querySelectorAll: (css) => (css === '[data-e2e="user-post-item"]' ? [card1, card2, badCard] : []) };
  const recs = parser.scanDOM(root);
  assert.equal(recs.length, 2);
  assert.equal(recs[0].aweme_id, '7300000000000000001');
  assert.equal(recs[0].desc, '红烧肉教程');
  assert.equal(recs[0].author_name, '小王');
  assert.equal(recs[0].cover_url, 'https://img.test/1.jpg');
  assert.equal(recs[0].create_time, 0);
  assert.equal(recs[0].duration, 0);
  assert.equal(recs[0].share_url, 'https://www.douyin.com/video/7300000000000000001');
  assert.equal(recs[1].aweme_id, '7300000000000000003');
  assert.equal(recs[1].desc, '图文标题');
  assert.deepEqual(plain(parser.scanDOM(null)), []);
  assert.deepEqual(plain(parser.scanDOM({})), []);
});

test('endpoints: URL 匹配、喜欢页白名单、验证信号判断', () => {
  const ctx = loadClassic(['collector/endpoints.js']);
  const ep = ctx.DYL.endpoints;
  assert.equal(ep.matchUrl('https://www.douyin.com/aweme/v1/web/aweme/favorite/?count=20'), 'favorite');
  assert.equal(ep.matchUrl('https://www.douyin.com/aweme/v1/web/aweme/detail/?aweme_id=1'), 'detail');
  assert.equal(ep.matchUrl('https://www.douyin.com/aweme/v1/web/other/'), '');
  assert.equal(ep.isLikePage('https://www.douyin.com/user/MS4wLjAB?showTab=like'), true);
  assert.equal(ep.isLikePage('https://www.douyin.com/user/self?showTab=like'), true);
  assert.equal(ep.isLikePage('https://www.douyin.com/like/'), true);
  assert.equal(ep.isLikePage('https://www.douyin.com/user/MS4wLjAB'), false);
  assert.equal(ep.isLikePage('https://www.douyin.com/?recommend=1'), false);
  assert.equal(ep.isLikePage('https://evil.test/user/x?showTab=like'), false);
  assert.equal(ep.isLikePage('not a url'), false);
  assert.equal(ep.isVerifyPayload({ status_code: 0, aweme_list: [] }), false);
  assert.equal(ep.isVerifyPayload({ captcha: 'x' }), true);
  assert.equal(ep.isVerifyPayload({ status_code: 8, status_msg: 'verify' }), true);
  assert.equal(typeof ctx.DY_URL_PATTERNS, 'object');
  assert.ok(Array.isArray(ctx.DY_URL_PATTERNS) && ctx.DY_URL_PATTERNS.length >= 1);
});

test('hook.js: 旁听 fetch 命中 favorite，克隆后 postMessage，原响应照常返回且被透传', async () => {
  const messages = [];
  const payload = { status_code: 0, aweme_list: [{ aweme_id: '1' }] };
  const ctx = loadClassic(['collector/endpoints.js']);
  let originalCalls = 0;
  let cloneCalls = 0;
  ctx.window = ctx;
  ctx.postMessage = (msg) => messages.push(msg);
  ctx.fetch = function (input) {
    originalCalls += 1;
    return Promise.resolve({
      status: 200,
      ok: true,
      clone() { cloneCalls += 1; return { json: () => Promise.resolve(payload) }; },
      url: String(input)
    });
  };
  ctx.XMLHttpRequest = undefined;
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'collector/hook.js'), 'utf8'), ctx, { filename: 'collector/hook.js' });
  assert.equal(ctx.__DYL_HOOK_LOADED__, true);
  const resp = await ctx.fetch('https://www.douyin.com/aweme/v1/web/aweme/favorite/?count=10', { method: 'GET' });
  assert.equal(resp.status, 200, '原响应必须透传给页面');
  assert.equal(originalCalls, 1);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(cloneCalls, 1);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].source, 'DYL_HOOK');
  assert.equal(messages[0].type, 'DY_RAW');
  assert.equal(messages[0].name, 'favorite');
  assert.deepEqual(messages[0].payload, payload);
  assert.deepEqual(ctx.__DYL_LAST__.payload, payload);
  // 非匹配 URL 不处理
  const messagesBefore = messages.length;
  await ctx.fetch('https://www.douyin.com/other', {});
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(messages.length, messagesBefore);
  // 非 2xx 发出错误信号
  ctx.fetch = () => Promise.resolve({ status: 403, clone() { throw new Error('should not clone when >=400'); }, url: 'https://www.douyin.com/aweme/v1/web/aweme/favorite/' });
  vm.runInContext('window.__DYL_HOOK_LOADED__ = false;', ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'collector/hook.js'), 'utf8'), ctx, { filename: 'collector/hook.js' });
  await ctx.fetch('https://www.douyin.com/aweme/v1/web/aweme/favorite/');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(messages[messages.length - 1].status, 403);
  assert.equal(messages[messages.length - 1].payload, null);
});

test('hook.js: 包装 fetch 内部异常被吞掉，不影响页面原请求', async () => {
  const ctx = loadClassic(['collector/endpoints.js']);
  ctx.window = ctx;
  ctx.postMessage = () => { throw new Error('boom'); };
  ctx.fetch = () => Promise.resolve({ status: 200, clone() { return { json: () => Promise.resolve({ aweme_list: [] }) }; } });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'collector/hook.js'), 'utf8'), ctx, { filename: 'collector/hook.js' });
  const resp = await ctx.fetch('https://www.douyin.com/aweme/v1/web/aweme/favorite/');
  assert.equal(resp.status, 200);
  // XHR 包装后仍可 open/send
  class FakeXHR {
    open() { this.opened = true; }
    send() { this.sent = true; }
    addEventListener() {}
  }
  ctx.XMLHttpRequest = FakeXHR;
  vm.runInContext('window.__DYL_HOOK_LOADED__ = false;', ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'collector/hook.js'), 'utf8'), ctx, { filename: 'collector/hook.js' });
  const xhr = new ctx.XMLHttpRequest();
  xhr.open('GET', 'https://www.douyin.com/aweme/v1/web/aweme/favorite/');
  xhr.send();
  assert.equal(xhr.opened, true);
  assert.equal(xhr.sent, true);
});

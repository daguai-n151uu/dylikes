import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { resetDB, makeRecord } from './helpers.js';
import { loadClassic } from './classic.js';
import { handleMessage } from '../background.js';
import { putVideos, getJob, getMeta, saveJob, queryVideos } from '../store/db.js';

let sched;
const transport = (msg) => handleMessage(msg, { tab: { id: 1 } });

beforeEach(async () => {
  await resetDB();
  const ctx = loadClassic(['collector/scheduler.js']);
  sched = ctx.DYL.scheduler;
  sched.reset();
  sched.configure({ transport });
});

function ids(prefix, n) {
  return Array.from({ length: n }, (_, i) => makeRecord({ aweme_id: `${prefix}${String(i).padStart(3, '0')}` }));
}

test('scheduler: 正常采集→连续 30 条 existing 自动 done，计数与 jobs/meta 落盘', async () => {
  let s = await sched.start();
  assert.equal(s.state, 'running');
  const r1 = await sched.submitBatch(ids('20', 5));
  assert.deepEqual({ inserted: r1.inserted, existing: r1.existing, failed: r1.failed }, { inserted: 5, existing: 0, failed: 0 });
  assert.equal(sched.getState().inserted, 5);
  assert.equal(sched.getState().processed, 5);
  const r2 = await sched.submitBatch(ids('20', 5));
  assert.equal(r2.inserted, 0);
  assert.equal(r2.existing, 5);
  assert.equal(r2.done, false);
  for (let i = 0; i < 5; i++) await sched.submitBatch(ids('20', 5)); // 累计 30 条 existing
  const st = sched.getState();
  assert.equal(st.existing, 30);
  assert.equal(st.consecutiveExisting, 30);
  assert.equal(st.state, 'done');
  const job = await getJob('sync');
  assert.equal(job.state, 'done');
  assert.equal(job.inserted, 5);
  assert.equal(job.existing, 30);
  const lastSync = await getMeta('lastSync');
  assert.equal(lastSync.inserted, 5);
  const { total } = await queryVideos({});
  assert.equal(total, 5);
});

test('scheduler: existing 后又出现新记录 → anomaly 标记并继续深扫，不提前停', async () => {
  await sched.start();
  await putVideos(ids('30', 10)); // 预置 10 条已存在
  const r1 = await sched.submitBatch(ids('30', 10));
  assert.equal(r1.existing, 10);
  assert.equal(sched.getState().anomaly, false);
  // 异常排序：existing 后混入新记录
  const mixed = [makeRecord({ aweme_id: '30999' }), ...ids('30', 3)];
  const r2 = await sched.submitBatch(mixed);
  assert.equal(r2.inserted, 1);
  assert.equal(sched.getState().anomaly, true);
  assert.equal(sched.getState().state, 'running');
  // 继续出现大量 existing 也不提前 done
  for (let i = 0; i < 4; i++) await sched.submitBatch(ids('30', 10));
  const st = sched.getState();
  assert.ok(st.consecutiveExisting >= 30);
  assert.equal(st.state, 'running');
  assert.equal((await getJob('sync')).state, 'running');
});

test('scheduler: 验证信号/手动暂停 → paused + lastError；resume 保留计数继续', async () => {
  await sched.start();
  await sched.submitBatch(ids('40', 3));
  await sched.pause('检测到验证，请手动完成后点继续');
  let st = sched.getState();
  assert.equal(st.state, 'paused');
  assert.match(st.error, /验证/);
  const job = await getJob('sync');
  assert.equal(job.state, 'paused');
  assert.match((await getMeta('lastError')).message, /验证/);
  // 暂停期间提交不写库
  const skipped = await sched.submitBatch([makeRecord({ aweme_id: '40999' })]);
  assert.equal(skipped.skipped, true);
  assert.equal((await queryVideos({})).total, 3);
  // 恢复
  st = await sched.resume();
  assert.equal(st.state, 'running');
  assert.equal(st.error, '');
  assert.equal(st.inserted, 3);
  const r = await sched.submitBatch([makeRecord({ aweme_id: '40999' })]);
  assert.equal(r.inserted, 1);
  assert.equal((await queryVideos({})).total, 4);
});

test('scheduler: 连续空响应两次 → 自动 paused 并写明原因', async () => {
  await sched.start();
  const e1 = await sched.submitBatch([]);
  assert.equal(e1.empty, true);
  assert.equal(sched.getState().state, 'running');
  await sched.submitBatch([]);
  assert.equal(sched.getState().state, 'paused');
  assert.match(sched.getState().error, /空响应/);
  assert.match((await getMeta('lastError')).message, /空响应/);
});

test('scheduler: 第二个标签页 observer 状态不提交；原标签页心跳过期后可接管', async () => {
  await sched.start();
  const ctx2 = loadClassic(['collector/scheduler.js']);
  const s2 = ctx2.DYL.scheduler;
  s2.configure({ transport: (msg) => handleMessage(msg, { tab: { id: 2 } }) });
  const st2 = await s2.start();
  assert.equal(st2.state, 'running');
  assert.equal(s2.getMode(), 'observer');
  const skipped = await s2.submitBatch([makeRecord({ aweme_id: '50999' })]);
  assert.equal(skipped.skipped, true);
  assert.equal((await queryVideos({})).total, 0);
  // tab1 心跳过期后，tab2 可接管
  const job = await getJob('sync');
  await saveJob({ ...job, heartbeat_at: Date.now() - 61000 });
  const ctx3 = loadClassic(['collector/scheduler.js']);
  const s3 = ctx3.DYL.scheduler;
  s3.configure({ transport: (msg) => handleMessage(msg, { tab: { id: 2 } }) });
  await s3.start();
  assert.equal(s3.getMode(), 'owner');
  const r = await s3.submitBatch([makeRecord({ aweme_id: '50999' })]);
  assert.equal(r.inserted, 1);
});

test('scheduler: 消息通道异常时进入 paused/error 并提示，不静默失败', async () => {
  sched.configure({ transport: () => Promise.reject(new Error('offline')) });
  const st = await sched.start();
  assert.equal(st.state, 'error');
  assert.match(st.error, /offline/);
  sched.configure({ transport });
  await sched.start();
  sched.configure({ transport: () => Promise.reject(new Error('db broken')) });
  const r = await sched.submitBatch([makeRecord({ aweme_id: '60999' })]);
  assert.equal(r.failed, 1);
  assert.equal(sched.getState().state, 'paused');
  assert.match(sched.getState().error, /db broken/);
});

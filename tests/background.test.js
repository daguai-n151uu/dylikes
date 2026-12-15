import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { resetDB, makeRecord } from './helpers.js';
import { handleMessage } from '../background.js';
import { getJob, saveJob, getMeta, queryVideos, getRules } from '../store/db.js';

beforeEach(async () => { await resetDB(); });

const tab1 = { tab: { id: 1 } };
const tab2 = { tab: { id: 2 } };

test('background: START_JOB 首个标签页成为 owner 并写入默认规则', async () => {
  const res = await handleMessage({ type: 'START_JOB', id: 'sync' }, tab1);
  assert.equal(res.mode, 'owner');
  assert.equal(res.job.state, 'running');
  assert.equal(res.job.owner, 1);
  assert.equal((await getJob('sync')).state, 'running');
  assert.equal((await getRules()).length, 13);
});

test('background: 第二个标签页只观察不重复提交（P23 任务互斥）', async () => {
  await handleMessage({ type: 'START_JOB', id: 'sync' }, tab1);
  const res2 = await handleMessage({ type: 'START_JOB', id: 'sync' }, tab2);
  assert.equal(res2.mode, 'observer');
  // tab2 提交被忽略
  const sub2 = await handleMessage({ type: 'SUBMIT_BATCH', id: 'sync', records: [makeRecord({ aweme_id: '11001' })] }, tab2);
  assert.equal(sub2.ignored, true);
  assert.equal((await queryVideos({})).total, 0);
  // tab1 提交正常
  const sub1 = await handleMessage({ type: 'SUBMIT_BATCH', id: 'sync', records: [makeRecord({ aweme_id: '11001' })] }, tab1);
  assert.equal(sub1.inserted, 1);
  assert.deepEqual(sub1.results, ['inserted']);
  assert.equal((await queryVideos({})).total, 1);
});

test('background: 心跳过期 >60s 视为孤儿任务，新标签页接管续跑（P05）', async () => {
  await handleMessage({ type: 'START_JOB', id: 'sync' }, tab1);
  await handleMessage({ type: 'SUBMIT_BATCH', id: 'sync', records: [makeRecord({ aweme_id: '12001' })] }, tab1);
  const job = await getJob('sync');
  job.heartbeat_at = Date.now() - 61000;
  job.inserted = 7;
  await saveJob(job);
  const res = await handleMessage({ type: 'START_JOB', id: 'sync' }, tab2);
  assert.equal(res.mode, 'owner');
  assert.equal(res.job.owner, 2);
  assert.equal(res.job.inserted, 7, '接管应保留累计计数');
  job.heartbeat_at = Date.now() - 61000;
  await saveJob({ ...job, owner: 1 });
  const res3 = await handleMessage({ type: 'START_JOB', id: 'sync' }, tab2);
  assert.equal(res3.mode, 'owner');
});

test('background: SAVE_JOB 落盘并写 lastSync / lastError，done 后重新开始会清零计数', async () => {
  await handleMessage({ type: 'START_JOB', id: 'sync' }, tab1);
  const running = { id: 'sync', type: 'sync', state: 'running', processed: 5, inserted: 2, existing: 3, failed: 0, last_aweme_id: '1', heartbeat_at: Date.now(), error: '', consecutiveExisting: 3, anomaly: false, owner: 1 };
  // 暂停写 lastError
  await handleMessage({ type: 'SAVE_JOB', id: 'sync', job: { ...running, state: 'paused', error: '检测到验证' } }, tab1);
  assert.equal((await getJob('sync')).state, 'paused');
  assert.equal((await getMeta('lastError')).message, '检测到验证');
  // 完成后写 lastSync
  await handleMessage({ type: 'SAVE_JOB', id: 'sync', job: { ...running, state: 'done' } }, tab1);
  const job = await getJob('sync');
  assert.equal(job.state, 'done');
  const lastSync = await getMeta('lastSync');
  assert.equal(lastSync.inserted, 2);
  assert.equal(lastSync.existing, 3);
  assert.ok(lastSync.at > 0);
  // 新一轮 start 清空计数
  const res = await handleMessage({ type: 'START_JOB', id: 'sync' }, tab1);
  assert.equal(res.mode, 'owner');
  assert.equal(res.job.inserted, 0);
  assert.equal(res.job.processed, 0);
  assert.equal(res.job.state, 'running');
});

test('background: RESUME_JOB 从暂停恢复并保留计数；GET/SET_META 与未知消息', async () => {
  await handleMessage({ type: 'START_JOB', id: 'sync' }, tab1);
  await saveJob({ id: 'sync', type: 'sync', state: 'paused', processed: 4, inserted: 2, existing: 2, failed: 0, last_aweme_id: '9', heartbeat_at: 1, error: '手动暂停', consecutiveExisting: 2, anomaly: false, owner: 1 });
  const res = await handleMessage({ type: 'RESUME_JOB', id: 'sync' }, tab1);
  assert.equal(res.mode, 'owner');
  assert.equal(res.job.state, 'running');
  assert.equal(res.job.inserted, 2);
  assert.equal(res.job.error, '');
  assert.equal((await handleMessage({ type: 'SET_META', key: 'k', value: { a: 1 } })).ok, true);
  assert.deepEqual((await handleMessage({ type: 'GET_META', key: 'k' })).value, { a: 1 });
  assert.match((await handleMessage({ type: 'NOPE' })).error, /未知消息类型/);
  assert.equal((await handleMessage({ type: 'OPEN_PAGE', page: 'evil' })).ok, false);
});

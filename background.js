/**
 * MV3 service worker：消息路由、打开扩展页、唯一写扩展源 IndexedDB 的通道（P01）。
 */
import * as db from './store/db.js';
import { ensureDefaultRules } from './classifier/rules.js';

const LOCK_MS = 60000;

function defaultJob() {
  return {
    id: 'sync', type: 'sync', state: 'idle', processed: 0, inserted: 0, existing: 0, failed: 0,
    last_aweme_id: '', heartbeat_at: 0, error: '', consecutiveExisting: 0, anomaly: false, owner: null
  };
}

function tabIdOf(sender) {
  return sender && sender.tab && sender.tab.id != null ? sender.tab.id : null;
}

async function handleStart(msg, sender) {
  const tabId = tabIdOf(sender);
  const now = Date.now();
  let job = await db.getJob('sync');
  const fresh = job && job.state === 'running' && now - (job.heartbeat_at || 0) <= LOCK_MS;
  if (fresh && job.owner != null && job.owner !== tabId) {
    return { mode: 'observer', job };
  }
  if (!job) job = defaultJob();
  if (job.state === 'done' || job.state === 'idle' || job.state === 'error' || !job.state) {
    job = { ...defaultJob(), owner: tabId };
  }
  job = { ...job, state: 'running', owner: tabId, heartbeat_at: now, error: '' };
  await db.saveJob(job);
  return { mode: 'owner', job };
}

async function handleResume(msg, sender) {
  const job = await db.getJob('sync');
  if (!job) return { mode: 'idle', job: defaultJob() };
  if (job.state === 'paused') {
    const next = { ...job, state: 'running', owner: tabIdOf(sender), heartbeat_at: Date.now(), error: '' };
    await db.saveJob(next);
    return { mode: 'owner', job: next };
  }
  return handleStart(msg, sender);
}

async function handleSubmit(msg, sender) {
  const records = Array.isArray(msg.records) ? msg.records : [];
  const tabId = tabIdOf(sender);
  const now = Date.now();
  let job = await db.getJob('sync');
  if (job && job.state === 'running' && now - (job.heartbeat_at || 0) <= LOCK_MS
    && job.owner != null && job.owner !== tabId) {
    return { ignored: true, inserted: 0, existing: 0, failed: 0, job };
  }
  const res = await db.putVideos(records);
  if (job) {
    const last = records[records.length - 1];
    job = {
      ...job,
      heartbeat_at: now,
      last_aweme_id: last && last.aweme_id != null ? String(last.aweme_id) : job.last_aweme_id
    };
    await db.saveJob(job);
  }
  return { inserted: res.inserted, existing: res.existing, failed: res.failed, results: res.results, job };
}

async function handleSaveJob(msg) {
  const job = msg.job && typeof msg.job === 'object' ? msg.job : null;
  if (!job) return { ok: false, error: 'missing job' };
  await db.saveJob(job);
  const now = Date.now();
  if (job.state === 'running' || job.state === 'done' || job.state === 'paused') {
    await db.setMeta('lastSync', {
      at: now, inserted: job.inserted || 0, existing: job.existing || 0, failed: job.failed || 0
    });
  }
  if (job.state === 'paused' && job.error) {
    await db.setMeta('lastError', { message: String(job.error), at: now });
  }
  return { ok: true };
}

const ALLOWED_PAGES = ['board', 'insights'];

async function openPage(page) {
  if (!ALLOWED_PAGES.includes(page)) return { ok: false, error: '不允许打开的页面' };
  if (typeof chrome === 'undefined' || !chrome.tabs || !chrome.runtime) {
    return { ok: false, error: '当前环境不支持打开扩展页' };
  }
  await chrome.tabs.create({ url: chrome.runtime.getURL(`ui/${page}.html`) });
  return { ok: true };
}

/**
 * 统一消息入口（导出便于 Node 单测）。
 * @param {object} msg
 * @param {object} [sender]
 * @returns {Promise<object>}
 */
export async function handleMessage(msg, sender = {}) {
  const type = msg && msg.type;
  switch (type) {
    case 'START_JOB': {
      const res = await handleStart(msg, sender);
      if (res.mode === 'owner') await ensureDefaultRules();
      return res;
    }
    case 'RESUME_JOB': {
      const res = await handleResume(msg, sender);
      if (res.mode === 'owner') await ensureDefaultRules();
      return res;
    }
    case 'SUBMIT_BATCH':
      return handleSubmit(msg, sender);
    case 'SAVE_JOB':
      return handleSaveJob(msg);
    case 'GET_JOB':
      return { job: await db.getJob(msg.id || 'sync') };
    case 'GET_META':
      return { value: await db.getMeta(String(msg.key)) };
    case 'SET_META':
      await db.setMeta(String(msg.key), msg.value);
      return { ok: true };
    case 'SEED_DEFAULTS':
      return { rules: (await ensureDefaultRules()).length };
    case 'OPEN_PAGE':
      return openPage(msg.page);
    default:
      return { error: `未知消息类型：${type}` };
  }
}

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    handleMessage(msg, sender).then(sendResponse, (err) => {
      console.error('[DYL] background 消息处理失败', err);
      sendResponse({ error: String(err && err.message ? err.message : err) });
    });
    return true;
  });
  const seed = () => ensureDefaultRules().catch((e) => console.warn('[DYL] 初始化默认规则失败', e));
  if (chrome.runtime.onInstalled) chrome.runtime.onInstalled.addListener(seed);
  if (chrome.runtime.onStartup) chrome.runtime.onStartup.addListener(seed);
}

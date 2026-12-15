/**
 * 弹窗：记录数、总开关、自动同步开关、导出/导入入口。
 */
import * as db from '../store/db.js';
import { toCSV, download } from '../exporter/csv.js';
import { toBackup } from '../exporter/json.js';

const $ = (id) => document.getElementById(id);

function setMsg(text, isErr) {
  const el = $('msg');
  el.textContent = text;
  el.className = `msg${isErr ? ' err' : ''}`;
}

function dateStamp() {
  return new Date().toISOString().slice(0, 10);
}

function openPage(page) {
  chrome.tabs.create({ url: chrome.runtime.getURL(`ui/${page}.html`) });
  window.close();
}

async function refresh() {
  try {
    const stats = await db.getStats();
    $('count').textContent = `${stats.total} 条记录`;
    $('coverage').textContent = stats.total ? `分类覆盖率 ${(stats.coverage * 100).toFixed(1)}%（未分类 ${stats.uncategorized} 条）` : '还没有采集到数据';
  } catch (err) {
    console.warn('[DYL] 读取统计失败', err);
    $('count').textContent = '0 条记录';
    $('coverage').textContent = '读取本地数据失败，请打开看板排查';
  }
}

async function loadSettings() {
  const s = (await db.getMeta('settings')) || {};
  $('master').checked = s.masterEnabled !== false;
  $('auto').checked = s.autoSync !== false;
}

async function saveSettings(patch) {
  try {
    const cur = (await db.getMeta('settings')) || {};
    await db.setMeta('settings', { ...cur, ...patch });
    setMsg('已保存（喜欢页 5 秒内生效）');
  } catch (err) {
    setMsg(`保存失败：${err && err.message ? err.message : err}`, true);
  }
}

async function exportCsv() {
  try {
    const { items } = await db.queryVideos({});
    download(`dylikes-${dateStamp()}.csv`, toCSV(items), 'text/csv;charset=utf-8');
    setMsg(`已导出 CSV（${items.length} 条）`);
  } catch (err) {
    setMsg(`导出 CSV 失败：${err && err.message ? err.message : err}`, true);
  }
}

async function exportJson() {
  try {
    const b = await db.exportAll();
    const text = JSON.stringify(toBackup(b.videos, b.rules, b.tombstones, b.meta), null, 2);
    download(`dylikes-backup-${dateStamp()}.json`, text, 'application/json;charset=utf-8');
    setMsg(`已导出 JSON 备份（${b.videos.length} 条，不含 API Key）`);
  } catch (err) {
    setMsg(`导出 JSON 失败：${err && err.message ? err.message : err}`, true);
  }
}

async function handleImportFile() {
  const input = $('import-file');
  const file = input.files && input.files[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    if (!confirm('导入将覆盖当前全部数据（记录/规则/墓碑/设置），且不可恢复。确定继续？')) return;
    const res = await db.importAll(parsed);
    if (!res.ok) setMsg(res.error || '导入失败', true);
    else { setMsg('导入成功，数据已覆盖恢复'); await refresh(); await loadSettings(); }
  } catch (err) {
    setMsg(`导入失败：${err && err.message ? err.message : err}`, true);
  } finally {
    input.value = '';
  }
}

function bind() {
  $('open-board').addEventListener('click', () => openPage('board'));
  $('open-insights').addEventListener('click', () => openPage('insights'));
  $('master').addEventListener('change', (e) => saveSettings({ masterEnabled: e.target.checked }));
  $('auto').addEventListener('change', (e) => saveSettings({ autoSync: e.target.checked }));
  $('export-csv').addEventListener('click', exportCsv);
  $('export-json').addEventListener('click', exportJson);
  $('import-json').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', handleImportFile);
}

bind();
refresh();
loadSettings().catch((err) => setMsg(`读取设置失败：${err && err.message ? err.message : err}`, true));

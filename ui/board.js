/**
 * 检索看板（S2）：分类侧栏、搜索、筛选/排序、卡片墙、随机回看、改分类、墓碑删除。
 */
import * as db from '../store/db.js';
import { ensureDefaultRules } from '../classifier/rules.js';
import { toCSV, download } from '../exporter/csv.js';
import { mountDrawers } from './drawers.js';

const PAGE = 100;
const $ = (id) => document.getElementById(id);
const TYPE_LABEL = { video: '视频', image: '图集', live_photo: '实况' };
const SOURCE_LABEL = { manual: '手动', rule: '规则', ai: 'AI', none: '未分类' };
const SEG_LABEL = { recent: '最近 1/3', mid: '中期 1/3', early: '最早 1/3' };
const BUCKETS = ['<15s', '15-60s', '1-3min', '>3min'];

const state = { query: {}, offset: 0, total: 0, done: false, loading: false, rules: [], stats: null };
let drawers = null;

// ---- 封面串行限速队列（并发 1，间隔 ≥70ms，失败占位不重试）----
const coverQueue = [];
let coverBusy = false;
function coverFallback(img, text) {
  const div = document.createElement('div');
  div.className = 'cover cover-fallback';
  div.textContent = text;
  img.replaceWith(div);
}
function pumpCovers() {
  if (coverBusy) return;
  const job = coverQueue.shift();
  if (!job) return;
  coverBusy = true;
  const finish = () => { coverBusy = false; setTimeout(pumpCovers, 70); };
  if (!job.url) { coverFallback(job.img, '无封面'); finish(); return; }
  job.img.onload = finish;
  job.img.onerror = () => { coverFallback(job.img, '封面加载失败'); finish(); };
  job.img.src = job.url;
}
function enqueueCover(img, url) {
  coverQueue.push({ img, url });
  pumpCovers();
}

function openVideo(v) {
  window.open(v.share_url || `https://www.douyin.com/video/${v.aweme_id}`, '_blank', 'noopener');
}
function fmtDate(sec) {
  return sec > 0 ? new Date(sec * 1000).toLocaleDateString() : '时间未知';
}
function dateStamp() {
  return new Date().toISOString().slice(0, 10);
}

function setQuery(patch) {
  for (const [k, v] of Object.entries(patch)) {
    if (v === '' || v == null) delete state.query[k];
    else state.query[k] = v;
  }
  reload();
}

// ---- 侧栏 ----
function renderSidebar(stats) {
  const list = $('cat-list');
  list.replaceChildren();
  const mkItem = (name, count, color) => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.className = `cat-item${(state.query.category || '') === (name || '') ? ' active' : ''}`;
    const dot = document.createElement('span');
    dot.className = 'cat-dot';
    dot.style.background = color;
    const label = document.createElement('span');
    label.className = 'name';
    label.textContent = name ? (name === 'uncategorized' ? '未分类' : name) : '全部';
    const cnt = document.createElement('span');
    cnt.className = 'count';
    cnt.textContent = String(count);
    btn.append(dot, label, cnt);
    btn.onclick = () => setQuery({ category: name && name !== state.query.category ? name : '' });
    li.append(btn);
    list.append(li);
  };
  mkItem('', stats.total, 'var(--muted)');
  for (const c of stats.byCategory) mkItem(c.name, c.count, c.color);
}

function renderFilters() {
  const host = $('filters');
  host.replaceChildren();
  const mkSelect = (label, key, options) => {
    const sel = document.createElement('select');
    sel.title = label;
    sel.append(new Option(`${label}：全部`, ''));
    for (const [val, text] of options) sel.append(new Option(text, val));
    sel.value = state.query[key] || '';
    sel.onchange = () => setQuery({ [key]: sel.value });
    host.append(sel);
  };
  mkSelect('类型', 'mediaType', Object.entries(TYPE_LABEL));
  mkSelect('年份', 'year', (state.stats?.byYear || []).map((y) => [String(y.year), `${y.year} 年`]));
  mkSelect('时长', 'durationBucket', BUCKETS.map((b) => [b, b]));
  mkSelect('时段', 'segment', Object.entries(SEG_LABEL));
  const chips = document.createElement('div');
  chips.className = 'chips';
  const names = { category: '分类', author: '作者', tag: '标签', keyword: '搜索' };
  for (const key of Object.keys(names)) {
    if (!state.query[key]) continue;
    const chip = document.createElement('button');
    chip.className = 'chip';
    chip.textContent = `${names[key]}：${state.query[key]} ×`;
    chip.onclick = () => setQuery({ [key]: '' });
    chips.append(chip);
  }
  host.append(chips);
}

function renderSummary() {
  const parts = [`共 ${state.total} 条`];
  if (state.stats && state.stats.total > 0) parts.push(`分类覆盖率 ${(state.stats.coverage * 100).toFixed(1)}%`);
  if (state.loading) parts.push('加载中…');
  $('summary').textContent = parts.join(' · ');
}

function renderEmpty() {
  const box = $('empty');
  if (state.total > 0) { box.classList.add('hidden'); return; }
  box.replaceChildren();
  const p = document.createElement('p');
  p.textContent = state.stats && state.stats.total === 0
    ? '还没有数据：请打开抖音「喜欢」页（https://www.douyin.com/user/…?showTab=like）并向下滚动，悬浮球显示采集进度；也可在弹窗确认采集总开关已打开。'
    : '当前筛选没有结果，试试清除筛选。';
  const btn = document.createElement('button');
  btn.textContent = '清除全部筛选';
  btn.onclick = clearFilters;
  box.append(p, btn);
  box.classList.remove('hidden');
}

// ---- 卡片 ----
function makeCard(v) {
  const card = document.createElement('article');
  card.className = 'card';

  const coverWrap = document.createElement('div');
  coverWrap.className = 'cover-wrap';
  const img = document.createElement('img');
  img.className = 'cover';
  img.loading = 'lazy';
  img.alt = '';
  img.referrerPolicy = 'no-referrer';
  coverWrap.append(img);
  coverWrap.onclick = () => openVideo(v);
  enqueueCover(img, v.cover_url);

  const title = document.createElement('h3');
  title.className = 'title';
  title.textContent = v.desc || '（无标题）';
  title.title = v.desc || '';
  title.onclick = () => openVideo(v);

  const meta = document.createElement('div');
  meta.className = 'meta';
  const authorBtn = document.createElement('button');
  authorBtn.className = 'linklike';
  authorBtn.textContent = v.author_name || '未知作者';
  authorBtn.title = '按该作者筛选';
  authorBtn.onclick = () => setQuery({ author: v.author_uid || v.author_name });
  const date = document.createElement('span');
  date.className = 'muted';
  date.textContent = fmtDate(v.create_time);
  const badge = document.createElement('span');
  badge.className = `badge src-${v.source || 'none'}`;
  badge.textContent = SOURCE_LABEL[v.source] || v.source || '未分类';
  meta.append(authorBtn, date, badge);

  const tags = document.createElement('div');
  tags.className = 'tags';
  for (const t of v.tags || []) {
    const tb = document.createElement('button');
    tb.className = 'tag';
    tb.textContent = `#${t}`;
    tb.title = '按该标签筛选';
    tb.onclick = () => setQuery({ tag: t });
    tags.append(tb);
  }
  for (const h of (v.hashtags || []).filter((x) => !(v.tags || []).includes(x)).slice(0, 3)) {
    const s = document.createElement('span');
    s.className = 'hashtag muted';
    s.textContent = `#${h}`;
    tags.append(s);
  }

  const actions = document.createElement('div');
  actions.className = 'actions';
  const sel = document.createElement('select');
  sel.className = 'cat-select';
  sel.title = '改分类（标记为手动）';
  const catNames = ['uncategorized'];
  for (const r of state.rules) if (r.name && !catNames.includes(r.name)) catNames.push(r.name);
  if (v.category && !catNames.includes(v.category)) catNames.push(v.category);
  for (const n of catNames) sel.append(new Option(n === 'uncategorized' ? '未分类' : n, n));
  sel.value = v.category || 'uncategorized';
  sel.onchange = async () => {
    if (sel.value === v.category) return;
    try {
      await db.updateVideo(v.aweme_id, { category: sel.value, source: 'manual' });
      await reload();
    } catch (err) {
      console.warn('[DYL] 改分类失败', err);
      alert(`改分类失败：${err && err.message ? err.message : err}`);
    }
  };
  const del = document.createElement('button');
  del.className = 'danger';
  del.textContent = '删除';
  del.onclick = async () => {
    if (!confirm('确定删除该记录？删除后会写入墓碑，不会被再次采集。')) return;
    try {
      await db.deleteVideos([v.aweme_id]);
      await reload();
    } catch (err) {
      console.warn('[DYL] 删除失败', err);
      alert(`删除失败：${err && err.message ? err.message : err}`);
    }
  };
  actions.append(sel, del);
  card.append(coverWrap, title, meta, tags, actions);
  return card;
}

function appendCards(items) {
  const frag = document.createDocumentFragment();
  for (const v of items) frag.append(makeCard(v));
  $('cards').append(frag);
}

// ---- 数据加载 ----
async function loadStats() {
  state.stats = await db.getStats();
  renderSidebar(state.stats);
}

async function loadMore() {
  if (state.loading || state.done) return;
  state.loading = true;
  renderSummary();
  try {
    const res = await db.queryVideos({ ...state.query, offset: state.offset, limit: PAGE });
    state.total = res.total;
    state.offset += res.items.length;
    state.done = res.items.length < PAGE || state.offset >= res.total;
    appendCards(res.items);
    renderEmpty();
    $('load-more').textContent = state.done && state.total > 0 ? `已加载全部 ${state.total} 条` : '';
  } catch (err) {
    console.warn('[DYL] 加载视频失败', err);
    $('summary').textContent = `加载失败：${err && err.message ? err.message : err}`;
    state.done = true;
  } finally {
    state.loading = false;
    renderSummary();
  }
}

async function reload() {
  state.offset = 0;
  state.done = false;
  state.total = 0;
  $('cards').replaceChildren();
  $('load-more').textContent = '';
  await loadStats();
  renderFilters();
  await loadMore();
}

function clearFilters() {
  const sort = state.query.sort || 'like_desc';
  state.query = { sort };
  $('search').value = '';
  $('sort').value = sort;
  reload();
}

async function randomPick() {
  try {
    const { total } = await db.queryVideos({ ...state.query, limit: 1 });
    if (!total) { alert('当前筛选集没有记录'); return; }
    const { items } = await db.queryVideos({ ...state.query, offset: Math.floor(Math.random() * total), limit: 1 });
    if (items[0]) openVideo(items[0]);
  } catch (err) {
    alert(`随机回看失败：${err && err.message ? err.message : err}`);
  }
}

async function exportCsv() {
  try {
    const { items } = await db.queryVideos({ ...state.query });
    download(`dylikes-${dateStamp()}.csv`, toCSV(items), 'text/csv;charset=utf-8');
  } catch (err) {
    alert(`导出 CSV 失败：${err && err.message ? err.message : err}`);
  }
}

// ---- 主题 ----
async function applyTheme() {
  const settings = (await db.getMeta('settings')) || {};
  if (settings.theme) document.documentElement.dataset.theme = settings.theme;
  else delete document.documentElement.dataset.theme;
}
async function cycleTheme() {
  const settings = (await db.getMeta('settings')) || {};
  const order = ['', 'light', 'dark'];
  const next = order[(order.indexOf(settings.theme || '') + 1) % order.length];
  await db.setMeta('settings', { ...settings, theme: next });
  await applyTheme();
}

async function maybeShowBackupHint() {
  try {
    if (!state.stats || state.stats.total < 100) return;
    if (await db.getMeta('backupHintShown')) return;
    const box = $('backup-hint');
    box.replaceChildren();
    const text = document.createElement('span');
    text.textContent = `已采集 ${state.stats.total} 条：建议立即导出 JSON 备份（卸载扩展或清除浏览器数据会全部丢失）。`;
    const exp = document.createElement('button');
    exp.className = 'primary';
    exp.textContent = '立即导出备份';
    exp.onclick = () => drawers.openBackup();
    const ok = document.createElement('button');
    ok.textContent = '知道了';
    ok.onclick = async () => { await db.setMeta('backupHintShown', true); box.classList.add('hidden'); };
    box.append(text, exp, ok);
    box.classList.remove('hidden');
  } catch (err) {
    console.warn('[DYL] 备份提示失败', err);
  }
}

function bindEvents() {
  let timer = null;
  $('search').addEventListener('input', (e) => {
    clearTimeout(timer);
    const value = e.target.value.trim();
    timer = setTimeout(() => setQuery({ keyword: value }), 300);
  });
  $('sort').addEventListener('change', (e) => setQuery({ sort: e.target.value }));
  $('random-btn').addEventListener('click', randomPick);
  $('rules-btn').addEventListener('click', () => drawers.openRules());
  $('ai-btn').addEventListener('click', () => drawers.openAi());
  $('backup-btn').addEventListener('click', () => drawers.openBackup());
  $('tombs-btn').addEventListener('click', () => drawers.openTombs());
  $('export-csv').addEventListener('click', exportCsv);
  $('theme-btn').addEventListener('click', cycleTheme);
  $('clear-filters').addEventListener('click', clearFilters);
  window.addEventListener('scroll', () => {
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 600) loadMore();
  });
}

async function init() {
  try {
    const raw = sessionStorage.getItem('dyl.query');
    if (raw) {
      sessionStorage.removeItem('dyl.query');
      const preset = JSON.parse(raw);
      if (preset && typeof preset === 'object') state.query = { ...state.query, ...preset };
    }
  } catch (err) {
    console.warn('[DYL] 读取联动筛选失败', err);
  }
  await applyTheme();
  if (state.query.keyword) $('search').value = state.query.keyword;
  if (state.query.sort) $('sort').value = state.query.sort;
  await ensureDefaultRules();
  state.rules = await db.getRules();
  drawers = mountDrawers({
    drawer: $('drawer'),
    content: $('drawer-content'),
    closeBtn: $('drawer-close'),
    onChanged: async () => { state.rules = await db.getRules(); await reload(); }
  });
  bindEvents();
  await reload();
  maybeShowBackupHint();
}

init().catch((err) => {
  console.error('[DYL] 看板初始化失败', err);
  $('summary').textContent = `初始化失败：${err && err.message ? err.message : err}`;
});

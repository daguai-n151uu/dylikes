/**
 * 洞察面板（S3）：4 统计卡 + 7 图；点击图表元素 → sessionStorage 'dyl.query' → 新标签打开看板。
 */
import * as db from '../store/db.js';

const $ = (id) => document.getElementById(id);
const TYPE_LABEL = { video: '视频', image: '图集', live_photo: '实况' };
const SEG_KEYS = ['recent', 'mid', 'early'];
const SEG_LABELS = { recent: '最近 1/3', mid: '中期 1/3', early: '最早 1/3' };
const PALETTE = ['#e06666', '#6fa8dc', '#8e7cc3', '#f6b26b', '#93c47d', '#76a5af', '#c27ba0', '#3d85c6', '#e69138', '#a64d79', '#d5a6bd', '#b6d7a8', '#ea9999', '#9aa0a6', '#8a8f98'];

let charts = [];

function cssVar(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function jumpToBoard(query) {
  try {
    sessionStorage.setItem('dyl.query', JSON.stringify(query));
  } catch (err) {
    console.warn('[DYL] 写入联动筛选失败', err);
  }
  if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.create && chrome.runtime && chrome.runtime.getURL) {
    chrome.tabs.create({ url: chrome.runtime.getURL('ui/board.html') });
  } else {
    window.location.href = 'board.html';
  }
}

function makeChart(id, type, data, options) {
  const canvas = $(id);
  const chart = new Chart(canvas.getContext('2d'), {
    type,
    data,
    options: { responsive: true, maintainAspectRatio: false, ...options }
  });
  charts.push(chart);
  return chart;
}

function clickEl(chart, evt) {
  const els = chart.getElementsAtEventForMode(evt, 'nearest', { intersect: true }, false);
  return els.length ? els[0] : null;
}

function destroyCharts() {
  for (const c of charts) {
    try { c.destroy(); } catch (e) { /* ignore */ }
  }
  charts = [];
}

function renderCards(stats) {
  $('stat-total').textContent = String(stats.total);
  $('stat-coverage').textContent = `${(stats.coverage * 100).toFixed(1)}%`;
  const topCat = stats.byCategory[0];
  $('stat-top-cat').textContent = topCat ? `${topCat.name === 'uncategorized' ? '未分类' : topCat.name}（${topCat.count}）` : '—';
  const topAuthor = stats.topAuthors[0];
  $('stat-top-author').textContent = topAuthor ? `${topAuthor.name || topAuthor.uid}（${topAuthor.count}）` : '—';
}

function renderCharts(stats) {
  const fg = cssVar('--fg', '#1c1f23');
  const border = cssVar('--border', '#e3e6ea');
  const bg = cssVar('--bg', '#f5f6f8');
  const textColor = { color: fg };
  const legend = { labels: { color: fg } };

  // 1. 分类分布 环形图
  const cats = stats.byCategory;
  if (cats.length) {
    let c;
    c = makeChart('chart-category', 'doughnut', {
      labels: cats.map((x) => (x.name === 'uncategorized' ? '未分类' : x.name)),
      datasets: [{ data: cats.map((x) => x.count), backgroundColor: cats.map((x, i) => x.color || PALETTE[i % PALETTE.length]), borderColor: bg, borderWidth: 2 }]
    }, {
      plugins: { legend: { position: 'right', labels: { color: fg } } },
      onClick: (evt) => { const el = clickEl(c, evt); if (el) jumpToBoard({ category: cats[el.index].name }); }
    });
  }

  // 2. 兴趣漂移 三段堆叠条形图
  const catNames = cats.map((x) => x.name).filter((name) => SEG_KEYS.some((seg) => (stats.segments[seg].byCategory[name] || 0) > 0));
  if (catNames.length) {
    const colors = catNames.map((name, i) => (cats.find((x) => x.name === name)?.color) || PALETTE[i % PALETTE.length]);
    let c;
    c = makeChart('chart-drift', 'bar', {
      labels: SEG_KEYS.map((s) => SEG_LABELS[s]),
      datasets: catNames.map((name, i) => ({
        label: name === 'uncategorized' ? '未分类' : name,
        data: SEG_KEYS.map((seg) => stats.segments[seg].byCategory[name] || 0),
        backgroundColor: colors[i]
      }))
    }, {
      plugins: { legend }, legend,
      scales: {
        x: { stacked: true, ticks: textColor, grid: { color: border } },
        y: { stacked: true, beginAtZero: true, ticks: textColor, grid: { color: border } }
      },
      onClick: (evt) => {
        const el = clickEl(c, evt);
        if (!el) return;
        const name = catNames[el.datasetIndex];
        const seg = SEG_KEYS[el.index];
        if (name && seg) jumpToBoard({ category: name, segment: seg });
      }
    });
  }

  // 3. 作者 Top20 横向条形图
  const authors = stats.topAuthors;
  if (authors.length) {
    let c;
    c = makeChart('chart-authors', 'bar', {
      labels: authors.map((a) => a.name || a.uid),
      datasets: [{ label: '点赞数', data: authors.map((a) => a.count), backgroundColor: cssVar('--accent', '#fe2c55') }]
    }, {
      indexAxis: 'y', plugins: { legend: { display: false } },
      scales: { x: { beginAtZero: true, ticks: textColor, grid: { color: border } }, y: { ticks: { color: fg, autoSkip: false, font: { size: 11 } }, grid: { color: border } } },
      onClick: (evt) => { const el = clickEl(c, evt); if (el && authors[el.index]) jumpToBoard({ author: authors[el.index].uid }); }
    });
  }

  // 4. 内容年代 柱状图
  const years = stats.byYear;
  if (years.length) {
    let c;
    c = makeChart('chart-year', 'bar', {
      labels: years.map((y) => String(y.year)),
      datasets: [{ label: '发布年份', data: years.map((y) => y.count), backgroundColor: PALETTE[1] }]
    }, {
      plugins: { legend: { display: false } },
      scales: { x: { ticks: textColor, grid: { color: border } }, y: { beginAtZero: true, ticks: textColor, grid: { color: border } } },
      onClick: (evt) => { const el = clickEl(c, evt); if (el && years[el.index]) jumpToBoard({ year: years[el.index].year }); }
    });
  }

  // 5. 时长偏好 直方图（固定 4 桶）
  const durs = stats.byDuration;
  let cDur;
  cDur = makeChart('chart-duration', 'bar', {
    labels: durs.map((d) => d.bucket),
    datasets: [{ label: '条数', data: durs.map((d) => d.count), backgroundColor: PALETTE[2] }]
  }, {
    plugins: { legend: { display: false } },
    scales: { x: { ticks: textColor, grid: { color: border } }, y: { beginAtZero: true, ticks: textColor, grid: { color: border } } },
    onClick: (evt) => { const el = clickEl(cDur, evt); if (el && durs[el.index]) jumpToBoard({ durationBucket: durs[el.index].bucket }); }
  });

  // 6. 类型占比 环形图
  const types = stats.byMediaType;
  if (types.length) {
    let c;
    c = makeChart('chart-type', 'doughnut', {
      labels: types.map((t) => TYPE_LABEL[t.type] || t.type),
      datasets: [{ data: types.map((t) => t.count), backgroundColor: types.map((t, i) => PALETTE[i % PALETTE.length]), borderColor: bg, borderWidth: 2 }]
    }, {
      plugins: { legend: { position: 'right', labels: { color: fg } } },
      onClick: (evt) => { const el = clickEl(c, evt); if (el && types[el.index]) jumpToBoard({ mediaType: types[el.index].type }); }
    });
  }

  // 7. 话题标签 Top30 标签云（HTML 按钮流式布局）
  const cloud = $('tag-cloud');
  cloud.replaceChildren();
  const tags = stats.topHashtags;
  if (!tags.length) cloud.append(Object.assign(document.createElement('span'), { className: 'muted', textContent: '暂无话题标签' }));
  const maxCount = Math.max(1, ...tags.map((t) => t.count));
  for (const t of tags) {
    const btn = document.createElement('button');
    btn.className = 'tag-btn';
    btn.style.fontSize = `${12 + Math.round((t.count / maxCount) * 12)}px`;
    btn.append(document.createTextNode(`#${t.tag}`));
    const n = document.createElement('span');
    n.className = 'n';
    n.textContent = String(t.count);
    btn.append(n);
    btn.onclick = () => jumpToBoard({ tag: t.tag });
    cloud.append(btn);
  }
}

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
  await load();
}

async function load() {
  $('msg').textContent = '';
  try {
    const stats = await db.getStats();
    destroyCharts();
    renderCards(stats);
    if (stats.total === 0) {
      $('empty').classList.remove('hidden');
      $('tag-cloud').replaceChildren();
      return;
    }
    $('empty').classList.add('hidden');
    if (typeof Chart === 'undefined') {
      $('msg').textContent = '图表库未加载：缺少 vendor/chart.umd.min.js';
      return;
    }
    renderCharts(stats);
  } catch (err) {
    console.error('[DYL] 洞察面板加载失败', err);
    $('msg').textContent = `加载失败：${err && err.message ? err.message : err}`;
  }
}

$('theme-btn').addEventListener('click', cycleTheme);
applyTheme().catch((err) => console.warn('[DYL] 主题初始化失败', err)).finally(load);

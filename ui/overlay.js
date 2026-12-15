/**
 * 页面悬浮球（经典脚本，挂 globalThis.DYL.overlay）：Shadow DOM 隔离样式（P06）。
 */
(function () {
  const DYL = (globalThis.DYL = globalThis.DYL || {});
  const HOST_ID = 'dyl-overlay-host';
  let host = null;
  let shadow = null;
  let ball = null;
  let dot = null;
  let statsEl = null;
  let panel = null;
  let msgEl = null;
  let toggleBtn = null;
  let handlers = {};
  let stateObj = null;

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function build() {
    if (host) return;
    host = document.createElement('div');
    host.id = HOST_ID;
    shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = '.wrap{position:fixed;right:20px;bottom:20px;z-index:2147483647;font:13px/1.4 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;color:var(--fg,#1c1f23)}';
    shadow.appendChild(style);
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = chrome.runtime.getURL('ui/overlay.css');
        shadow.appendChild(link);
      }
    } catch (e) { console.warn('[DYL] 加载悬浮球样式失败', e); }

    const wrap = el('div', 'wrap');
    ball = el('button', 'ball');
    ball.type = 'button';
    ball.title = 'DYLikes 采集状态';
    dot = el('span', 'dot');
    statsEl = el('span', 'stats', 'DYLikes');
    ball.append(dot, statsEl);

    panel = el('div', 'panel hidden');
    msgEl = el('div', 'msg');
    const btns = el('div', 'btns');
    toggleBtn = el('button', 'btn primary', '开始');
    const boardBtn = el('button', 'btn', '打开看板');
    const insightsBtn = el('button', 'btn', '打开洞察');
    toggleBtn.type = boardBtn.type = insightsBtn.type = 'button';
    toggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof handlers.onToggle === 'function') handlers.onToggle();
    });
    boardBtn.addEventListener('click', () => { if (typeof handlers.onOpenBoard === 'function') handlers.onOpenBoard(); });
    insightsBtn.addEventListener('click', () => { if (typeof handlers.onOpenInsights === 'function') handlers.onOpenInsights(); });
    btns.append(toggleBtn, boardBtn, insightsBtn);
    panel.append(msgEl, btns);
    ball.addEventListener('click', () => panel.classList.toggle('hidden'));
    wrap.append(panel, ball);
    shadow.appendChild(wrap);
    (document.body || document.documentElement).appendChild(host);
  }

  function update(state) {
    stateObj = state || {};
    if (!statsEl) return;
    const st = stateObj.state || 'idle';
    const processed = stateObj.processed || 0;
    const inserted = stateObj.inserted || 0;
    const existing = stateObj.existing || 0;
    statsEl.textContent = `已采 ${processed} · 新增 ${inserted} · 跳过 ${existing}`;
    dot.className = `dot ${({ running: 'ok', done: 'done', paused: 'err', error: 'err' })[st] || 'idle'}`;
    let msg = '空闲';
    if (st === 'running') msg = stateObj.anomaly ? '采集中（检测到排序异常，已转全量深扫）…请向下滚动喜欢列表' : '采集中…请向下滚动喜欢列表，不要自动翻页';
    else if (st === 'done') msg = '采集完成';
    else if (st === 'paused' || st === 'error') msg = stateObj.error || '已暂停';
    msgEl.textContent = msg;
    msgEl.className = `msg${st === 'paused' || st === 'error' ? ' err' : ''}`;
    toggleBtn.textContent = st === 'running' ? '暂停' : (st === 'paused' ? '继续' : '开始');
  }

  function showError(message) {
    if (!msgEl) return;
    dot.className = 'dot err';
    msgEl.textContent = message;
    msgEl.className = 'msg err';
    panel.classList.remove('hidden');
  }

  function setVisible(v) {
    if (!host) return;
    host.style.display = v ? '' : 'none';
  }

  function mount(h) {
    handlers = h || {};
    build();
    setVisible(true);
    if (stateObj) update(stateObj);
  }

  function destroy() {
    if (host && host.parentNode) host.parentNode.removeChild(host);
    host = null; shadow = null; ball = null; dot = null; statsEl = null; panel = null; msgEl = null; toggleBtn = null;
  }

  DYL.overlay = { mount, update, showError, setVisible, destroy };
})();

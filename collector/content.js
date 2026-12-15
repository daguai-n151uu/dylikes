/**
 * 内容脚本（ISOLATED world，document_idle）：白名单校验、接收钩子消息、驱动调度器与悬浮球。
 * 不直接访问 IndexedDB，所有写库经 background 消息通道（P01）。
 */
(function () {
  const DYL = (globalThis.DYL = globalThis.DYL || {});
  const ep = DYL.endpoints;
  const parser = DYL.parser;
  const scheduler = DYL.scheduler;
  const overlay = DYL.overlay;
  if (!ep || !parser || !scheduler || !overlay) {
    console.warn('[DYL] 依赖脚本缺失，内容脚本未启动');
    return;
  }

  const DEFAULT_SETTINGS = {
    autoSync: true, syncIntervalMin: 5, masterEnabled: true,
    ai: { enabled: false, baseUrl: '', apiKey: '', model: '' }
  };
  const POLL_MS = 5000;
  const FALLBACK_DELAY_MS = 2000;

  let settings = DEFAULT_SETTINGS;
  let active = false;
  let started = false;
  let firstPayloadSeen = false;
  let fallbackTimer = null;
  let pollTimer = null;

  function send(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          if (chrome.runtime.lastError) resolve({ error: chrome.runtime.lastError.message });
          else resolve(res || {});
        });
      } catch (err) {
        resolve({ error: String(err && err.message ? err.message : err) });
      }
    });
  }

  async function getSettings() {
    const res = await send({ type: 'GET_META', key: 'settings' });
    const value = res && res.value && typeof res.value === 'object' ? res.value : {};
    return { ...DEFAULT_SETTINGS, ...value };
  }

  async function getMeta(key) {
    const res = await send({ type: 'GET_META', key });
    return res ? res.value : undefined;
  }

  function refreshOverlay() {
    if (active) overlay.update(scheduler.getState());
  }

  async function handleRaw(msg) {
    if (!active) return;
    firstPayloadSeen = true;
    if (typeof msg.status === 'number' && msg.status >= 400) {
      await scheduler.pause(`接口返回 HTTP ${msg.status}，已暂停，请手动检查页面`);
      refreshOverlay();
      return;
    }
    if (ep.isVerifyPayload(msg.payload)) {
      await scheduler.pause('检测到验证/风控信号，请手动完成后点继续');
      refreshOverlay();
      return;
    }
    const records = parser.parseResponse(msg.payload);
    await scheduler.submitBatch(records);
    refreshOverlay();
  }

  function scheduleFallback() {
    clearTimeout(fallbackTimer);
    fallbackTimer = setTimeout(async () => {
      if (!active) return;
      const st = scheduler.getState();
      if (firstPayloadSeen || st.processed > 0 || st.state === 'done' || st.state === 'paused') return;
      const records = parser.scanDOM(document);
      if (records.length > 0) {
        await scheduler.submitBatch(records);
        refreshOverlay();
      } else {
        console.warn('[DYL] 未识别到数据：钩子未命中且 DOM 扫描为 0，可能页面结构/接口已更新（检查 endpoints.js / selectors.js）');
        overlay.showError('未识别到数据，可能页面结构已更新（请检查 endpoints.js / selectors.js）');
      }
    }, FALLBACK_DELAY_MS);
  }

  async function doStart() {
    if (!active) return;
    started = true;
    firstPayloadSeen = false;
    await scheduler.start();
    refreshOverlay();
    scheduleFallback();
  }

  async function maybeAutoStart() {
    if (started) return;
    if (settings.autoSync === false) return;
    const lastSync = await getMeta('lastSync');
    const intervalMs = Math.max(1, Number(settings.syncIntervalMin) || 5) * 60000;
    if (lastSync && Date.now() - Number(lastSync.at || 0) < intervalMs) return;
    await doStart();
  }

  function onToggleClick() {
    const st = scheduler.getState();
    if (st.state === 'running') {
      scheduler.pause('用户手动暂停').then(refreshOverlay);
    } else if (st.state === 'paused') {
      started = true;
      scheduler.resume().then(refreshOverlay);
    } else {
      doStart();
    }
  }

  async function activate() {
    active = true;
    started = false;
    overlay.mount({
      onToggle: onToggleClick,
      onOpenBoard: () => send({ type: 'OPEN_PAGE', page: 'board' }),
      onOpenInsights: () => send({ type: 'OPEN_PAGE', page: 'insights' })
    });
    scheduler.configure({ onChange: refreshOverlay });
    refreshOverlay();
    await maybeAutoStart();
  }

  async function deactivate(reason) {
    if (!active) return;
    active = false;
    started = false;
    clearTimeout(fallbackTimer);
    overlay.setVisible(false);
    const st = scheduler.getState();
    if (st.state === 'running' && reason) await scheduler.pause(reason);
  }

  async function tick() {
    settings = await getSettings();
    const onPage = ep.isLikePage(location.href);
    if (!onPage) {
      await deactivate('离开喜欢页，已暂停');
      return;
    }
    if (settings.masterEnabled === false) {
      await deactivate('总开关已关闭');
      return;
    }
    if (!active) await activate();
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const data = e.data;
    if (!data || data.source !== 'DYL_HOOK' || data.type !== 'DY_RAW') return;
    if (data.name !== 'favorite') return; // 只采集「喜欢」列表响应；detail 等其他接口不写库
    handleRaw(data).catch((err) => console.warn('[DYL] 处理采集响应失败', err));
  });

  tick().catch((err) => console.warn('[DYL] 初始化失败', err));
  pollTimer = setInterval(() => { tick().catch((err) => console.warn('[DYL] 轮询失败', err)); }, POLL_MS);
  window.addEventListener('pagehide', () => clearInterval(pollTimer));
})();

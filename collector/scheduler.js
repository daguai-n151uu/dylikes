/**
 * 采集调度器状态机（经典脚本，挂 globalThis.DYL.scheduler）。
 * 通过消息通道与 background 通信（内容脚本不直接访问 IndexedDB，见 P01）。
 */
(function () {
  const DYL = (globalThis.DYL = globalThis.DYL || {});
  const EXISTING_STOP = 30;
  const EMPTY_PAUSE_THRESHOLD = 2;

  let transport = null;
  let onChange = null;
  let mode = 'idle'; // 'owner' | 'observer' | 'idle'
  let state = defaultState();
  let emptyStreak = 0;

  function defaultState() {
    return {
      id: 'sync', type: 'sync', state: 'idle', processed: 0, inserted: 0, existing: 0, failed: 0,
      last_aweme_id: '', heartbeat_at: 0, error: '', consecutiveExisting: 0, anomaly: false
    };
  }

  function getState() {
    return { ...state };
  }

  function emit() {
    if (typeof onChange === 'function') {
      try { onChange(getState()); } catch (e) { console.warn('[DYL] scheduler onChange 异常', e); }
    }
  }

  function send(msg) {
    if (typeof transport === 'function') return Promise.resolve().then(() => transport(msg));
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
      return new Promise((resolve, reject) => {
        try {
          chrome.runtime.sendMessage(msg, (res) => {
            if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
            else resolve(res);
          });
        } catch (err) { reject(err); }
      });
    }
    return Promise.reject(new Error('无可用消息通道'));
  }

  function adopt(res) {
    if (res && res.job) state = { ...defaultState(), ...res.job };
    mode = res && res.mode === 'observer' ? 'observer' : (res && res.job ? 'owner' : 'idle');
    emit();
    return getState();
  }

  /**
   * 启动 / 接管 sync 任务。
   * @returns {Promise<object>}
   */
  async function start() {
    try {
      emptyStreak = 0;
      const res = await send({ type: 'START_JOB', id: 'sync' });
      return adopt(res);
    } catch (err) {
      state = { ...state, state: 'error', error: String(err && err.message ? err.message : err) };
      emit();
      return getState();
    }
  }

  /**
   * 恢复已暂停的任务。
   * @returns {Promise<object>}
   */
  async function resume() {
    try {
      emptyStreak = 0;
      const res = await send({ type: 'RESUME_JOB', id: 'sync' });
      return adopt(res);
    } catch (err) {
      state = { ...state, state: 'paused', error: String(err && err.message ? err.message : err) };
      emit();
      return getState();
    }
  }

  /**
   * 暂停任务并落盘原因（验证信号/用户操作/空响应）。
   * @param {string} [reason]
   * @returns {Promise<object>}
   */
  async function pause(reason) {
    if (mode === 'observer') return getState();
    state.state = 'paused';
    state.error = reason || '已暂停';
    state.heartbeat_at = Date.now();
    emit();
    try {
      await send({ type: 'SAVE_JOB', id: 'sync', job: getState() });
    } catch (err) {
      console.warn('[DYL] 保存暂停状态失败', err);
    }
    return getState();
  }

  /**
   * 提交一批记录：由 background 写入扩展源 IndexedDB，并返回逐条结果。
   * @param {object[]} records
   * @returns {Promise<{inserted:number, existing:number, failed:number, done?:boolean, skipped?:boolean}>}
   */
  async function submitBatch(records) {
    const list = Array.isArray(records) ? records : [];
    if (list.length === 0) {
      emptyStreak += 1;
      if (emptyStreak >= EMPTY_PAUSE_THRESHOLD && mode === 'owner' && state.state === 'running') {
        await pause('接口连续返回空响应（可能触发风控），请手动检查页面后点继续');
      }
      return { inserted: 0, existing: 0, failed: 0, empty: true };
    }
    emptyStreak = 0;
    if (mode !== 'owner' || state.state !== 'running') {
      return { inserted: 0, existing: 0, failed: 0, skipped: true };
    }
    let res;
    try {
      res = await send({ type: 'SUBMIT_BATCH', id: 'sync', records: list });
    } catch (err) {
      await pause(`提交数据失败：${err && err.message ? err.message : err}`);
      return { inserted: 0, existing: 0, failed: list.length, error: String(err) };
    }
    if (res && res.ignored) {
      if (res.job) state = { ...defaultState(), ...res.job };
      mode = 'observer';
      emit();
      return { inserted: 0, existing: 0, failed: 0, skipped: true };
    }
    let inserted = 0;
    let existing = 0;
    let failed = 0;
    if (res && Array.isArray(res.results)) {
      for (const status of res.results) {
        state.processed += 1;
        if (status === 'inserted') {
          inserted += 1;
          state.inserted += 1;
          if (state.consecutiveExisting > 0) state.anomaly = true;
          state.consecutiveExisting = 0;
        } else if (status === 'existing') {
          existing += 1;
          state.existing += 1;
          state.consecutiveExisting += 1;
        } else {
          failed += 1;
          state.failed += 1;
        }
      }
    } else {
      inserted = Number(res && res.inserted) || 0;
      existing = Number(res && res.existing) || 0;
      failed = Number(res && res.failed) || 0;
      state.processed += list.length;
      state.inserted += inserted;
      state.existing += existing;
      state.failed += failed;
      if (inserted > 0) {
        if (state.consecutiveExisting > 0) state.anomaly = true;
        state.consecutiveExisting = 0;
      } else {
        state.consecutiveExisting += existing;
      }
    }
    const last = list[list.length - 1];
    if (last && last.aweme_id != null) state.last_aweme_id = String(last.aweme_id);
    state.heartbeat_at = Date.now();
    const done = state.consecutiveExisting >= EXISTING_STOP && !state.anomaly;
    if (done) state.state = 'done';
    try {
      await send({ type: 'SAVE_JOB', id: 'sync', job: getState() });
    } catch (err) {
      console.warn('[DYL] 保存任务进度失败', err);
    }
    emit();
    return { inserted, existing, failed, done, state: state.state, anomaly: state.anomaly };
  }

  /**
   * 测试/内容脚本注入用：替换消息通道与状态变更回调。
   * @param {{transport?: Function, onChange?: Function}} [opts]
   */
  function configure(opts = {}) {
    if ('transport' in opts) transport = opts.transport || null;
    if ('onChange' in opts) onChange = opts.onChange || null;
  }

  /** 重置内存状态（测试用）。 */
  function reset() {
    state = defaultState();
    mode = 'idle';
    emptyStreak = 0;
  }

  DYL.scheduler = {
    EXISTING_STOP,
    start, pause, resume, getState, submitBatch, configure, reset,
    /** 仅测试用：读取当前模式 */
    getMode: () => mode
  };
})();

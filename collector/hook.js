/**
 * 主世界钩子（MAIN world，document_start，经典脚本）。
 * 只旁听页面自身发出的请求响应：克隆响应后 postMessage 给内容脚本，原响应原样返回页面。
 * 接口 URL 特征来自 endpoints.js（先于本文件注入 MAIN world），本文件不硬编码。
 */
(function () {
  try {
    if (window.__DYL_HOOK_LOADED__) return;
    window.__DYL_HOOK_LOADED__ = true;

    const endpoints = (globalThis.DYL && globalThis.DYL.endpoints) || null;
    if (!endpoints || typeof endpoints.matchUrl !== 'function') {
      console.warn('[DYL] endpoints.js 未在 MAIN world 加载，采集钩子未生效');
      return;
    }

    function emit(name, url, payload, status) {
      try {
        window.__DYL_LAST__ = { name, url: String(url), status, payload };
      } catch (e) { /* 调试引用失败不影响功能 */ }
      try {
        window.postMessage({ source: 'DYL_HOOK', type: 'DY_RAW', name, url: String(url), status, payload }, '*');
      } catch (e) {
        console.warn('[DYL] postMessage 失败', e);
      }
    }

    // ---- fetch ----
    const origFetch = window.fetch;
    if (typeof origFetch === 'function') {
      window.fetch = function (input, init) {
        const promise = origFetch.apply(this, arguments);
        try {
          const url = typeof input === 'string' ? input : ((input && input.url) || '');
          const name = endpoints.matchUrl(url);
          if (name && promise && typeof promise.then === 'function') {
            const reqUrl = url;
            promise.then((res) => {
              try {
                if (!res) return;
                if (typeof res.status === 'number' && res.status >= 400) {
                  emit(name, reqUrl, null, res.status);
                  return;
                }
                if (typeof res.clone !== 'function') return;
                // 必须紧跟原响应立刻克隆，body 被消费后 clone 不可用
                const copy = res.clone();
                copy.json().then((json) => emit(name, reqUrl, json, res.status))
                  .catch((e) => console.warn('[DYL] hook 响应 JSON 解析失败', e));
              } catch (e) {
                console.warn('[DYL] hook fetch 旁听异常', e);
              }
            }, () => { /* 原请求失败交给页面处理 */ });
          }
        } catch (e) {
          console.warn('[DYL] hook fetch 包装异常', e);
        }
        return promise;
      };
    }

    // ---- XMLHttpRequest ----
    const XHR = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
    if (XHR) {
      const origOpen = XHR.open;
      const origSend = XHR.send;
      XHR.open = function (method, url) {
        try { this.__dylUrl = String(url); } catch (e) { /* ignore */ }
        return origOpen.apply(this, arguments);
      };
      XHR.send = function () {
        try {
          this.addEventListener('loadend', function () {
            try {
              const url = this.__dylUrl || this.responseURL || '';
              const name = endpoints.matchUrl(url);
              if (!name) return;
              if (typeof this.status === 'number' && this.status >= 400) {
                emit(name, url, null, this.status);
                return;
              }
              let payload = null;
              if (this.responseType === 'json') {
                payload = this.response;
              } else if (this.responseType === '' || this.responseType === 'text') {
                try { payload = JSON.parse(this.responseText); } catch (e) { payload = null; }
              }
              if (payload) emit(name, url, payload, this.status);
            } catch (e) {
              console.warn('[DYL] hook xhr 旁听异常', e);
            }
          });
        } catch (e) {
          console.warn('[DYL] hook xhr 包装异常', e);
        }
        return origSend.apply(this, arguments);
      };
    }
  } catch (e) {
    console.warn('[DYL] hook 初始化失败', e);
  }
})();

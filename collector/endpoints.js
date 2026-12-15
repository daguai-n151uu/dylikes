/**
 * 接口 URL 特征与页面白名单的唯一配置文件（R6）。
 * 经典脚本：同时被注入 MAIN world（供 hook.js 使用）与 ISOLATED world（供 content/parser 使用）。
 * 抖音改版时只改这里。
 */
(function () {
  const DY_URL_PATTERNS = [
    { name: 'favorite', test: /\/aweme\/v1\/web\/aweme\/favorite\// },
    { name: 'detail', test: /\/aweme\/v1\/web\/aweme\/detail\// }
  ];

  const PAGE_PATTERNS = [
    {
      name: 'user-like-tab',
      test: (u) => /^\/user\/[^/]+/.test(u.pathname) && /(?:^|[?&])(?:showTab|tab)=like(?:&|$)/i.test(u.search)
    },
    { name: 'like-path', test: (u) => /^\/like(?:\/|$)/.test(u.pathname) }
  ];

  const VERIFY_FIELDS = ['captcha', 'verify', 'verify_type', 'verify_uuid', 'captcha_type'];

  /**
   * 匹配接口名；未命中返回空串。
   * @param {string} url
   * @returns {string}
   */
  function matchUrl(url) {
    const text = String(url || '');
    for (const p of DY_URL_PATTERNS) {
      if (p.test.test(text)) return p.name;
    }
    return '';
  }

  /**
   * 是否抖音「喜欢」页（仅这些页面允许启动采集）。
   * @param {string} href
   * @returns {boolean}
   */
  function isLikePage(href) {
    try {
      const u = new URL(href);
      if (u.hostname !== 'www.douyin.com') return false;
      return PAGE_PATTERNS.some((p) => p.test(u));
    } catch (e) {
      return false;
    }
  }

  /**
   * 响应是否含验证/风控信号或业务错误。
   * @param {object} payload
   * @returns {boolean}
   */
  function isVerifyPayload(payload) {
    if (!payload || typeof payload !== 'object') return false;
    for (const k of VERIFY_FIELDS) {
      if (payload[k]) return true;
    }
    if (payload.status_code != null && Number(payload.status_code) !== 0) return true;
    return false;
  }

  globalThis.DYL = globalThis.DYL || {};
  globalThis.DYL.endpoints = { DY_URL_PATTERNS, PAGE_PATTERNS, VERIFY_FIELDS, matchUrl, isLikePage, isVerifyPayload };
  globalThis.DY_URL_PATTERNS = DY_URL_PATTERNS;
})();

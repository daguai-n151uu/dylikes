/**
 * 解析器（经典脚本，挂 globalThis.DYL.parser）：原始响应 / DOM → 标准 VideoRecord[]。
 * 依赖 endpoints.js（先加载）。
 */
(function () {
  const DYL = (globalThis.DYL = globalThis.DYL || {});
  const MS_THRESHOLD = 1e12;

  /**
   * 拼接视频分享地址。
   * @param {string} awemeId
   * @returns {string}
   */
  function toShareUrl(awemeId) {
    return `https://www.douyin.com/video/${awemeId}`;
  }

  function normalizeTime(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return n > MS_THRESHOLD ? Math.floor(n / 1000) : Math.floor(n);
  }

  function normalizeDuration(raw) {
    let v = Number(raw.duration);
    if (!Number.isFinite(v) || v <= 0) v = Number(raw.video && raw.video.duration);
    if (!Number.isFinite(v) || v <= 0) return 0;
    if (v < 1000) v = v * 1000;
    return Math.round(v);
  }

  function inferMediaType(raw) {
    if (raw.live_photo === true || raw.live_photo === 1 || raw.media_type === 'live_photo') return 'live_photo';
    const images = Array.isArray(raw.images) ? raw.images : null;
    if (images && images.length > 0) {
      if (images.some((img) => img && (img.live_photo === true || img.live_photo === 1))) return 'live_photo';
      return 'image';
    }
    return 'video';
  }

  function extractHashtags(raw) {
    const out = [];
    const seen = new Set();
    const push = (t) => {
      const s = String(t == null ? '' : t).replace(/^#+/, '').trim();
      if (s && !seen.has(s)) { seen.add(s); out.push(s); }
    };
    (Array.isArray(raw.text_extra) ? raw.text_extra : []).forEach((x) => {
      if (x && x.hashtag_name != null) push(x.hashtag_name);
    });
    (Array.isArray(raw.cha_list) ? raw.cha_list : []).forEach((x) => {
      if (x && x.cha_name != null) push(x.cha_name);
    });
    return out;
  }

  function pickCover(raw) {
    const candidates = [
      raw.video && raw.video.cover && raw.video.cover.url_list && raw.video.cover.url_list[0],
      raw.video && raw.video.origin_cover && raw.video.origin_cover.url_list && raw.video.origin_cover.url_list[0],
      raw.cover_url,
      raw.images && raw.images[0] && raw.images[0].url_list && raw.images[0].url_list[0]
    ];
    for (const c of candidates) {
      if (typeof c === 'string' && c) return c;
    }
    return '';
  }

  /**
   * 单条接口数据归一化为 VideoRecord；非法（无合法 aweme_id）返回 null。
   * @param {object} raw
   * @param {number} [listOrder]
   * @returns {object|null}
   */
  function normalizeAweme(raw, listOrder) {
    if (!raw || typeof raw !== 'object') return null;
    const rawId = raw.aweme_id != null ? raw.aweme_id : raw.awemeId;
    const id = rawId != null ? String(rawId) : '';
    if (!/^\d+$/.test(id)) return null;
    const author = raw.author && typeof raw.author === 'object' ? raw.author : {};
    const stats = raw.statistics && typeof raw.statistics === 'object' ? raw.statistics : (raw.stats || {});
    const now = Date.now();
    return {
      aweme_id: id,
      desc: String(raw.desc != null ? raw.desc : (raw.title != null ? raw.title : '')),
      hashtags: extractHashtags(raw),
      create_time: normalizeTime(raw.create_time != null ? raw.create_time : raw.createTime),
      duration: normalizeDuration(raw),
      media_type: inferMediaType(raw),
      author_uid: String(author.uid != null ? author.uid : (raw.author_uid != null ? raw.author_uid : '')),
      author_name: String(author.nickname != null ? author.nickname : (raw.author_name != null ? raw.author_name : '')),
      cover_url: pickCover(raw),
      share_url: toShareUrl(id),
      stats: {
        digg: Number(stats.digg_count != null ? stats.digg_count : stats.digg) || 0,
        comment: Number(stats.comment_count != null ? stats.comment_count : stats.comment) || 0,
        collect: Number(stats.collect_count != null ? stats.collect_count : stats.collect) || 0,
        share: Number(stats.share_count != null ? stats.share_count : stats.share) || 0
      },
      list_order: Number.isFinite(listOrder) ? listOrder : 0,
      first_seen: now,
      last_seen: now,
      category: 'uncategorized',
      tags: [],
      source: 'none',
      confidence: 0,
      category_history: [],
      status: 'normal',
      note: ''
    };
  }

  /**
   * 解析 favorite/detail 响应体 → VideoRecord[]。
   * @param {object} payload
   * @returns {object[]}
   */
  function parseResponse(payload) {
    if (!payload || typeof payload !== 'object') return [];
    let list = null;
    if (Array.isArray(payload.aweme_list)) list = payload.aweme_list;
    else if (payload.data && Array.isArray(payload.data.aweme_list)) list = payload.data.aweme_list;
    else if (payload.data && Array.isArray(payload.data)) list = payload.data;
    else if (Array.isArray(payload)) list = payload;
    if (!list) return [];
    const out = [];
    const seen = new Set();
    list.forEach((raw, index) => {
      const rec = normalizeAweme(raw, index);
      if (rec && !seen.has(rec.aweme_id)) {
        seen.add(rec.aweme_id);
        out.push(rec);
      }
    });
    return out;
  }

  function pickFirst(card, selectors) {
    if (!card || typeof card.querySelector !== 'function') return null;
    for (const css of selectors || []) {
      let el = null;
      try { el = card.querySelector(css); } catch (e) { el = null; }
      if (el) return el;
    }
    return null;
  }

  function textOf(el) {
    if (!el) return '';
    const attrTitle = typeof el.getAttribute === 'function' ? el.getAttribute('title') : '';
    const attrAlt = typeof el.getAttribute === 'function' ? el.getAttribute('alt') : '';
    return String(attrTitle || el.textContent || attrAlt || '').trim();
  }

  /**
   * DOM 扫描兜底：从已渲染卡片提取最少字段（create_time/duration 允许为 0）。
   * @param {Document} [root]
   * @returns {object[]}
   */
  function scanDOM(root) {
    const doc = root || (typeof document !== 'undefined' ? document : null);
    if (!doc || typeof doc.querySelectorAll !== 'function') return [];
    const sel = DYL.selectors || {};
    const cards = [];
    const seenNodes = new Set();
    (sel.CARD || []).forEach((css) => {
      let nodes = [];
      try { nodes = doc.querySelectorAll(css); } catch (e) { nodes = []; }
      Array.prototype.forEach.call(nodes, (n) => {
        if (n && !seenNodes.has(n)) { seenNodes.add(n); cards.push(n); }
      });
    });
    const out = [];
    const seenIds = new Set();
    cards.forEach((card, index) => {
      const link = typeof card.querySelector === 'function'
        ? card.querySelector(sel.LINK || 'a[href*="/video/"]') : null;
      const href = link ? String((typeof link.getAttribute === 'function' ? link.getAttribute('href') : '') || '') : '';
      const m = href.match(/\/(?:video|note)\/(\d+)/);
      if (!m || seenIds.has(m[1])) return;
      seenIds.add(m[1]);
      const id = m[1];
      const now = Date.now();
      const coverEl = pickFirst(card, sel.COVER);
      const cover = coverEl ? String((typeof coverEl.getAttribute === 'function' ? coverEl.getAttribute('src') || coverEl.getAttribute('data-src') : '') || '') : '';
      out.push({
        aweme_id: id,
        desc: textOf(pickFirst(card, sel.TITLE)),
        hashtags: [],
        create_time: 0,
        duration: 0,
        media_type: 'video',
        author_uid: '',
        author_name: textOf(pickFirst(card, sel.AUTHOR)),
        cover_url: cover,
        share_url: toShareUrl(id),
        stats: { digg: 0, comment: 0, collect: 0, share: 0 },
        list_order: index,
        first_seen: now,
        last_seen: now,
        category: 'uncategorized',
        tags: [],
        source: 'none',
        confidence: 0,
        category_history: [],
        status: 'normal',
        note: ''
      });
    });
    return out;
  }

  DYL.parser = { parseResponse, scanDOM, toShareUrl, normalizeAweme };
})();

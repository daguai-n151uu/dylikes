/**
 * DOM 选择器唯一配置（R6）。抖音改版时只改这里。
 * 每类至少 2 个候选，按顺序容错。
 */
(function () {
  const CARD = [
    '[data-e2e="user-post-item"]',
    '[data-e2e="user-like-item"]',
    'ul[data-e2e="scroll-list"] li',
    'div[data-e2e="user-post-list"] li'
  ];
  const LINK = 'a[href*="/video/"], a[href*="/note/"]';
  const COVER = ['img[src]', 'img[data-src]'];
  const TITLE = [
    '[data-e2e="user-post-item-desc"]',
    '[data-e2e="video-desc"]',
    'p[title]',
    'img[alt]'
  ];
  const AUTHOR = [
    '[data-e2e="user-post-item-author"]',
    '[data-e2e="video-author-name"]',
    'span[data-e2e="user-name"]'
  ];
  globalThis.DYL = globalThis.DYL || {};
  globalThis.DYL.selectors = { CARD, LINK, COVER, TITLE, AUTHOR };
})();

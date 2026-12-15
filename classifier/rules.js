/**
 * 规则分类引擎：关键词 / 排除 / 正则 / 权重 / 多标签 / 优先级，以及全量重跑。
 */
import * as db from '../store/db.js';

export const UNCATEGORIZED = 'uncategorized';

const lower = (s) => String(s == null ? '' : s).toLowerCase();

/**
 * 单条记录匹配规则。
 * 顺序：hashtags → desc → author_name；多规则命中按 weight * 命中次数 取最大，并列取 order 小者；
 * 所有命中的规则名进入 tags[]；confidence = min(1, 0.5 + 0.1*命中次数)。
 * @param {object} record
 * @param {object[]} rules
 * @returns {{category:string, tags:string[], confidence:number, matchedRuleId:string|null}}
 */
export function match(record, rules) {
  const list = Array.isArray(rules) ? rules : [];
  const hashtags = (record && Array.isArray(record.hashtags) ? record.hashtags : []).map(lower);
  const desc = lower(record && record.desc);
  const author = lower(record && record.author_name);
  const allText = [desc, author, ...hashtags].join('\n');
  const matched = [];
  for (const rule of list) {
    if (!rule || rule.enabled === false) continue;
    const excludes = (rule.exclude || []).map(lower).filter(Boolean);
    if (excludes.some((w) => allText.includes(w))) continue;
    const includes = (rule.include || []).map(lower).filter(Boolean);
    const inTags = includes.filter((w) => hashtags.some((t) => t.includes(w))).length;
    const inDesc = includes.filter((w) => desc.includes(w)).length;
    const inAuthor = includes.filter((w) => author.includes(w)).length;
    let hits = 0;
    if (inTags > 0) hits = inTags;
    else if (inDesc > 0) hits = inDesc;
    else if (inAuthor > 0) hits = inAuthor;
    const textForRegex = `${desc}\n${hashtags.join(' ')}`;
    for (const pattern of rule.regex || []) {
      try {
        if (pattern && new RegExp(pattern, 'i').test(textForRegex)) hits += 1;
      } catch (e) { /* 非法正则忽略 */ }
    }
    if (hits > 0) {
      const weight = Number.isFinite(Number(rule.weight)) ? Number(rule.weight) : 1;
      matched.push({ rule, hits, score: weight * hits });
    }
  }
  if (matched.length === 0) {
    return { category: UNCATEGORIZED, tags: [], confidence: 0, matchedRuleId: null };
  }
  matched.sort((a, b) => (b.score - a.score)
    || ((a.rule.order ?? 9999) - (b.rule.order ?? 9999))
    || String(a.rule.id).localeCompare(String(b.rule.id)));
  const winner = matched[0];
  const tags = [];
  for (const m of matched) {
    if (m.rule.name && !tags.includes(m.rule.name)) tags.push(m.rule.name);
  }
  const confidence = Math.round(Math.min(1, 0.5 + 0.1 * winner.hits) * 100) / 100;
  return { category: winner.rule.name, tags, confidence, matchedRuleId: winner.rule.id };
}

/**
 * 读取默认规则种子（浏览器走 fetch 扩展资源；Node 单测走 fs）。
 * @returns {Promise<object[]>}
 */
export async function loadDefaultRules() {
  const url = new URL('./default-rules.json', import.meta.url);
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (fetchErr) {
    try {
      const fs = await import('node:fs/promises');
      const text = await fs.readFile(url, 'utf8');
      return JSON.parse(text);
    } catch (fsErr) {
      console.warn('[DYL] 读取默认规则失败', fetchErr, fsErr);
      return [];
    }
  }
}

/**
 * 首次启动且规则库为空时写入 13 类默认规则种子。
 * @returns {Promise<object[]>}
 */
export async function ensureDefaultRules() {
  let rules = await db.getRules();
  if (!rules || rules.length === 0) {
    const defaults = await loadDefaultRules();
    if (defaults.length > 0) {
      await db.saveRules(defaults);
      rules = defaults;
    }
  }
  return rules || [];
}

/**
 * 用规则全量重跑分类；跳过 source='manual' 的记录（P08/P10）。
 * @param {object[]} [rules]
 * @returns {Promise<{changed:number, skippedManual:number}>}
 */
export async function applyAll(rules) {
  const list = Array.isArray(rules) ? rules : await ensureDefaultRules();
  const { items } = await db.queryVideos({});
  let changed = 0;
  let skippedManual = 0;
  for (const v of items) {
    if (v.source === 'manual') {
      skippedManual += 1;
      continue;
    }
    const res = match(v, list);
    if (res.matchedRuleId) {
      const same = v.category === res.category && v.source === 'rule'
        && JSON.stringify(v.tags || []) === JSON.stringify(res.tags)
        && v.confidence === res.confidence;
      if (!same) {
        await db.updateVideo(v.aweme_id, {
          category: res.category, tags: res.tags, source: 'rule', confidence: res.confidence
        });
        changed += 1;
      }
    } else if (v.source === 'rule') {
      await db.updateVideo(v.aweme_id, {
        category: UNCATEGORIZED, tags: [], source: 'none', confidence: 0
      });
      changed += 1;
    }
  }
  return { changed, skippedManual };
}

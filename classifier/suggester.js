/**
 * 分类体系生成：抽样标题 → 模型给建议分类+关键词 → 一键采纳为规则并重算。
 */
import * as db from '../store/db.js';
import { requestJSON } from './ai.js';
import { applyAll } from './rules.js';

const MAX_SAMPLES = 200;
const PALETTE = [
  '#e06666', '#6fa8dc', '#8e7cc3', '#f6b26b', '#93c47d', '#76a5af', '#c27ba0', '#3d85c6',
  '#e69138', '#a64d79', '#d5a6bd', '#b6d7a8', '#ea9999', '#999999', '#7f6000'
];

/**
 * 从现有记录分层抽样，让模型给出 10–15 个建议分类及关键词。
 * @param {{baseUrl:string, apiKey?:string, model:string}} cfg
 * @returns {Promise<{categories:{name:string, keywords:string[], sampleCount:number, samples:string[]}[]}>}
 */
export async function suggestTaxonomy(cfg) {
  const { items } = await db.queryVideos({});
  if (items.length === 0) return { categories: [] };
  const sorted = items.slice().sort((a, b) => a.list_order - b.list_order);
  const step = Math.max(1, sorted.length / MAX_SAMPLES);
  const samples = [];
  for (let i = 0; i < sorted.length && samples.length < MAX_SAMPLES; i += step) {
    const v = sorted[Math.floor(i)];
    samples.push({ desc: String(v.desc || '').slice(0, 80), hashtags: (v.hashtags || []).slice(0, 6) });
  }
  const messages = [
    {
      role: 'system',
      content: '你是内容分类体系设计助手。根据用户点赞视频的标题与话题标签，归纳 10–15 个互斥且覆盖全面的分类。'
        + '只输出 JSON 对象：{"categories":[{"name":"分类名","keywords":["关键词"],"sampleCount":样本数,"samples":["示例标题"]}]}'
    },
    { role: 'user', content: JSON.stringify(samples) }
  ];
  const parsed = await requestJSON(cfg, messages);
  const raw = parsed && Array.isArray(parsed.categories) ? parsed.categories : [];
  const categories = raw.map((c) => ({
    name: String(c && c.name != null ? c.name : '').trim(),
    keywords: Array.isArray(c && c.keywords) ? c.keywords.map((k) => String(k).trim()).filter(Boolean) : [],
    sampleCount: Number(c && c.sampleCount) || 0,
    samples: Array.isArray(c && c.samples) ? c.samples.map(String).slice(0, 5) : []
  })).filter((c) => c.name && c.keywords.length > 0);
  return { categories };
}

/**
 * 采纳建议分类：覆盖旧规则为 r_<n> 并立即 applyAll()。
 * @param {{name:string, keywords:string[]}[]} categories
 * @returns {Promise<{changed:number, skippedManual:number, rules:number}>}
 */
export async function adoptTaxonomy(categories) {
  const list = Array.isArray(categories) ? categories.filter((c) => c && c.name) : [];
  if (list.length === 0) throw new Error('没有可采纳的分类');
  const rules = [];
  const seen = new Set();
  for (const c of list) {
    const name = String(c.name).trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const idx = rules.length;
    rules.push({
      id: `r_${idx + 1}`,
      name,
      color: PALETTE[idx % PALETTE.length],
      order: idx + 1,
      include: Array.isArray(c.keywords) ? c.keywords.map((k) => String(k).trim()).filter(Boolean) : [],
      exclude: [],
      regex: [],
      weight: 1,
      enabled: true
    });
  }
  if (rules.length === 0) throw new Error('没有可采纳的分类');
  await db.saveRules(rules);
  const applied = await applyAll(rules);
  return { ...applied, rules: rules.length };
}

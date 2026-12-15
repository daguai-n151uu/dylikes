/**
 * 可选 BYOK AI 补分类：只处理未分类记录，只发送 标题/标签/作者 纯文本。
 */
import * as db from '../store/db.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 宽松解析模型返回的 JSON（先 JSON.parse，再尝试剥离代码围栏/首尾花括号）。
 * @param {string|object} text
 * @returns {object|null}
 */
export function parseJSONLoose(text) {
  if (text && typeof text === 'object') return text;
  const raw = String(text == null ? '' : text).trim();
  if (!raw) return null;
  const attempts = [raw];
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence && fence[1]) attempts.push(fence[1].trim());
  const first = raw.indexOf('{');
  const last = raw.lastIndexOf('}');
  if (first !== -1 && last > first) attempts.push(raw.slice(first, last + 1));
  for (const candidate of attempts) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch (e) { /* 继续尝试下一种 */ }
  }
  return null;
}

/**
 * 调用 OpenAI 兼容 /chat/completions 并解析 JSON 内容（suggester 复用）。
 * @param {{baseUrl:string, apiKey?:string, model:string}} cfg
 * @param {{role:string, content:string}[]} messages
 * @returns {Promise<object>}
 */
export async function requestJSON(cfg, messages) {
  if (!cfg || !cfg.baseUrl || !cfg.model) {
    throw new Error('AI 配置不完整（需要 baseUrl 与 model）');
  }
  const base = String(cfg.baseUrl).replace(/\/+$/, '');
  const headers = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: cfg.model,
      messages,
      temperature: 0.2,
      response_format: { type: 'json_object' }
    })
  });
  if (!res.ok) throw new Error(`AI 接口返回 HTTP ${res.status}`);
  const data = await res.json();
  const content = data && data.choices && data.choices[0] && data.choices[0].message
    ? data.choices[0].message.content : '';
  const parsed = parseJSONLoose(content);
  if (!parsed) throw new Error('AI 返回内容不是合法 JSON');
  return parsed;
}

function normalizeResultMap(parsed) {
  const map = new Map();
  if (!parsed || typeof parsed !== 'object') return map;
  const add = (id, val) => {
    if (id == null || val == null) return;
    if (typeof val === 'string') map.set(String(id), { category: val });
    else if (typeof val === 'object' && val.category !== undefined) {
      map.set(String(id), { category: val.category, confidence: val.confidence });
    }
  };
  if (Array.isArray(parsed.items)) {
    for (const it of parsed.items) {
      if (it && it.id != null) add(it.id, it);
    }
  } else if (parsed.items && typeof parsed.items === 'object') {
    for (const [id, val] of Object.entries(parsed.items)) add(id, val);
  }
  for (const [key, val] of Object.entries(parsed)) {
    if (key === 'items') continue;
    if (/^\d+$/.test(key)) add(key, val);
  }
  return map;
}

/**
 * 批量给「未分类」记录补分类；失败重试 1 次，非法类名落回未分类；不触碰 manual。
 * @param {{baseUrl:string, apiKey?:string, model:string}} cfg
 * @param {{batchSize?:number, intervalMs?:number, onProgress?:Function}} [opts]
 * @returns {Promise<{ok:number, failed:number, skipped:number, error?:string}>}
 */
export async function classifyUncategorized(cfg, opts = {}) {
  const batchSize = Math.min(50, Math.max(1, Number(opts.batchSize) || 50));
  const intervalMs = opts.intervalMs == null ? 300 : Number(opts.intervalMs);
  const rules = await db.getRules();
  const names = rules.map((r) => r.name).filter(Boolean);
  if (names.length === 0) {
    return { ok: 0, failed: 0, skipped: 0, error: '没有可用的分类规则，请先生成或配置分类' };
  }
  const allowed = new Set(names);
  const { items } = await db.queryVideos({ category: 'uncategorized' });
  const targets = items.filter((v) => v.source !== 'manual');
  const skipped = items.length - targets.length;
  let ok = 0;
  let failed = 0;
  for (let i = 0; i < targets.length; i += batchSize) {
    const batch = targets.slice(i, i + batchSize);
    const payloadItems = batch.map((v) => ({
      id: v.aweme_id, desc: v.desc || '', hashtags: v.hashtags || [], author_name: v.author_name || ''
    }));
    const messages = [
      {
        role: 'system',
        content: `你是内容分类助手。只能从以下分类名中选择：【${names.join('、')}】，禁止自造分类名。`
          + '只输出 JSON 对象，格式：{"items":[{"id":"<aweme_id>","category":"<分类名>","confidence":0到1的小数}]}'
      },
      { role: 'user', content: JSON.stringify(payloadItems) }
    ];
    let parsed = null;
    for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
      try {
        parsed = await requestJSON(cfg, messages);
      } catch (err) {
        if (attempt === 0) {
          console.warn('[DYL] AI 请求失败，1 秒后重试一次', err);
          await sleep(intervalMs);
        } else {
          console.warn('[DYL] AI 请求重试仍失败', err);
        }
      }
    }
    if (!parsed) {
      failed += batch.length;
    } else {
      const map = normalizeResultMap(parsed);
      for (const v of batch) {
        const hit = map.get(String(v.aweme_id));
        const cat = hit ? String(hit.category || '').trim() : '';
        if (!cat || !allowed.has(cat)) {
          failed += 1;
          continue;
        }
        const conf = hit && Number.isFinite(Number(hit.confidence))
          ? Math.max(0, Math.min(1, Number(hit.confidence))) : 0.6;
        await db.updateVideo(v.aweme_id, { category: cat, source: 'ai', confidence: conf });
        ok += 1;
      }
    }
    if (typeof opts.onProgress === 'function') {
      opts.onProgress({ processed: Math.min(i + batchSize, targets.length), total: targets.length });
    }
    if (i + batchSize < targets.length && intervalMs > 0) await sleep(intervalMs);
  }
  return { ok, failed, skipped };
}

/**
 * 看板右侧抽屉：规则设置 / AI 分类 / 备份恢复 / 墓碑。
 */
import * as db from '../store/db.js';
import { applyAll, ensureDefaultRules } from '../classifier/rules.js';
import { classifyUncategorized } from '../classifier/ai.js';
import { suggestTaxonomy, adoptTaxonomy } from '../classifier/suggester.js';
import { toBackup } from '../exporter/json.js';
import { download } from '../exporter/csv.js';

export const DEFAULT_AI = { enabled: false, baseUrl: '', apiKey: '', model: '' };

export function aiReady(ai) {
  return !!(ai && ai.enabled && String(ai.baseUrl || '').trim() && String(ai.model || '').trim());
}

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'value') node.value = v;
    else if (k === 'checked') node.checked = !!v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return node;
}

function dateStamp() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * 绑定抽屉容器，返回打开各面板的方法。
 * @param {{drawer:HTMLElement, content:HTMLElement, closeBtn:HTMLElement, onChanged:Function}} opts
 */
export function mountDrawers({ drawer, content, closeBtn, onChanged }) {
  function open(title, body) {
    content.replaceChildren(h('h2', { text: title }), body);
    drawer.classList.remove('hidden');
  }
  function close() {
    drawer.classList.add('hidden');
  }
  closeBtn.addEventListener('click', close);

  async function openRules() {
    const wrap = h('div');
    const msg = h('p', { class: 'msg' });
    let rules = await db.getRules();
    if (!rules.length) rules = await ensureDefaultRules();
    const list = h('div', { class: 'rule-list' });
    const rows = [];
    const addRow = (r) => {
      const nameI = h('input', { type: 'text', placeholder: '分类名', value: r.name || '' });
      const incI = h('input', { type: 'text', placeholder: '包含词，逗号分隔', value: (r.include || []).join(',') });
      const excI = h('input', { type: 'text', placeholder: '排除词，逗号分隔', value: (r.exclude || []).join(',') });
      const rexI = h('input', { type: 'text', placeholder: '正则（逗号分隔，可空）', value: (r.regex || []).join(',') });
      const wI = h('input', { type: 'number', step: '0.5', min: '0', value: String(r.weight == null ? 1 : r.weight) });
      const colI = h('input', { type: 'color', value: r.color || '#e06666' });
      const enI = h('input', { type: 'checkbox', checked: r.enabled !== false });
      const row = { r, nameI, incI, excI, rexI, wI, colI, enI, dead: false };
      const delBtn = h('button', { class: 'danger', text: '删除', onClick: () => { row.dead = true; block.remove(); } });
      const block = h('div', { class: 'rule-block' },
        h('div', { class: 'row' }, nameI, colI, h('label', {}, enI, ' 启用'), wI, delBtn),
        h('div', { class: 'row' }, incI),
        h('div', { class: 'row' }, excI, rexI));
      rows.push(row);
      list.append(block);
    };
    rules.forEach(addRow);
    const addBtn = h('button', {
      text: '新增规则',
      onClick: () => addRow({ id: `r_${Date.now()}`, name: '', color: '#e06666', order: rows.length + 1, include: [], exclude: [], regex: [], weight: 1, enabled: true })
    });
    const split = (s) => String(s || '').split(/[,，]/).map((x) => x.trim()).filter(Boolean);
    const saveBtn = h('button', {
      class: 'primary',
      text: '保存并重算',
      onClick: async () => {
        try {
          const next = rows.filter((x) => !x.dead).map((x, i) => ({
            ...x.r,
            name: x.nameI.value.trim(),
            color: x.colI.value || '#e06666',
            include: split(x.incI.value),
            exclude: split(x.excI.value),
            regex: split(x.rexI.value),
            weight: Number.isFinite(Number(x.wI.value)) ? Number(x.wI.value) : 1,
            enabled: x.enI.checked,
            order: i + 1
          })).filter((x) => x.name);
          await db.saveRules(next);
          const res = await applyAll(next);
          msg.textContent = `已保存 ${next.length} 条规则：重算变更 ${res.changed} 条，跳过手动 ${res.skippedManual} 条`;
          msg.className = 'msg ok';
          await onChanged();
        } catch (err) {
          msg.textContent = `保存失败：${err && err.message ? err.message : err}`;
          msg.className = 'msg err';
        }
      }
    });
    wrap.append(
      h('p', { class: 'muted', text: '多关键词用逗号分隔；命中顺序 hashtags → 标题 → 作者；保存后全量重算并跳过手动分类。' }),
      list, h('div', { class: 'row' }, addBtn, saveBtn), msg);
    open('规则设置', wrap);
  }

  async function openAi(notice) {
    const settings = (await db.getMeta('settings')) || {};
    const ai = { ...DEFAULT_AI, ...(settings.ai || {}) };
    const msg = h('p', { class: 'msg' });
    const setMsg = (text, isErr) => { msg.textContent = text; msg.className = `msg${isErr ? ' err' : ' ok'}`; };
    if (notice) setMsg(notice);
    const enI = h('input', { type: 'checkbox', checked: !!ai.enabled });
    const urlI = h('input', { type: 'url', placeholder: 'https://api.openai.com/v1', value: ai.baseUrl || '' });
    const keyI = h('input', { type: 'password', placeholder: 'API Key（仅存本机，不进备份）', value: ai.apiKey || '' });
    const modelI = h('input', { type: 'text', placeholder: '模型名，如 gpt-4o-mini', value: ai.model || '' });
    const saveBtn = h('button', {
      class: 'primary', text: '保存配置',
      onClick: async () => {
        const cur = (await db.getMeta('settings')) || {};
        const next = { ...DEFAULT_AI, enabled: enI.checked, baseUrl: urlI.value.trim(), apiKey: keyI.value.trim(), model: modelI.value.trim() };
        await db.setMeta('settings', { ...cur, ai: next });
        await openAi('AI 配置已保存');
      }
    });
    const authBtn = h('button', {
      text: '授权访问接口域名',
      onClick: async () => {
        try {
          const origin = new URL(urlI.value.trim()).origin + '/*';
          if (!(typeof chrome !== 'undefined' && chrome.permissions && chrome.permissions.request)) {
            setMsg('当前环境不支持权限申请（仅扩展页面可用）', true);
            return;
          }
          const granted = await chrome.permissions.request({ origins: [origin] });
          setMsg(granted ? `已授权 ${origin}` : '未授权该域名，AI 请求会被拦截', !granted);
        } catch (err) {
          setMsg(`授权失败：${err && err.message ? err.message : err}`, true);
        }
      }
    });
    const ready = aiReady(ai);
    const progress = h('p', { class: 'msg' });
    let runBtn = null;
    let sugBtn = null;
    if (ready) {
      runBtn = h('button', {
        class: 'primary', text: 'AI 补分类（仅未分类）',
        onClick: async () => {
          runBtn.disabled = true;
          progress.textContent = 'AI 分类中…';
          try {
            const res = await classifyUncategorized(ai, { onProgress: ({ processed, total }) => { progress.textContent = `AI 分类中 ${processed}/${total}…`; } });
            progress.textContent = res.error ? res.error : `AI 分类完成：成功 ${res.ok}，失败 ${res.failed}，跳过 ${res.skipped}`;
            if (!res.error) await onChanged();
          } catch (err) {
            progress.textContent = `AI 分类失败：${err && err.message ? err.message : err}`;
          } finally { runBtn.disabled = false; }
        }
      });
      sugBtn = h('button', {
        text: '生成建议分类体系',
        onClick: async () => {
          sugBtn.disabled = true;
          progress.textContent = '正在生成建议分类…';
          try {
            const sug = await suggestTaxonomy(ai);
            if (!sug.categories.length) { progress.textContent = '没有生成建议分类（库为空或模型返回为空）'; return; }
            const ta = h('textarea', { rows: '10', class: 'json-area', value: JSON.stringify(sug.categories, null, 2) });
            const adoptBtn = h('button', {
              class: 'primary', text: '采纳为规则并重算',
              onClick: async () => {
                try {
                  const cats = JSON.parse(ta.value);
                  const res = await adoptTaxonomy(cats);
                  progress.textContent = `已采纳 ${res.rules} 个分类：重算变更 ${res.changed} 条，跳过手动 ${res.skippedManual} 条`;
                  await onChanged();
                } catch (err) {
                  progress.textContent = `采纳失败：${err && err.message ? err.message : err}`;
                }
              }
            });
            const samples = sug.categories.flatMap((c) => c.samples.length ? [`${c.name}：${c.samples.slice(0, 2).join(' / ')}`] : []).join('\n');
            previewBox.replaceChildren(
              h('p', { class: 'muted', text: '可编辑下方 JSON 后采纳（会覆盖现有全部规则并全量重算）：' }),
              ta, h('div', { class: 'row' }, adoptBtn),
              samples ? h('pre', { class: 'samples', text: samples }) : '');
            progress.textContent = `已生成 ${sug.categories.length} 个建议分类`;
          } catch (err) {
            progress.textContent = `生成失败：${err && err.message ? err.message : err}`;
          } finally { sugBtn.disabled = false; }
        }
      });
    }
    const previewBox = h('div');
    const wrap = h('div', {},
      h('p', { class: 'muted', text: 'AI 默认关闭，BYOK：只发送标题/话题标签/作者纯文本，不发送封面、链接、Cookie。配置完整并启用后才会出现运行按钮。' }),
      h('label', {}, enI, ' 启用 AI 分类'),
      h('div', { class: 'row' }, h('span', { class: 'muted', text: 'Base URL' }), urlI),
      h('div', { class: 'row' }, h('span', { class: 'muted', text: 'API Key' }), keyI),
      h('div', { class: 'row' }, h('span', { class: 'muted', text: 'Model' }), modelI),
      h('div', { class: 'row' }, saveBtn, authBtn),
      msg,
      ready ? h('div', { class: 'row' }, runBtn, sugBtn) : h('p', { class: 'muted', text: '尚未启用/配置完整：AI 运行入口已隐藏。' }),
      progress, previewBox);
    open('AI 分类（BYOK）', wrap);
  }

  async function openBackup() {
    const msg = h('p', { class: 'msg' });
    const setMsg = (text, isErr) => { msg.textContent = text; msg.className = `msg${isErr ? ' err' : ' ok'}`; };
    const fileInput = h('input', { type: 'file', accept: '.json,application/json', class: 'hidden' });
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        if (!confirm('导入将覆盖当前全部数据（记录/规则/墓碑/设置），且不可恢复。确定继续？')) { fileInput.value = ''; return; }
        const res = await db.importAll(parsed);
        if (!res.ok) setMsg(res.error || '导入失败', true);
        else { setMsg('导入成功，数据已覆盖恢复'); await onChanged(); }
      } catch (err) {
        setMsg(`导入失败：${err && err.message ? err.message : err}`, true);
      } finally { fileInput.value = ''; }
    });
    const exportBtn = h('button', {
      class: 'primary', text: '导出 JSON 备份',
      onClick: async () => {
        try {
          const b = await db.exportAll();
          const text = JSON.stringify(toBackup(b.videos, b.rules, b.tombstones, b.meta), null, 2);
          download(`dylikes-backup-${dateStamp()}.json`, text, 'application/json;charset=utf-8');
          setMsg('已导出 JSON 备份（不含 API Key）');
        } catch (err) { setMsg(`导出失败：${err && err.message ? err.message : err}`, true); }
      }
    });
    const importBtn = h('button', { text: '导入 JSON 备份（覆盖）', onClick: () => fileInput.click() });
    const wrap = h('div', {},
      h('p', { class: 'muted', text: '数据只存在本机浏览器。卸载扩展或清除浏览器数据会全部丢失，建议定期导出备份。' }),
      h('div', { class: 'row' }, exportBtn, importBtn), fileInput, msg);
    open('备份 / 恢复', wrap);
  }

  async function openTombs() {
    const tombs = await db.getTombstones();
    const msg = h('p', { class: 'msg' });
    const list = h('div', { class: 'tomb-list' });
    if (!tombs.length) list.append(h('p', { class: 'muted', text: '暂无已删除记录。' }));
    for (const t of tombs) {
      list.append(h('div', { class: 'row tomb-row' },
        h('code', { text: t.aweme_id }),
        h('span', { class: 'muted', text: new Date(t.deleted_at).toLocaleString() }),
        h('button', {
          text: '恢复', onClick: async () => {
            await db.removeTombstone(t.aweme_id);
            if (typeof onChanged === 'function') await onChanged();
            await openTombs();
          }
        })));
    }
    const wrap = h('div', {},
      h('p', { class: 'muted', text: `已删除记录共 ${tombs.length} 条。恢复仅移除墓碑（该视频再次出现在喜欢页时可被重新采集），已删除的数据不会回来；不支持批量清空墓碑。` }),
      list, msg);
    open('墓碑（已删除记录）', wrap);
  }

  return { openRules, openAi, openBackup, openTombs, close, open };
}

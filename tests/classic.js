import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 在独立 vm 上下文中按顺序加载经典脚本（内容脚本环境模拟）。
 * @param {string[]} files 相对仓库根的路径
 * @param {object} [extra] 额外注入的全局成员
 * @returns {object} 上下文对象
 */
export function loadClassic(files, extra = {}) {
  const ctx = { console, URL, setTimeout, clearTimeout, ...extra };
  vm.createContext(ctx);
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  }
  return ctx;
}

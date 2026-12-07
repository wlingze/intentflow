/**
 * 括号配对高亮是全局单例：同一时间只强调一对括号。打开多张卡片时，
 * 点击另一张卡片必须让上一张的强调消失，所以状态放在模块级，卡片用
 * useSyncExternalStore 订阅。
 *
 * 只保存光标锚点，不保存计算后的配对。展开 hunk、加载完整文件或刷新
 * diff 后，卡片会用同一个锚点重新计算，避免残留旧的错误配对。
 */
import { useSyncExternalStore } from 'react';
import type { Side } from '../types';

export interface BracketAnchor {
  /** 文件路径；同一路径的不同版本仍按行号/文本重新解析。 */
  file: string;
  side: Side;
  /** 1 基行号，与 diff 行的 data-line 一致。 */
  line: number;
  /** 行内字符下标（UTF-16）。 */
  column: number;
  /** 点击/选区时的行文本。内容变了就不再高亮，防止刷新后标错字符。 */
  text: string;
}

let current: BracketAnchor | null = null;
const listeners = new Set<() => void>();

function same(a: BracketAnchor | null, b: BracketAnchor | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.file === b.file
    && a.side === b.side
    && a.line === b.line
    && a.column === b.column
    && a.text === b.text;
}

export function bracketAnchor(): BracketAnchor | null {
  return current;
}

export function setBracketAnchor(next: BracketAnchor | null): void {
  if (next && (next.line < 1 || next.column < 0)) next = null;
  if (same(current, next)) return;
  current = next;
  for (const listener of listeners) listener();
}

export function clearBracketAnchor(): void {
  setBracketAnchor(null);
}

// 只在点击「本卡片以外」时撤销锚点。卡片内的展开按钮、复制按钮不会
// 移动代码光标，必须保留锚点；点击别的卡片的代码由那张卡片自己设置新锚点。
function onPointerDown(event: PointerEvent): void {
  // 工作台在油猴里挂在 Shadow DOM，document 上的 event.target 会被重定向
  // 到宿主节点；composedPath 才能看到卡片和代码区。
  const path = event.composedPath();
  const card = path.find((node): node is HTMLElement => node instanceof HTMLElement && node.matches('[data-file]'));
  if (card && current && card.dataset.file === current.file) return;
  if (path.some((node) => node instanceof HTMLElement && node.matches('[data-source]'))) return;
  setBracketAnchor(null);
}

let pointerBound = false;

export function subscribeBracketAnchor(listener: () => void): () => void {
  listeners.add(listener);
  if (!pointerBound && typeof document !== 'undefined') {
    document.addEventListener('pointerdown', onPointerDown, true);
    pointerBound = true;
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && pointerBound && typeof document !== 'undefined') {
      document.removeEventListener('pointerdown', onPointerDown, true);
      pointerBound = false;
    }
  };
}

export function useBracketAnchor(): BracketAnchor | null {
  return useSyncExternalStore(subscribeBracketAnchor, bracketAnchor, () => null);
}

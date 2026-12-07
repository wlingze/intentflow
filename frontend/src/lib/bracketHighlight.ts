/**
 * 括号配对高亮是全局单例：同一时间只强调一对括号。打开多张卡片时，
 * 点击另一张卡片必须让上一张的强调消失，所以状态放在模块级，卡片用
 * useSyncExternalStore 订阅。
 */
import { useSyncExternalStore } from 'react';
import type { Side } from '../types';

export interface BracketPoint {
  /** 1 基行号，与 diff 行的 data-line 一致。 */
  line: number;
  /** 行内字符下标（UTF-16）。 */
  column: number;
}

export interface BracketHighlight {
  /** 文件标识：路径 + diff 摘要，切换范围或刷新后不串行。 */
  file: string;
  side: Side;
  /** 两个括号字符；按列升序，同一行时可以连续包裹。 */
  points: readonly [BracketPoint, BracketPoint];
}

let current: BracketHighlight | null = null;
const listeners = new Set<() => void>();

function samePoint(a: BracketPoint, b: BracketPoint): boolean {
  return a.line === b.line && a.column === b.column;
}

function same(a: BracketHighlight | null, b: BracketHighlight | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.file === b.file
    && a.side === b.side
    && samePoint(a.points[0], b.points[0])
    && samePoint(a.points[1], b.points[1]);
}

export function bracketHighlight(): BracketHighlight | null {
  return current;
}

export function setBracketHighlight(next: BracketHighlight | null): void {
  // 设置高亮前把越界的点挡掉：调用方只有点击/选区两条路径，出问题直接清空。
  if (next && next.points.some((point) => point.line < 1 || point.column < 0)) next = null;
  if (same(current, next)) return;
  current = next;
  for (const listener of listeners) listener();
}

export function clearBracketHighlight(): void {
  setBracketHighlight(null);
}

export function subscribeBracketHighlight(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useBracketHighlight(): BracketHighlight | null {
  return useSyncExternalStore(subscribeBracketHighlight, bracketHighlight, () => null);
}

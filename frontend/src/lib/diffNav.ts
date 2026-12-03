import type { CodeFile, Side } from '../types';
import type { DiffRow } from './diff';
import { fileDiff } from './fileDiff';

/**
 * 一处改动块（hunk）的导航目标。行号取块内第一处真实改动：跳到它就
 * 能同时看见块头与上下文，并且高亮落在有内容的行上，而不是空白。
 */
export interface NavTarget {
  /** 全局顺序，从 0 开始。 */
  index: number;
  path: string;
  /** 文件内第几个改动块，从 0 开始。 */
  hunk: number;
  /** 改动块第一行在文件逐行 diff 中的下标。 */
  rowStart: number;
  /** 改动块最后一行之后的下标。 */
  rowEnd: number;
  /** 第一处真实改动的行号。删除块用 before 行号，新增块用 after 行号。 */
  line: number;
  /** 行号所在的列。 */
  side: Side;
  adds: number;
  dels: number;
}

/** 折叠条上的定位锚点：文件与逐行 diff 下标。 */
export interface NavAnchor {
  path: string;
  row: number;
}

export interface NavModel {
  targets: NavTarget[];
  /** path → 该文件目标在 targets 中的区间 [start, end)。没有改动的文件不出现。 */
  spans: Map<string, [number, number]>;
}

export const EMPTY_NAV: NavModel = { targets: [], spans: new Map() };

// 文件列表是同一次 payload 的稳定引用。导航在按键时调用，不能每次重算。
const cache = new WeakMap<CodeFile[], NavModel>();

export function navModel(files: CodeFile[]): NavModel {
  const hit = cache.get(files);
  if (hit) return hit;
  const targets: NavTarget[] = [];
  const spans = new Map<string, [number, number]>();
  for (const file of files) {
    const { hunks } = fileDiff(file);
    if (!hunks.length) continue;
    const first = targets.length;
    for (const hunk of hunks) {
      const change = firstChange(hunk.rows);
      // 改动块一定含改动行；防御性跳过空块，保证 index 与行号一致。
      if (!change) continue;
      targets.push({
        index: targets.length,
        path: file.path,
        hunk: hunk.index,
        rowStart: hunk.start,
        rowEnd: hunk.start + hunk.rows.length,
        line: change.line,
        side: change.side,
        adds: hunk.adds,
        dels: hunk.dels,
      });
    }
    if (targets.length > first) spans.set(file.path, [first, targets.length]);
  }
  const model = { targets, spans };
  cache.set(files, model);
  return model;
}

function firstChange(rows: DiffRow[]): { line: number; side: Side } | null {
  for (const row of rows) {
    if (row.type === 'del') return { line: row.a.n, side: 'before' };
    if (row.type === 'add') return { line: row.b.n, side: 'after' };
  }
  return null;
}

/** 折叠条给出的锚点直接落到相邻改动：上一处 / 下一处。 */
export function targetAfter(model: NavModel, anchor: NavAnchor): number {
  const span = model.spans.get(anchor.path);
  if (!span) return model.targets.length ? 0 : -1;
  for (let index = span[0]; index < span[1]; index++) {
    if (model.targets[index].rowStart >= anchor.row) return index;
  }
  // 本文件后面没有改动：跨到下一个有改动的文件。
  return span[1] < model.targets.length ? span[1] : -1;
}

export function targetBefore(model: NavModel, anchor: NavAnchor): number {
  const span = model.spans.get(anchor.path);
  if (!span) return model.targets.length ? model.targets.length - 1 : -1;
  for (let index = span[1] - 1; index >= span[0]; index--) {
    if (model.targets[index].rowStart < anchor.row) return index;
  }
  // 本文件前面没有改动：跨到上一个有改动的文件的最后一处。
  return span[0] > 0 ? span[0] - 1 : -1;
}

/** 文件 + 块起始行 → 全局下标；找不到返回 -1。 */
export function targetIndex(model: NavModel, path: string, row: number): number {
  const span = model.spans.get(path);
  if (!span) return -1;
  for (let index = span[0]; index < span[1]; index++) {
    if (model.targets[index].rowStart === row) return index;
  }
  return -1;
}

/**
 * 渲染出来的块头覆盖 [start, end)：展开折叠区后块头会并入上一段，
 * 块头起点不再等于 hunk.start，所以按区间找第一个落在里面的目标。
 */
export function targetInRange(model: NavModel, path: string, start: number, end: number): number {
  const span = model.spans.get(path);
  if (!span) return -1;
  for (let index = span[0]; index < span[1]; index++) {
    const target = model.targets[index];
    if (target.rowStart >= start && target.rowStart < end) return index;
  }
  return -1;
}

/**
 * 首屏没有导航起点时，用视口顶部附近的改动块当锚点：
 * 向下取第一个在视野里的块，向上取最后一个在视野上方的块。
 * `heads` 是已挂载的块头（文件与行号），顺序与 targets 一致。
 */
export function viewportTarget(
  model: NavModel,
  heads: { path: string; row: number; end: number; top: number }[],
  limit: number,
  direction: 1 | -1,
): number {
  if (!model.targets.length) return -1;
  if (!heads.length) return direction > 0 ? 0 : model.targets.length - 1;
  if (direction > 0) {
    for (const head of heads) {
      if (head.top <= limit) continue;
      const index = targetInRange(model, head.path, head.row, head.end);
      if (index >= 0) return index;
    }
    // 视野下方没有已挂载的块：下一个就是最后一个已挂载块之后的那一处。
    const last = heads[heads.length - 1];
    return targetInRange(model, last.path, last.row, last.end) + 1;
  }
  for (let index = heads.length - 1; index >= 0; index--) {
    if (heads[index].top >= limit) continue;
    const target = targetInRange(model, heads[index].path, heads[index].row, heads[index].end);
    if (target >= 0) return target;
  }
  return -1;
}

/** 目标处的可读说明，用于按钮 title 与到达边界的提示。 */
export function targetLabel(target: NavTarget, position: number, total: number): string {
  return `${position}/${total} ${target.path} ${target.side === 'before' ? 'L' : 'R'}${target.line}（+${target.adds} −${target.dels}）`;
}

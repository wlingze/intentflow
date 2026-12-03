import type { CodeFile } from '../types';
import { fileDiff } from './fileDiff';

/**
 * 未挂载卡片的占位高度。只用于估算；卡片一旦挂载就用真实高度覆盖。
 * 折叠、二进制、无正文和「已查看」都会让真实高度远小于估算，
 * 所以占位高度和渲染高度必须来自同一份数字，否则滚动条与内容会错位。
 */
export function estimateFileHeight(file: CodeFile): number {
  const diff = fileDiff(file);
  return Math.max(120, diff.rows.length * 22 + diff.hunks.length * 26 + 54);
}

/** 文件顶部偏移；长度 files.length + 1。 */
export function fileOffsets(files: CodeFile[], measured: Map<string, number>, estimate: (file: CodeFile, index: number) => number = (file) => estimateFileHeight(file)): number[] {
  const offsets = [0];
  for (let index = 0; index < files.length; index += 1) {
    const path = files[index].path;
    offsets.push(offsets[index] + (measured.get(path) ?? estimate(files[index], index)));
  }
  return offsets;
}

export interface FileWindow {
  start: number;
  end: number;
  totalHeight: number;
}

/**
 * 文件级窗口：覆盖视口，并按上下各留一段距离预挂载。
 * offsets 必须和渲染用的占位高度一致，否则视口里会出现没有卡片的一段。
 */
export function fileWindow(offsets: number[], scrollTop: number, viewportHeight: number, { lead = 700, trail = 900, min = 2 } = {}): FileWindow {
  const count = offsets.length - 1;
  if (count <= 0) return { start: 0, end: 0, totalHeight: 0 };
  const start = Math.max(0, lowerBound(offsets, Math.max(0, scrollTop - lead)) - 1);
  const end = Math.min(count, Math.max(start + min, lowerBound(offsets, scrollTop + viewportHeight + trail) + 1));
  return { start, end, totalHeight: offsets[count] };
}

export function lowerBound(offsets: number[], value: number): number {
  const count = offsets.length - 1;
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid + 1] <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * 保证跳转目标一定在窗口里，即使估算高度把目标放到了窗口之外。
 * 返回的区间始终包含 targetIndex。
 */
export function revealWindow(window: FileWindow, targetIndex: number, count: number): FileWindow {
  if (targetIndex < 0 || targetIndex >= count) return window;
  const start = targetIndex < window.start ? Math.max(0, targetIndex - 1) : window.start;
  const end = targetIndex >= window.end ? Math.min(count, targetIndex + 2) : window.end;
  return { ...window, start, end };
}

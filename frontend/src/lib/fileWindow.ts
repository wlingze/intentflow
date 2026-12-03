import type { CodeFile } from '../types';
import { estimateItem, GAP_HEIGHT, HUNK_HEIGHT, LINE_HEIGHT } from './cardHeights';
import { diffSections, splitPairs, type Expansion } from './diffSections';
import { fileDiff } from './fileDiff';

/**
 * 卡片间距放在卡片自己的 margin 里，不放进 flex gap。
 * 这样占位高度可以按「卡片 + 间距」整段计算，跳过文件时不会累计漂移。
 */
export const FILE_GAP = 14;
/** .list 的上下内边距。 */
export const LIST_PAD_TOP = 16;
export const LIST_PAD_BOTTOM = 60;
/**
 * 卡片外壳：上下边框 2px + 卡头 43px。
 * 卡头 = padding 8+8 + 最高控件 26（定位按钮）+ 下边框 1。
 */
export const FILE_CHROME = 45;
/** 横向滚动条吸底栏：15px 轨道 + 1px 上边框，只在非换行时出现。 */
export const RAIL_HEIGHT = 16;
/** 没有可显示改动时的提示行高度。 */
export const EMPTY_BODY = 38;

const EMPTY_EXPANSION: Record<number, Expansion> = {};
const estimates = new WeakMap<CodeFile, Map<string, number>>();

export interface HeightOptions {
  layout?: 'unified' | 'split';
  wrap?: boolean;
}

/**
 * 正文高度。只算真正会渲染的东西：改动块的行、块标题、每个折叠区一条。
 * 旧实现按整份文件的全部行数估算，长文件会被高估几十万像素；
 * 卡片挂载后高度骤降，滚动位置被拉回，表现就是滚不动。
 */
export function estimateBodyHeight(file: CodeFile, options: HeightOptions = {}): number {
  const layout = options.layout ?? 'unified';
  const wrap = options.wrap ?? false;
  const key = `${layout}:${wrap ? 'wrap' : 'plain'}`;
  let cached = estimates.get(file);
  if (!cached) {
    cached = new Map();
    estimates.set(file, cached);
  }
  const hit = cached.get(key);
  if (hit !== undefined) return hit;

  const diff = fileDiff(file);
  const sections = diffSections(diff.rows, diff.hunks, EMPTY_EXPANSION);
  let items = 0;
  let height = 0;
  for (const section of sections) {
    if (section.type === 'gap') {
      items += 1;
      height += GAP_HEIGHT;
      continue;
    }
    items += 1;
    height += HUNK_HEIGHT;
    const slice = diff.rows.slice(section.start, section.end);
    if (layout === 'split') {
      for (const pair of splitPairs(slice)) {
        items += 1;
        height += wrap
          ? Math.max(
            estimateItem({ type: 'line' }, true, 900, pair.left?.text ?? ''),
            estimateItem({ type: 'line' }, true, 900, pair.right?.text ?? ''),
          )
          : LINE_HEIGHT;
      }
      continue;
    }
    for (const row of slice) {
      items += 1;
      height += wrap ? estimateItem({ type: 'line' }, true, 900, row.type === 'del' ? row.a.text : row.b.text) : LINE_HEIGHT;
    }
  }
  const value = items ? height + (wrap ? 0 : RAIL_HEIGHT) : EMPTY_BODY;
  cached.set(key, value);
  return value;
}

/** 卡片完整高度（含边框和卡头）。折叠的卡片就是 FILE_CHROME。 */
export function estimateFileHeight(file: CodeFile, options: HeightOptions = {}): number {
  return FILE_CHROME + estimateBodyHeight(file, options);
}

/**
 * 文件顶部偏移（内容坐标），长度 files.length + 1。
 * 偏移已含顶部内边距、每段卡片高度和段间距，因此占位高度与真实 DOM 一致。
 */
export function fileOffsets(files: CodeFile[], measured: Map<string, number>, estimate: (file: CodeFile, index: number) => number = (file) => estimateFileHeight(file)): number[] {
  const offsets = [LIST_PAD_TOP];
  for (let index = 0; index < files.length; index += 1) {
    const path = files[index].path;
    offsets.push(offsets[index] + (measured.get(path) ?? estimate(files[index], index)) + FILE_GAP);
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

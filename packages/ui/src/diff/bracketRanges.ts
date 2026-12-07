/**
 * 括号配对的可信行区间。
 *
 * 依据（不猜）：
 * - hunk 覆盖的行来自 patch 正文，hunk header 给出绝对行号，总是可信。
 * - `sections` 里的 `code` 区间是当前可见/已展开的行；折叠 gap 不参与配对。
 * - gap 内已展开的行：完整快照可信；patch 重建的正文（partial）在完整文件
 *   正文加载前仍是空占位行，不可信。
 *
 * 返回按行号升序、互不重叠的区间；区间之间禁止配对。
 */
import type { Side } from '../types';
import type { DiffRow } from './diff';
import type { DiffSection } from './diffSections';
import type { Hunk } from './hunks';

/** 1 基行号，首尾都包含。 */
export interface BracketLineRange {
  start: number;
  end: number;
}

export interface BracketRangeOptions {
  side: Side;
  /** 正文只是 patch 的 hunk 重建，hunk 外是空占位行。 */
  partial?: boolean;
  /** after 侧已经用完整文件正文填充（展开完整文件）。 */
  fullAfter?: boolean;
}

/**
 * 当前参与括号配对的行区间。
 *
 * `partial` 缺省按 false 处理：旧 payload 没有该字段时按完整快照处理，
 * 与旧行为一致；新 payload 的 patch 文件明确带 partial=true。
 */
export function bracketLineRanges(
  rows: DiffRow[],
  sections: DiffSection[],
  hunks: Hunk[],
  options: BracketRangeOptions,
): BracketLineRange[] {
  const visible = new Uint8Array(rows.length);
  for (const section of sections) {
    if (section.type !== 'code') continue;
    for (let index = Math.max(0, section.start); index < Math.min(rows.length, section.end); index++) visible[index] = 1;
  }
  const inHunk = new Uint8Array(rows.length);
  for (const hunk of hunks) {
    for (let index = hunk.start; index < hunk.start + hunk.rows.length && index < rows.length; index++) inHunk[index] = 1;
  }
  const gapKnown = !options.partial || (options.side === 'after' && options.fullAfter === true);
  const ranges: BracketLineRange[] = [];
  let start = 0;
  let last = 0;
  for (let index = 0; index < rows.length; index++) {
    if (!visible[index] || (!inHunk[index] && !gapKnown)) continue;
    const row = rows[index];
    const line = options.side === 'before'
      ? ('a' in row ? row.a.n : 0)
      : ('b' in row ? row.b.n : 0);
    if (!line) continue;
    if (start && line === last + 1) {
      last = line;
      continue;
    }
    if (start) ranges.push({ start, end: last });
    start = line;
    last = line;
  }
  if (start) ranges.push({ start, end: last });
  return ranges;
}

/** 行区间 → 字符区间。end 是排他的，含行尾换行，不含下一条可信行的开头。 */
export function bracketOffsetRanges(
  starts: number[],
  textLength: number,
  ranges: BracketLineRange[],
): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  for (const range of ranges) {
    const start = starts[range.start - 1];
    if (start === undefined) continue;
    const end = range.end < starts.length ? starts[range.end] : textLength;
    if (start <= end) out.push({ start, end });
  }
  return out;
}

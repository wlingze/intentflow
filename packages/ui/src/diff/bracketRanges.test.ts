import { describe, expect, it } from 'vitest';
import { bracketIndex } from './brackets';
import { bracketLineRanges, bracketOffsetRanges, type BracketLineRange } from './bracketRanges';
import { diffLines } from './diff';
import { diffSections, type Expansion } from './diffSections';
import { buildHunks } from './hunks';

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) === 10) starts.push(index + 1);
  }
  return starts;
}

// patch 重建的正文：hunk 之外是空占位行。上 hunk 有函数体的 { 和 run(，
// 下 hunk 有 ) 和 }；截断时它们不能跨过占位行配对。
const GAP = 10;
const before = [
  'package p',
  '',
  'func top() {',
  '\told()',
  ...Array(GAP).fill(''),
  '\tother()',
  '}',
].join('\n');
const after = [
  'package p',
  '',
  'func top() {',
  '\trun(',
  ...Array(GAP).fill(''),
  '\t)',
  '}',
].join('\n');
const fullAfter = [
  'package p',
  '',
  'func top() {',
  '\trun(',
  ...Array.from({ length: GAP }, (_, index) => `\targ${index + 1},`),
  '\t)',
  '}',
].join('\n');

const rows = diffLines(before, after);
const hunks = buildHunks(rows, { context: 3, maxLines: Number.MAX_SAFE_INTEGER });

function fullExpansion(): Record<number, Expansion> {
  const next: Record<number, Expansion> = {};
  for (const section of diffSections(rows, hunks, {})) {
    if (section.type === 'gap') next[section.key] = { top: section.end - section.start, bottom: section.end - section.start };
  }
  return next;
}

const collapsed = diffSections(rows, hunks, {});
const expanded = diffSections(rows, hunks, fullExpansion());

function offsets(text: string, ranges: BracketLineRange[]) {
  return bracketOffsetRanges(lineStarts(text), text.length, ranges);
}

function rangesFor(options: { side: 'before' | 'after'; partial: boolean; fullAfter?: boolean }, sections = collapsed) {
  return bracketLineRanges(rows, sections, hunks, options);
}

describe('bracketLineRanges: hunk 之间的占位行是硬边界', () => {
  it('未展开时只保留两个 hunk 的行', () => {
    const ranges = rangesFor({ side: 'after', partial: true });
    expect(ranges).toEqual([{ start: 1, end: 7 }, { start: 12, end: 16 }]);
  });

  it('上 hunk 的 { 和 run( 不能配到下 hunk 的 } 和 )', () => {
    const text = after;
    const ranges = rangesFor({ side: 'after', partial: true });
    const index = bracketIndex(text, offsets(text, ranges));
    const brace = text.indexOf('{');
    const run = text.indexOf('run(') + 3;
    expect(index.matchAt(brace)).toBeNull();
    expect(index.caretTarget(brace)).toEqual({ kind: 'unmatched', offset: brace });
    expect(index.caretTarget(run)).toEqual({ kind: 'unmatched', offset: run });
    // 同一 hunk 里的 func top() 仍然正常配对。
    expect(index.caretTarget(text.indexOf('('))).toEqual({
      kind: 'pair',
      open: text.indexOf('('),
      close: text.indexOf('(') + 1,
    });
  });

  it('展开占位行不等于加载内容：partial 下仍是两个区间', () => {
    const ranges = rangesFor({ side: 'after', partial: true, fullAfter: false }, expanded);
    expect(ranges).toEqual([{ start: 1, end: 7 }, { start: 12, end: 16 }]);
    const index = bracketIndex(after, offsets(after, ranges));
    expect(index.matchAt(after.indexOf('{'))).toBeNull();
    expect(index.matchAt(after.indexOf('run(') + 3)).toBeNull();
  });

  it('完整快照展开 gap 后合并成一个区间', () => {
    const ranges = rangesFor({ side: 'after', partial: false }, expanded);
    expect(ranges).toEqual([{ start: 1, end: 16 }]);
    const index = bracketIndex(after, offsets(after, ranges));
    expect(index.caretTarget(after.indexOf('{'))).toEqual({
      kind: 'pair',
      open: after.indexOf('{'),
      close: after.lastIndexOf('}'),
    });
    expect(index.caretTarget(after.indexOf('run(') + 3)).toEqual({
      kind: 'pair',
      open: after.indexOf('run(') + 3,
      close: after.lastIndexOf(')'),
    });
  });

  it('完整文件正文加载后恢复配对', () => {
    const ranges = rangesFor({ side: 'after', partial: true, fullAfter: true }, expanded);
    expect(ranges).toEqual([{ start: 1, end: 16 }]);
    const index = bracketIndex(fullAfter, offsets(fullAfter, ranges));
    expect(index.caretTarget(fullAfter.indexOf('{'))).toEqual({
      kind: 'pair',
      open: fullAfter.indexOf('{'),
      close: fullAfter.lastIndexOf('}'),
    });
    expect(index.caretTarget(fullAfter.indexOf('run(') + 3)).toEqual({
      kind: 'pair',
      open: fullAfter.indexOf('run(') + 3,
      close: fullAfter.lastIndexOf(')'),
    });
  });

  it('fullAfter 只恢复 after 侧；before 侧的占位行仍不可信', () => {
    const ranges = rangesFor({ side: 'before', partial: true, fullAfter: true }, expanded);
    expect(ranges).toEqual([{ start: 1, end: 7 }, { start: 12, end: 16 }]);
  });
});

describe('bracketLineRanges: 多个截断区间互不影响', () => {
  // 三组改动，中间各隔 10 行占位；每组内部有一对括号。
  const multiBefore = [
    'package p',
    '',
    'const a = oldA',
    ...Array(GAP).fill(''),
    'const b = oldB',
    ...Array(GAP).fill(''),
    'const c = oldC',
  ].join('\n');
  const multiAfter = [
    'package p',
    '',
    'const a = [1]',
    ...Array(GAP).fill(''),
    'const b = {2}',
    ...Array(GAP).fill(''),
    'const c = (3)',
  ].join('\n');
  const multiRows = diffLines(multiBefore, multiAfter);
  const multiHunks = buildHunks(multiRows, { context: 3, maxLines: Number.MAX_SAFE_INTEGER });
  const multiSections = diffSections(multiRows, multiHunks, {});
  const ranges = bracketLineRanges(multiRows, multiSections, multiHunks, { side: 'after', partial: true });

  it('每个 hunk 一个区间', () => {
    expect(ranges).toHaveLength(3);
    for (let index = 1; index < ranges.length; index++) {
      expect(ranges[index].start).toBeGreaterThan(ranges[index - 1].end);
    }
  });

  it('每个区间的括号各自配对，跨区间不配对', () => {
    const index = bracketIndex(multiAfter, bracketOffsetRanges(lineStarts(multiAfter), multiAfter.length, ranges));
    for (const [needle, delta] of [['[1]', 2], ['{2}', 2], ['(3)', 2]] as const) {
      const at = multiAfter.indexOf(needle);
      expect(index.caretTarget(at)).toEqual({ kind: 'pair', open: at, close: at + delta });
    }
    // 区间之间的未改行不在任何可用于包裹光标的括号内。
    expect(index.enclosing(multiAfter.indexOf('const b') - 1)).toBeNull();
  });
});

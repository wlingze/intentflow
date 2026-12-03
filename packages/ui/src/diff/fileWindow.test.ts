import { describe, expect, it } from 'vitest';
import { estimateBodyHeight, estimateFileHeight, fileOffsets, fileWindow, lowerBound, revealWindow, FILE_CHROME, FILE_GAP, LIST_PAD_TOP, RAIL_HEIGHT } from './fileWindow';
import { diffSections } from './diffSections';
import { fileDiff } from './fileDiff';
import type { CodeFile } from '../types';

// 3 行新增：一个改动块标题 26 + 3*22 行 + 吸底横向滚动条 16，再加卡片外壳 45。
function file(path: string, lines = 3): CodeFile {
  return {
    path,
    status: 'modified',
    language: 'go',
    before: '',
    after: Array.from({ length: lines }, (_, index) => `line ${index}`).join('\n'),
  } as CodeFile;
}

function longFile(lines: number, changedAt: number): CodeFile {
  const before = Array.from({ length: lines }, (_, index) => `line ${index}`);
  const after = before.map((text, index) => (index === changedAt ? `${text} changed` : text));
  return { path: `long-${lines}.go`, status: 'modified', language: 'go', before: before.join('\n'), after: after.join('\n') } as CodeFile;
}

describe('estimateFileHeight', () => {
  it('counts only the rendered hunk rows, hunk head and rail', () => {
    expect(estimateBodyHeight(file('a.go', 3))).toBe(26 + 3 * 22 + RAIL_HEIGHT);
    expect(estimateFileHeight(file('a.go', 3))).toBe(FILE_CHROME + 26 + 3 * 22 + RAIL_HEIGHT);
    expect(estimateFileHeight({ path: 'empty', status: 'modified', language: 'text', before: '', after: '' } as CodeFile)).toBe(FILE_CHROME + 38);
  });

  it('does not grow with unchanged lines that stay folded', () => {
    const small = estimateFileHeight(longFile(1_200, 600));
    // 一个改动块 = 3 行上文 + 改动 + 3 行下文；两侧折叠区各 32px。
    expect(small).toBeLessThan(400);
    expect(small).toBeLessThan(1_200 * 22 / 10);
  });

  it('agrees with the sections the card draws', () => {
    const item = longFile(200, 100);
    const diff = fileDiff(item);
    const sections = diffSections(diff.rows, diff.hunks, {});
    const drawn = sections.reduce(
      (sum, section) => section.type === 'gap' ? sum + 32 : sum + 26 + (section.end - section.start) * 22,
      0,
    );
    expect(estimateBodyHeight(item)).toBe(drawn + RAIL_HEIGHT);
    expect(estimateFileHeight(item, { layout: 'split' })).toBeGreaterThan(FILE_CHROME);
  });

  it('caches per file and layout without changing the value', () => {
    const item = file('b.go', 5);
    expect(estimateFileHeight(item, { layout: 'split' })).toBe(estimateFileHeight(item, { layout: 'split' }));
    expect(estimateFileHeight(item, { layout: 'unified' })).toBeGreaterThan(FILE_CHROME);
  });
});

describe('fileOffsets', () => {
  it('starts at the list padding and includes the gap after every card', () => {
    const files = [file('a.go'), file('b.go')];
    const estimated = fileOffsets(files, new Map());
    expect(estimated[0]).toBe(LIST_PAD_TOP);
    expect(estimated[1]).toBe(LIST_PAD_TOP + estimateFileHeight(files[0]) + FILE_GAP);
    expect(estimated[2]).toBe(estimated[1] + estimateFileHeight(files[1]) + FILE_GAP);
  });

  it('uses the measured height once a card has been measured', () => {
    const files = [file('a.go'), file('b.go')];
    const measured = fileOffsets(files, new Map([['a.go', 42]]));
    expect(measured[1]).toBe(LIST_PAD_TOP + 42 + FILE_GAP);
    expect(measured[2]).toBe(measured[1] + estimateFileHeight(files[1]) + FILE_GAP);
  });

  it('accepts a precomputed estimate list so it stays O(n) per change', () => {
    const files = [file('a.go'), file('b.go'), file('c.go')];
    const estimates = files.map(() => 100);
    expect(fileOffsets(files, new Map([['b.go', 10]]), (_item, index) => estimates[index])).toEqual([16, 130, 154, 268]);
  });

  it('keeps every slot addressable across a 124-file review', () => {
    const files = Array.from({ length: 124 }, (_, index) => file(`f${index}.go`, 20));
    const offsets = fileOffsets(files, new Map());
    expect(offsets).toHaveLength(125);
    for (let index = 1; index < offsets.length; index += 1) {
      expect(offsets[index] - offsets[index - 1]).toBe(estimateFileHeight(files[index - 1]) + FILE_GAP);
    }
  });
});

describe('fileWindow', () => {
  const files = Array.from({ length: 40 }, (_, index) => file(`f${index}.go`, 20));
  const offsets = fileOffsets(files, new Map());

  it('covers the viewport at any scroll position, including the end of the list', () => {
    const total = offsets[offsets.length - 1];
    for (let scrollTop = 0; scrollTop <= total; scrollTop += 137) {
      const window = fileWindow(offsets, scrollTop, 620);
      expect(window.end).toBeGreaterThan(window.start);
      // 窗口首尾必须把视口夹住：上面不留空，下面不留空。
      expect(offsets[window.start]).toBeLessThanOrEqual(Math.max(LIST_PAD_TOP, scrollTop - 700) + 1);
      expect(offsets[window.end]).toBeGreaterThanOrEqual(Math.min(total, scrollTop + 620));
    }
  });

  it('always renders at least two files near the top', () => {
    const window = fileWindow(offsets, 0, 620);
    expect(window.start).toBe(0);
    expect(window.end).toBeGreaterThanOrEqual(2);
  });

  it('clamps to the file list', () => {
    const window = fileWindow(offsets, offsets[40], 620);
    expect(window.start).toBeLessThanOrEqual(39);
    expect(window.end).toBe(40);
    expect(fileWindow([0], 0, 620)).toEqual({ start: 0, end: 0, totalHeight: 0 });
  });

  it('finds the file that contains an offset', () => {
    expect(lowerBound(offsets, 0)).toBe(0);
    expect(lowerBound(offsets, offsets[3])).toBe(3);
    expect(lowerBound(offsets, offsets[3] - 1)).toBe(2);
    expect(lowerBound(offsets, offsets[40] + 5000)).toBe(40);
  });
});

describe('revealWindow', () => {
  it('includes a jump target above the scroll window', () => {
    expect(revealWindow({ start: 5, end: 8, totalHeight: 1000 }, 2, 20)).toMatchObject({ start: 1, end: 8 });
  });

  it('includes a jump target below the scroll window', () => {
    expect(revealWindow({ start: 5, end: 8, totalHeight: 1000 }, 12, 20)).toMatchObject({ start: 5, end: 14 });
  });

  it('leaves the window alone without a valid target', () => {
    expect(revealWindow({ start: 5, end: 8, totalHeight: 1000 }, -1, 20)).toEqual({ start: 5, end: 8, totalHeight: 1000 });
    expect(revealWindow({ start: 5, end: 8, totalHeight: 1000 }, 20, 20)).toEqual({ start: 5, end: 8, totalHeight: 1000 });
  });
});

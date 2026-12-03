import { describe, expect, it } from 'vitest';
import { estimateFileHeight, fileOffsets, fileWindow, lowerBound, revealWindow } from './fileWindow';
import type { CodeFile } from '../types';

// 3 行新增：估算高度 = 3*22 + 1*26 + 54。
function file(path: string, lines = 3): CodeFile {
  return {
    path,
    status: 'modified',
    language: 'go',
    before: '',
    after: Array.from({ length: lines }, (_, index) => `line ${index}`).join('\n'),
  } as CodeFile;
}

describe('estimateFileHeight', () => {
  it('grows with the number of diff rows and has a floor', () => {
    expect(estimateFileHeight(file('a.go', 3))).toBe(3 * 22 + 26 + 54);
    expect(estimateFileHeight({ path: 'empty', status: 'modified', language: 'text', before: '', after: '' } as CodeFile)).toBe(120);
  });
});

describe('fileOffsets', () => {
  it('uses the measured height once a card has been measured', () => {
    const files = [file('a.go'), file('b.go')];
    const estimated = fileOffsets(files, new Map());
    expect(estimated[1]).toBe(estimateFileHeight(files[0]));
    const measured = fileOffsets(files, new Map([['a.go', 42]]));
    expect(measured[1]).toBe(42);
    expect(measured[2]).toBe(42 + estimateFileHeight(files[1]));
  });

  it('accepts a precomputed estimate list so it stays O(n) per change', () => {
    const files = [file('a.go'), file('b.go'), file('c.go')];
    const estimates = files.map(() => 100);
    expect(fileOffsets(files, new Map([['b.go', 10]]), (_item, index) => estimates[index])).toEqual([0, 100, 110, 210]);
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
      expect(offsets[window.start]).toBeLessThanOrEqual(Math.max(0, scrollTop - 700) + 1);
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

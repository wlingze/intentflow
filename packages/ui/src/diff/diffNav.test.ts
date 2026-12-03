import { describe, expect, it } from 'vitest';
import { navModel, targetAfter, targetBefore, targetInRange, targetIndex, viewportTarget } from './diffNav';
import { fileDiff } from './fileDiff';
import type { CodeFile } from '../types';

function file(path: string, before: string, after: string): CodeFile {
  return { path, status: 'modified', language: 'text', before, after };
}

function lines(count: number, prefix = 'line'): string {
  return Array.from({ length: count }, (_, index) => `${prefix} ${index + 1}`).join('\n') + '\n';
}

describe('navModel', () => {
  it('returns no targets when nothing changed', () => {
    expect(navModel([file('a.txt', 'a\n', 'a\n')]).targets).toEqual([]);
    expect(navModel([]).targets).toEqual([]);
  });

  it('points an added block at the after line so the highlight lands on content', () => {
    const model = navModel([file('new.txt', '', 'a\nb')]);
    expect(model.targets).toHaveLength(1);
    expect(model.targets[0]).toMatchObject({ path: 'new.txt', line: 1, side: 'after', adds: 2, dels: 0, hunk: 0 });
  });

  it('points a deleted block at the before line', () => {
    const model = navModel([file('gone.txt', 'a\nb', '')]);
    expect(model.targets[0]).toMatchObject({ line: 1, side: 'before', adds: 0, dels: 2 });
  });

  it('merges consecutive changed lines into one target', () => {
    const before = lines(20);
    const after = before.replace('line 2\n', 'changed 2\n').replace('line 3\n', 'changed 3\n').replace('line 12\n', 'changed 12\n');
    const model = navModel([file('a.txt', before, after)]);
    expect(model.targets).toHaveLength(2);
    // 相邻两行改动属于同一处，不能拆成两个停靠点。
    expect(model.targets[0].adds).toBe(2);
    expect(model.targets[0].dels).toBe(2);
    expect(model.targets[1].line).toBe(12);
  });

  it('keeps far apart changes as separate targets in row order', () => {
    const before = lines(30);
    const after = before.replace('line 2\n', 'changed 2\n').replace('line 28\n', 'changed 28\n');
    const model = navModel([file('a.txt', before, after)]);
    expect(model.targets.map((target) => target.line)).toEqual([2, 28]);
    expect(model.targets.map((target) => target.hunk)).toEqual([0, 1]);
    expect(model.targets[0].rowEnd).toBeLessThan(model.targets[1].rowStart);
  });

  it('orders targets by file and exposes one span per file', () => {
    const wide = lines(30);
    const files = [
      file('a.txt', wide, wide.replace('line 2\n', 'changed 2\n').replace('line 28\n', 'changed 28\n')),
      file('b.txt', 'x\n', 'y\n'),
    ];
    const model = navModel(files);
    expect(model.targets.map((target) => target.path)).toEqual(['a.txt', 'a.txt', 'b.txt']);
    expect(model.spans.get('a.txt')).toEqual([0, 2]);
    expect(model.spans.get('b.txt')).toEqual([2, 3]);
  });

  it('caches the model for one file list', () => {
    const files = [file('a.txt', 'a\n', 'b\n')];
    expect(navModel(files)).toBe(navModel(files));
  });
});

describe('adjacent targets', () => {
  const wide = lines(30);
  const files = [
    file('a.txt', wide, wide.replace('line 2\n', 'changed 2\n').replace('line 28\n', 'changed 28\n')),
    file('b.txt', 'x\n', 'y\n'),
  ];
  const model = navModel(files);
  const [first, second, third] = model.targets;

  it('walks to the next change from a collapsed gap', () => {
    expect(targetAfter(model, { path: 'a.txt', row: first.rowEnd })).toBe(1);
    expect(targetAfter(model, { path: 'a.txt', row: second.rowEnd })).toBe(2);
  });

  it('walks to the previous change from a collapsed gap', () => {
    expect(targetBefore(model, { path: 'a.txt', row: second.rowStart })).toBe(0);
    expect(targetBefore(model, { path: 'b.txt', row: third.rowStart })).toBe(1);
  });

  it('stops at both ends instead of wrapping', () => {
    expect(targetBefore(model, { path: 'a.txt', row: first.rowStart })).toBe(-1);
    expect(targetAfter(model, { path: 'b.txt', row: third.rowEnd })).toBe(-1);
  });

  it('finds a target inside a rendered section after a gap is expanded', () => {
    // 展开折叠区后块头并入上一段：块头起点不再是 hunk.start。
    const merged = { ...model, targets: model.targets, spans: model.spans };
    expect(targetInRange(merged, 'a.txt', second.rowStart - 1, second.rowStart + 1)).toBe(1);
    expect(targetInRange(merged, 'a.txt', second.rowStart + 10, second.rowEnd)).toBe(-1);
  });

  it('finds a target by file and row', () => {
    expect(targetIndex(model, 'a.txt', second.rowStart)).toBe(1);
    expect(targetIndex(model, 'a.txt', second.rowStart + 1)).toBe(-1);
    expect(targetIndex(model, 'missing.txt', 0)).toBe(-1);
  });
});

describe('viewportTarget', () => {
  const wide = lines(30);
  const model = navModel([
    file('a.txt', wide, wide.replace('line 2\n', 'changed 2\n').replace('line 28\n', 'changed 28\n')),
    file('b.txt', 'x\n', 'y\n'),
  ]);
  const heads = model.targets.map((target, index) => ({ path: target.path, row: target.rowStart, end: target.rowEnd, top: index * 400 - 100 }));

  it('starts at the first change below the viewport edge', () => {
    expect(viewportTarget(model, heads, 0, 1)).toBe(1);
  });

  it('starts at the last change above the viewport edge', () => {
    expect(viewportTarget(model, heads, 0, -1)).toBe(0);
  });

  it('skips changes that are above the fold when moving down', () => {
    expect(viewportTarget(model, heads, 500, 1)).toBe(2);
  });

  it('falls back to the first and last target without mounted heads', () => {
    expect(viewportTarget(model, [], 0, 1)).toBe(0);
    expect(viewportTarget(model, [], 0, -1)).toBe(2);
  });

  it('returns out of range after the last mounted change', () => {
    expect(viewportTarget(model, heads, 1000, 1)).toBe(3);
  });
});

describe('fileDiff hunks', () => {
  it('uses the same hunk boundaries as the rendered sections', () => {
    const wide = lines(30);
    const target = file('a.txt', wide, wide.replace('line 2\n', 'changed 2\n').replace('line 28\n', 'changed 28\n'));
    const { hunks } = fileDiff(target);
    expect(navModel([target]).targets.map((entry) => entry.rowStart)).toEqual(hunks.map((hunk) => hunk.start));
  });
});

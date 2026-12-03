import { describe, expect, it } from 'vitest';
import { fillFullRows } from './fullFile';
import type { DiffRow } from './diff';

const equal = (before: number, after: number, text: string): DiffRow => ({ type: 'equal', a: { n: before, text }, b: { n: after, text } });

describe('展开全部的行表', () => {
  it('空占位行用完整文件文本补齐，增删行不动', () => {
    const rows: DiffRow[] = [
      { type: 'del', a: { n: 1, text: 'old' } },
      { type: 'add', b: { n: 1, text: 'new' } },
      equal(2, 2, ''),
      equal(3, 3, 'kept'),
    ];
    const next = fillFullRows(rows, ['new', 'line 2', 'kept']);
    expect(next[0]).toMatchObject({ type: 'del', a: { text: 'old' } });
    expect(next[1]).toMatchObject({ type: 'add', b: { text: 'new' } });
    expect(next[2]).toMatchObject({ type: 'equal', a: { text: 'line 2' }, b: { text: 'line 2' } });
    expect(next[3]).toMatchObject({ type: 'equal', b: { text: 'kept' } });
  });

  it('接上最后一个 hunk 之后的文件尾部，before 行号按累计增删偏移', () => {
    const rows: DiffRow[] = [
      { type: 'add', b: { n: 1, text: 'inserted' } },
      equal(1, 2, 'same'),
    ];
    const next = fillFullRows(rows, ['inserted', 'same', 'tail one', 'tail two']);
    expect(next).toHaveLength(4);
    expect(next[2]).toEqual({ type: 'equal', a: { n: 2, text: 'tail one' }, b: { n: 3, text: 'tail one' } });
    expect(next[3]).toEqual({ type: 'equal', a: { n: 3, text: 'tail two' }, b: { n: 4, text: 'tail two' } });
  });

  it('没有完整文本时保持原行表', () => {
    const rows: DiffRow[] = [equal(1, 1, '')];
    expect(fillFullRows(rows, null)).toBe(rows);
  });
});

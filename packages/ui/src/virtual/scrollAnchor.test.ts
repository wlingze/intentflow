import { describe, expect, it } from 'vitest';
import { anchorScrollTop, collapseAnchor } from './scrollAnchor';

const files = [{ path: 'long.go' }, { path: 'b.go' }, { path: 'c.go' }];
// 列表内边距 16，长文件 2000，每张卡之间 14。
const offsets = [16, 16 + 2000 + 14, 16 + 2000 + 14 + 55, 16 + 2000 + 14 + 55 + 55];

describe('collapseAnchor', () => {
  it('keeps the folded file itself so its header can be pinned', () => {
    expect(collapseAnchor(files, 'long.go')).toEqual({ path: 'long.go', index: 0, bottom: false });
  });

  it('keeps a middle file as the target', () => {
    expect(collapseAnchor(files, 'b.go')).toEqual({ path: 'b.go', index: 1, bottom: false });
  });

  it('marks the last file so the list scrolls to the bottom', () => {
    expect(collapseAnchor(files, 'c.go')).toEqual({ path: 'c.go', index: 2, bottom: true });
  });

  it('ignores an unknown file', () => {
    expect(collapseAnchor(files, 'missing.go')).toEqual({ path: null, index: -1, bottom: false });
    expect(collapseAnchor([], 'a.go')).toEqual({ path: null, index: -1, bottom: false });
  });
});

describe('anchorScrollTop', () => {
  it('puts the next card top at the original offset', () => {
    // 长文件从偏移 16 开始（列表内边距），收起后 b.go 的顶部仍在 16。
    const top = anchorScrollTop(offsets, 1, 16);
    expect(offsets[1] - top).toBe(16);
  });

  it('keeps a partially scrolled first visible card in place for batch collapse', () => {
    // 「全部已读」把当前可见的一张卡钉在原位：卡片顶部在视口上方 120px。
    const top = anchorScrollTop(offsets, 1, -120);
    expect(offsets[1] - top).toBe(-120);
  });

  it('clamps to the list start and the maximum scroll', () => {
    expect(anchorScrollTop(offsets, 0, 400)).toBe(0);
    expect(anchorScrollTop(offsets, 3, 0, 120)).toBe(120);
  });

  it('returns zero for an out of range index', () => {
    expect(anchorScrollTop(offsets, -1, 16)).toBe(0);
    expect(anchorScrollTop(offsets, 9, 16)).toBe(0);
  });
});

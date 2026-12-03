import type { CodeFile } from '../types';

/** 收起一张文件卡后，视口要停在哪里。 */
export interface CollapseAnchor {
  /** 要对齐到原卡头顶部的文件；没有下一个文件时为 null。 */
  path: string | null;
  /** 目标文件下标；没有下一个文件时为 -1。 */
  index: number;
  /** 收起的是最后一个文件：列表滚到底部并提示。 */
  bottom: boolean;
}

/**
 * 收起当前文件后停在「下一个文件的开头」。
 * 下一个文件不存在时滚到底部，不把视口留在半张卡中间。
 */
export function collapseAnchor(files: Pick<CodeFile, 'path'>[], path: string): CollapseAnchor {
  const index = files.findIndex((file) => file.path === path);
  if (index < 0) return { path: null, index: -1, bottom: false };
  const next = files[index + 1];
  return next ? { path: next.path, index: index + 1, bottom: false } : { path: null, index: -1, bottom: true };
}

/**
 * 把目标卡片的顶部钉在 `offset`（相对滚动容器顶部）时的 scrollTop。
 * `offsets` 来自 fileOffsets，已经包含列表内边距与卡片间距。
 */
export function anchorScrollTop(offsets: number[], index: number, offset: number, max = Number.POSITIVE_INFINITY): number {
  if (index < 0 || index >= offsets.length) return 0;
  return Math.max(0, Math.min(max, offsets[index] - offset));
}

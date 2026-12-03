import type { CodeFile } from '../types';

/** 收起一张文件卡后，视口要停在哪里。 */
export interface CollapseAnchor {
  /** 被收起、且要对齐到工具条下方的文件；未知文件为 null。 */
  path: string | null;
  /** 目标文件下标；未知文件为 -1。 */
  index: number;
  /** 收起的是最后一个文件：列表滚到底部并提示。 */
  bottom: boolean;
}

/**
 * 收起当前文件后，把这张卡自己的标题钉到工具条下方。
 * 最后一个文件没有后续内容，滚到底部并提示，避免把视口留在半张卡中间。
 */
export function collapseAnchor(files: Pick<CodeFile, 'path'>[], path: string): CollapseAnchor {
  const index = files.findIndex((file) => file.path === path);
  if (index < 0) return { path: null, index: -1, bottom: false };
  return { path, index, bottom: index === files.length - 1 };
}

/**
 * 把目标卡片的顶部钉在 `offset`（相对滚动容器顶部）时的 scrollTop。
 * `offsets` 来自 fileOffsets，已经包含列表内边距与卡片间距。
 */
export function anchorScrollTop(offsets: number[], index: number, offset: number, max = Number.POSITIVE_INFINITY): number {
  if (index < 0 || index >= offsets.length) return 0;
  return Math.max(0, Math.min(max, offsets[index] - offset));
}

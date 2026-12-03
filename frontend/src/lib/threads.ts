import type { CodeFile, Comment, Quote, Side, Thread } from '../types';
import { fileDiff } from '@intentflow/ui/diff';

export interface AnchorInfo {
  /** 文件或行号不在当前 diff 范围里。 */
  outOfRange: boolean;
  path?: string;
  line?: number;
  start?: number;
  side?: Side;
  /** 行号附近 1–2 行源码，用于评论卡片。 */
  snippet?: string;
  /** 代码块起始行号。 */
  snippetLine?: number;
}

const EMPTY: AnchorInfo = { outOfRange: true };

function fileOf(files: CodeFile[], path?: string): CodeFile | undefined {
  return path ? files.find((file) => file.path === path || file.old_path === path) : undefined;
}

/** 行号是否落在某个 hunk 的新/旧侧范围内。 */
export function lineInHunks(file: CodeFile, side: Side, line?: number): boolean {
  if (!line || line < 1) return false;
  const { hunks } = fileDiff(file);
  return hunks.some((hunk) => {
    const start = side === 'before' ? hunk.beforeStart : hunk.afterStart;
    const count = side === 'before' ? hunk.beforeLines : hunk.afterLines;
    return count > 0 && line >= start && line < start + count;
  });
}

/** 从文件正文取一行附近的内容；折叠区之外的行仍然能显示，只是不会挂气泡。 */
export function snippetAt(file: CodeFile, side: Side, line?: number, radius = 1): { text: string; line: number } | null {
  if (!line || line < 1) return null;
  const text = side === 'before' ? file.before : file.after;
  if (!text) return null;
  const lines = text.split('\n');
  if (line > lines.length) return null;
  const from = Math.max(1, line - radius);
  const to = Math.min(lines.length, line + radius);
  return { text: lines.slice(from - 1, to).join('\n'), line: from };
}

export function commentAnchor(comment: Comment, files: CodeFile[]): AnchorInfo {
  const quote = comment.quote;
  if (!quote) return { outOfRange: false };
  return quoteAnchor(quote, files);
}

export function quoteAnchor(quote: Quote, files: CodeFile[]): AnchorInfo {
  const file = fileOf(files, quote.file);
  if (!file) return { ...EMPTY, path: quote.file, side: quote.side, line: quote.end, start: quote.start };
  const inRange = lineInHunks(file, quote.side, quote.end);
  const snippet = snippetAt(file, quote.side, quote.end);
  return {
    outOfRange: !inRange,
    path: file.path,
    side: quote.side,
    line: quote.end,
    start: quote.start,
    snippet: snippet?.text,
    snippetLine: snippet?.line,
  };
}

export function threadAnchor(thread: Thread, files: CodeFile[]): AnchorInfo {
  if (!thread.path) return { outOfRange: false };
  const file = fileOf(files, thread.path);
  if (!file) return { ...EMPTY, path: thread.path, side: thread.side, line: thread.end, start: thread.start };
  const side = thread.side ?? 'after';
  const inRange = lineInHunks(file, side, thread.end);
  const snippet = thread.snippet ? { text: thread.snippet, line: thread.start ?? thread.end ?? 1 } : snippetAt(file, side, thread.end);
  return {
    outOfRange: !inRange,
    path: file.path,
    side,
    line: thread.end,
    start: thread.start,
    snippet: snippet?.text,
    snippetLine: snippet?.line,
  };
}

/** 找出某一行上挂着的 thread；end 是 GitHub 的锚点行。 */
export function threadsAtLine(threads: Thread[], path: string, side: Side, line: number): Thread[] {
  return threads.filter((thread) => thread.path === path
    && (thread.side ?? 'after') === side
    && (thread.end === line || (thread.start !== undefined && thread.start <= line && line <= (thread.end ?? line))));
}

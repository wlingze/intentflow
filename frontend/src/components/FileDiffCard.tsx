import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Button, cx, relativeTime, useDiffWindow, useImagePaste } from '@intentflow/ui';
import {
  bracketIndex,
  bracketLineRanges,
  bracketOffsetRanges,
  clearCodeSelection,
  codeColumns,
  diffSections,
  estimateItem,
  fileDiff,
  fillFullRows,
  growExpansion,
  inlineMarks,
  setCodeSelection,
  splitPairs,
  type BracketIndex,
  type DiffLine,
  type DiffRow,
  type DiffSection,
  type DiffStats,
  type Expansion,
  type NavAnchor,
  type NavTarget,
  type SplitPair,
} from '@intentflow/ui/diff';
import { appQuery } from '../lib/dom';
import { markChar } from '../lib/bracketMark';
import { setBracketAnchor, useBracketAnchor } from '../lib/bracketHighlight';
import { hashText } from '../lib/hash';
import { ensureLanguage, grammarReady, highlight, linePainter } from '@intentflow/ui/highlight';
import { FileIcon } from '@intentflow/ui/file-icon';
import { onUserScroll } from '@intentflow/ui/virtual';
import { imageURL, isMarkdownPath, markdownImages, mediaKind } from '../lib/media';
import { DiffHorizontalScroll } from './DiffHorizontalScroll';
import { uid } from '../lib/id';
import { markOnce } from '../lib/marks';
import { useAppDispatch, useWorkbenchSource } from '../state/AppProvider';
import { copyText } from '../lib/files';
import { isCancelShortcut, isSubmitShortcut, submitShortcutLabel } from '../lib/keys';
import type { CodeFile, Comment, Side, Thread } from '../types';
import { CommentCard } from './CommentCard';
import { IconChevronDown, IconChevronRight, IconChevronUp, IconLocate } from './Icons';
import styles from './FileDiffCard.module.css';

type Layout = 'split' | 'unified';
interface Props {
  file: CodeFile;
  layout: Layout;
  wrap: boolean;
  viewed: boolean;
  digest: string;
  stat: DiffStats;
  /** All comments; the card keeps only the ones quoting this file. */
  comments: Comment[];
  /** All reviewed hunk keys; the card keeps only its own. */
  reviewedHunks: string[];
  /** 已有的 GitHub 线程；行内气泡只取本文件的。 */
  threads: Thread[];
  targetLine?: number;
  targetSide?: Side;
  /** 当前导航目标；落在本卡片的改动块时高亮块头。 */
  navTarget?: NavTarget | null;
  /** 折叠条上的箭头：跳到相邻改动。 */
  onNav?: (direction: 1 | -1, anchor: NavAnchor) => void;
  /** 收起本卡片：把卡头原偏移交给列表，用来钉住下一个文件。 */
  onCollapse?: (path: string, offset: number) => void;
  /** 正文还没到：画骨架，不要画成「没有改动」。 */
  pending?: boolean;
  /** 屏内卡片才挂横向滚动条组件；屏外保留同高的空轨道，避免高度变化。 */
  visible?: boolean;
  /** 卡片顶部在滚动内容里的偏移；有值时行窗口不读 DOM rect。 */
  contentTop?: number;
  open: boolean;
  onOpenChange: (path: string, open: boolean) => void;
  revealToken?: number;
  word: string;
}
type Item = { type: 'gap'; section: DiffSection } | { type: 'header'; text: string; key: number; hash: string; start: number; end: number } | { type: 'line'; pair?: SplitPair; row?: DiffRow };
const NO_MARKS = { before: new Map<number, never[]>(), after: new Map<number, never[]>() } as unknown as ReturnType<typeof inlineMarks>;
const STATUS = { added: '新增', removed: '删除', modified: '修改', unchanged: '未变', renamed: '重命名' };
const EMPTY: Record<number, Expansion> = {};
// 同一份文件快照离开虚拟窗口后仍可复用；换版本或正文后不能命中旧缓存。
const fullOpen = new WeakSet<CodeFile>();
const fullCache = new WeakMap<CodeFile, string>();
// Row range picked by dragging. `side` fixes the column in split view; unified
// has one side per row, so it spans whatever side each row carries.
interface PickedRange { side: Side; anchor: number; focus: number }

function pickedRows(range: PickedRange | null): [number, number] | null {
  return range ? [Math.min(range.anchor, range.focus), Math.max(range.anchor, range.focus)] : null;
}

function isPicked(range: PickedRange | null, row: number, side: Side): boolean {
  const span = pickedRows(range);
  if (!span || !range || row < span[0] || row > span[1]) return false;
  // Split view shows both sides per row; only the picked column is marked.
  return range.side === side;
}

const WORD_CHAR = /[\p{L}\p{N}_$]/u;

function isWordChar(char: string | undefined): boolean {
  return !!char && WORD_CHAR.test(char);
}

type CaretDocument = Document & {
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
  caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
};

// Shadow DOM 里 document.caretRangeFromPoint 返回的是宿主节点，取不到行内字符。
// 这里按字符矩形找指针下的字符，两种挂载方式都能用。
function charIndexAtPoint(source: HTMLElement, target: EventTarget | null, x: number, y: number): number {
  const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  const scope = element && element !== source && source.contains(element) ? element : source;
  const range = document.createRange();
  const offsetOf = (node: Node): number => {
    range.selectNodeContents(source);
    range.setEnd(node, 0);
    return range.toString().length;
  };
  const scan = (root: Node): number => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let best = -1;
    let distance = Infinity;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.nodeValue ?? '';
      const base = offsetOf(node);
      for (let index = 0; index < text.length; index++) {
        if (text[index] === '\n') continue;
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        const rect = range.getBoundingClientRect();
        const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
        const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
        if (dx === 0 && dy === 0) return base + index;
        const score = dx * dx + dy * dy;
        if (score < distance) { distance = score; best = base + index; }
      }
    }
    return best;
  };
  const hit = scan(scope);
  return hit >= 0 || scope === source ? hit : scan(source);
}

// Pointer position → 行内字符下标。先试 caretRangeFromPoint；Shadow DOM 里它
// 只返回宿主节点，再按字符矩形找最近的字符。
function caretIndexAtPoint(source: HTMLElement, x: number, y: number, target: Element | null): number {
  const doc = document as CaretDocument;
  let container: Node | null = null;
  let offset = 0;
  const range = doc.caretRangeFromPoint?.(x, y);
  if (range) {
    container = range.startContainer;
    offset = range.startOffset;
  } else {
    const position = doc.caretPositionFromPoint?.(x, y);
    if (position) {
      container = position.offsetNode;
      offset = position.offset;
    }
  }
  let index = -1;
  if (container && source.contains(container)) {
    const before = document.createRange();
    before.selectNodeContents(source);
    before.setEnd(container, offset);
    index = before.toString().length;
  }
  if (index < 0) index = charIndexAtPoint(source, target, x, y);
  return index;
}

// Single click on code picks the identifier under the pointer. A drag-select
// is left alone, so copying text does not change the highlight.
function wordAtPoint(event: ReactMouseEvent<HTMLElement>, source: HTMLElement, line: string, caret: number): string | null {
  if (event.detail !== 1) return null;
  if (!source.contains(event.target as Node)) return '';
  if (!line) return '';
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && selection.toString().trim()) return null;
  let index = caret;
  if (index < 0) return '';
  if (index >= line.length) index = line.length - 1;
  if (!isWordChar(line[index]) && index > 0 && isWordChar(line[index - 1])) index--;
  if (!isWordChar(line[index])) return '';
  let start = index;
  let end = index + 1;
  while (start > 0 && isWordChar(line[start - 1])) start--;
  while (end < line.length && isWordChar(line[end])) end++;
  return line.slice(start, end);
}

// 行首偏移表：行号 → 整份文本里的下标。括号配对与行内列号互转都用它。
function lineStarts(text: string): number[] {
  const starts = [0];
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) === 10) starts.push(index + 1);
  }
  return starts;
}

// 整份文本下标 → 行号 + 行内列号。
interface BracketPoint {
  line: number;
  column: number;
}

function offsetPoint(starts: number[], offset: number): BracketPoint {
  let low = 0;
  let high = starts.length - 1;
  let found = 0;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (starts[middle] <= offset) { found = middle; low = middle + 1; }
    else high = middle - 1;
  }
  return { line: found + 1, column: offset - starts[found] };
}

type ShadowSelection = { getSelection?: () => Selection | null };

// 工作台可能挂在 Shadow DOM 里（油猴），document.getSelection() 取不到内部选区。
function selectionFor(root: HTMLElement): Selection | null {
  const candidates: (Selection | null)[] = [document.getSelection()];
  const scope = root.getRootNode() as ShadowSelection;
  if (typeof scope.getSelection === 'function') candidates.push(scope.getSelection());
  for (const selection of candidates) {
    if (selection?.focusNode && root.contains(selection.focusNode)) return selection;
  }
  return null;
}

// 选区焦点落在哪一行哪一列；焦点不在本卡片的代码区时返回 null。
function selectionCaret(root: HTMLElement): { side: Side; line: number; column: number; text: string } | null {
  const selection = selectionFor(root);
  const focus = selection?.focusNode;
  if (!selection || !focus || focus.nodeType !== Node.TEXT_NODE) return null;
  // 单击产生的折叠选区由 click 处理器定位；selectionchange 是异步的，
  // 高亮 span 会改变折叠点的边界，不能让它覆盖点击算出的列号。
  if (selection.isCollapsed) return null;
  const source = focus.parentElement?.closest<HTMLElement>('[data-source]');
  const code = source?.closest<HTMLElement>('[data-line][data-side]');
  if (!source || !code || !root.contains(source)) return null;
  const side = code.dataset.side;
  const line = Number(code.dataset.line);
  if ((side !== 'before' && side !== 'after') || !Number.isFinite(line) || line < 1) return null;
  const range = document.createRange();
  range.selectNodeContents(source);
  range.setEnd(focus, selection.focusOffset);
  return { side, line, column: range.toString().length, text: source.textContent ?? '' };
}

function lineOf(row: Element | null, side: Side): HTMLElement | null {
  return row ? row.querySelector<HTMLElement>(`[data-line][data-side="${side}"]`) : null;
}

// Closest row to the pointer. Using distance instead of hit-testing keeps
// the drag alive over gaps, hunk headers and the edge of the viewport, where
// nothing is under the pointer but the range should still extend.
function rowNear(root: HTMLElement, y: number): HTMLElement | null {
  let best: HTMLElement | null = null;
  let distance = Infinity;
  for (const row of root.querySelectorAll<HTMLElement>('[data-virtual-row]')) {
    const rect = row.getBoundingClientRect();
    const next = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
    if (next < distance) { best = row; distance = next; }
  }
  return best;
}

// Column of the pointer: the cell with the smallest horizontal gap. This also
// resolves gutter clicks, where no cell is under the pointer.
function sideAt(row: Element, x: number): Side {
  let side: Side = 'after';
  let distance = Infinity;
  for (const cell of row.querySelectorAll<HTMLElement>('[data-scroll-side]')) {
    const rect = cell.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const next = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
    if (next < distance) { side = cell.dataset.scrollSide as Side; distance = next; }
  }
  return side;
}

// Nearest line on the requested side. Rows that only add or only delete have a
// hole on one column, so both neighbours are checked and the closer one wins.
function sideLine(row: HTMLElement | null, side: Side, y: number): HTMLElement | null {
  if (!row) return null;
  const own = lineOf(row, side);
  if (own) return own;
  let best: HTMLElement | null = null;
  let distance = Infinity;
  for (const direction of [1, -1] as const) {
    let cursor: Element | null = direction === 1 ? row.nextElementSibling : row.previousElementSibling;
    while (cursor) {
      const line = lineOf(cursor, side);
      if (line) {
        const rect = line.getBoundingClientRect();
        const next = Math.min(Math.abs(rect.top - y), Math.abs(rect.bottom - y));
        if (next < distance) { best = line; distance = next; }
        break;
      }
      cursor = direction === 1 ? cursor.nextElementSibling : cursor.previousElementSibling;
    }
  }
  return best;
}

function quoteSnippet(text: string): string {
  const clean = text.replace(/\r\n/g, '\n').trim();
  return clean.length > 4000 ? `${clean.slice(0, 4000)}…` : clean;
}

function itemLines(item: Item): { before?: DiffLine; after?: DiffLine } {
  if (item.type !== 'line') return {};
  if (item.pair) return { before: item.pair.left, after: item.pair.right };
  const row = item.row!;
  return { before: row.type === 'add' ? undefined : row.a, after: row.type === 'del' ? undefined : row.b };
}

export const FileDiffCard = memo(function FileDiffCard({
  file,
  layout,
  wrap,
  viewed,
  digest,
  stat,
  comments,
  reviewedHunks,
  threads,
  targetLine,
  targetSide = 'after',
  pending = false,
  visible = false,
  contentTop,
  open,
  onOpenChange,
  revealToken,
  navTarget,
  onNav,
  onCollapse,
  word,
}: Props) {
  const dispatch = useAppDispatch();
  const [expanded, setExpanded] = useState<Record<number, Expansion>>(EMPTY);
  const [comment, setComment] = useState<{ side: Side; start: number; end: number; snippet: string } | null>(null);
  const [draft, setDraft] = useState('');
  const commentLock = useRef(false);
  const paste = useImagePaste(draft, setDraft);
  const pointerStart = useRef<{ x: number; y: number } | null>(null);
  const selectionCleanup = useRef<() => void>(() => {});
  const [picked, setPicked] = useState<PickedRange | null>(null);
  const pickedRef = useRef<PickedRange | null>(null);
  // 行内评论是同步 dispatch；同一帧内连按两次快捷键时用锁只加一条。
  const submitComment = () => {
    if (!comment || !draft.trim() || paste.uploading || commentLock.current) return;
    commentLock.current = true;
    dispatch({ type: 'comment/add', comment: { id: uid('c-'), resolved: false, source: 'manual', title: '', signalId: '', text: draft.trim(), createdAt: Date.now(), quote: { file: file.path, side: comment.side, start: comment.start, end: comment.end, snippet: comment.snippet } } });
    setComment(null);
    setDraft('');
    dispatch({ type: 'toast/show', message: '评论已加入 Review', kind: 'success' });
    queueMicrotask(() => { commentLock.current = false; });
  };
  const itemsRef = useRef<Item[]>([]);
  const wasViewed = useRef(viewed);
  useEffect(() => {
    if (revealToken === undefined) return;
    // 文件树没有行号：只显示 diff。用户先前展开过的折叠区在这里收回，
    // 否则整份文件会一直保持展开，看起来像默认打开了全文。
    if (targetLine === undefined) setExpanded(EMPTY);
  }, [revealToken, targetLine]);
  useEffect(() => {
    if (viewed && !wasViewed.current) {
      // 收起前记录卡头相对滚动容器的偏移；列表据此把下一个文件钉在同一位置。
      const scroller = root.current?.closest<HTMLElement>('[data-review-scroll]');
      const offset = root.current && scroller ? root.current.getBoundingClientRect().top - scroller.getBoundingClientRect().top : 0;
      onCollapse?.(file.path, offset);
    }
    wasViewed.current = viewed;
  }, [viewed, file.path, onCollapse]);
  const root = useRef<HTMLElement>(null);
  useEffect(() => () => selectionCleanup.current(), []);
  pickedRef.current = picked;
  const lastReveal = useRef('');
  const settleStop = useRef<(() => void) | null>(null);
  // The diff is cheap (about 0.07ms per file over a 1374-file review) and the
  // body only paints the rows near the viewport, so every card keeps its real
  // height. Collapsing a body on scroll would move everything below it.
  const showBody = open && !pending;
  const diff = useMemo(() => fileDiff(file), [file]);
  const rows = diff.rows;
  const hunks = diff.hunks;
  const source = useWorkbenchSource();
  // 图片卡片：位图只画预览；SVG 默认渲染，可切到 XML 源码的 diff。
  const media = mediaKind(file.path);
  const sourceLanguage = media === 'svg' ? 'xml' : file.language;
  const [svgSource, setSvgSource] = useState(false);
  const [mediaFailed, setMediaFailed] = useState(false);
  const mediaSide: Side = file.status === 'removed' ? 'before' : 'after';
  const mediaURL = media && source.fileURL ? source.fileURL(file.path, mediaSide) : null;
  const diffVisible = !media || (media === 'svg' && svgSource);
  const [full, setFull] = useState(() => fullOpen.has(file));
  const [fullText, setFullText] = useState(() => fullCache.get(file) ?? null);
  const [fullPhase, setFullPhase] = useState<'idle' | 'loading' | 'error'>('idle');
  const [fullError, setFullError] = useState('');
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef(0);
  const loadingFull = useRef<Promise<boolean> | null>(null);
  const retryExpansion = useRef<(() => void) | null>(null);
  const activeFile = useRef(file);
  const [contentFile, setContentFile] = useState(file);
  if (contentFile !== file) {
    // 正文刷新只重置源码相关状态，保留尚未提交的评论草稿。
    activeFile.current = file;
    setContentFile(file);
    setFull(fullOpen.has(file));
    setFullText(fullCache.get(file) ?? null);
    setFullPhase('idle');
    setFullError('');
    setExpanded(EMPTY);
    loadingFull.current = null;
    retryExpansion.current = null;
  }
  const loadFull = useCallback((): Promise<boolean> => {
    if (fullText !== null) return Promise.resolve(true);
    if (loadingFull.current) return loadingFull.current;
    setFullPhase('loading');
    setFullError('');
    const request = async () => {
      try {
        if (file.partial && !source.fetchFile) throw new Error('当前数据源不能读取完整文件内容');
        const text = file.partial && source.fetchFile ? await source.fetchFile(file.path) : (file.after || file.before);
        if (!text) throw new Error(file.after === '' && file.before === '' ? '文件正文被服务端截断' : '没有完整文件内容');
        fullCache.set(file, text);
        if (activeFile.current !== file) return false;
        setFullText(text);
        setFullPhase('idle');
        return true;
      } catch (error) {
        if (activeFile.current !== file) return false;
        setFullPhase('error');
        setFullError(error instanceof Error ? error.message : String(error));
        return false;
      }
    };
    const pending = request().finally(() => {
      if (loadingFull.current === pending) loadingFull.current = null;
    });
    loadingFull.current = pending;
    return pending;
  }, [source, file, fullText]);
  // 加载正文与展开范围分开：分步展开只露出请求的行，失败时仍保持折叠。
  const revealWithContent = async (apply: () => void, requireFull = Boolean(file.partial)) => {
    retryExpansion.current = () => { void revealWithContent(apply, requireFull); };
    if (requireFull && !await loadFull()) return;
    retryExpansion.current = null;
    apply();
  };
  useEffect(() => () => window.clearTimeout(copyTimer.current), []);
  const toggleFull = () => {
    if (full) { setFull(false); fullOpen.delete(file); return; }
    void revealWithContent(() => { setFull(true); fullOpen.add(file); }, true);
  };
  const copyPath = async () => {
    if (!(await copyText(file.path))) {
      dispatch({ type: 'toast/show', message: '复制路径失败', kind: 'error' });
      return;
    }
    setCopied(true);
    window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(false), 1500);
  };
  // 展开时把 patch 的空占位行换成完整文件内容：行号、增删行都不动。
  const fullLines = useMemo(() => (fullText !== null ? fullText.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n') : null), [fullText]);
  const viewRows = useMemo(() => fillFullRows(rows, fullLines), [rows, fullLines]);
  useLayoutEffect(() => {
    if (rows.length && !pending) markOnce('if:first-file');
  }, [rows.length, pending]);

  const pathComments = useMemo(() => comments.filter((entry) => entry.quote?.file === file.path), [comments, file.path]);
  const pathThreads = useMemo(() => threads.filter((thread) => thread.path === file.path && thread.end), [threads, file.path]);
  const pathReviewed = useMemo(() => reviewedHunks.filter((key) => key.startsWith(`${file.path}@`)), [reviewedHunks, file.path]);
  const onViewed = () => dispatch({ type: 'viewed/toggle', entry: `${file.path}#${digest}` });
  const onHunkReplace = (keys: string[]) => dispatch({ type: 'hunk/replace', file: file.path, keys });
  const onWord = (next: string) => dispatch({ type: 'code/word', word: next === word ? '' : next });
  const fullExpanded = useMemo(() => {
    if (!full) return EMPTY;
    const next: Record<number, Expansion> = {};
    for (const section of diffSections(viewRows, hunks, EMPTY)) {
      if (section.type === 'gap') next[section.key] = { top: section.end - section.start, bottom: section.end - section.start };
    }
    return next;
  }, [full, viewRows, hunks]);
  const sections = useMemo(() => (showBody ? diffSections(viewRows, hunks, full ? fullExpanded : expanded) : []), [viewRows, hunks, expanded, full, fullExpanded, showBody]);
  // 行内改动：同一对增删行里真实变化的词，与 GitHub 一致。只在卡片真正
  // 挂载时计算，首屏不为一千多个文件付这笔钱。
  // 大文件先不跑全量词级 diff 和整份文件着色；这两步会在挂载瞬间产生长任务。
  const heavy = rows.length > 400;
  const marks = useMemo(() => (showBody && !heavy ? inlineMarks(splitPairs(viewRows)) : NO_MARKS), [viewRows, showBody, heavy]);
  // 语法包按语言异步加载；加载完成前先用纯文本，完成后只重算这一张卡。
  const [grammar, setGrammar] = useState(() => grammarReady(sourceLanguage));
  useEffect(() => {
    if (grammar) return;
    let alive = true;
    void ensureLanguage(sourceLanguage).then(() => { if (alive) setGrammar(true); });
    return () => { alive = false; };
  }, [sourceLanguage, grammar]);
  // 整份文件解析一次，diff 行和展开后的全文都按同一份 token 状态着色。
  const painters = useMemo(() => showBody && !heavy && grammar
    ? { before: linePainter(file.before ?? '', sourceLanguage), after: linePainter(fullText ?? file.after ?? '', sourceLanguage) }
    : null, [showBody, heavy, file, fullText, grammar, sourceLanguage]);
  // 括号只在当前可见/展开的可信行里配对：折叠 gap 与 patch 占位行都是硬边界。
  const fullAfter = fullLines !== null;
  const bracketRanges = useMemo(() => ({
    before: bracketLineRanges(viewRows, sections, hunks, { side: 'before', partial: file.partial, fullAfter }),
    after: bracketLineRanges(viewRows, sections, hunks, { side: 'after', partial: file.partial, fullAfter }),
  }), [viewRows, sections, hunks, file.partial, fullAfter]);
  const bracketHint = useMemo(() => {
    const folded = sections.some((section) => section.type === 'gap');
    return {
      before: folded || Boolean(file.partial),
      after: folded || (Boolean(file.partial) && !fullAfter),
    };
  }, [sections, file.partial, fullAfter]);
  const anchor = useBracketAnchor();
  // 括号索引按需建立：大文件首屏不为每张卡片扫全文；区间变了就重算。
  const resolveBracket = useMemo(() => {
    const texts: Record<Side, string> = {
      before: file.before ?? '',
      // 完整文件加载后 diff 行文本来自全文（已归一化换行），索引也必须用同一份。
      after: fullText ? fullText.replace(/\r\n/g, '\n') : (file.after ?? ''),
    };
    const starts: Record<Side, number[]> = { before: lineStarts(texts.before), after: lineStarts(texts.after) };
    const offsets: Record<Side, { start: number; end: number }[]> = {
      before: bracketOffsetRanges(starts.before, texts.before.length, bracketRanges.before),
      after: bracketOffsetRanges(starts.after, texts.after.length, bracketRanges.after),
    };
    const indexes: Record<Side, BracketIndex | null> = { before: null, after: null };
    return (side: Side, line: number, column: number, text: string): { points: BracketPoint[]; weak: boolean } | null => {
      const source = texts[side];
      const lineOffsets = starts[side];
      const start = lineOffsets[line - 1];
      if (start === undefined) return null;
      const end = line < lineOffsets.length ? lineOffsets[line] - 1 : source.length;
      // 行号与渲染文本对不上（占位行、全文未加载）时不猜。
      if (source.slice(start, end) !== text) return null;
      const index = (indexes[side] ??= bracketIndex(source, offsets[side]));
      const target = index.caretTarget(start + Math.min(column, text.length));
      if (!target) return null;
      if (target.kind === 'pair') {
        return { points: [offsetPoint(lineOffsets, target.open), offsetPoint(lineOffsets, target.close)], weak: false };
      }
      return { points: [offsetPoint(lineOffsets, target.offset)], weak: true };
    };
  }, [file.before, file.after, fullText, bracketRanges]);
  const activeBracket = useMemo<{ side: Side; points: BracketPoint[]; weak: boolean; hint: string } | null>(() => {
    if (!anchor || anchor.file !== file.path) return null;
    const resolved = resolveBracket(anchor.side, anchor.line, anchor.column, anchor.text);
    if (!resolved) return null;
    return {
      side: anchor.side,
      points: resolved.points,
      weak: resolved.weak,
      hint: resolved.weak && bracketHint[anchor.side] ? '内部已折叠/截断' : '',
    };
  }, [anchor, resolveBracket, bracketHint, file.path]);
  const applyBracket = useCallback((side: Side, line: number, column: number, text: string) => {
    setBracketAnchor({ file: file.path, side, line, column, text });
  }, [file.path]);
  useEffect(() => {
    if (!showBody) return;
    const element = root.current;
    if (!element) return;
    // 选区/方向键移动后重算；焦点不在本卡片时代码直接返回。
    const onSelection = () => {
      const caret = selectionCaret(element);
      if (caret) applyBracket(caret.side, caret.line, caret.column, caret.text);
    };
    // 单击位置在 pointerup 时用坐标重新算。行内高亮会把字符包进 span，
    // 词级着色或语法加载又可能在这期间重绘 source；click 的 target 会被
    // 替换掉而不再触发 click，坐标定位不受影响。
    const onPointerUp = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const start = pointerStart.current;
      if (!start) return;
      if (Math.abs(event.clientX - start.x) > 4 || Math.abs(event.clientY - start.y) > 4) return;
      // 同样用 composedPath：行内高亮可能已把 pointerdown 的 target 换掉，
      // Shadow DOM 里 elementFromPoint 又只能拿到宿主节点。路径里的
      // line/side 稳定，再用它查当前 DOM 的 source。
      const path = event.composedPath();
      const hit = path.find((node): node is HTMLElement => node instanceof HTMLElement && node.matches('[data-line][data-side]'));
      if (!hit) return;
      const side = hit.dataset.side;
      const line = Number(hit.dataset.line);
      if ((side !== 'before' && side !== 'after') || !Number.isFinite(line) || line < 1) return;
      const code = element.querySelector<HTMLElement>(`[data-line="${line}"][data-side="${side}"]`) ?? hit;
      if (!element.contains(code)) return;
      const source = code.querySelector<HTMLElement>('[data-source]');
      if (!source) return;
      const target = path.find((node): node is Element => node instanceof Element && source.contains(node)) ?? source;
      const index = caretIndexAtPoint(source, event.clientX, event.clientY, target);
      if (index >= 0) applyBracket(side, line, index, source.textContent ?? '');
    };
    document.addEventListener('selectionchange', onSelection);
    document.addEventListener('pointerup', onPointerUp, true);
    return () => {
      document.removeEventListener('selectionchange', onSelection);
      document.removeEventListener('pointerup', onPointerUp, true);
    };
  }, [showBody, applyBracket]);
  const items = useMemo(() => {
    const out: Item[] = [];
    for (const section of sections) {
      if (section.type === 'gap') { out.push({ type: 'gap', section }); continue; }
      const slice = viewRows.slice(section.start, section.end);
      let before = 0; let after = 0; let beforeStart = 0; let afterStart = 0;
      for (const row of slice) {
        if (row.type !== 'add') { before++; beforeStart ||= row.a.n; }
        if (row.type !== 'del') { after++; afterStart ||= row.b.n; }
      }
      const digest = hashText(slice.map((row) => row.type === 'add' ? `+${row.b.text}` : row.type === 'del' ? `-${row.a.text}` : ` ${row.a.text}\u0000${row.b.text}`).join('\n'));
      out.push({ type: 'header', text: `@@ −${beforeStart},${before} +${afterStart},${after} @@`, key: section.key, hash: digest, start: section.start, end: section.end });
      if (layout === 'split') for (const pair of splitPairs(slice)) out.push({ type: 'line', pair });
      else for (const row of slice) out.push({ type: 'line', row });
    }
    return out;
  }, [sections, viewRows, layout]);
  const hunkKeys = useMemo(() => items.flatMap((item) => item.type === 'header' ? [`${file.path}@${item.key}#${item.hash}`] : []), [items, file.path]);
  const reviewedSet = useMemo(() => new Set(pathReviewed), [pathReviewed]);
  const allHunksReviewed = hunkKeys.length > 0 && hunkKeys.every((key) => viewed || reviewedSet.has(key));
  // Every hunk in the file is reviewed -> the whole file counts as viewed.
  useEffect(() => { if (allHunksReviewed && !viewed) onViewed(); }, [allHunksReviewed, viewed, onViewed]);
  const identity = useMemo(() => ({ items, wrap }), [items, wrap]);
  const estimateAt = useMemo(() => (index: number) => {
    const item = items[index];
    const lines = itemLines(item);
    return estimateItem(item, wrap, 900, lines.after?.text ?? lines.before?.text ?? '');
  }, [items, wrap]);
  const { ref: content, virtual, range: view } = useDiffWindow(showBody ? items.length : 0, identity, showBody, 22, estimateAt, contentTop, 6);
  const columns = useMemo(() => {
    let before = 0; let after = 0;
    for (const item of items) {
      if (item.type !== 'line') continue;
      const lines = itemLines(item);
      before = Math.max(before, codeColumns(lines.before?.text));
      after = Math.max(after, codeColumns(lines.after?.text));
    }
    return { before, after, code: Math.max(before, after) };
  }, [items]);

  // 定位到行：先展开包含该行的折叠区，等重排完成后再滚动。
  const [pendingScroll, setPendingScroll] = useState('');
  useEffect(() => {
    if (revealToken === undefined || !open) return;
    const key = `${file.path}:${revealToken}:${targetSide}:${targetLine}`;
    if (lastReveal.current === key) return;
    if (!targetLine) { lastReveal.current = key; return; }
    const index = rows.findIndex((row) => targetSide === 'before' ? row.type !== 'add' && row.a.n === targetLine : row.type !== 'del' && row.b.n === targetLine);
    if (index < 0) return;
    const next = hunks.find((hunk) => hunk.start > index);
    const previous = [...hunks].reverse().find((hunk) => hunk.start + hunk.rows.length <= index);
    const start = previous ? previous.start + previous.rows.length : 0;
    const end = next ? next.start : rows.length;
    if (start >= end || index < start || index >= end) { setPendingScroll(key); return; }
    if (file.partial && fullText === null) {
      retryExpansion.current = () => { void loadFull(); };
      void loadFull();
      return;
    }
    const fromTop = index - start;
    const fromBottom = end - index;
    setExpanded((current) => {
      const gap = current[start] ?? { top: 0, bottom: 0 };
      if (fromTop <= fromBottom) return { ...current, [start]: { ...gap, top: Math.max(gap.top, fromTop + 4) } };
      return { ...current, [start]: { ...gap, bottom: Math.max(gap.bottom, fromBottom + 4) } };
    });
    setPendingScroll(key);
  }, [revealToken, targetLine, targetSide, rows, hunks, open, file.path, file.partial, fullText, loadFull]);

  useEffect(() => {
    if (!pendingScroll || !showBody) return;
    const scroller = content.current?.closest<HTMLElement>('[data-review-scroll]');
    const element = root.current;
    if (!scroller || !element) return;
    const index = targetLine
      ? items.findIndex((item) => itemLines(item)[targetSide]?.n === targetLine)
      : items.findIndex((item) => item.type === 'header');
    if (targetLine && index < 0) return;
    lastReveal.current = pendingScroll;
    setPendingScroll('');
    // Keep the target below the floating search panel instead of hiding it.
    const panel = appQuery<HTMLElement>('[data-search-panel="true"]');
    const offset = panel ? Math.max(100, panel.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top + 16) : 100;
    // 文件树跳转把第一段 hunk 顶到卡片吸顶头下面；行跳转仍按面板下缘对齐。
    const head = root.current?.querySelector<HTMLElement>('header');
    const anchor = targetLine || panel ? offset : (head?.offsetHeight ?? 0) + 10;
    const top = element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop + (index >= 0 ? virtual.offsetOf(index) - anchor : 0);
    scroller.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
    // 行高在卡片布局前是估算值，目标行出现后再校几帧。
    // 用户一滚就停；上一次跳转的循环先清掉，避免叠加抢滚动。
    let frame = 0;
    let tries = 0;
    let cancelled = false;
    const stop = () => {
      cancelled = true;
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    };
    settleStop.current?.();
    settleStop.current = stop;
    const release = onUserScroll(scroller, stop);
    const settle = () => {
      frame = 0;
      if (cancelled || !root.current) { release(); return; }
      const line = targetLine
        ? root.current.querySelector<HTMLElement>(`[data-line="${targetLine}"][data-side="${targetSide}"]`)
        : root.current.querySelector<HTMLElement>('[data-hunk-head]');
      if (!line) {
        if (tries++ < 8) frame = requestAnimationFrame(settle);
        else release();
        return;
      }
      const delta = line.getBoundingClientRect().top - (scroller.getBoundingClientRect().top + anchor);
      if (Math.abs(delta) > 4) scroller.scrollTop += delta;
      if (Math.abs(delta) <= 4 || tries++ >= 8) { settleStop.current = null; release(); return; }
      frame = requestAnimationFrame(settle);
    };
    frame = requestAnimationFrame(settle);
    // 不在这里返回取消函数：setPendingScroll('') 会立刻重跑本 effect，
    // 循环由下一次跳转或用户滚动结束。
  }, [pendingScroll, showBody, items, virtual, targetLine, targetSide]);

  const expand = (section: DiffSection, end: 'top' | 'bottom') => {
    if (loadingFull.current) return;
    void revealWithContent(() => setExpanded((current) => {
      const next = growExpansion(section, current[section.key] ?? { top: 0, bottom: 0 }, end);
      return next ? { ...current, [section.key]: next } : current;
    }));
  };
  // 双击只展开这一段，其他折叠区保持原样。
  const revealWholeGap = (section: DiffSection) => {
    void revealWithContent(() => setExpanded((current) => {
      const previous = current[section.key] ?? { top: 0, bottom: 0 };
      return { ...current, [section.key]: { top: previous.top + (section.end - section.start), bottom: previous.bottom } };
    }));
  };
  const hasGaps = sections.some((section) => section.type === 'gap');
  itemsRef.current = items;
  // The diff draws its own selection, so Ctrl+C is served from the line range
  // instead of the browser selection. Clicking outside or Esc clears it.
  useEffect(() => {
    if (!picked) return;
    const onCopy = (event: ClipboardEvent) => {
      const range = pickedRef.current;
      const text = range ? textInRange(range) : '';
      if (!text) return;
      event.clipboardData?.setData('text/plain', text);
      event.preventDefault();
    };
    const onDown = (event: PointerEvent) => {
      if (!root.current || !event.composedPath().includes(root.current)) { setPicked(null); clearCodeSelection(); }
    };
    const onKey = (event: KeyboardEvent) => {
      // Esc belongs to open dialogs (search, export) first.
      if (event.key !== 'Escape' || appQuery('[role="dialog"]')) return;
      setPicked(null);
      clearCodeSelection();
    };
    document.addEventListener('copy', onCopy);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked]);
  // Split view repeats both sides in one row, so the snippet is rebuilt from
  // the rows of the quoted side only.
  const linesInRange = (range: PickedRange): { side: Side; line: number; text: string }[] => {
    const span = pickedRows(range);
    if (!span) return [];
    const out: { side: Side; line: number; text: string }[] = [];
    const list = itemsRef.current;
    for (let index = span[0]; index <= span[1] && index < list.length; index++) {
      const own = itemLines(list[index]);
      const pick = layout === 'split' ? own[range.side] : own.after ?? own.before;
      if (!pick) continue;
      out.push({ side: own.after === pick ? 'after' : 'before', line: pick.n, text: pick.text });
    }
    return out;
  };
  const textInRange = (range: PickedRange): string => linesInRange(range).map((entry) => entry.text).join('\n');
  const startComment = (side: Side, line: DiffLine) => {
    const range = pickedRef.current;
    setPicked(null);
    clearCodeSelection();
    const owned = range ? linesInRange(range).filter((entry) => layout !== 'split' || entry.side === side) : [];
    const first = owned[0];
    const last = owned[owned.length - 1];
    if (range && first && last && owned.length > 1) {
      setComment({ side: first.side, start: first.line, end: last.line, snippet: quoteSnippet(owned.map((entry) => entry.text).join('\n')) });
      setDraft('');
      return;
    }
    setComment({ side, start: line.n, end: line.n, snippet: line.text });
    setDraft('');
  };
  const beginSelection = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest('button, input, label, textarea, a, [data-source]')) return;
    const body = content.current;
    const row = target.closest<HTMLElement>('[data-virtual-row]');
    if (!body || !row) return;
    const side = sideAt(row, event.clientX);
    const first = sideLine(row, side, event.clientY);
    if (!first) return;
    const rowIndex = (element: Element | null): number => {
      const own = element?.closest<HTMLElement>('[data-virtual-row]');
      return own ? Number(own.dataset.virtualRow) : -1;
    };
    const anchor = rowIndex(row);
    if (anchor < 0) return;
    event.preventDefault();
    selectionCleanup.current();
    setPicked({ side, anchor, focus: anchor });
    let pointerY = event.clientY;
    let frame = 0;
    const scroller = body.closest<HTMLElement>('[data-review-scroll]');
    const paint = () => {
      const hovered = rowNear(body, pointerY);
      const target2 = rowIndex(hovered);
      if (target2 >= 0) setPicked({ side, anchor, focus: target2 });
    };
    // Dragging past the viewport edge scrolls, so a long range can be picked in
    // one gesture even though rows are virtualized.
    const scroll = () => {
      frame = 0;
      const bounds = scroller?.getBoundingClientRect();
      if (!scroller || !bounds) return;
      const edge = 40;
      const step = pointerY < bounds.top + edge ? -16 : pointerY > bounds.bottom - edge ? 16 : 0;
      if (!step) return;
      scroller.scrollTop += step;
      paint();
      frame = requestAnimationFrame(scroll);
    };
    const move = (pointer: PointerEvent) => {
      pointerY = pointer.clientY;
      paint();
      if (!frame) frame = requestAnimationFrame(scroll);
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      if (frame) cancelAnimationFrame(frame);
      const range = pickedRef.current;
      if (range) setCodeSelection(textInRange(range));
      selectionCleanup.current = () => {};
    };
    selectionCleanup.current = stop;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop, { once: true });
    window.addEventListener('pointercancel', stop, { once: true });
  };
  const renderGutter = (side: Side, line?: DiffLine) => <div className={styles.gutter}>
    {line && <><button type="button" className={styles.commentAdd} title={`评论 ${side === 'before' ? 'L' : 'R'}${line.n}`} aria-label={`评论 ${side === 'before' ? 'L' : 'R'}${line.n}`} onMouseDown={() => { /* keep the picked range for the comment quote */ }} onClick={() => startComment(side, line)}>+</button><span className={styles.lineNo}>{line.n}</span></>}
  </div>;
  const paintLine = (side: Side, line: DiffLine) => {
    const html = painters
      ? painters[side].paint(line.n, line.text, word, marks[side].get(line.n))
      : highlight(line.text, sourceLanguage, word, marks[side].get(line.n));
    if (!activeBracket || activeBracket.side !== side) return html;
    let marked = html;
    for (const point of activeBracket.points) {
      if (point.line !== line.n) continue;
      const attributes = activeBracket.weak
        ? ` data-bracket-weak="1"${activeBracket.hint ? ` title="${activeBracket.hint}"` : ''}`
        : '';
      marked = markChar(
        marked,
        point.column,
        activeBracket.weak ? `${styles.bracket} ${styles.bracketWeak}` : styles.bracket,
        attributes,
      );
    }
    return marked;
  };
  const cell = (rowIndex: number, side: Side, line?: DiffLine, change?: 'add' | 'del') => <div data-scroll-side={line ? (layout === 'unified' ? 'after' : side) : undefined} className={cx(styles.cell, change && styles[change], !line && styles.blank)}>
    {line && <span className={cx(styles.code, targetLine === line.n && targetSide === side && styles.target, isPicked(picked, rowIndex, side) && styles.picked)} data-side={side} data-line={line.n} onPointerDown={(event) => { pointerStart.current = { x: event.clientX, y: event.clientY }; }} onClick={(event) => {
      const start = pointerStart.current;
      pointerStart.current = null;
      if (start && (Math.abs(event.clientX - start.x) > 4 || Math.abs(event.clientY - start.y) > 4)) return;
      const source = event.currentTarget.querySelector<HTMLElement>('[data-source]');
      if (!source) return;
      if (pickedRef.current) { setPicked(null); clearCodeSelection(); }
      const caret = event.detail === 1 ? caretIndexAtPoint(source, event.clientX, event.clientY, event.target as Element) : -1;
      const selected = wordAtPoint(event, source, line.text, caret);
      if (selected !== null) onWord(selected);
    }}><span className={styles.sign} aria-hidden>{change === 'add' ? '+' : change === 'del' ? '−' : ' '}</span><span className={styles.source} data-source dangerouslySetInnerHTML={{ __html: paintLine(side, line) || '&nbsp;' }} /></span>}
  </div>;

  const slash = file.path.lastIndexOf('/');
  const dir = slash >= 0 ? file.path.slice(0, slash + 1) : '';
  const name = slash >= 0 ? file.path.slice(slash + 1) : file.path;

  return <section ref={root} style={{ '--before-w': `calc(${columns.before}ch + 32px)`, '--after-w': `calc(${layout === 'split' ? columns.after : columns.code}ch + 32px)` } as CSSProperties} className={cx(styles.card, wrap && styles.wrap, layout === 'split' && styles.splitMode, viewed && styles.isViewed)} data-file={file.path}>
    <header className={styles.head} data-file-head>
      <button className={styles.toggle} type="button" aria-expanded={open} aria-label={`${open ? '折叠' : '展开'} ${file.path}`} onClick={() => onOpenChange(file.path, !open)}>
        {open ? <IconChevronDown width={14} height={14} /> : <IconChevronRight width={14} height={14} />}
      </button>
      <FileIcon name={name} size={14} className={styles.fileIcon} />
      <span className={styles.path} title={file.old_path ? `${file.old_path} → ${file.path}` : file.path}>
        {file.old_path
          ? <><span className={styles.oldPath}>{file.old_path}</span><span className={styles.arrow}>→</span><b>{name}</b></>
          : <><span className={styles.dir}>{dir}</span><b>{name}</b></>}
      </span>
      <span className={cx(styles.badge, styles[`badge_${file.status}`])}>{STATUS[file.status]}</span>
      <button type="button" className={styles.locate} aria-label={`在文件列表定位 ${name}`} title="在文件列表定位" onClick={() => dispatch({ type: 'tree/focus', path: file.path })}><IconLocate width={16} height={16} /></button>
      {!pending && (hasGaps || full) && <button type="button" className={styles.openAll} aria-pressed={full} disabled={fullPhase === 'loading'} title={full ? '收起，回到 diff 视图' : '读取 head 版本并显示整个文件'} onClick={toggleFull}>{fullPhase === 'loading' ? '读取中…' : full ? '收起' : '展开全部'}</button>}
      {!pending && <button type="button" className={styles.copyPath} aria-label={`复制路径 ${file.path}`} title={copied ? '已复制' : '复制文件路径'} onClick={() => void copyPath()}>{copied ? '已复制' : '复制路径'}</button>}
      {!pending && <span className={styles.stat}><b className={styles.plus}>+{stat.adds}</b><b className={styles.minus}>−{stat.dels}</b></span>}
      <label className={styles.viewed} title="标记整个文件已查看；取消会清除该文件的段落标记">
        <input type="checkbox" checked={viewed || allHunksReviewed} onChange={() => {
          if (viewed || allHunksReviewed) { if (viewed) onViewed(); onHunkReplace([]); }
          else { onHunkReplace(hunkKeys); if (!viewed) onViewed(); }
        }} />
        <span>已查看</span>
      </label>
    </header>
    {!pending && fullPhase === 'error' && <div className={styles.fullError} role="alert">
      <span>读取文件内容失败：{fullError}</span>
      <button type="button" onClick={() => retryExpansion.current?.()}>重试</button>
    </div>}
    {pending && <div className={styles.pending} data-skeleton="file" aria-label={`正在读取 ${file.path}`}>
      {[92, 74, 88, 61, 80, 45].map((width, row) => <span key={row} style={{ width: `${width}%` }} />)}
    </div>}
    {showBody && <div ref={content} className={styles.body} onPointerDown={beginSelection}>
      {media && <div className={styles.media} data-media-preview={media}>
        <div className={styles.mediaBar} role="group" aria-label={media === 'svg' ? 'SVG 预览' : '图片预览'}>
          <span className={styles.mediaLabel}>{media === 'svg' ? 'SVG 预览' : '图片预览'}</span>
          {media === 'svg' && <>
            <button type="button" aria-pressed={!svgSource} onClick={() => setSvgSource(false)}>渲染</button>
            <button type="button" aria-pressed={svgSource} onClick={() => setSvgSource(true)}>源码</button>
          </>}
        </div>
        {!svgSource && mediaURL && <img className={styles.mediaImage} src={mediaURL} alt={`${file.path} 预览`} data-media-src={mediaURL} onError={() => setMediaFailed(true)} />}
        {!svgSource && !mediaURL && <p className={styles.mediaHint}>当前数据源不能读取图片字节。</p>}
        {!svgSource && mediaFailed && <p className={styles.mediaHint} role="alert">图片加载失败。{media === 'svg' ? '可以切到源码查看。' : ''}</p>}
      </div>}
      {diffVisible && <>
      {!items.length && <div className={styles.clean}>没有可显示的文本改动。</div>}
      <div aria-hidden style={{ height: view.top }} />
      {items.slice(view.start, view.end).map((item, offset) => {
        const index = view.start + offset;
        if (item.type === 'gap') {
          // 折叠条只做两件事：箭头走统一的改动导航，标签展开 5 行。
          // 方向跟屏幕一致：leading 区块只有下方有隐藏行，其余向上展开。
          const open = item.section.leading ? 'bottom' : 'top';
          const hidden = item.section.end - item.section.start;
          return <div key={index} data-virtual-row={index} className={styles.gap} onClick={(event) => { if (!(event.target as HTMLElement).closest('button')) expand(item.section, open); }}>
            <div className={styles.gapNav} role="group" aria-label="改动导航">
              <button type="button" className={styles.gapNavUp} aria-label="上一处改动" title="上一处改动 (Alt+↑)" onClick={() => onNav?.(-1, { path: file.path, row: item.section.start })}><IconChevronUp width={12} height={12} /></button>
              <button type="button" className={styles.gapNavDown} aria-label="下一处改动" title="下一处改动 (Alt+↓)" onClick={() => onNav?.(1, { path: file.path, row: item.section.end })}><IconChevronDown width={12} height={12} /></button>
            </div>
            <button type="button" className={styles.gapLabel} aria-busy={fullPhase === 'loading' || undefined} title={`展开 5 行（共折叠 ${hidden} 行）；双击展开整段`} onClick={() => expand(item.section, open)} onDoubleClick={(event) => { event.preventDefault(); revealWholeGap(item.section); }}>已折叠 {hidden} 行</button>
            <span className={styles.gapHint}>{fullPhase === 'loading' ? '读取中…' : '点击展开 5 行'}</span>
          </div>;
        }
        if (item.type === 'header') {
          const fullKey = `${file.path}@${item.key}#${item.hash}`;
          const done = viewed || reviewedSet.has(fullKey);
          // 展开折叠区后块头会并入上一段，按区间判断目标是否落在这一段里。
          const current = !!navTarget && navTarget.path === file.path && navTarget.rowStart >= item.start && navTarget.rowStart < item.end;
          return <div key={index} data-virtual-row={index} data-hunk-head data-hunk-row={item.start} data-hunk-end={item.end} data-hunk-current={current || undefined} className={cx(styles.hunkHead, done && styles.hunkDone, current && styles.hunkCurrent)}>
            <span>{item.text}</span>
          </div>;
        }
        const lines = itemLines(item);
        const changed = item.pair ? item.pair.changed : item.row!.type !== 'equal';
        const commentHere = comment && lines[comment.side]?.n === comment.end;
        return <div key={index} data-virtual-row={index}>
          <div className={styles.row}>
            {layout === 'split' ? <>{renderGutter('before', lines.before)}{cell(index, 'before', lines.before, changed && lines.before ? 'del' : undefined)}{renderGutter('after', lines.after)}{cell(index, 'after', lines.after, changed && lines.after ? 'add' : undefined)}</> : <>{renderGutter('before', lines.before)}{renderGutter('after', lines.after)}{cell(index, item.row!.type === 'del' ? 'before' : 'after', lines.after ?? lines.before, item.row!.type === 'equal' ? undefined : item.row!.type)}</>}
          </div>
          {isMarkdownPath(file.path) && (() => {
            const markdownSide: Side = lines.after ? 'after' : 'before';
            const refs = markdownImages(lines.after?.text ?? lines.before?.text ?? '');
            if (!refs.length) return null;
            return <div className={styles.mdImages} data-markdown-images>
              {refs.map((entry, imageIndex) => {
                const url = imageURL(source, file.path, entry.src, markdownSide);
                if (!url) return null;
                return <figure key={`${index}-${imageIndex}`} className={styles.mdImage} data-markdown-image={entry.src}>
                  <img src={url} alt={entry.alt} loading="lazy" decoding="async" />
                  <figcaption>{entry.alt || entry.src}</figcaption>
                </figure>;
              })}
            </div>;
          })()}
          {(() => {
            const attached = pathComments.filter((entry) => entry.quote && entry.quote.end === (entry.quote.side === 'before' ? lines.before?.n : lines.after?.n));
            const existing = pathThreads.filter((thread) => (thread.side ?? 'after') === 'after' ? lines.after?.n === thread.end : lines.before?.n === thread.end);
            if (!attached.length && !existing.length) return null;
            return <div className={styles.inlineThread}>
              {existing.map((thread) => <InlineThread key={thread.id} thread={thread} onOpen={() => dispatch({ type: 'threads/focus', id: thread.id })} />)}
              {attached.map((entry) => <CommentCard key={entry.id} comment={entry} compact />)}
            </div>;
          })()}
          {commentHere && <form className={styles.inlineComment} onSubmit={(event) => {
            event.preventDefault();
            submitComment();
          }}>
            <label>评论 {comment.side === 'before' ? 'L' : 'R'}{comment.start}{comment.end > comment.start ? `–${comment.end}` : ''}<textarea aria-label="行内评论" autoFocus value={draft} onChange={(event) => setDraft(event.target.value)} onPaste={(event) => void paste.onPaste(event)} onKeyDown={(event) => {
              if (isSubmitShortcut(event)) { event.preventDefault(); submitComment(); return; }
              // Esc 关闭输入框；有草稿先确认，不把按键交给整页的清除选择逻辑。
              if (isCancelShortcut(event)) {
                event.stopPropagation();
                if (draft.trim() && !window.confirm('关闭评论框？已输入的内容会丢弃。')) return;
                setComment(null);
                setDraft('');
              }
            }} placeholder="写下审查意见，可粘贴图片…" /></label>
            {paste.error && <p className={styles.pasteError}>{paste.error}</p>}
            <div><span className={styles.shortcut}>{submitShortcutLabel('加入 Review')}</span><Button size="small" onClick={() => { setComment(null); setDraft(''); }}>取消</Button><Button size="small" variant="primary" type="submit" disabled={!draft.trim() || paste.uploading}>{paste.uploading ? '上传中…' : '加入 Review'}</Button></div>
          </form>}
        </div>;
      })}
      <div aria-hidden style={{ height: Math.max(0, virtual.totalHeight - virtual.offsetOf(view.end)) }} />
      </>}
    </div>}
    {open && !wrap && diffVisible && items.length > 0 && (visible
      ? <DiffHorizontalScroll root={root} split={layout === 'split'} refresh={`${view.start}:${view.end}`} />
      : <div className={styles.scrollbars} data-split={layout === 'split'} aria-hidden><div className={styles.railWrap} /></div>)}
  </section>;
});


function InlineThread({ thread, onOpen }: { thread: Thread; onOpen: () => void }) {
  const first = thread.comments[0];
  const replies = thread.comments.length - 1;
  return <button type="button" className={`${styles.threadBubble} ${thread.resolved ? styles.threadBubbleResolved : ''}`}
    onClick={onOpen} aria-label={`打开 ${thread.path}:${thread.end} 的评论线程`}>
    {first?.avatar
      ? <img className={styles.threadAvatar} src={first.avatar} alt="" loading="lazy" />
      : <span className={styles.threadAvatarFallback} aria-hidden>{(first?.author || '?').slice(0, 1).toUpperCase()}</span>}
    <span className={styles.threadBubbleBody}>
      <span className={styles.threadBubbleHead}>
        <b>{first?.author || '未知作者'}</b>
        <time>{relativeTime(first?.createdAt ?? 0)}</time>
        {thread.pending && <em className={styles.threadPending}>Pending</em>}
        {thread.resolved && <em className={styles.threadResolved}>Resolved</em>}
        {replies > 0 && <em className={styles.threadReplies}>{replies} 条回复</em>}
      </span>
      <span className={styles.threadBubbleText}>{first?.body || ''}</span>
    </span>
  </button>;
}

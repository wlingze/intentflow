import {
  forwardRef,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type RefObject,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { cx } from './format';

export type ButtonVariant = 'default' | 'primary' | 'ghost' | 'danger';
export type ControlSize = 'default' | 'small';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ControlSize;
}

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  default: '',
  primary: 'btnPrimary',
  ghost: 'btnGhost',
  danger: 'btnDanger',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'default', size = 'default', className, type, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type ?? 'button'}
      className={cx('btn', BUTTON_VARIANTS[variant], size === 'small' && 'btnSmall', className)}
      {...rest}
    />
  );
});

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, className, title, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      className={cx('iconBtn', className)}
      aria-label={label}
      title={title ?? label}
      {...rest}
    />
  );
});

export function Toolbar({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cx('ui-toolbar', className)} {...rest} />;
}

export function Panel({ className, ...rest }: HTMLAttributes<HTMLElement>) {
  return <section className={cx('ui-panel', className)} {...rest} />;
}

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  heading?: ReactNode;
}

export function Card({ heading, className, children, ...rest }: CardProps) {
  return (
    <div className={cx('ui-card', className)} {...rest}>
      {heading !== undefined && <div className="ui-card-head">{heading}</div>}
      {children}
    </div>
  );
}

export interface ListRowProps extends HTMLAttributes<HTMLDivElement> {
  selected?: boolean;
}

export function ListRow({ selected, className, ...rest }: ListRowProps) {
  return <div className={cx('ui-list-row', className)} data-selected={selected || undefined} {...rest} />;
}

export type Tone = 'default' | 'green' | 'red' | 'amber' | 'blue' | 'accent' | 'muted';

const TONES: Record<Tone, string> = {
  default: '',
  green: 'ui-tag-green',
  red: 'ui-tag-red',
  amber: 'ui-tag-amber',
  blue: 'ui-tag-blue',
  accent: 'ui-tag-accent',
  muted: 'ui-tag-muted',
};

export interface TagProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: Tone;
}

export function Tag({ tone = 'default', className, ...rest }: TagProps) {
  return <span className={cx('ui-tag', TONES[tone], className)} {...rest} />;
}

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: Tone;
}

export function Badge({ tone = 'default', className, ...rest }: BadgeProps) {
  return <span className={cx('ui-badge', TONES[tone], className)} {...rest} />;
}

export interface EmptyStateProps {
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ title, children, action, className }: EmptyStateProps) {
  return (
    <div className={cx('ui-empty', className)}>
      <strong>{title}</strong>
      {children}
      {action}
    </div>
  );
}

export interface TooltipProps {
  content: ReactNode;
  children: ReactNode;
  className?: string;
}

export function Tooltip({ content, children, className }: TooltipProps) {
  return (
    <span className={cx('ui-tooltip', className)}>
      {children}
      <span className="ui-tooltip-content" role="tooltip">{content}</span>
    </span>
  );
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input(
  { className, ...rest },
  ref,
) {
  return <input ref={ref} className={cx('input', className)} {...rest} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea(
  { className, ...rest },
  ref,
) {
  return <textarea ref={ref} className={cx('input', className)} {...rest} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select(
  { className, ...rest },
  ref,
) {
  return <select ref={ref} className={cx('ui-select', className)} {...rest} />;
});

export interface ModalProps {
  open: boolean;
  title: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  onClose: () => void;
}

export function Modal({ open, title, children, actions, onClose }: ModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="ui-modal-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="ui-modal" role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined}>
        <div className="ui-modal-head">{title}</div>
        <div className="ui-modal-body">{children}</div>
        {actions && <div className="ui-modal-actions">{actions}</div>}
      </div>
    </div>
  );
}

export interface ToastProps {
  kind?: 'info' | 'success' | 'error';
  message: ReactNode;
}

export function Toast({ kind = 'info', message }: ToastProps) {
  return (
    <div className={cx('ui-toast', kind !== 'info' && `ui-toast-${kind}`)} role="status" aria-live="polite">
      <span className="ui-toast-dot" />
      {message}
    </div>
  );
}

export interface TabItem<T extends string = string> {
  id: T;
  label: ReactNode;
}

export interface TabsProps<T extends string = string> {
  items: Array<TabItem<T>>;
  value: T;
  onChange: (id: T) => void;
  className?: string;
  ariaLabel?: string;
}

export function Tabs<T extends string>({ items, value, onChange, className, ariaLabel }: TabsProps<T>) {
  return (
    <div className={cx('ui-tabs', className)} role="tablist" aria-label={ariaLabel}>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={item.id === value}
          className="ui-tab"
          data-active={item.id === value || undefined}
          onClick={() => onChange(item.id)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

export interface SplitterProps {
  direction?: 'vertical' | 'horizontal';
  onDelta?: (delta: number) => void;
  className?: string;
  label?: string;
}

export function Splitter({ direction = 'vertical', onDelta, className, label = '调整大小' }: SplitterProps) {
  const [dragging, setDragging] = useState(false);
  const start = useRef<{ x: number; y: number } | null>(null);
  return (
    <div
      className={cx('ui-splitter', className)}
      role="separator"
      aria-label={label}
      aria-orientation={direction === 'vertical' ? 'vertical' : 'horizontal'}
      data-direction={direction}
      data-dragging={dragging || undefined}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = { x: event.clientX, y: event.clientY };
        setDragging(true);
      }}
      onPointerMove={(event) => {
        if (!start.current) return;
        const delta = direction === 'vertical' ? event.clientX - start.current.x : event.clientY - start.current.y;
        if (delta !== 0) onDelta?.(delta);
      }}
      onPointerUp={() => {
        start.current = null;
        setDragging(false);
      }}
      onPointerCancel={() => {
        start.current = null;
        setDragging(false);
      }}
    />
  );
}

export interface VirtualListProps<T> {
  items: T[];
  height: number;
  rowHeight: number;
  renderItem: (item: T, index: number) => ReactNode;
  className?: string;
  overscan?: number;
}

export function VirtualList<T>({ items, height, rowHeight, renderItem, className, overscan = 4 }: VirtualListProps<T>) {
  const [scrollTop, setScrollTop] = useState(0);
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const visible = Math.ceil(height / rowHeight) + overscan * 2;
  const end = Math.min(items.length, start + visible);
  const slice = useMemo(() => items.slice(start, end), [items, start, end]);
  return (
    <div className={cx('ui-virtual', className)} style={{ height }} onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}>
      <div className="ui-virtual-spacer" style={{ height: items.length * rowHeight }}>
        <div style={{ transform: `translateY(${start * rowHeight}px)` }}>
          {slice.map((item, index) => renderItem(item, start + index))}
        </div>
      </div>
    </div>
  );
}

export function useResize<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, size] as const;
}

export function useHotkeys(map: Record<string, (event: KeyboardEvent) => void>, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      const handler = map[event.key];
      if (!handler) return;
      if (!event.metaKey && !event.ctrlKey && !event.altKey) event.preventDefault();
      handler(event);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [map, enabled]);
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  if (seconds < 60) return `${Math.round(seconds)}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
  return `${Math.floor(seconds / 86400)}d ${Math.floor((seconds % 86400) / 3600)}h`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

export interface RowRange {
  start: number;
  end: number;
}

/**
 * 固定行高、跟随文档滚动的可见区间。
 * 列表不自己滚动（整页滚），所以不能复用 VirtualList；这里只算区间，
 * 占位高度由调用方渲染。rowHeight 必须与 CSS 一致。
 */
export function useRowRange(
  ref: RefObject<HTMLElement | null>,
  count: number,
  rowHeight: number,
  overscan = 6,
): RowRange {
  const [range, setRange] = useState<RowRange>(() => ({
    start: 0,
    end: Math.min(count, Math.ceil(800 / rowHeight) + overscan * 2),
  }));
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const element = ref.current;
      if (!element) return;
      // 只读一次 rect；元素没变时滚动不会让布局失效，读它是安全的。
      const top = element.getBoundingClientRect().top;
      const viewport = window.innerHeight || 800;
      const start = Math.max(0, Math.min(count, Math.floor(-top / rowHeight) - overscan));
      const end = Math.max(start, Math.min(count, Math.ceil((viewport - top) / rowHeight) + overscan));
      setRange((previous) => (previous.start === start && previous.end === end ? previous : { start, end }));
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    update();
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [ref, count, rowHeight, overscan]);
  return range;
}

// Format helpers, theme, shared hooks and presentational components live in
// this package so every consumer renders the same primitives.
export { baseName, cx, dirName, escapeHtml, relativeTime, shortPath, timeLabel } from './format';
export {
  applyTheme,
  loadThemeMode,
  nextThemeMode,
  resolveTheme,
  saveThemeMode,
  themeLabel,
  themeTarget,
  watchSystemTheme,
  type ResolvedTheme,
  type ThemeMode,
} from './theme';
export { useDiffWindow } from './hooks/useDiffWindow';
export { useImagePaste } from './hooks/useImagePaste';
export { CommentBody } from './components/CommentBody';
export { NoteList, type NoteItem, type NoteListProps } from './components/NoteList';
export { NoteComposer, type NoteComposerProps } from './components/NoteComposer';
export { Pager, type PagerProps } from './components/Pager';
export type { CodeFile, CodeStatus, Side } from './types';

// Shared workbench pieces consumed by filesview and devplatform.
export { applyHostTheme, type HostThemeOptions } from './devplatform/theme';
export { Markdown, type MarkdownProps } from './devplatform/Markdown';
export { renderMarkdown, type MarkdownOptions, type TaskRefInfo } from './devplatform/renderMarkdown';
export { ResizeHandle, type ResizeHandleProps } from './devplatform/ResizeHandle';
export { ResizableSplit, type ResizableSplitProps } from './devplatform/ResizableSplit';
export { FileTree, type FileTreeProps } from './devplatform/FileTree';
export { SvgPreview } from './devplatform/SvgPreview';
export { DiffView } from './devplatform/DiffView';
export { diffRows } from './devplatform/diff';
export { FileBrowser, type FileBrowserProps } from './devplatform/FileBrowser';
export { Review, type ReviewProps } from './devplatform/Review';
export type { FileEntry, FileContent, DiffFile, DiffPayload } from './devplatform/types';
export { EmbeddedTool, type EmbeddedToolProps } from './devplatform/EmbeddedTool';

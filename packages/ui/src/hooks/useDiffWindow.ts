import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { RowVirtualizer, type VirtualWindow } from '../virtual/virtual';

/** Virtual rows in the shared document scroller, not a nested scrolling pane. */
/**
 * Virtual window over rows drawn in the shared document scroller.
 * `active` must turn true together with the element mount: the layout effect
 * reads the element, so it has to re-run once the body really exists.
 */
export function useDiffWindow(count: number, identity: unknown, active: boolean, estimatedHeight = 22, estimateAt?: (index: number) => number, contentTop?: number, overscan = 12) {
  const ref = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- estimateAt reads the same items identity
  const virtual = useMemo(() => new RowVirtualizer(count, estimatedHeight, estimateAt), [count, identity, estimatedHeight]);
  const [revision, setRevision] = useState(0);
  const [measured, setMeasured] = useState<{ virtual: RowVirtualizer; range: VirtualWindow } | null>(null);
  // 首次挂载或切换行集时先画顶部的预渲染行，不等视口测量。
  const range = measured?.virtual === virtual ? measured.range : virtual.window(0, 0);
  const refresh = useRef<() => void>(() => {});

  useLayoutEffect(() => {
    const element = ref.current;
    const scroller = element?.closest<HTMLElement>('[data-review-scroll]');
    if (!active || !element || !scroller) return;
    let frame = 0;
    // contentTop 是卡片在滚动内容里的顶部偏移（DiffStage 的 offsets 已算好）。
    // 有它就不必读 rect：滚动回调里读 rect 会强制同步布局，每帧一次。
    const top = contentTop;
    // 高度在 rAF 里读；在 ResizeObserver 回调里读会强制一次同步布局。
    let viewport = 0;
    let viewportDirty = true;
    const sync = () => {
      frame = 0;
      if (viewportDirty || !viewport) {
        viewport = scroller.clientHeight;
        viewportDirty = false;
      }
      let offset: number;
      if (top === undefined) {
        const parent = scroller.getBoundingClientRect();
        const rect = element.getBoundingClientRect();
        offset = Math.max(0, parent.top - rect.top);
      } else {
        offset = Math.max(0, scroller.scrollTop - top);
      }
      const next = virtual.window(offset, viewport, overscan);
      setMeasured((previous) => {
        const old = previous?.virtual === virtual ? previous.range : null;
        return old && old.start === next.start && old.end === next.end && old.top === next.top && old.totalHeight === next.totalHeight
          ? previous : { virtual, range: next };
      });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(sync); };
    refresh.current = schedule;
    // DiffStage 已经按文件决定是否挂载正文，不再用第二个观察器清空行窗口。
    scroller.addEventListener('scroll', schedule, { passive: true });
    const resize = new ResizeObserver(() => {
      viewportDirty = true;
      schedule();
    });
    resize.observe(scroller);
    schedule();
    return () => { scroller.removeEventListener('scroll', schedule); resize.disconnect(); cancelAnimationFrame(frame); };
  }, [virtual, active, contentTop, overscan]);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    let frame = 0;
    const pending = new Map<number, number>();
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const index = Number((entry.target as HTMLElement).dataset.virtualRow);
        pending.set(index, entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height);
      }
      if (!frame) frame = requestAnimationFrame(() => {
        let changed = false;
        for (const [index, height] of pending) changed = virtual.setHeight(index, height) || changed;
        pending.clear(); frame = 0;
        if (changed) { setRevision((value) => value + 1); refresh.current(); }
      });
    });
    element.querySelectorAll<HTMLElement>('[data-virtual-row]').forEach((row) => observer.observe(row));
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [virtual, range.start, range.end]);
  void revision;
  return { ref, virtual, range };
}

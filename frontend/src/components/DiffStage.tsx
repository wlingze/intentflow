import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useApp, useAppDispatch } from '../state/AppProvider';
import { useReviewData } from '../state/selectors';
import { FileDiffCard } from './FileDiffCard';
import { IconBranch } from './Icons';
import { sortedPaths } from '../lib/visibleFiles';
import { estimateFileHeight, fileOffsets, fileWindow, lowerBound, revealWindow } from '../lib/fileWindow';
import { markOnce } from '../lib/marks';
import styles from './DiffStage.module.css';

const EMPTY_STAT = { adds: 0, dels: 0 };
const EMPTY_HEIGHTS = new Map<string, number>();
const COLLAPSED_HEIGHT = 42;

export function DiffStage() {
  const { code, viewed, payload, comments, reviewedHunks, preview, pending } = useApp();
  const dispatch = useAppDispatch();
  const { files, stats, truncated, skipped, digests } = useReviewData();
  const pendingSet = useMemo(() => new Set(pending), [pending]);
  const viewedEntry = (path: string) => `${path}#${digests.get(path) ?? ''}`;
  const base = payload?.review.comparison.beforeLabel ?? payload?.review.before ?? '';
  const after = payload?.review.comparison.afterLabel ?? payload?.review.after ?? '';
  const scroller = useRef<HTMLDivElement>(null);
  const visible = useRef<string[]>([]);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(800);
  // 真实高度：卡片挂载后由 ResizeObserver 写回。未测量的文件才用估算值。
  // 折叠、二进制、无正文、换行都会让估算偏差很大，只用估算当占位会滚进空白。
  const [measured, setMeasured] = useState<Map<string, number>>(EMPTY_HEIGHTS);
  const heights = useRef(measured);
  heights.current = measured;

  const allViewed = files.length > 0 && files.every((file) => viewed.includes(viewedEntry(file.path)));
  // 文件级窗口：只挂视口附近 ±1 屏的卡片，其余用等高占位。
  // 已查看的文件默认折叠，正文不占高度；按展开估算会让占位高出几十万像素。
  const estimated = useMemo(() => files.map((file) => (viewed.includes(viewedEntry(file.path)) ? COLLAPSED_HEIGHT : estimateFileHeight(file))), [files, viewed, digests]);
  // 占位高度与卡片真实高度必须来自同一份数据，否则滚动条和内容会互相错位。
  const offsets = useMemo(() => fileOffsets(files, measured, (_file, index) => estimated[index]), [files, estimated, measured]);
  const { start, end, totalHeight } = fileWindow(offsets, scrollTop, viewport);
  // 文件树跳转的目标必须出现在本窗口，即使估算高度把 scrollTop 放到了它前面。
  const targetIndex = code.reveal ? files.findIndex((file) => file.path === code.reveal?.file) : -1;
  // 首文件和跳转目标的正文不能等可见性回调；其余卡片仍按距离挂载。
  const eagerPath = files[targetIndex >= 0 ? targetIndex : 0]?.path;
  const { start: renderStart, end: renderEnd } = revealWindow({ start, end, totalHeight }, targetIndex, files.length);
  const windowFiles = files.slice(renderStart, renderEnd);


  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    let frame = 0;
    const update = () => { frame = 0; setScrollTop(root.scrollTop); setViewport(root.clientHeight || 800); };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    root.addEventListener('scroll', onScroll, { passive: true });
    const resize = new ResizeObserver(update);
    resize.observe(root);
    return () => { if (frame) cancelAnimationFrame(frame); root.removeEventListener('scroll', onScroll); resize.disconnect(); };
  }, []);

  // 一个观察器管全部卡片：屏内文件给文件树用（灰色），近处文件挂载正文。
  // 每张卡片各自建观察器时，上千文件会让回调迟到十几秒。
  useEffect(() => {
    const root = scroller.current;
    if (!root || typeof IntersectionObserver === 'undefined') return;
    const onScreen = new Set<string>();
    const near = new Set<string>();
    let frame = 0;
    let lastVisible = '';
    let lastMounted = '';
    const flush = () => {
      frame = 0;
      const visibleList = sortedPaths(onScreen);
      const mountedList = sortedPaths(near);
      const visibleKey = visibleList.join('\n');
      const mountedKey = mountedList.join('\n');
      if (visibleKey === lastVisible && mountedKey === lastMounted) return;
      lastVisible = visibleKey;
      lastMounted = mountedKey;
      visible.current = visibleList;
      dispatch({ type: 'code/visible', files: visibleList, mounted: mountedList });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(flush); };
    const onScreenObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const path = (entry.target as HTMLElement).dataset.file;
        if (!path) continue;
        if (entry.isIntersecting) onScreen.add(path);
        else onScreen.delete(path);
      }
      schedule();
    }, { root, threshold: 0 });
    const nearObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const path = (entry.target as HTMLElement).dataset.file;
        if (!path) continue;
        if (entry.isIntersecting) near.add(path);
        else near.delete(path);
      }
      schedule();
    }, { root, rootMargin: '600px 0px' });
    for (const element of root.querySelectorAll<HTMLElement>('[data-file]')) {
      onScreenObserver.observe(element);
      nearObserver.observe(element);
    }
    return () => {
      onScreenObserver.disconnect();
      nearObserver.disconnect();
      if (frame) cancelAnimationFrame(frame);
      visible.current = [];
    };
  }, [files, renderStart, renderEnd, dispatch]);

  // 跳转第一步：先把目标文件滚进窗口。卡片还没渲染时直接按占位高度设置 scrollTop。
  // 第二步由下面的测量回调对齐：目标卡片真正挂载后，用它的实际位置再校一次。
  useEffect(() => {
    if (!code.reveal) return;
    const index = files.findIndex((file) => file.path === code.reveal?.file);
    if (index < 0) return;
    const top = offsets[index] ?? 0;
    const root = scroller.current;
    if (root && Math.abs(root.scrollTop - top) > 4) {
      root.scrollTop = top;
      setScrollTop(top);
    }
  }, [code.reveal, code.revealToken, files, offsets]);

  // 折叠状态变了，没挂载卡片的旧高度就作废；挂载中的卡片由观察器自己报新高度。
  useEffect(() => {
    const mounted = new Set(Array.from(scroller.current?.querySelectorAll<HTMLElement>('[data-file]') ?? [], (element) => element.dataset.file ?? ''));
    setMeasured((previous) => {
      const next = new Map([...previous].filter(([path]) => mounted.has(path)));
      return next.size === previous.size ? previous : next;
    });
  }, [viewed]);

  // 单一测量入口：卡片高度变了就回写，保持视口锚点不动，并补一次跳转对齐。
  useEffect(() => {
    const root = scroller.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const pending = new Map<string, number>();
    const flush = () => {
      frame = 0;
      if (!pending.size) return;
      const next = new Map(heights.current);
      let above = 0;
      let changed = false;
      const anchor = Math.max(0, lowerBound(offsets, root.scrollTop + 1) - 1);
      for (const [path, height] of pending) {
        const index = files.findIndex((file) => file.path === path);
        if (index < 0) continue;
        const before = next.get(path) ?? estimated[index];
        if (Math.abs(before - height) < 0.5) continue;
        next.set(path, height);
        changed = true;
        if (index < anchor) above += height - before;
      }
      pending.clear();
      if (!changed) return;
      if (Math.abs(above) >= 1) {
        root.scrollTop = Math.max(0, root.scrollTop + above);
        setScrollTop(root.scrollTop);
      }
      // 卡片变矮后整列内容会缩短；停在旧的底部会落在列表之外。
      let total = 0;
      for (let index = 0; index < files.length; index += 1) total += next.get(files[index].path) ?? estimated[index];
      const max = Math.max(0, total - (root.clientHeight || 0));
      if (root.scrollTop > max) {
        root.scrollTop = max;
        setScrollTop(max);
      }
      setMeasured(next);
    };
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const path = (entry.target as HTMLElement).dataset.file;
        if (!path) continue;
        pending.set(path, entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height);
      }
      if (!frame && pending.size) frame = requestAnimationFrame(flush);
    });
    for (const element of root.querySelectorAll<HTMLElement>('[data-file]')) observer.observe(element);
    return () => { observer.disconnect(); if (frame) cancelAnimationFrame(frame); };
  }, [files, renderStart, renderEnd, estimated, offsets]);

  // 跳转对齐：目标卡片挂载后按真实位置再校，直到连续两帧不动。
  // 折叠卡片、晚到的测量都会让目标偏移，只校一帧会停在半空。
  useEffect(() => {
    if (!code.reveal) return;
    const selector = `[data-file="${cssEscape(code.reveal.file)}"]`;
    let frame = 0;
    let tries = 0;
    let stable = 0;
    const align = () => {
      const root = scroller.current;
      const target = root?.querySelector<HTMLElement>(selector);
      if (root && target) {
        const delta = target.getBoundingClientRect().top - root.getBoundingClientRect().top;
        if (Math.abs(delta) <= 2) {
          stable += 1;
          if (stable >= 2) return;
        } else {
          stable = 0;
          root.scrollTop = Math.max(0, root.scrollTop + delta);
          setScrollTop(root.scrollTop);
        }
      }
      if (tries++ < 30) frame = requestAnimationFrame(align);
    };
    frame = requestAnimationFrame(align);
    return () => cancelAnimationFrame(frame);
  }, [code.reveal, code.revealToken, measured, renderStart, renderEnd]);

  useEffect(() => { if (files.length) { try { performance.mark('if:render-done'); } catch { /* 无 Performance API */ } } }, [files.length]);
  // 全部文件正文已到（评论仍在后台单独加载）。
  useLayoutEffect(() => {
    if (files.length && !preview && !pending.length) markOnce('if:diff-done');
  }, [files.length, preview, pending.length]);

  return (
    <section className={styles.stage} aria-label="代码改动">
      <header className={styles.head}>
        <div className={styles.title}>
          <IconBranch width={14} height={14} />
          <b title={`${base} → ${after}`}>{base} → {after}</b>
          <span className={styles.count}>{files.length} 个文件</span>
        </div>
        <div className={styles.controls}>
          <div className={styles.segmented} role="group" aria-label="Diff 视图">
            <button type="button" aria-pressed={code.layout === 'split'} onClick={() => dispatch({ type: 'code/layout', layout: 'split' })}>分栏</button>
            <button type="button" aria-pressed={code.layout === 'unified'} onClick={() => dispatch({ type: 'code/layout', layout: 'unified' })}>统一</button>
          </div>
          <button
            type="button"
            className={styles.tool}
            aria-pressed={code.wrap}
            onClick={() => dispatch({ type: 'code/wrap', wrap: !code.wrap })}
          >
            自动换行
          </button>
          <button
            type="button"
            className={styles.tool}
            onClick={() => dispatch({ type: 'viewed/all', value: !allViewed, entries: files.map((file) => viewedEntry(file.path)) })}
            title="把全部文件标为已查看"
          >
            {allViewed ? '全部未读' : '全部已读'}
          </button>
        </div>
      </header>

      {truncated && !preview && (
        <div className={styles.truncated} role="status">
          {skipped} 个文件超出服务端体积上限，只显示文件头，没有正文。
        </div>
      )}

      <div className={styles.scroll} data-review-scroll ref={scroller}>
        <div className={styles.list}>
          {preview && !files.length && <div className={styles.skeletonCards} data-skeleton="diff" aria-label="正在读取 diff">
            {[0, 1, 2].map((card) => <div key={card} className={styles.skeletonCard}>
              <div className={styles.skeletonHead}><span /><span /></div>
              {[92, 74, 88, 61, 80, 45].map((width, row) => <span key={row} className={styles.skeletonLine} style={{ width: `${width}%` }} />)}
            </div>)}
          </div>}
          {!files.length && !preview && (
            <div className={styles.empty}>
              <p>没有文件改动。</p>
              <span>确认基线正确，或先修改代码。</span>
            </div>
          )}
          {renderStart > 0 && <div aria-hidden style={{ height: offsets[renderStart] }} />}
          {windowFiles.map((file) => (
            <FileDiffCard
              key={file.path}
              file={file}
              layout={code.layout}
              wrap={code.wrap}
              viewed={viewed.includes(viewedEntry(file.path))}
              digest={digests.get(file.path) ?? ''}
              stat={stats.get(file.path) ?? EMPTY_STAT}
              comments={comments}
              reviewedHunks={reviewedHunks}
              mounted={file.path === eagerPath || code.mounted.includes(file.path)}
              pending={pendingSet.has(file.path)}
              visible={code.visible.includes(file.path)}
              revealToken={code.reveal?.file === file.path ? code.revealToken : undefined}
              targetLine={code.reveal?.file === file.path ? code.line : undefined}
              targetSide={code.reveal?.file === file.path ? code.side : undefined}
              word={code.word}
            />
          ))}
          {renderEnd < files.length && <div aria-hidden style={{ height: Math.max(0, totalHeight - offsets[renderEnd]) }} />}
          {files.length > 0 && !preview && (
            <footer className={styles.tail}>
              已显示 {files.length} 个文件。每段折叠区可上下各展开 5 行。
            </footer>
          )}
        </div>
      </div>
    </section>
  );
}

function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/["\\]/g, '\\$&');
}

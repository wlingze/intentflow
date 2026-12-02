import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp, useAppDispatch } from '../state/AppProvider';
import { useReviewData } from '../state/selectors';
import { FileDiffCard } from './FileDiffCard';
import { IconBranch } from './Icons';
import { sortedPaths } from '../lib/visibleFiles';
import { fileDiff } from '../lib/fileDiff';
import styles from './DiffStage.module.css';

const EMPTY_STAT = { adds: 0, dels: 0 };

export function DiffStage() {
  const { code, viewed, payload, comments, reviewedHunks } = useApp();
  const dispatch = useAppDispatch();
  const { files, stats, truncated, skipped, digests } = useReviewData();
  const viewedEntry = (path: string) => `${path}#${digests.get(path) ?? ''}`;
  const base = payload?.review.comparison.beforeLabel ?? payload?.review.before ?? '';
  const after = payload?.review.comparison.afterLabel ?? payload?.review.after ?? '';
  const scroller = useRef<HTMLDivElement>(null);
  const visible = useRef<string[]>([]);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(800);

  const allViewed = files.length > 0 && files.every((file) => viewed.includes(viewedEntry(file.path)));
  // 文件级窗口：只挂视口附近 ±1 屏的卡片，其余用等高占位。
  const offsets = useMemo(() => {
    const out = [0];
    for (const file of files) {
      const diff = fileDiff(file);
      out.push(out[out.length - 1] + Math.max(120, diff.rows.length * 22 + diff.hunks.length * 26 + 54));
    }
    return out;
  }, [files]);
  const totalHeight = offsets[files.length] ?? 0;
  const lowerBound = (value: number) => {
    let lo = 0; let hi = files.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (offsets[mid + 1] <= value) lo = mid + 1; else hi = mid; }
    return lo;
  };
  const start = Math.max(0, lowerBound(Math.max(0, scrollTop - 700)) - 1);
  const end = Math.min(files.length, Math.max(start + 2, lowerBound(scrollTop + viewport + 900) + 1));
  // 文件树跳转的目标必须出现在本窗口，即使估算高度把 scrollTop 放到了它前面。
  const targetIndex = code.reveal ? files.findIndex((file) => file.path === code.reveal?.file) : -1;
  // 首文件和跳转目标的正文不能等可见性回调；其余卡片仍按距离挂载。
  const eagerPath = files[targetIndex >= 0 ? targetIndex : 0]?.path;
  const renderStart = targetIndex >= 0 && targetIndex < start ? Math.max(0, targetIndex - 1) : start;
  const renderEnd = targetIndex >= 0 && targetIndex >= end ? Math.min(files.length, targetIndex + 2) : end;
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

  // 跳转第一步：先把目标文件滚进窗口。卡片还没渲染时直接按估算高度设置 scrollTop。
  useEffect(() => {
    if (!code.reveal) return;
    const index = files.findIndex((file) => file.path === code.reveal?.file);
    if (index >= 0) {
      const top = offsets[index] ?? 0;
      const root = scroller.current;
      if (root && Math.abs(root.scrollTop - top) > 4) {
        root.scrollTop = top;
        setScrollTop(top);
      }
    }
    const target = scroller.current?.querySelector<HTMLElement>(`[data-file="${cssEscape(code.reveal.file)}"]`);
    target?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }, [code.reveal, code.revealToken, files, offsets]);

  useEffect(() => { if (files.length) { try { performance.mark('if:render-done'); } catch { /* 无 Performance API */ } } }, [files.length]);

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

      {truncated && (
        <div className={styles.truncated} role="status">
          {skipped} 个文件超出服务端体积上限，只显示文件头，没有正文。
        </div>
      )}

      <div className={styles.scroll} data-review-scroll ref={scroller}>
        <div className={styles.list}>
          {!files.length && (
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
              visible={code.visible.includes(file.path)}
              revealToken={code.reveal?.file === file.path ? code.revealToken : undefined}
              targetLine={code.reveal?.file === file.path ? code.line : undefined}
              targetSide={code.reveal?.file === file.path ? code.side : undefined}
              word={code.word}
            />
          ))}
          {renderEnd < files.length && <div aria-hidden style={{ height: Math.max(0, totalHeight - offsets[renderEnd]) }} />}
          {files.length > 0 && (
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

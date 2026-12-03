import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useApp, useAppDispatch } from '../state/AppProvider';
import { useReviewData } from '../state/selectors';
import { FileDiffCard } from './FileDiffCard';
import { IconBranch } from './Icons';
import { sortedPaths } from '../lib/visibleFiles';
import { estimateFileHeight, fileOffsets, fileWindow, lowerBound, revealWindow, FILE_CHROME, LIST_PAD_TOP } from '../lib/fileWindow';
import { markOnce } from '../lib/marks';
import { onUserScroll } from '../lib/scrollGuard';
import styles from './DiffStage.module.css';

const EMPTY_STAT = { adds: 0, dels: 0 };
const EMPTY_HEIGHTS = new Map<string, number>();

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
  // 占位高度只算本次布局会渲染的改动行，不是整份文件的行数；
  // 分栏、换行、已查看折叠都参与，卡片挂载后高度不再骤变。
  const estimated = useMemo(
    () => files.map((file) => (viewed.includes(viewedEntry(file.path)) ? FILE_CHROME : estimateFileHeight(file, { layout: code.layout, wrap: code.wrap }))),
    [files, viewed, digests, code.layout, code.wrap],
  );
  // 占位高度与卡片真实高度必须来自同一份数据，否则滚动条和内容会互相错位。
  const offsets = useMemo(() => fileOffsets(files, measured, (_file, index) => estimated[index]), [files, estimated, measured]);
  const offsetsRef = useRef(offsets);
  offsetsRef.current = offsets;
  // 跳转进行中：测量回调不抢滚动。用户一滚就结束跳转。
  const navigating = useRef(false);
  const { start, end, totalHeight } = fileWindow(offsets, scrollTop, viewport);
  // 文件树跳转的目标必须出现在本窗口，即使估算高度把 scrollTop 放到了它前面。
  const targetIndex = code.reveal ? files.findIndex((file) => file.path === code.reveal?.file) : -1;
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

  // 屏内文件只服务文件树的灰色高亮；正文由文件窗口决定。
  // 第二层「近处才挂正文」在滚动时改变卡片高度，是回跳来源，已删除。
  useEffect(() => {
    const root = scroller.current;
    if (!root || typeof IntersectionObserver === 'undefined') return;
    const onScreen = new Set<string>();
    let frame = 0;
    let lastVisible = '';
    const flush = () => {
      frame = 0;
      const visibleList = sortedPaths(onScreen);
      const visibleKey = visibleList.join('\n');
      if (visibleKey === lastVisible) return;
      lastVisible = visibleKey;
      visible.current = visibleList;
      dispatch({ type: 'code/visible', files: visibleList, mounted: [] });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(flush); };
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const path = (entry.target as HTMLElement).dataset.file;
        if (!path) continue;
        if (entry.isIntersecting) onScreen.add(path);
        else onScreen.delete(path);
      }
      schedule();
    }, { root, threshold: 0 });
    for (const element of root.querySelectorAll<HTMLElement>('[data-file]')) observer.observe(element);
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
      visible.current = [];
    };
  }, [files, renderStart, renderEnd, dispatch]);

  // 换布局/换行后旧高度全部作废：占位立刻按新布局重算，挂载中的卡片由观察器报回。
  const layoutKey = `${code.layout}:${code.wrap ? 'wrap' : 'plain'}`;
  const lastLayout = useRef(layoutKey);
  useLayoutEffect(() => {
    if (lastLayout.current === layoutKey) return;
    lastLayout.current = layoutKey;
    setMeasured(new Map());
  }, [layoutKey]);

  // 折叠状态变了，没挂载卡片的旧高度就作废；挂载中的卡片由观察器自己报新高度。
  useEffect(() => {
    const mounted = new Set(Array.from(scroller.current?.querySelectorAll<HTMLElement>('[data-file]') ?? [], (element) => element.dataset.file ?? ''));
    setMeasured((previous) => {
      const next = new Map([...previous].filter(([path]) => mounted.has(path)));
      return next.size === previous.size ? previous : next;
    });
  }, [viewed]);

  // 跳转只消费一次 token：先按占位定位，再等目标卡片挂载后校几帧。
  // 用户一滚就停；测量变化不会重新拉起循环，否则滚轮会被一直拉回目标。
  useEffect(() => {
    const root = scroller.current;
    if (!code.reveal || !root) return;
    const index = files.findIndex((file) => file.path === code.reveal?.file);
    if (index < 0) return;
    const selector = `[data-file="${cssEscape(code.reveal.file)}"]`;
    const top = offsetsRef.current[index] ?? 0;
    navigating.current = true;
    if (Math.abs(root.scrollTop - top) > 4) {
      root.scrollTop = top;
      setScrollTop(top);
    }
    // 行级跳转交给卡片自己定位，避免两个对齐循环互相拉扯。
    if (code.line !== undefined) { navigating.current = false; return; }
    let frame = 0;
    let tries = 0;
    let stable = 0;
    let cancelled = false;
    const stop = () => {
      cancelled = true;
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      navigating.current = false;
    };
    const release = onUserScroll(root, stop);
    const align = () => {
      frame = 0;
      if (cancelled) return;
      const target = root.querySelector<HTMLElement>(selector);
      if (target) {
        const delta = target.getBoundingClientRect().top - root.getBoundingClientRect().top;
        if (Math.abs(delta) <= 2) stable += 1;
        else if (tries < 8) {
          stable = 0;
          // 占位已接近真实高度；这里只处理卡头、评论等少量误差。
          root.scrollTop = Math.max(0, root.scrollTop + delta);
          setScrollTop(root.scrollTop);
        }
        if (stable >= 2 || tries >= 30) { stop(); release(); return; }
      } else if (tries >= 30) {
        stop();
        release();
        return;
      }
      tries += 1;
      frame = requestAnimationFrame(align);
    };
    frame = requestAnimationFrame(align);
    return () => { release(); stop(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 每次跳转 token 只跑一次
  }, [code.revealToken]);

  // 用户正在滚动/按键时不做锚点补偿：内容已经跟着手指走，
  // 这时再改 scrollTop 就是「抽搐」。补偿只服务静止时晚到的测量。
  const inputting = useRef(false);
  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    let timer = 0;
    const start = () => {
      inputting.current = true;
      if (timer) clearTimeout(timer);
      timer = window.setTimeout(() => { timer = 0; inputting.current = false; }, 180);
    };
    for (const name of events) root.addEventListener(name, start, { passive: true });
    return () => {
      for (const name of events) root.removeEventListener(name, start);
      if (timer) clearTimeout(timer);
    };
  }, []);

  // 单一测量入口：卡片高度变了就回写。只有视口上方的高度差才补偿滚动，
  // 跳转期间和用户输入期间不抢滚动；不在滚动中夹取 scrollTop。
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
      const anchor = lowerBound(offsetsRef.current, Math.max(0, root.scrollTop) + 1);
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
      setMeasured(next);
      if (!navigating.current && !inputting.current && Math.abs(above) >= 1) {
        root.scrollTop = Math.max(0, root.scrollTop + above);
        setScrollTop(root.scrollTop);
      }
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
  }, [files, renderStart, renderEnd, estimated]);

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
          {renderStart > 0 && <div aria-hidden style={{ height: Math.max(0, offsets[renderStart] - LIST_PAD_TOP) }} />}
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

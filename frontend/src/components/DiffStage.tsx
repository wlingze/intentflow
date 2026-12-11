import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useApp, useAppDispatch, useWorkbenchSource } from '../state/AppProvider';
import { useReviewData } from '../state/selectors';
import { FileDiffCard } from './FileDiffCard';
import { RangePicker } from './RangePicker';
import { IconBranch, IconChevronDown, IconChevronUp } from './Icons';
import {
  estimateFileHeight,
  fileOffsets,
  fileWindow,
  navModel,
  revealWindow,
  targetAfter,
  targetBefore,
  viewportTarget,
  FILE_CHROME,
  LIST_PAD_TOP,
  type NavAnchor,
} from '@intentflow/ui/diff';
import { anchorScrollTop, collapseAnchor, onUserScroll, sortedPaths } from '@intentflow/ui/virtual';
import { appActiveElement, appQuery } from '../lib/dom';
import { markOnce } from '../lib/marks';
import styles from './DiffStage.module.css';

const EMPTY_STAT = { adds: 0, dels: 0 };
const EMPTY_HEIGHTS = new Map<string, number>();

export function DiffStage() {
  const { code, viewed, payload, comments, reviewedHunks, preview, pending, threads, range } = useApp();
  const source = useWorkbenchSource();
  const dispatch = useAppDispatch();
  const { files, stats, truncated, skipped, digests } = useReviewData();
  const pendingSet = useMemo(() => new Set(pending), [pending]);
  // 导航只认识改动块（hunk）；折叠区、搜索命中不参与，模型按文件列表缓存。
  const nav = useMemo(() => navModel(files), [files]);
  const [navIndex, setNavIndex] = useState(-1);
  const navRef = useRef({ index: -1, model: nav });
  navRef.current.model = nav;
  useEffect(() => {
    if (navRef.current.index < nav.targets.length) return;
    // 刷新后改动变少：旧下标失效，下一次按键重新从视口找起点。
    navRef.current.index = -1;
    setNavIndex(-1);
  }, [nav]);
  const toast = useCallback((message: string) => dispatch({ type: 'toast/show', message, kind: 'info' }), [dispatch]);
  const jumpTo = useCallback((next: number) => {
    const list = navRef.current.model.targets;
    if (!list.length) { toast('没有可跳转的改动'); return; }
    if (next < 0) { toast('已经是第一处改动'); return; }
    if (next >= list.length) { toast('已经是最后一处改动'); return; }
    const target = list[next];
    navRef.current.index = next;
    setNavIndex(next);
    dispatch({ type: 'code/reveal', file: target.path, line: target.line, side: target.side });
  }, [dispatch, toast]);
  // 折叠条从自己的位置找相邻改动；键盘没有起点时从视口顶部找。
  const step = useCallback((direction: 1 | -1, anchor?: NavAnchor) => {
    const model = navRef.current.model;
    if (anchor) {
      jumpTo(direction > 0 ? targetAfter(model, anchor) : targetBefore(model, anchor));
      return;
    }
    if (navRef.current.index >= 0) {
      jumpTo(navRef.current.index + direction);
      return;
    }
    const scroller = appQuery<HTMLElement>('[data-review-scroll]');
    if (!scroller) {
      jumpTo(direction > 0 ? 0 : model.targets.length - 1);
      return;
    }
    const limit = scroller.getBoundingClientRect().top + 8;
    // 只读已挂载的块头：长文件折叠区之外的行不在 DOM 里。
    const heads = [...scroller.querySelectorAll<HTMLElement>('[data-hunk-row]')].flatMap((head) => {
      const path = head.closest<HTMLElement>('[data-file]')?.dataset.file;
      const row = Number(head.dataset.hunkRow);
      const end = Number(head.dataset.hunkEnd);
      if (!path || !Number.isFinite(row) || !Number.isFinite(end)) return [];
      return [{ path, row, end, top: head.getBoundingClientRect().top }];
    });
    jumpTo(viewportTarget(model, heads, limit, direction));
  }, [jumpTo]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      const active = appActiveElement();
      // 输入框里的按键是文字输入，不能抢。
      if (active instanceof HTMLElement && (active.isContentEditable || active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)) return;
      // 搜索 / 导出面板打开时，按键归面板。
      if (appQuery('[role="dialog"]')) return;
      // Home / Ctrl+Home：回到 diff 顶部（滚动超过一屏时才有意义）。
      if (event.key === 'Home' && !event.shiftKey) {
        if (!event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault();
          scroller.current?.scrollTo({ top: 0, behavior: 'smooth' });
          return;
        }
      }
      if (!event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      step(event.key === 'ArrowDown' ? 1 : -1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [step]);
  const navTarget = navIndex >= 0 ? nav.targets[navIndex] ?? null : null;
  // 收起卡片后重新锚定：先等 React 提交折叠，再按锚点元素校正；
  // 目标卡片还没挂载时用「卡头内容坐标 + 收起后的卡高」直接算目标位置。
  const pinStop = useRef<(() => void) | null>(null);
  // 批量收起会在同一次提交里触发所有卡片的收起：只认第一张，视口才不跳。
  const pinQueued = useRef(false);
  const pendingFold = useRef<string | null>(null);
  // 批量收起时卡片自己的 onCollapse 一律让位，由 markAll 统一钉住锚点。
  const batching = useRef(false);
  const pinContent = useCallback((path: string, contentTop: number, offset: number) => {
    const root = scroller.current;
    if (!root) return;
    let frame = 0;
    let tries = 0;
    let warmup = 2;
    let cancelled = false;
    const stop = () => {
      cancelled = true;
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    };
    pinStop.current?.();
    pinStop.current = stop;
    const release = onUserScroll(root, stop);
    const align = () => {
      frame = 0;
      if (cancelled) return;
      // 前两帧留给折叠提交与高度测量，避免拿折叠前的 DOM 当锚点。
      if (warmup > 0) {
        warmup -= 1;
        frame = requestAnimationFrame(align);
        return;
      }
      const card = root.querySelector<HTMLElement>(`[data-file="${cssEscape(path)}"]`);
      if (card) {
        const delta = card.getBoundingClientRect().top - (root.getBoundingClientRect().top + offset);
        if (Math.abs(delta) > 1) {
          root.scrollTop += delta;
          setScrollTop(root.scrollTop);
        }
      } else {
        const top = Math.max(0, contentTop - offset);
        if (Math.abs(root.scrollTop - top) > 1) {
          root.scrollTop = top;
          setScrollTop(top);
        }
      }
      if (tries++ < 2) frame = requestAnimationFrame(align);
      else { pinStop.current = null; release(); }
    };
    frame = requestAnimationFrame(align);
  }, []);
  // 单张卡折叠：把它自己的标题钉在工具条下方。
  // 先等折叠提交，再用两帧校正；每次只写一次 scrollTop，不让视口先跳再回弹。
  const pinFold = useCallback((path: string, index: number) => {
    const root = scroller.current;
    if (!root) return;
    pinStop.current?.();
    let frame = 0;
    let cancelled = false;
    const stop = () => {
      cancelled = true;
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    };
    pinStop.current = stop;
    const release = onUserScroll(root, stop);
    const selector = `[data-file="${cssEscape(path)}"]`;
    // scrollIntoView 会连带滚动工作台外壳；外壳滚动后 stage head 会躲到顶栏后面。
    // 每次对齐前把外壳复位，只让 diff 自己的滚动容器动。
    // scrollIntoView 会一路滚到 shadow root 里的 #root（overflow:hidden 也能滚）。
    // 把 root 之外的每个滚动祖先都复位，stage head 才不会被顶栏遮住。
    const resetOuter = () => {
      const boundary = root.getRootNode();
      let node = root.parentElement;
      while (node && node !== boundary) {
        if (node.scrollTop) node.scrollTop = 0;
        node = node.parentElement;
      }
    };
    const align = (pass: number) => {
      frame = 0;
      if (cancelled) return;
      const card = root.querySelector<HTMLElement>(selector);
      if (!card) {
        // 虚拟窗口没有挂上这张卡：按占位高度直接定位，不等卡片出现。
        if (pass === 0) {
          const top = anchorScrollTop(offsetsRef.current, index, 0);
          if (Math.abs(root.scrollTop - top) > 1) {
            root.scrollTop = top;
            setScrollTop(top);
          }
        }
      } else {
        const head = card.querySelector<HTMLElement>('[data-file-head]') ?? card;
        if (pass === 0) {
          // 折叠后的第一帧：一次滚到卡头，不先跳到别处。
          head.scrollIntoView({ block: 'start', inline: 'nearest' });
          resetOuter();
        } else {
          // 第二帧：补偿顶部 sticky 工具条实际占用的高度。
          resetOuter();
          const delta = head.getBoundingClientRect().top - (root.getBoundingClientRect().top + stickyInset(root));
          if (Math.abs(delta) > 0.5) {
            root.scrollTop += delta;
            setScrollTop(root.scrollTop);
          }
          if (pass >= 1) focusCardHead(root, path);
        }
      }
      if (pass < 2) frame = requestAnimationFrame(() => align(pass + 1));
      else { pinStop.current = null; release(); }
    };
    frame = requestAnimationFrame(() => align(0));
  }, []);
  useEffect(() => () => pinStop.current?.(), []);
  const applyFold = useCallback((path: string) => {
    const root = scroller.current;
    const anchor = collapseAnchor(files, path);
    if (anchor.bottom) {
      pinStop.current?.();
      if (root) {
        let frame = 0;
        let cancelled = false;
        const stop = () => { cancelled = true; if (frame) cancelAnimationFrame(frame); frame = 0; };
        pinStop.current = stop;
        const settle = (pass: number) => {
          frame = 0;
          if (cancelled) return;
          const boundary = root.getRootNode();
          let node = root.parentElement;
          while (node && node !== boundary) { if (node.scrollTop) node.scrollTop = 0; node = node.parentElement; }
          root.scrollTop = root.scrollHeight;
          setScrollTop(root.scrollTop);
          if (pass === 0) {
            frame = requestAnimationFrame(() => settle(1));
            return;
          }
          focusCardHead(root, path);
          pinStop.current = null;
        };
        frame = requestAnimationFrame(() => settle(0));
      }
      dispatch({ type: 'toast/show', message: '已到最后一个文件', kind: 'info' });
      return;
    }
    pinFold(path, anchor.index);
  }, [files, pinFold, dispatch]);
  // 同一 tick 里连点多张卡：只保留最后一次，等折叠提交后统一定位。
  // 不能直接 return，否则最后一次点击会被前一次的去重挡掉。
  const onCollapse = useCallback((path: string, offset: number) => {
    void offset;
    if (batching.current) return;
    pendingFold.current = path;
    if (pinQueued.current) return;
    pinQueued.current = true;
    queueMicrotask(() => {
      pinQueued.current = false;
      const next = pendingFold.current;
      pendingFold.current = null;
      if (next) applyFold(next);
    });
  }, [applyFold]);
  // 子卡片的 effect 先跑、本组件的 effect 后跑：等它们都跳过之后再解锁。
  useEffect(() => { batching.current = false; }, [viewed]);
  // 批量收起：钉住当前视口里第一张卡，视口不整体跳走。
  const markAll = () => {
    const value = !allViewed;
    const entries = files.map((file) => viewedEntry(file.path));
    const root = scroller.current;
    if (!value || !root) {
      dispatch({ type: 'viewed/all', value, entries });
      return;
    }
    const first = [...root.querySelectorAll<HTMLElement>('[data-file]')]
      .find((element) => element.getBoundingClientRect().bottom > root.getBoundingClientRect().top + 1);
    const path = first?.dataset.file ?? files[0]?.path;
    const offset = first ? first.getBoundingClientRect().top - root.getBoundingClientRect().top : 0;
    batching.current = true;
    dispatch({ type: 'viewed/all', value, entries });
    if (path) pinContent(path, root.scrollTop + offset, offset);
  };
  const viewedEntry = (path: string) => `${path}#${digests.get(path) ?? ''}`;
  const base = payload?.review.comparison.beforeLabel ?? payload?.review.before ?? '';
  const after = payload?.review.comparison.afterLabel ?? payload?.review.after ?? '';
  const scroller = useRef<HTMLDivElement>(null);
  // 切换范围后回到第一张卡；只换数据，不整页重挂。
  useEffect(() => {
    if (range?.token) scroller.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, [range?.token]);
  const visible = useRef<string[]>([]);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(800);
  // 真实高度：卡片挂载后由 ResizeObserver 写回。未测量的文件才用估算值。
  // 折叠、二进制、无正文、换行都会让估算偏差很大，只用估算当占位会滚进空白。
  const [measured, setMeasured] = useState<Map<string, number>>(EMPTY_HEIGHTS);
  const heights = useRef(measured);
  heights.current = measured;
  // 卡片会随虚拟窗口卸载；展开状态由列表持有，滚回原处时不能恢复默认值。
  const [openFiles, setOpenFiles] = useState(() => new Map<string, { open: boolean; viewed: boolean }>());
  const isFileOpen = useCallback((path: string) => {
    const isViewed = viewed.includes(`${path}#${digests.get(path) ?? ''}`);
    const saved = openFiles.get(path);
    return saved?.viewed === isViewed ? saved.open : !isViewed;
  }, [openFiles, viewed, digests]);
  const onOpenChange = useCallback((path: string, open: boolean) => {
    const isViewed = viewed.includes(`${path}#${digests.get(path) ?? ''}`);
    setOpenFiles((previous) => {
      const saved = previous.get(path);
      if (saved?.open === open && saved.viewed === isViewed) return previous;
      return new Map(previous).set(path, { open, viewed: isViewed });
    });
    if (isFileOpen(path) === open) return;
    setMeasured((previous) => {
      if (!previous.has(path)) return previous;
      const next = new Map(previous);
      next.delete(path);
      return next;
    });
  }, [viewed, digests, isFileOpen]);
  // 已查看/未读切换仍会收起/打开文件，也要更新窗口外的卡片。
  useEffect(() => {
    setOpenFiles((previous) => {
      const next = new Map(previous);
      let changed = false;
      for (const [path, saved] of previous) {
        const isViewed = viewed.includes(`${path}#${digests.get(path) ?? ''}`);
        if (saved.viewed === isViewed) continue;
        next.set(path, { open: !isViewed, viewed: isViewed });
        changed = true;
      }
      return changed ? next : previous;
    });
  }, [viewed, digests]);
  const openedReveal = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!code.reveal || openedReveal.current === code.revealToken) return;
    openedReveal.current = code.revealToken;
    onOpenChange(code.reveal.file, true);
  }, [code.reveal, code.revealToken, onOpenChange]);

  const allViewed = files.length > 0 && files.every((file) => viewed.includes(viewedEntry(file.path)));
  const rangeOption = range?.options.find((option) => option.id === range.current);
  const emptyRange = range && range.current !== 'all';
  // 文件级窗口：只挂视口附近 ±1 屏的卡片，其余用等高占位。
  // 占位高度只算本次布局会渲染的改动行，不是整份文件的行数；
  // 分栏、换行、已查看折叠都参与，卡片挂载后高度不再骤变。
  const estimated = useMemo(
    () => files.map((file) => (isFileOpen(file.path) ? estimateFileHeight(file, { layout: code.layout, wrap: code.wrap }) : FILE_CHROME)),
    [files, isFileOpen, code.layout, code.wrap],
  );
  // 占位高度与卡片真实高度必须来自同一份数据，否则滚动条和内容会互相错位。
  const offsets = useMemo(() => fileOffsets(files, measured, (_file, index) => estimated[index]), [files, estimated, measured]);
  const offsetsRef = useRef(offsets);
  offsetsRef.current = offsets;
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

  // 折叠状态变了：没挂载且新近已读的卡片旧高度作废（批量已读会一次收起全部），
  // 其余未挂载卡片的身高与已读无关，保留测量值，避免视口上方内容整体重排。
  useEffect(() => {
    const mounted = new Set(Array.from(scroller.current?.querySelectorAll<HTMLElement>('[data-file]') ?? [], (element) => element.dataset.file ?? ''));
    setMeasured((previous) => {
      const next = new Map([...previous].filter(([path]) => mounted.has(path) || !viewed.includes(viewedEntry(path))));
      return next.size === previous.size ? previous : next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只看已读集合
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
    if (Math.abs(root.scrollTop - top) > 4) {
      root.scrollTop = top;
      setScrollTop(top);
    }
    // 行级跳转交给卡片自己定位，避免两个对齐循环互相拉扯。
    if (code.line !== undefined) return;
    let frame = 0;
    let tries = 0;
    let stable = 0;
    let cancelled = false;
    const stop = () => {
      cancelled = true;
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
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

  // 单一测量入口：只记录卡片真实高度。高度变化上方内容时，滚动位置
  // 交给浏览器原生 scroll anchoring；脚本不再写 scrollTop，
  // 否则会和原生锚定各自补偿一次，形成回跳。
  useEffect(() => {
    const root = scroller.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const pending = new Map<string, number>();
    const flush = () => {
      frame = 0;
      if (!pending.size) return;
      const next = new Map(heights.current);
      let changed = false;
      for (const [path, height] of pending) {
        const index = files.findIndex((file) => file.path === path);
        if (index < 0) continue;
        const before = next.get(path) ?? estimated[index];
        if (Math.abs(before - height) < 0.5) continue;
        next.set(path, height);
        changed = true;
      }
      pending.clear();
      if (changed) setMeasured(next);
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
    <section className={styles.stage} aria-label="代码改动" data-stage>
      <header className={styles.head} data-stage-head>
        <div className={styles.title}>
          <RangePicker />
          <IconBranch width={14} height={14} />
          <b title={`${base} → ${after}`}>{base} → {after}</b>
          <span className={styles.count}>{files.length} 个文件</span>
        </div>
        <div className={styles.controls}>
          <div className={styles.nav} role="group" aria-label="改动导航">
            <button type="button" className={styles.navBtn} aria-label="上一处改动" title="上一处改动 (Alt+↑)" disabled={!nav.targets.length || navIndex === 0} onClick={() => step(-1)}><IconChevronUp width={13} height={13} /></button>
            <span className={styles.navCount} aria-live="polite" title="当前改动 / 全部改动">{navIndex < 0 ? '—' : navIndex + 1} / {nav.targets.length}</span>
            <button type="button" className={styles.navBtn} aria-label="下一处改动" title="下一处改动 (Alt+↓)" disabled={!nav.targets.length || navIndex === nav.targets.length - 1} onClick={() => step(1)}><IconChevronDown width={13} height={13} /></button>
          </div>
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
          {code.layout === 'split' && <button
            type="button"
            className={styles.tool}
            aria-pressed={code.syncScroll}
            disabled={code.wrap}
            title={code.wrap ? '关闭自动换行后可同步横向滚动' : '拖动任意一侧时，左右代码同步横向移动'}
            onClick={() => dispatch({ type: 'code/syncScroll', syncScroll: !code.syncScroll })}
          >左右同步滚动</button>}
          <button
            type="button"
            className={styles.tool}
            onClick={markAll}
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
              <p>{!range ? '没有文件改动。' : rangeOption?.kind === 'last-review' ? '上次 review 之后没有新提交。' : emptyRange ? '这个范围没有改动文件。' : '没有文件改动。'}</p>
              <span>{emptyRange ? (rangeOption?.kind === 'last-review' ? '新的提交推送后会出现在这里。' : '换个提交，或回到全部改动。') : '确认基线正确，或先修改代码。'}</span>
              {range && range.current !== 'all' && source.range && <button type="button" className="btn btnSmall"
                disabled={Boolean(range.loading)} onClick={() => dispatch({ type: 'range/loading', id: 'all' })}>回到全部改动</button>}
            </div>
          )}
          {renderStart > 0 && <div aria-hidden style={{ height: Math.max(0, offsets[renderStart] - LIST_PAD_TOP) }} />}
          {windowFiles.map((file, index) => (
            <FileDiffCard
              key={file.path}
              file={file}
              open={isFileOpen(file.path)}
              onOpenChange={onOpenChange}
              contentTop={offsets[renderStart + index]}
              layout={code.layout}
              wrap={code.wrap}
              syncScroll={code.syncScroll}
              viewed={viewed.includes(viewedEntry(file.path))}
              digest={digests.get(file.path) ?? ''}
              stat={stats.get(file.path) ?? EMPTY_STAT}
              comments={comments}
              reviewedHunks={reviewedHunks}
              threads={threads?.items ?? []}
              pending={pendingSet.has(file.path)}
              visible={code.visible.includes(file.path)}
              revealToken={code.reveal?.file === file.path ? code.revealToken : undefined}
              targetLine={code.reveal?.file === file.path ? code.line : undefined}
              targetSide={code.reveal?.file === file.path ? code.side : undefined}
              navTarget={navTarget}
              onCollapse={onCollapse}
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

/** 顶部 sticky 工具条盖住滚动容器的像素数；没有盖住时为 0。 */
function stickyInset(root: HTMLElement): number {
  const rootTop = root.getBoundingClientRect().top;
  let inset = 0;
  const head = root.closest<HTMLElement>('[data-stage]')?.querySelector<HTMLElement>('[data-stage-head]');
  if (head) {
    const rect = head.getBoundingClientRect();
    if (rect.bottom > rootTop) inset = Math.max(inset, rect.bottom - rootTop);
  }
  for (const element of root.querySelectorAll<HTMLElement>('[data-sticky-top]')) {
    const rect = element.getBoundingClientRect();
    if (rect.top <= rootTop + 1 && rect.bottom > rootTop) inset = Math.max(inset, rect.bottom - rootTop);
  }
  return inset;
}

/** 折叠后把焦点留在卡头按钮上，读屏能读到 aria-expanded=false。 */
function focusCardHead(root: HTMLElement, path: string): void {
  const head = root.querySelector<HTMLElement>(`[data-file="${cssEscape(path)}"] [data-file-head]`);
  const target = head?.querySelector<HTMLElement>('button') ?? head;
  target?.focus?.({ preventScroll: true });
}

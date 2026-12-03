import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, EmptyState, IconButton, Input, Select, Tag, Toast, Toolbar, cx, useRowRange } from '@intentflow/ui';
import styles from './DirIndex.module.css';

interface DirBranch {
  id: string;
  repo: string;
  branch: string;
  path: string;
  base?: string;
  ahead: number;
  behind: number;
  changed: number;
  dirty: number;
  commit?: string;
  subject?: string;
  committed_at?: string;
  last_activity?: string;
  detached: boolean;
  agent?: string;
  agent_state?: 'working' | 'idle';
  can_rebase: boolean;
  pr_number?: number;
  pr_state?: string;
  ci?: string;
  error?: string;
}

interface DirState {
  scanning: boolean;
  scanned_at?: string;
  error?: string;
}

interface DirSnapshot extends DirState {
  root: string;
  title?: string;
  branches: DirBranch[];
}

interface DirDelta extends DirState {
  updated?: DirBranch[];
  removed?: string[];
}

type SortMode = 'recent' | 'changed' | 'dirty';

interface DirPerf {
  longTasks: number[];
  refreshes: Array<{ at: number; ms: number }>;
  listMs?: number;
  ttfbMs?: number;
  dclMs?: number;
}

declare global {
  interface Window {
    __dirindexPerf?: DirPerf;
  }
}

const perf: DirPerf = typeof window === 'undefined' ? { longTasks: [], refreshes: [] } : (window.__dirindexPerf ??= { longTasks: [], refreshes: [] });
if (typeof window !== 'undefined' && typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes?.includes('longtask')) {
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) perf.longTasks.push(Math.round(entry.duration));
  }).observe({ type: 'longtask', buffered: true });
}

const PAGE_SIZE = 100;
/** 与 DirIndex.module.css 的 .row height 一致；虚拟窗口按它算占位。 */
const ROW_HEIGHT = 60;

const SORTS: Array<{ id: SortMode; label: string }> = [
  { id: 'recent', label: '最近提交' },
  { id: 'changed', label: '改动最多' },
  { id: 'dirty', label: '有未提交改动' },
];

function timeValue(value?: string): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  // Go 的零值时间会是 0001-01-01；不要把它显示成有效时间。
  return Number.isFinite(parsed) && parsed >= 946684800000 ? parsed : 0;
}

function relativeTime(value: string | undefined, now: number): string {
  const ts = timeValue(value);
  if (!ts) return '—';
  const seconds = Math.max(0, (now - ts) / 1000);
  if (seconds < 60) return '刚刚';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`;
  if (seconds < 30 * 86400) return `${Math.floor(seconds / 86400)} 天前`;
  return new Date(ts).toLocaleDateString();
}

// toLocaleString 每次都会新建 Intl 格式器；同一行在翻页、SSE 更新和 30s
// 刷新里重复格式化，是本页最贵的单行操作。按原始字符串缓存。
const fullTimeCache = new Map<string, string>();
function fullTime(value?: string): string {
  const key = value ?? '';
  const hit = fullTimeCache.get(key);
  if (hit !== undefined) return hit;
  const ts = timeValue(value);
  const text = ts ? new Date(ts).toLocaleString() : '—';
  if (fullTimeCache.size > 1000) fullTimeCache.clear();
  fullTimeCache.set(key, text);
  return text;
}

// 排序比较器会被调用上千次；Date.parse 放到每行一次。
const rowTime = new WeakMap<DirBranch, number>();
function sortTime(row: DirBranch): number {
  let value = rowTime.get(row);
  if (value === undefined) {
    value = timeValue(row.last_activity ?? row.committed_at);
    rowTime.set(row, value);
  }
  return value;
}

// 每次按键都重新拼 200 个字符串没有意义；拼一次，按行对象缓存。
const haystacks = new WeakMap<DirBranch, string>();
function matches(row: DirBranch, query: string): boolean {
  if (!query) return true;
  let haystack = haystacks.get(row);
  if (haystack === undefined) {
    haystack = `${row.repo} ${row.branch} ${row.path} ${row.subject ?? ''} ${row.commit ?? ''}`.toLowerCase();
    haystacks.set(row, haystack);
  }
  return haystack.includes(query);
}

// String.localeCompare 每次调用都会新建 Intl.Collator；共用实例快一个量级。
const collator = new Intl.Collator();

function compareRows(a: DirBranch, b: DirBranch, mode: SortMode): number {
  if (mode === 'changed' && a.changed !== b.changed) return b.changed - a.changed;
  if (mode === 'dirty' && a.dirty !== b.dirty) return b.dirty - a.dirty;
  const recent = sortTime(b) - sortTime(a);
  if (recent !== 0) return recent;
  return a.branch.localeCompare(b.branch);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand('copy');
  area.remove();
  if (!ok) throw new Error('copy failed');
}

// 首屏 fetch 与 SSE 首帧内容相同；scanned_at 相同就不再触发整页重渲染。
function sameSnapshot(previous: DirSnapshot | null, next: DirSnapshot): boolean {
  return !!previous
    && previous.scanned_at === next.scanned_at
    && previous.scanning === next.scanning
    && previous.error === next.error
    && previous.branches.length === next.branches.length;
}

function mergeDelta(previous: DirSnapshot, delta: DirDelta): DirSnapshot {
  const byID = new Map(previous.branches.map((row) => [row.id, row]));
  for (const row of delta.updated ?? []) byID.set(row.id, row);
  for (const id of delta.removed ?? []) byID.delete(id);
  return {
    ...previous,
    branches: Array.from(byID.values()),
    scanning: delta.scanning,
    scanned_at: delta.scanned_at,
    error: delta.error ?? previous.error,
  };
}

function IconRefresh() {
  return <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden><path d="M13.6 8a5.6 5.6 0 1 1-1.6-3.9M13.6 2v3.2h-3.2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function IconCopy() {
  return <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden><rect x="5" y="5" width="8" height="8" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M3.2 10.5V3.6c0-.8.6-1.4 1.4-1.4h6.9" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>;
}

function IconTerminal() {
  return <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden><rect x="2" y="3" width="12" height="10" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="m4.5 6 2.2 2-2.2 2M8.5 10h3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function IconOpen() {
  return <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden><path d="M9 2h5v5M14 2 7.5 8.5M12 9.5V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function CIDot({ ci }: { ci?: string }) {
  if (!ci) return null;
  const label = ci === 'success' ? 'CI 通过' : ci === 'failure' ? 'CI 失败' : 'CI 运行中';
  return <span className={styles.ciDot} data-ci={ci} title={label} aria-label={label} />;
}

interface BranchRowProps {
  row: DirBranch;
  groupStart: boolean;
  rowIndex: number;
  now: number;
  onOpen: (row: DirBranch) => void;
  onCopy: (text: string, message: string) => void;
  onCopyRebase: (row: DirBranch) => void;
}

/**
 * 单行卡片。翻页时 100 行全部换掉，SSE 增量只替换变化的那几行；
 * memo 让未变化的行在父组件重渲染时保持原 DOM。
 */
const BranchRow = memo(function BranchRow({ row, groupStart, rowIndex, now, onOpen, onCopy, onCopyRebase }: BranchRowProps) {
  return <div
    className={cx(styles.row, groupStart && styles.groupStart, row.error && styles.errorRow)}
    role="row"
    aria-rowindex={rowIndex + 2}
    tabIndex={row.error ? -1 : 0}
    data-search={`${row.repo} ${row.branch} ${row.path} ${row.subject ?? ''}`}
    data-branch-row={row.id}
    onClick={() => onOpen(row)}
    onKeyDown={(event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        onOpen(row);
      }
    }}
  >
    <span className={styles.repo} title={row.repo}>{row.repo || '—'}</span>
    <span className={styles.branchCell}>
      <span className={styles.branchName} title={row.branch}>{row.branch || '—'}</span>
      {row.detached && <Tag className={styles.detached}>detached</Tag>}
    </span>
    <span className={styles.commitCell}>
      <span className={styles.subject} title={row.error || row.subject}>{row.error || row.subject || '—'}</span>
      <span className={styles.metaLine} title={`${row.commit || '—'} · ${fullTime(row.last_activity ?? row.committed_at)} · ${row.path}`}>
        {row.commit && <code>{row.commit}</code>}
        {row.commit && ' · '}
        活动 {relativeTime(row.last_activity ?? row.committed_at, now)} · {row.path}
      </span>
    </span>
    <span className={styles.aheadBehind} title={`基线 ${row.base || '—'}：领先 ${row.ahead}，落后 ${row.behind}`}>
      {row.base ? <>
        <span><span className={styles.up}>↑</span>{row.ahead} <span className={styles.down}>↓</span>{row.behind}</span>
        {row.can_rebase && <span className={styles.rebase}>可 rebase</span>}
      </> : '—'}
    </span>
    <span className={styles.num} title="相对基线改动的文件数">{row.base ? row.changed : '—'}</span>
    <span className={styles.state}>
      {row.error && <Tag tone="red" className={styles.dirty}>错误</Tag>}
      {row.dirty > 0 && <Tag tone="amber" className={styles.dirty} title={`${row.dirty} 个未提交文件`}>未提交 {row.dirty}</Tag>}
      {row.agent && <Tag tone={row.agent_state === 'working' ? 'green' : 'muted'} className={styles.agent} title={`${row.agent} agent ${row.agent_state === 'working' ? '正在运行' : '已连接但空闲'}`}><i className={styles.agentDot} />{row.agent} {row.agent_state === 'working' ? '运行' : '空闲'}</Tag>}
      {!row.error && row.dirty === 0 && !row.agent && <span className={styles.clean}>—</span>}
    </span>
    <span className={styles.pr}>
      {row.pr_number ? <>
        <span className={styles.prNumber} title={row.pr_state || ''}>#{row.pr_number}</span>
        <CIDot ci={row.ci} />
      </> : <span className={styles.clean}>—</span>}
    </span>
    <span className={styles.actions}>
      <IconButton label="复制 worktree 路径" className={styles.action} onClick={(event) => { event.stopPropagation(); onCopy(row.path, '已复制 worktree 路径'); }}><IconCopy /></IconButton>
      <IconButton label="复制 rebase 命令" className={styles.action} disabled={!row.base} onClick={(event) => { event.stopPropagation(); onCopyRebase(row); }}><IconTerminal /></IconButton>
      {row.error
        ? <IconButton label="打开工作台（不可用）" className={styles.action} disabled><IconOpen /></IconButton>
        : <a className={cx('iconBtn', styles.action)} href={`wt/${row.id}/`} aria-label="打开工作台" title="打开工作台" onClick={(event) => event.stopPropagation()}><IconOpen /></a>}
    </span>
  </div>;
});

export function DirIndex() {
  const [snapshot, setSnapshot] = useState<DirSnapshot | null>(null);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortMode>('recent');
  const [connected, setConnected] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [toast, setToast] = useState<{ message: string; kind: 'info' | 'success' | 'error' } | null>(null);
  const [page, setPage] = useState(1);
  const listMarked = useRef(false);
  const branchCount = snapshot?.branches.length ?? 0;
  const toastTimer = useRef<number | null>(null);

  const notify = useCallback((message: string, kind: 'info' | 'success' | 'error' = 'success') => {
    setToast({ message, kind });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let events: EventSource | null = null;
    let gotSnapshot = false;
    let fallbackTimer = 0;

    const apply = (data: DirSnapshot) => {
      if (cancelled) return;
      gotSnapshot = true;
      setSnapshot((previous) => (sameSnapshot(previous, data) ? previous : data));
    };

    // 正常路径只有 SSE 一条连接：首帧 snapshot 就是完整数据。
    // 只有 SSE 迟迟不送快照时才拉一次 JSON，避免首屏渲染两遍。
    const load = () => {
      fetch('api/repos.json', { cache: 'no-store' })
        .then((response) => {
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return response.json() as Promise<DirSnapshot>;
        })
        .then(apply)
        .catch((error: unknown) => {
          if (!cancelled) notify(error instanceof Error ? error.message : '读取快照失败', 'error');
        });
    };

    const connect = () => {
      events?.close();
      events = new EventSource('api/events');
      events.onopen = () => setConnected(true);
      events.onerror = () => {
        setConnected(false);
        if (!gotSnapshot) load();
      };
      events.addEventListener('snapshot', (event) => {
        apply(JSON.parse((event as MessageEvent<string>).data) as DirSnapshot);
      });
      events.addEventListener('delta', (event) => {
        const received = performance.now();
        const delta = JSON.parse((event as MessageEvent<string>).data) as DirDelta;
        setSnapshot((previous) => previous ? mergeDelta(previous, delta) : previous);
        requestAnimationFrame(() => requestAnimationFrame(() => {
          perf.refreshes.push({ at: Date.now(), ms: Math.round((performance.now() - received) * 10) / 10 });
          if (perf.refreshes.length > 20) perf.refreshes.shift();
        }));
      });
    };

    const onVisibility = () => {
      if (document.hidden) {
        events?.close();
        events = null;
        setConnected(false);
        return;
      }
      if (!events) connect();
    };

    connect();
    fallbackTimer = window.setTimeout(() => { if (!gotSnapshot) load(); }, 2500);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      window.clearTimeout(fallbackTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      events?.close();
    };
  }, [notify]);

  useEffect(() => {
    let timer = 0;
    const start = () => {
      if (document.hidden) return;
      timer = window.setInterval(() => setNow(Date.now()), 30_000);
    };
    const onVisibility = () => {
      if (timer) window.clearInterval(timer);
      timer = 0;
      start();
    };
    start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      if (timer) window.clearInterval(timer);
    };
  }, []);

  useLayoutEffect(() => {
    if (listMarked.current || branchCount === 0) return;
    listMarked.current = true;
    performance.mark('dirindex:list');
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    perf.ttfbMs = nav ? Math.round(nav.responseStart) : undefined;
    perf.dclMs = nav ? Math.round(nav.domContentLoadedEventEnd) : undefined;
    perf.listMs = Math.round(performance.now());
  }, [branchCount]);

  useEffect(() => () => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
  }, []);

  const branches = snapshot?.branches ?? [];
  const normalizedQuery = query.trim().toLowerCase();
  const rows = useMemo(() => {
    const filtered = branches.filter((row) => matches(row, normalizedQuery));
    return [...filtered].sort((a, b) => {
      const repo = collator.compare(a.repo, b.repo);
      if (repo !== 0) return repo;
      return compareRows(a, b, sort);
    });
  }, [branches, normalizedQuery, sort]);

  useEffect(() => {
    setPage(1);
  }, [normalizedQuery, sort]);

  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const pageRows = rows.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  // 100 行整页渲染约 2900 个节点，翻页要重建全部 DOM。改成只挂视口附近
  // 的行（行高固定 60px），分页与排序的交互保持不变。
  const tableRows = useRef<HTMLDivElement>(null);
  const windowRange = useRowRange(tableRows, pageRows.length, ROW_HEIGHT);
  // 行数变小（筛选）时，区间要等 effect 才更新；渲染前先夹住，避免一帧空白。
  const range = {
    start: Math.min(windowRange.start, pageRows.length),
    end: Math.min(windowRange.end, pageRows.length),
  };

  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const response = await fetch('api/repos.json?refresh=1', { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setSnapshot(await response.json() as DirSnapshot);
      notify('已重新扫描');
    } catch (error) {
      notify(error instanceof Error ? error.message : '扫描失败', 'error');
    } finally {
      setRefreshing(false);
    }
  };

  const copy = useCallback(async (text: string, message: string) => {
    try {
      await copyText(text);
      notify(message);
    } catch {
      notify('复制失败', 'error');
    }
  }, [notify]);

  const copyRebase = useCallback((row: DirBranch) => {
    if (!row.base) {
      notify('没有可用基线，无法生成 rebase 命令', 'error');
      return;
    }
    void copy(`git -C ${shellQuote(row.path)} rebase ${shellQuote(row.base)}`, '已复制 rebase 命令');
  }, [copy, notify]);

  const openRow = useCallback((row: DirBranch) => {
    if (row.error) return;
    window.location.assign(`wt/${row.id}/`);
  }, []);

  const total = branches.length;
  const scanning = refreshing || Boolean(snapshot?.scanning);

  return <main className={styles.page}>
    <header className={styles.header}>
      <div>
        <h1 className={styles.title}>{snapshot?.title || 'intentflow · 目录里的分支'}</h1>
        <p className={styles.lead}>点击分支进入同一个端口的 diff 工作台。根目录：<code>{snapshot?.root ?? '…'}</code></p>
      </div>
      <span className={styles.live} data-on={connected}>
        <i /> {connected ? '实时' : '连接中'}
      </span>
    </header>

    <Toolbar className={styles.toolbar} aria-label="工具">
      <Input
        className={styles.search}
        type="search"
        value={query}
        placeholder="筛选仓库、分支、路径或提交"
        aria-label="筛选分支"
        onChange={(event) => setQuery(event.target.value)}
      />
      <label className={styles.sort}>
        <span>排序</span>
        <Select value={sort} aria-label="排序" onChange={(event) => setSort(event.target.value as SortMode)}>
          {SORTS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </Select>
      </label>
      <Button size="small" onClick={() => void refresh()} disabled={scanning}>
        <IconRefresh /> {scanning ? '扫描中…' : '重新扫描'}
      </Button>
      <a className={styles.jsonLink} href="api/repos.json">JSON</a>
      <span className={styles.meta}>
        {normalizedQuery ? `${rows.length} / ${total} 个分支` : `${total} 个分支`}
        {snapshot?.scanned_at && timeValue(snapshot.scanned_at) > 0 && <> · {relativeTime(snapshot.scanned_at, now)}更新</>}
      </span>
    </Toolbar>

    {snapshot?.error && <p className={styles.banner} role="alert">{snapshot.error}</p>}

    {!snapshot ? <div className={styles.loading} aria-label="正在扫描">
      {Array.from({ length: 8 }).map((_, index) => <span key={index} className="ui-skeleton" />)}
    </div> : rows.length === 0 ? <EmptyState title={normalizedQuery ? '没有匹配的分支' : '这个目录下没有 Git 仓库或 worktree'}>
      {normalizedQuery ? '换一个关键词，或清空筛选。' : <>检查路径 <code>{snapshot.root}</code>，或确认目录里有 <code>.git</code>。扫描深度最多 4 层。</>}
    </EmptyState> : <div className={styles.table} role="table" aria-label="目录里的分支" aria-rowcount={rows.length + 1}>
      <div className={styles.thead} role="row">
        <span role="columnheader">仓库</span>
        <span role="columnheader">分支</span>
        <span role="columnheader">最后提交</span>
        <span role="columnheader" className={styles.headNum}>领先 / 落后</span>
        <span role="columnheader" className={styles.headNum}>改动</span>
        <span role="columnheader" className={styles.headRight}>状态</span>
        <span role="columnheader" className={styles.headRight}>PR / CI</span>
        <span role="columnheader" className={styles.headRight}>操作</span>
      </div>
      <div ref={tableRows} role="rowgroup">
        {range.start > 0 && <div aria-hidden style={{ height: range.start * ROW_HEIGHT }} />}
        {pageRows.slice(range.start, range.end).map((row, offset) => {
          const rowIndex = (safePage - 1) * PAGE_SIZE + range.start + offset;
          const groupStart = rowIndex === 0 || rows[rowIndex - 1].repo !== row.repo;
          return <BranchRow key={row.id} row={row} groupStart={groupStart} rowIndex={rowIndex} now={now} onOpen={openRow} onCopy={copy} onCopyRebase={copyRebase} />;
        })}
        {range.end < pageRows.length && <div aria-hidden style={{ height: (pageRows.length - range.end) * ROW_HEIGHT }} />}
      </div>
    </div>}

    {pageCount > 1 && <div className={styles.pager}>
      <Button size="small" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)}>上一页</Button>
      <span>第 {safePage} / {pageCount} 页 · 每页 {PAGE_SIZE} 行</span>
      <Button size="small" disabled={safePage >= pageCount} onClick={() => setPage(safePage + 1)}>下一页</Button>
    </div>}

    <p className={styles.note}>根目录：<code>{snapshot?.root ?? '…'}</code> · 共 {total} 个分支 · SSE 增量更新</p>
    {toast && <Toast kind={toast.kind} message={toast.message} />}
  </main>;
}

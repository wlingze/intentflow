import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Button,
  EmptyState,
  IconButton,
  Input,
  NoteComposer,
  NoteList,
  Pager,
  Select,
  Tabs,
  Tag,
  Toast,
  Toolbar,
  cx,
  type NoteItem,
} from '@intentflow/ui';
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
  remote?: string;
  github_url?: string;
  merged: boolean;
  error?: string;
  pinned: boolean;
  pinned_at?: string;
  followers: string[];
  notes_count: number;
  attention: number;
}

interface MonitorCounts {
  total: number;
  pinned: number;
  pending: number;
  merged: number;
}

interface MonitorPage {
  root: string;
  title?: string;
  sort: SortMode;
  page: number;
  page_size: number;
  total: number;
  total_pages: number;
  counts: MonitorCounts;
  items: DirBranch[];
  scanning: boolean;
  scanned_at?: string;
  error?: string;
  version?: string;
  commit?: string;
  built_at?: string;
}

interface MonitorDetail {
  item: DirBranch;
  notes: NoteItem[];
}

interface NoteResponse {
  item: DirBranch;
  note: NoteItem;
}

type SortMode = 'activity' | 'name' | 'attention';
type ViewMode = 'pending' | 'all';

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

const PAGE_SIZE = 40;
const AUTHOR_KEY = 'intentflow.monitor.author';

const SORTS: Array<{ id: SortMode; label: string }> = [
  { id: 'activity', label: '最近活动' },
  { id: 'name', label: '名称' },
  { id: 'attention', label: '关注度' },
];

function timeValue(value?: string): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  // Go 的零值时间会是 0001-01-01；不要把它显示成有效时间。
  return Number.isFinite(parsed) && parsed >= 946684800000 ? parsed : 0;
}

function rowActivity(row: DirBranch): string | undefined {
  return row.last_activity ?? row.committed_at;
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

function fullTime(value?: string): string {
  const ts = timeValue(value);
  if (!ts) return '—';
  return new Date(ts).toLocaleString();
}

async function fetchJSON<T>(target: string, init?: RequestInit): Promise<T> {
  const response = await fetch(target, { cache: 'no-store', ...init });
  const text = await response.text();
  let data: { error?: { code?: string; message?: string } } | null = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!response.ok) {
    const code = data?.error?.code;
    const message = data?.error?.message ?? `HTTP ${response.status}`;
    throw new Error(code ? `${code}: ${message}` : message);
  }
  return data as T;
}

function mergeItem(list: DirBranch[], item: DirBranch): DirBranch[] {
  return list.map((row) => (row.id === item.id ? { ...row, ...item } : row));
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

function IconRefresh() {
  return <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden><path d="M13.6 8a5.6 5.6 0 1 1-1.6-3.9M13.6 2v3.2h-3.2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function IconCopy() {
  return <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden><rect x="5" y="5" width="8" height="8" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M3.2 10.5V3.6c0-.8.6-1.4 1.4-1.4h6.9" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>;
}

function IconOpen() {
  return <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden><path d="M9 2h5v5M14 2 7.5 8.5M12 9.5V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function IconStar({ filled }: { filled: boolean }) {
  return <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden><path d="m8 1.8 1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6L8 1.8Z" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" /></svg>;
}

function IconNote() {
  return <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden><path d="M3 2.5h10v11H3z" fill="none" stroke="currentColor" strokeWidth="1.3" /><path d="M5.5 5.5h5M5.5 8h5M5.5 10.5h3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></svg>;
}

function IconClose() {
  return <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden><path d="m4 4 8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>;
}

function CIDot({ ci }: { ci?: string }) {
  if (!ci) return null;
  const label = ci === 'success' ? 'CI 通过' : ci === 'failure' ? 'CI 失败' : 'CI 运行中';
  return <span className={styles.ciDot} data-ci={ci} title={label} aria-label={label} />;
}

export function DirIndex() {
  const [data, setData] = useState<MonitorPage | null>(null);
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [sort, setSort] = useState<SortMode>('activity');
  const [view, setView] = useState<ViewMode>('pending');
  const [page, setPage] = useState(1);
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [toast, setToast] = useState<{ message: string; kind: 'info' | 'success' | 'error' } | null>(null);
  const [selected, setSelected] = useState<DirBranch | null>(null);
  const [notes, setNotes] = useState<NoteItem[] | null>(null);
  const [notesError, setNotesError] = useState<string | null>(null);
  const [notePending, setNotePending] = useState(false);
  const [mutating, setMutating] = useState<string | null>(null);
  const [author, setAuthor] = useState(() => {
    try { return localStorage.getItem(AUTHOR_KEY) || 'local'; } catch { return 'local'; }
  });
  const listMarked = useRef(false);
  const requestSeq = useRef(0);
  const toastTimer = useRef<number | null>(null);
  const loadRef = useRef<(refresh?: boolean) => Promise<void>>(async () => {});

  const notify = useCallback((message: string, kind: 'info' | 'success' | 'error' = 'success') => {
    setToast({ message, kind });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2800);
  }, []);

  useEffect(() => () => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setAppliedQuery(query.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  const load = useCallback(async (refresh = false) => {
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const params = new URLSearchParams({
        sort,
        page: String(page),
        page_size: String(PAGE_SIZE),
      });
      if (appliedQuery) params.set('q', appliedQuery);
      if (view === 'pending') params.set('pending', '1');
      if (refresh) params.set('refresh', '1');
      const result = await fetchJSON<MonitorPage>(`api/monitor?${params.toString()}`);
      if (seq !== requestSeq.current) return;
      setData(result);
      if (result.page !== page) setPage(result.page);
    } catch (error) {
      if (seq !== requestSeq.current) return;
      notify(error instanceof Error ? error.message : '读取项目失败', 'error');
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [appliedQuery, notify, page, sort, view]);

  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  useEffect(() => {
    void load(false);
  }, [load]);

  useEffect(() => {
    setPage(1);
  }, [appliedQuery, sort, view]);

  useEffect(() => {
    let events: EventSource | null = null;
    let timer = 0;
    const schedule = () => {
      if (document.hidden) return;
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => { void loadRef.current(false); }, 400);
    };
    const connect = () => {
      events?.close();
      events = new EventSource('api/events');
      // SSE 重连后主动拉一次快照，避免断线期间的增量永久丢失。
      events.onopen = () => { setConnected(true); load(); };
      events.onerror = () => setConnected(false);
      events.addEventListener('snapshot', () => { setConnected(true); schedule(); });
      events.addEventListener('delta', () => {
        const received = performance.now();
        schedule();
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
      void loadRef.current(false);
      connect();
    };
    connect();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      if (timer) window.clearTimeout(timer);
      events?.close();
    };
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const itemCount = data?.items.length ?? 0;
  useLayoutEffect(() => {
    if (listMarked.current || itemCount === 0) return;
    listMarked.current = true;
    performance.mark('dirindex:list');
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    perf.ttfbMs = nav ? Math.round(nav.responseStart) : undefined;
    perf.dclMs = nav ? Math.round(nav.domContentLoadedEventEnd) : undefined;
    perf.listMs = Math.round(performance.now());
  }, [itemCount]);

  const total = data?.counts.total ?? 0;
  const rows = data?.items ?? [];
  const pendingRows = data?.counts.pending ?? 0;
  const scanning = refreshing || Boolean(data?.scanning);

  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await load(true);
      notify('已重新扫描');
    } finally {
      setRefreshing(false);
    }
  };

  const copy = async (text: string, message: string) => {
    try {
      await copyText(text);
      notify(message);
    } catch {
      notify('复制失败', 'error');
    }
  };

  const openRow = (row: DirBranch) => {
    if (row.error) return;
    window.location.assign(`wt/${row.id}/`);
  };

  const togglePin = async (row: DirBranch) => {
    if (mutating) return;
    setMutating(row.id);
    try {
      const result = await fetchJSON<{ item: DirBranch }>('api/monitor/pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: row.id, pinned: !row.pinned }),
      });
      setData((previous) => previous ? { ...previous, items: mergeItem(previous.items, result.item) } : previous);
      setSelected((previous) => previous && previous.id === row.id ? result.item : previous);
      notify(result.item.pinned ? '已置顶' : '已取消置顶');
      // 置顶优先排序：跳到第一页才能看到它现在的位置。
      if (page !== 1) setPage(1);
      else void load(false);
    } catch (error) {
      notify(error instanceof Error ? error.message : '置顶失败', 'error');
    } finally {
      setMutating(null);
    }
  };

  const toggleFollow = async (row: DirBranch) => {
    if (mutating) return;
    setMutating(row.id);
    try {
      const follows = row.followers.includes(actor);
      const result = await fetchJSON<{ item: DirBranch }>('api/monitor/follow', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: row.id, follower: actor, follow: !follows }),
      });
      setData((previous) => previous ? { ...previous, items: mergeItem(previous.items, result.item) } : previous);
      setSelected((previous) => previous && previous.id === row.id ? result.item : previous);
      notify(follows ? '已取消关注' : `已关注（${actor}）`);
      void load(false);
    } catch (error) {
      notify(error instanceof Error ? error.message : '关注失败', 'error');
    } finally {
      setMutating(null);
    }
  };

  const openNotes = async (row: DirBranch) => {
    setSelected(row);
    setNotes(null);
    setNotesError(null);
    try {
      const detail = await fetchJSON<MonitorDetail>(`api/monitor/project/${encodeURIComponent(row.id)}`);
      setSelected(detail.item);
      setNotes(detail.notes);
    } catch (error) {
      setNotesError(error instanceof Error ? error.message : '读取备注失败');
    }
  };

  const closeNotes = () => {
    setSelected(null);
    setNotes(null);
    setNotesError(null);
  };

  useEffect(() => {
    if (!selected) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeNotes();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected]);

  const submitNote = async (body: string) => {
    if (!selected) return;
    setNotePending(true);
    try {
      const result = await fetchJSON<NoteResponse>('api/monitor/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: selected.id, author: actor, body }),
      });
      setNotes((previous) => [ ...(previous ?? []), result.note ]);
      setSelected(result.item);
      notify('已发布备注');
      void load(false);
    } catch (error) {
      notify(error instanceof Error ? error.message : '发布备注失败', 'error');
      throw error;
    } finally {
      setNotePending(false);
    }
  };

  const updateAuthor = (value: string) => {
    setAuthor(value);
    try { localStorage.setItem(AUTHOR_KEY, value); } catch { /* 隐私模式 */ }
  };

  const actor = author.trim() || 'local';
  const selectedFollows = selected ? selected.followers.includes(actor) : false;
  const skeleton = !data && loading;

  return <main className={cx('ui-page', styles.document)}>
    <header className="ui-page-header">
      <div>
        <h1 className="ui-page-title">{data?.title || 'intentflow · 项目监控'}</h1>
        <p className="ui-page-lead">
          待 review 的分支与 PR 汇总。点分支进入同一个端口的工作台。根目录：<code>{data?.root ?? '…'}</code>
        </p>
      </div>
      <span className={styles.live} data-on={connected}>
        <i /> {connected ? '实时' : '连接中'}
      </span>
    </header>

    <div className={styles.viewBar}>
      <Tabs
        ariaLabel="项目范围"
        value={view}
        onChange={(next) => { setView(next); setPage(1); }}
        items={[
          { id: 'pending' as ViewMode, label: <span>待 review <b>{pendingRows}</b></span> },
          { id: 'all' as ViewMode, label: <span>全部 <b>{total}</b></span> },
        ]}
      />
      <span className={styles.counts}>
        置顶 {data?.counts.pinned ?? 0} · 已合并 {data?.counts.merged ?? 0} · 关注度 = 关注人数 + 备注数
      </span>
    </div>

    <Toolbar className={styles.toolbar} aria-label="工具">
      <Input
        className={styles.search}
        type="search"
        value={query}
        placeholder="筛选仓库、分支、路径或提交"
        aria-label="筛选项目"
        onChange={(event) => setQuery(event.target.value)}
      />
      <label className={styles.sort}>
        <span>排序</span>
        <Select value={sort} aria-label="排序" onChange={(event) => { setSort(event.target.value as SortMode); setPage(1); }}>
          {SORTS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </Select>
      </label>
      <Button size="small" onClick={() => void refresh()} disabled={scanning}>
        <IconRefresh /> {scanning ? '扫描中…' : '重新扫描'}
      </Button>
      <a className={styles.jsonLink} href="api/monitor.json" target="_blank" rel="noreferrer">监控 JSON</a>
      <span className={styles.meta}>
        {appliedQuery ? `${data?.total ?? 0} / ${total} 个项目` : `${total} 个项目`}
        {data?.scanned_at && timeValue(data.scanned_at) > 0 && <> · {relativeTime(data.scanned_at, now)}更新</>}
        {loading && data && <> · 同步中…</>}
      </span>
      {data?.version && <span className={styles.build} title={data.built_at ? `构建时间 ${data.built_at}` : undefined}>
        {data.version}{data.commit && data.commit !== 'none' ? ` · ${data.commit}` : ''}{data.built_at && data.built_at !== 'unknown' ? ` · ${data.built_at.slice(0, 10)}` : ''}
      </span>}
    </Toolbar>

    {data?.error && <p className={styles.banner} role="alert">{data.error}</p>}

    {skeleton ? <div className={styles.loading} aria-label="正在扫描">
      {Array.from({ length: 8 }).map((_, index) => <span key={index} className="ui-skeleton" />)}
    </div> : rows.length === 0 ? <EmptyState
      title={appliedQuery ? '没有匹配的项目' : view === 'pending' ? '没有待 review 的分支' : '这个目录下没有 Git 仓库或 worktree'}
      action={view === 'pending'
        ? <Button size="small" onClick={() => { setView('all'); setPage(1); }}>查看全部 {total} 个项目</Button>
        : undefined}
    >
      {appliedQuery
        ? '换一个关键词，或清空筛选。'
        : view === 'pending'
          ? '已合并、已清理和读取失败的分支不会出现在这里。'
          : <>检查路径 <code>{data?.root}</code>，或确认目录里有 <code>.git</code>。扫描深度最多 4 层。</>}
    </EmptyState> : <div className={styles.table} role="table" aria-label="项目监控" aria-busy={loading}>
      <div className={styles.thead} role="row">
        <span role="columnheader">仓库</span>
        <span role="columnheader">分支</span>
        <span role="columnheader">最后提交</span>
        <span role="columnheader" className={styles.headNum}>领先 / 落后</span>
        <span role="columnheader" className={styles.headNum}>改动</span>
        <span role="columnheader" className={styles.headRight}>关注 / 备注</span>
        <span role="columnheader" className={styles.headRight}>状态</span>
        <span role="columnheader" className={styles.headRight}>PR / CI</span>
        <span role="columnheader" className={styles.headRight}>操作</span>
      </div>
      {rows.map((row) => (
        <div
          key={row.id}
          className={cx(styles.row, row.error && styles.errorRow, row.pinned && styles.pinnedRow)}
          role="row"
          tabIndex={row.error ? -1 : 0}
          data-search={`${row.repo} ${row.branch} ${row.path} ${row.subject ?? ''}`}
          onClick={() => openRow(row)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              openRow(row);
            }
          }}
        >
          <span className={styles.repo} title={row.repo}>{row.repo || '—'}</span>
          <span className={styles.branchCell}>
            {row.pinned && <span className={styles.pinMark} title="已置顶" aria-label="已置顶">★</span>}
            <span className={styles.branchName} title={row.branch}>{row.branch || '—'}</span>
            {row.detached && <Tag className={styles.detached}>detached</Tag>}
            {row.merged && <Tag tone="muted" className={styles.merged}>已合并</Tag>}
          </span>
          <span className={styles.commitCell}>
            <span className={styles.subject} title={row.error || row.subject}>{row.error || row.subject || '—'}</span>
            <span className={styles.metaLine} title={`${row.commit || '—'} · ${fullTime(rowActivity(row))} · ${row.path}`}>
              {row.commit && <code>{row.commit}</code>}
              {row.commit && ' · '}
              活动 {relativeTime(rowActivity(row), now)} · {row.path}
            </span>
          </span>
          <span className={styles.aheadBehind} title={`基线 ${row.base || '—'}：领先 ${row.ahead}，落后 ${row.behind}`}>
            {row.base ? <>
              <span><span className={styles.up}>↑</span>{row.ahead} <span className={styles.down}>↓</span>{row.behind}</span>
              {row.can_rebase && <span className={styles.rebase}>可 rebase</span>}
            </> : '—'}
          </span>
          <span className={styles.num} title="相对基线改动的文件数">{row.base ? row.changed : '—'}</span>
          <span className={styles.monitor} title={`关注 ${row.followers.length} 人，备注 ${row.notes_count} 条`}>
            <span>关注 {row.followers.length}</span>
            <span>备注 {row.notes_count}</span>
          </span>
          <span className={styles.state}>
            {row.error && <Tag tone="red" className={styles.dirty}>错误</Tag>}
            {row.dirty > 0 && <Tag tone="amber" className={styles.dirty} title={`${row.dirty} 个未提交文件`}>未提交 {row.dirty}</Tag>}
            {row.agent && <Tag tone={row.agent_state === 'working' ? 'green' : 'muted'} className={styles.agent} title={`${row.agent} agent ${row.agent_state === 'working' ? '正在运行' : '已连接但空闲'}`}><i className={styles.agentDot} />{row.agent} {row.agent_state === 'working' ? '运行' : '空闲'}</Tag>}
            {!row.error && row.dirty === 0 && !row.agent && <span className={styles.clean}>—</span>}
          </span>
          <span className={styles.pr}>
            {row.github_url ? <a
              className={styles.prLink}
              href={row.github_url}
              target="_blank"
              rel="noreferrer"
              title={row.pr_state || row.remote || '打开 GitHub'}
              onClick={(event) => event.stopPropagation()}
            >{row.pr_number ? `#${row.pr_number}` : 'GitHub'} <CIDot ci={row.ci} /></a> : <span className={styles.clean}>—</span>}
          </span>
          <span className={styles.actions}>
            <IconButton
              label={row.pinned ? '取消置顶' : '置顶'}
              className={cx(styles.action, row.pinned && styles.pinnedAction)}
              disabled={mutating === row.id}
              onClick={(event) => { event.stopPropagation(); void togglePin(row); }}
            ><IconStar filled={row.pinned} /></IconButton>
            <IconButton
              label={`备注（${row.notes_count}）`}
              className={styles.action}
              onClick={(event) => { event.stopPropagation(); void openNotes(row); }}
            ><IconNote /></IconButton>
            <IconButton label="复制 worktree 路径" className={styles.action} onClick={(event) => { event.stopPropagation(); void copy(row.path, '已复制 worktree 路径'); }}><IconCopy /></IconButton>
            {row.error
              ? <IconButton label="打开工作台（不可用）" className={styles.action} disabled><IconOpen /></IconButton>
              : <a className={cx('iconBtn', styles.action)} href={`wt/${row.id}/`} aria-label="打开工作台" title="打开工作台" onClick={(event) => event.stopPropagation()}><IconOpen /></a>}
          </span>
        </div>
      ))}
    </div>}

    {data && data.total_pages > 1 && <Pager
      page={data.page}
      pageCount={data.total_pages}
      pageSize={data.page_size}
      busy={loading}
      onChange={setPage}
      label={view === 'pending' ? '待 review' : '全部'}
    />}

    <p className="ui-page-note">
      根目录：<code>{data?.root ?? '…'}</code> · 共 {total} 个项目 · 置顶与备注保存在服务端 ·
      <a href="api/repos.json" target="_blank" rel="noreferrer"> 原始快照</a>
    </p>
    {toast && <Toast kind={toast.kind} message={toast.message} />}

    {selected && <div className={styles.drawerBackdrop} onPointerDown={(event) => { if (event.target === event.currentTarget) closeNotes(); }}>
      <aside className={styles.drawer} role="dialog" aria-label={`${selected.repo}/${selected.branch} 的备注`}>
        <header className={styles.drawerHead}>
          <div className={styles.drawerTitle}>
            <span className={styles.drawerRepo}>{selected.repo || '—'}</span>
            <strong>{selected.branch || selected.id}</strong>
            {selected.pinned && <Tag tone="amber">置顶</Tag>}
            {selected.merged && <Tag tone="muted">已合并</Tag>}
          </div>
          <IconButton label="关闭备注" onClick={closeNotes}><IconClose /></IconButton>
        </header>
        <div className={styles.drawerLinks}>
          <a href={`wt/${selected.id}/`} target="_blank" rel="noreferrer">打开工作台</a>
          {selected.github_url && <a href={selected.github_url} target="_blank" rel="noreferrer">{selected.pr_number ? `GitHub PR #${selected.pr_number}` : 'GitHub 分支'}</a>}
        </div>
        <div className={styles.drawerMeta}>
          <span>关注 {selected.followers.length} · 备注 {selected.notes_count}</span>
          <span>最近活动 {relativeTime(rowActivity(selected), now)}</span>
          <div className={styles.drawerActions}>
            <Button size="small" variant={selectedFollows ? 'primary' : 'default'} disabled={mutating === selected.id} onClick={() => void toggleFollow(selected)}>
              {selectedFollows ? `已关注（${actor}）` : '关注'}
            </Button>
            <Button size="small" disabled={mutating === selected.id} onClick={() => void togglePin(selected)}>
              {selected.pinned ? '取消置顶' : '置顶'}
            </Button>
          </div>
        </div>
        <div className={styles.notes}>
          {notesError && <p className={styles.banner} role="alert">{notesError}</p>}
          {notes === null && !notesError
            ? <div className={styles.loading}>{Array.from({ length: 3 }).map((_, index) => <span key={index} className="ui-skeleton" />)}</div>
            : <NoteList notes={notes ?? []} empty="还没有备注。第一条备注会同时出现在日报里。" />}
        </div>
        <NoteComposer
          author={author}
          onAuthorChange={updateAuthor}
          onSubmit={submitNote}
          pending={notePending}
          disabled={Boolean(notesError)}
        />
      </aside>
    </div>}
  </main>;
}

import { createContext, useContext, useEffect, useLayoutEffect, useReducer, useRef, type Dispatch, type ReactNode } from 'react';
import { httpSource, type SourceUpdate, type WorkbenchSource } from '../lib/api';
import { loadLocalReview, saveLocalReview } from '../lib/localReview';
import { sameList } from '@intentflow/ui/virtual';
import { loadPrefs, savePrefs } from '../lib/prefs';
import { rangeOptionsFromRevisions } from '../lib/refresh';
import type { Comment, DiffLayout, DiscussionComment, Payload, RangeOption, ReviewSession, ReviewSummary, RevisionList, Side, Thread, ThreadFilter, ThreadsPayload } from '../types';

export interface CodeState {
  reveal: { file: string; token: number } | null;
  revealToken: number;
  line?: number;
  side?: Side;
  layout: DiffLayout;
  wrap: boolean;
  syncScroll: boolean;
  word: string;
  /** Files whose card is on screen right now; the tree greys them. */
  visible: string[];
  /** Files close enough to the viewport that their rows are mounted. */
  mounted: string[];
}
export interface ToastState { id: number; message: string; kind: 'info' | 'success' | 'error' }
export interface ThreadsState {
  items: Thread[];
  loading: boolean;
  loaded: boolean;
  error: string;
  warning: string;
  source: 'api' | 'page';
  viewer: string;
  author: string;
  reviews: ReviewSummary[];
  discussion: DiscussionComment[];
  filter: ThreadFilter;
  focused: string;
  fresh: boolean;
}
export interface RangeState {
  options: RangeOption[];
  current: string;
  loading: string;
  error: string;
  /** 每次成功切换范围递增；DiffStage 据此滚回顶部。 */
  token: number;
}
export interface AppState {
  payload: Payload | null;
  loading: boolean;
  /** 当前 payload 来自点击时的页面快照，正文还没到。 */
  preview: boolean;
  /** 还没有正文的文件；这些卡片画骨架，不能画成「无改动」。 */
  pending: string[];
  error: string | null;
  loadAttempt: number;
  revisions: RevisionList | null;
  revisionId: string;
  revisionLoading: string | null;
  panels: { files: boolean; right: boolean };
  drawer: 'left' | 'right' | null;
  comments: Comment[];
  viewed: string[];
  reviewedHunks: string[];
  editVersion: number;
  savedVersion: number;
  saveStatus: 'saved' | 'saving' | 'error';
  saveError: string;
  code: CodeState;
  treeFocus: { path: string; token: number } | null;
  toast: ToastState | null;
  toastSeq: number;
  /** 数据源能发布时是来源名（GitHub），否则为空。 */
  publishLabel: string;
  /** 服务已关闭；页面换成 goodbye 屏，不再请求 API。 */
  closed: boolean;
  threads: ThreadsState;
  range: RangeState;
}
export type Action =
  | { type: 'payload/loaded'; payload: Payload; id?: string; pending?: string[] }
  | { type: 'payload/preview'; payload: Payload; pending: string[] }
  | { type: 'payload/refresh'; payload: Payload; id: string }
  | { type: 'payload/upgrade'; payload: Payload; pending?: string[] }
  | { type: 'payload/error'; error: string }
  | { type: 'payload/retry' }
  | { type: 'revisions/loaded'; revisions: RevisionList }
  | { type: 'revision/loading'; id: string }
  | { type: 'revision/error'; error: string }
  | { type: 'panel/toggle'; panel: 'files' | 'right' }
  | { type: 'drawer/set'; drawer: 'left' | 'right' | null }
  | { type: 'comment/add'; comment: Comment }
  | { type: 'comment/update'; id: string; text: string }
  | { type: 'comment/delete'; id: string }
  | { type: 'comment/resolve'; id: string; resolved: boolean }
  | { type: 'viewed/toggle'; entry: string }
  | { type: 'viewed/all'; value: boolean; entries: string[] }
  | { type: 'hunk/toggle'; key: string }
  | { type: 'hunk/replace'; file: string; keys: string[] }
  | { type: 'review/saving'; comparison: string }
  | { type: 'review/saved'; comparison: string; version: number; updatedAt: string }
  | { type: 'review/error'; comparison: string; error: string }
  | { type: 'review/imported'; document: ReviewSession }
  | { type: 'code/reveal'; file: string; line?: number; side?: Side }
  | { type: 'code/layout'; layout: DiffLayout }
  | { type: 'code/wrap'; wrap: boolean }
  | { type: 'code/syncScroll'; syncScroll: boolean }
  | { type: 'code/word'; word: string }
  | { type: 'code/visible'; files: string[]; mounted: string[] }
  | { type: 'tree/focus'; path: string }
  | { type: 'toast/show'; message: string; kind?: ToastState['kind'] }
  | { type: 'toast/clear'; id: number }
  | { type: 'service/closed' }
  | { type: 'publish/capable'; label: string }
  | { type: 'comments/clear' }
  | { type: 'threads/loading' }
  | { type: 'threads/loaded'; payload: ThreadsPayload }
  | { type: 'threads/error'; error: string }
  | { type: 'threads/reload' }
  | { type: 'threads/filter'; filter: ThreadFilter }
  | { type: 'threads/focus'; id: string }
  | { type: 'threads/update'; thread: Thread }
  | { type: 'threads/review'; review: ReviewSummary }
  | { type: 'range/options'; options: RangeOption[]; current: string; error?: string }
  | { type: 'range/loading'; id: string }
  | { type: 'range/error'; error: string }
  | { type: 'range/loaded'; payload: Payload; id: string };

function initialState(source: WorkbenchSource = httpSource): AppState {
  const prefs = loadPrefs();
  const state: AppState = {
    payload: null, loading: true, preview: false, pending: [], error: null, loadAttempt: 0, revisions: null, revisionId: '', revisionLoading: null,
    panels: { files: prefs.files, right: prefs.right }, drawer: null,
    comments: [], viewed: [], reviewedHunks: [], editVersion: 0, savedVersion: 0,
    saveStatus: 'saved', saveError: '',
    code: { reveal: null, revealToken: 0, layout: 'split', wrap: prefs.wrap, syncScroll: prefs.syncScroll, word: '', visible: [], mounted: [] }, treeFocus: null, toast: null, toastSeq: 0,
    publishLabel: '', closed: false,
    threads: { items: [], loading: false, loaded: false, error: '', warning: '', source: 'api', viewer: '', author: '', reviews: [], discussion: [], filter: 'all', focused: '', fresh: false },
    range: { options: [{ id: 'all', label: '全部改动', kind: 'all' }], current: 'all', loading: '', error: '', token: 0 },
  };
  // 点击瞬间先画外壳：数据源能从当前页面读出文件名时直接进首帧，不等网络。
  try {
    const snapshot = source.preview?.();
    if (!snapshot) return state;
    return { ...state, payload: snapshot, preview: true, pending: snapshot.code.files.map((file) => file.path) };
  } catch { return state; }
}

export function reviewDocument(state: AppState): ReviewSession {
  if (!state.payload) throw new Error('未加载比较范围');
  // Build only known fields: older JSON may still carry summary/decision, and
  // the PUT decoder rejects unknown keys.
  const session = state.payload.session;
  return {
    version: session.version,
    context: session.context,
    comments: state.comments,
    viewed: state.viewed,
    reviewed_hunks: state.reviewedHunks,
    updated_at: session.updated_at,
  };
}

/**
 * 刷新时复用正文没变的 CodeFile 对象。fileDiff 以对象为键做缓存，
 * FileDiffCard 又是 memo；只要对象不变，整份文件就不用重新 diff、重渲染。
 */
function reuseFiles(previous: Payload | null, next: Payload): Payload {
  const old = previous?.code.files;
  if (!old?.length) return next;
  const byPath = new Map(old.map((file) => [file.path, file]));
  let reused = 0;
  const files = next.code.files.map((file) => {
    const before = byPath.get(file.path);
    if (before
      && before.before === file.before
      && before.after === file.after
      && before.status === file.status
      && before.old_path === file.old_path
      && before.language === file.language) {
      reused += 1;
      return before;
    }
    return file;
  });
  return reused ? { ...next, code: { ...next.code, files } } : next;
}

export async function saveCurrentReview(state: AppState, dispatch: Dispatch<Action>): Promise<ReviewSession> {
  const doc = reviewDocument(state);
  const comparison = doc.context.comparison_id;
  dispatch({ type: 'review/saving', comparison });
  try {
    // 评审状态存在浏览器里：工作台只读仓库，不往仓库写文件。
    saveLocalReview(doc);
    const updatedAt = new Date().toISOString();
    dispatch({ type: 'review/saved', comparison, version: state.editVersion, updatedAt });
    return { ...doc, updated_at: updatedAt };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    dispatch({ type: 'review/error', comparison, error: message });
    throw error;
  }
}

function reducer(state: AppState, action: Action): AppState {
  const changed = (next: Partial<AppState>): AppState => ({ ...state, ...next, editVersion: state.editVersion + 1 });
  switch (action.type) {
    case 'payload/loaded': {
      const doc = action.payload.session;
      return { ...state, payload: action.payload, loading: false, preview: false, pending: action.pending ?? [], error: null, revisionId: action.id ?? doc.context.revision,
        revisionLoading: null, comments: doc.comments,
        viewed: doc.viewed.filter((entry) => entry.includes('#')),
        reviewedHunks: (doc.reviewed_hunks ?? []).filter((entry) => entry.includes('#')),
        editVersion: 0, savedVersion: 0, saveStatus: 'saved', saveError: '', code: { ...state.code, reveal: null, line: undefined, visible: [], mounted: [] },
      };
    }
    case 'payload/preview': {
      return { ...state, payload: action.payload, loading: true, preview: true, pending: action.pending, error: null };
    }
    case 'payload/upgrade': {
      // 首屏之后的重读取：只换代码和新出现的 GitHub 评论，本地编辑全部保留。
      const incoming = action.payload.session;
      const known = new Set(state.comments.map((comment) => comment.id));
      const comments = [...state.comments, ...(incoming.comments ?? []).filter((comment) => !known.has(comment.id))];
      return {
        ...state,
        payload: { ...action.payload, session: { ...incoming, comments, viewed: state.viewed, reviewed_hunks: state.reviewedHunks } },
        comments,
        pending: action.pending ?? [],
        loading: false,
        preview: false,
        error: null,
      };
    }
    case 'payload/error': return { ...state, loading: false, error: action.error };
    case 'payload/retry': return { ...state, loading: true, error: null, loadAttempt: state.loadAttempt + 1 };
    case 'payload/refresh': {
      // 自动刷新只替换服务端数据；评论、已查看和 hunk 标记留在本地。
      const incoming = reuseFiles(state.payload, action.payload);
      const session = incoming.session;
      return {
        ...state,
        payload: { ...incoming, session: { ...session, comments: state.comments, viewed: state.viewed, reviewed_hunks: state.reviewedHunks } },
        revisionId: action.id || session.context.revision,
        revisionLoading: null,
        loading: false,
        error: null,
      };
    }
    case 'revisions/loaded': return { ...state, revisions: action.revisions };
    case 'revision/loading': return { ...state, revisionLoading: action.id };
    case 'revision/error': return { ...state, revisionLoading: null };
    case 'panel/toggle': return { ...state, panels: { ...state.panels, [action.panel]: !state.panels[action.panel] } };
    case 'drawer/set': return { ...state, drawer: action.drawer };
    case 'comment/add': return changed({ comments: [...state.comments, action.comment] });
    case 'comment/update': return changed({ comments: state.comments.map((c) => c.id === action.id ? { ...c, text: action.text } : c) });
    case 'comment/resolve': return changed({ comments: state.comments.map((c) => c.id === action.id ? { ...c, resolved: action.resolved } : c) });
    case 'comment/delete': return changed({ comments: state.comments.filter((c) => c.id !== action.id) });
    case 'viewed/toggle': {
      const path = action.entry.split('#')[0];
      const rest = state.viewed.filter((entry) => !entry.startsWith(`${path}#`));
      return changed({ viewed: state.viewed.includes(action.entry) ? rest : [...rest, action.entry] });
    }
    case 'viewed/all': return changed({ viewed: action.value ? action.entries : [], reviewedHunks: action.value ? state.reviewedHunks : [] });
    case 'hunk/toggle': {
      const next = state.reviewedHunks.includes(action.key) ? state.reviewedHunks.filter((key) => key !== action.key) : [...state.reviewedHunks, action.key];
      return changed({ reviewedHunks: next });
    }
    case 'hunk/replace': {
      const others = state.reviewedHunks.filter((key) => !key.startsWith(`${action.file}@`));
      return changed({ reviewedHunks: [...others, ...action.keys] });
    }
    case 'review/saving': return action.comparison !== state.payload?.session.context.comparison_id ? state : { ...state, saveStatus: 'saving', saveError: '' };
    case 'review/saved': return action.comparison !== state.payload?.session.context.comparison_id ? state : {
      ...state, savedVersion: Math.max(state.savedVersion, action.version), saveStatus: 'saved', saveError: '',
      payload: { ...state.payload, session: { ...state.payload.session, updated_at: action.updatedAt } },
    };
    case 'review/error': return action.comparison !== state.payload?.session.context.comparison_id ? state : { ...state, saveStatus: 'error', saveError: action.error };
    case 'review/imported': return !state.payload ? state : { ...state, payload: { ...state.payload, session: action.document },
      comments: action.document.comments,
      viewed: action.document.viewed.filter((entry) => entry.includes('#')),
      reviewedHunks: (action.document.reviewed_hunks ?? []).filter((entry) => entry.includes('#')),
      editVersion: 0, savedVersion: 0, saveStatus: 'saved', saveError: '',
    };
    case 'code/reveal': return { ...state, drawer: null, code: { ...state.code, reveal: { file: action.file, token: state.code.revealToken + 1 }, revealToken: state.code.revealToken + 1, line: action.line, side: action.side ?? 'after' } };
    case 'code/layout': return { ...state, code: { ...state.code, layout: action.layout } };
    case 'code/wrap': return { ...state, code: { ...state.code, wrap: action.wrap } };
    case 'code/syncScroll': return { ...state, code: { ...state.code, syncScroll: action.syncScroll } };
    case 'code/word': return { ...state, code: { ...state.code, word: action.word } };
    case 'code/visible': {
      if (sameList(state.code.visible, action.files) && sameList(state.code.mounted, action.mounted)) return state;
      return { ...state, code: { ...state.code, visible: action.files, mounted: action.mounted } };
    }
    case 'tree/focus': return { ...state, treeFocus: { path: action.path, token: (state.treeFocus?.token ?? 0) + 1 } };
    case 'toast/show': return { ...state, toast: { id: state.toastSeq + 1, message: action.message, kind: action.kind ?? 'info' }, toastSeq: state.toastSeq + 1 };
    case 'toast/clear': return state.toast?.id === action.id ? { ...state, toast: null } : state;
    case 'service/closed': return { ...state, closed: true };
    case 'publish/capable': return state.publishLabel === action.label ? state : { ...state, publishLabel: action.label };
    case 'comments/clear': return changed({ comments: [] });
    case 'threads/loading': return { ...state, threads: { ...state.threads, loading: true, error: '' } };
    case 'threads/loaded': return {
      ...state,
      threads: {
        ...state.threads, items: action.payload.threads, loading: false, loaded: true,
        error: '', warning: action.payload.warning ?? '', source: action.payload.source,
        viewer: action.payload.viewer ?? state.threads.viewer, author: action.payload.author ?? state.threads.author,
        reviews: action.payload.reviews ?? state.threads.reviews,
        discussion: action.payload.discussion ?? state.threads.discussion,
        fresh: false,
      },
    };
    case 'threads/error': return { ...state, threads: { ...state.threads, loading: false, loaded: true, error: action.error, fresh: false } };
    case 'threads/reload': return { ...state, threads: { ...state.threads, loaded: false, loading: false, error: '', fresh: true } };
    case 'threads/filter': return { ...state, threads: { ...state.threads, filter: action.filter } };
    case 'threads/focus': return { ...state, drawer: 'right', threads: { ...state.threads, focused: action.id, filter: 'all' } };
    case 'threads/update': return {
      ...state,
      threads: { ...state.threads, items: state.threads.items.map((thread) => thread.id === action.thread.id ? action.thread : thread) },
    };
    case 'threads/review': return {
      ...state,
      threads: {
        ...state.threads,
        reviews: [action.review, ...state.threads.reviews.filter((review) => review.id !== action.review.id)],
      },
    };
    case 'range/options': return {
      ...state,
      range: {
        ...state.range, options: action.options.length ? action.options : state.range.options,
        current: action.current || state.range.current, error: action.error ?? state.range.error,
      },
    };
    case 'range/loading': return { ...state, range: { ...state.range, loading: action.id, error: '' } };
    case 'range/error': return { ...state, range: { ...state.range, loading: '', error: action.error } };
    case 'range/loaded': {
      // 只换 diff：待提交意见、已导入评论、已查看与 hunk 标记都保留。
      // viewed 的 key 带 diff digest，同一路径换了内容不会误标已查看。
      const incoming = action.payload.session;
      const known = new Set(state.comments.map((comment) => comment.id));
      const comments = [...state.comments, ...(incoming.comments ?? []).filter((comment) => comment.id.startsWith('gh-') && !known.has(comment.id))];
      return {
        ...state,
        payload: { ...action.payload, session: { ...incoming, comments, viewed: state.viewed, reviewed_hunks: state.reviewedHunks } },
        comments,
        loading: false, preview: false, pending: [], error: null,
        code: { ...state.code, reveal: null, line: undefined, side: undefined, visible: [], mounted: [] },
        range: { ...state.range, current: action.id, loading: '', error: '', token: state.range.token + 1 },
      };
    }
    default: return state;
  }
}

const StateContext = createContext<AppState | null>(null);
const DispatchContext = createContext<Dispatch<Action> | null>(null);

const SourceContext = createContext<WorkbenchSource>(httpSource);
export function useWorkbenchSource() { return useContext(SourceContext); }

export function AppProvider({ children, source = httpSource }: { children: ReactNode; source?: WorkbenchSource }) {
  const [state, dispatch] = useReducer(reducer, source, initialState);
  // 离开工作台时也保留最后一次编辑，不用等 400ms 自动保存。
  const latest = useRef(state);
  useLayoutEffect(() => { latest.current = state; }, [state]);
  useEffect(() => {
    if (source.publishLabel) dispatch({ type: 'publish/capable', label: source.publishLabel });
    let cancelled = false;
    let applied: Payload | null = null;
    // 同一比较范围（同一 PR 的 base/head）只换数据，保留本地编辑和评论。
    const apply = (payload: Payload, update?: SourceUpdate) => {
      if (cancelled) return;
      // 订阅先收到首屏，fetchPayload 随后用同一个对象再回调一次：跳过重复。
      if (applied === payload && !update) return;
      applied = payload;
      const current = latest.current;
      const same = !!current.payload && !current.preview
        && current.payload.session.context.comparison_id === payload.session.context.comparison_id;
      if (same) {
        dispatch({ type: 'payload/upgrade', payload, pending: update?.pending });
        return;
      }
      // 浏览器里存着同一比较范围的记录时以它为准，服务端只给空文档。
      const local = loadLocalReview(payload.session.context);
      dispatch({ type: 'payload/loaded', payload: local ? { ...payload, session: local } : payload, pending: update?.pending });
    };
    // 订阅先挂上：分批正文可能早于 fetchPayload 的 then 到达。
    const unsubscribe = source.subscribe?.(apply);
    source.fetchPayload().then((payload) => apply(payload))
      .catch((error: unknown) => { if (!cancelled) dispatch({ type: 'payload/error', error: error instanceof Error ? error.message : String(error) }); });
    source.fetchRevisions().then((revisions) => { if (!cancelled) dispatch({ type: 'revisions/loaded', revisions }); }).catch(() => undefined);
    return () => { cancelled = true; unsubscribe?.(); };
  }, [source, state.loadAttempt]);
  useEffect(() => {
    const flush = () => {
      const current = latest.current;
      if (current.payload && !current.preview && current.editVersion > current.savedVersion) saveLocalReview(reviewDocument(current));
    };
    window.addEventListener('pagehide', flush);
    return () => { window.removeEventListener('pagehide', flush); flush(); };
  }, []);

  useEffect(() => {
    if (!state.payload || state.preview || state.editVersion <= state.savedVersion || state.revisionLoading || state.saveStatus === 'error' || state.saveStatus === 'saving') return;
    const timer = window.setTimeout(() => { void saveCurrentReview(state, dispatch).catch(() => undefined); }, 400);
    return () => window.clearTimeout(timer);
  }, [state.payload?.session.context.comparison_id, state.editVersion, state.savedVersion, state.revisionLoading, state.saveStatus]);

  useEffect(() => {
    if (state.editVersion <= state.savedVersion) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [state.editVersion, state.savedVersion]);
  useEffect(() => { savePrefs({ ...state.panels, wrap: state.code.wrap, syncScroll: state.code.syncScroll }); }, [state.panels, state.code.wrap, state.code.syncScroll]);
  // 已有评论线程：首屏 diff 到位后拉一次；REST 失败时数据源自己退回页面快照。
  const threadsBusy = useRef(false);
  const rangeBusy = useRef(false);
  useEffect(() => {
    const threads = source.threads;
    if (!threads || !state.payload || state.preview || state.threads.loaded || threadsBusy.current) return;
    let cancelled = false;
    threadsBusy.current = true;
    dispatch({ type: 'threads/loading' });
    threads.fetch(state.threads.fresh).then((payload) => {
      if (!cancelled) dispatch({ type: 'threads/loaded', payload });
    }).catch((error: unknown) => {
      if (!cancelled) dispatch({ type: 'threads/error', error: error instanceof Error ? error.message : String(error) });
    }).finally(() => { threadsBusy.current = false; });
    return () => { cancelled = true; };
  }, [source, state.payload?.session.context.comparison_id, state.preview, state.threads.loaded, state.threads.fresh]);
  // 提交范围选项：只读一次；切换范围时由 RangePicker 直接调 source.range.select。
  useEffect(() => {
    if (!source.range || !state.payload || state.preview) return;
    let cancelled = false;
    source.range.load().then((payload) => {
      if (!cancelled) dispatch({ type: 'range/options', options: payload.options, current: payload.current, error: payload.error });
    }).catch((error: unknown) => {
      if (!cancelled) dispatch({ type: 'range/options', options: [], current: '', error: error instanceof Error ? error.message : String(error) });
    });
    return () => { cancelled = true; };
  }, [source, state.payload?.session.context.comparison_id, state.preview]);
  // 独立页面没有 range 数据源：选择器选项跟着服务端 revision 列表走，
  // 否则「全部改动」会配上一份「HEAD → 工作区」的 diff。
  useEffect(() => {
    if (source.range || !state.revisions) return;
    const options = rangeOptionsFromRevisions(state.revisions);
    if (!options.length) return;
    dispatch({
      type: 'range/options', options,
      current: state.payload?.session.context.revision || state.revisions.current,
    });
  }, [source, state.revisions, state.payload?.session.context.revision]);
  // 范围切换：组件只 dispatch range/loading，取 diff、写地址栏都集中在这里。
  useEffect(() => {
    const id = state.range.loading;
    const range = source.range;
    if (!id || !range || rangeBusy.current) return;
    rangeBusy.current = true;
    let cancelled = false;
    range.select(id).then((payload) => {
      if (cancelled) return;
      range.reflect(id);
      dispatch({ type: 'range/loaded', payload, id });
    }).catch((error: unknown) => {
      if (!cancelled) dispatch({ type: 'range/error', error: error instanceof Error ? error.message : String(error) });
    }).finally(() => { rangeBusy.current = false; });
    return () => { cancelled = true; };
  }, [source, state.range.loading]);
  useEffect(() => {
    if (!state.toast) return;
    const id = state.toast.id;
    const timer = window.setTimeout(() => dispatch({ type: 'toast/clear', id }), 4500);
    return () => window.clearTimeout(timer);
  }, [state.toast]);
  return <SourceContext.Provider value={source}><StateContext.Provider value={state}><DispatchContext.Provider value={dispatch}>{children}</DispatchContext.Provider></StateContext.Provider></SourceContext.Provider>;
}
export function useApp(): AppState { const state = useContext(StateContext); if (!state) throw new Error('useApp 必须在 AppProvider 内使用'); return state; }
export function useAppDispatch(): Dispatch<Action> { const dispatch = useContext(DispatchContext); if (!dispatch) throw new Error('useAppDispatch 必须在 AppProvider 内使用'); return dispatch; }

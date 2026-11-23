import type { Payload, RangeSource, ReviewSession, ReviewSubmission, RevisionList, Thread, ThreadComment, ThreadsPayload, UpdateStatus } from '../types';

export type ReviewEvent = 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES';

/** 订阅升级附带的加载状态：pending 是还没有正文的文件。 */
export interface SourceUpdate {
  pending?: string[];
  /** 仍是页面快照（正文未到）。 */
  preview?: boolean;
}

/** 油猴脚本的最新版本与下载地址；检查失败时调用方静默。 */
export interface UserscriptUpdateInfo {
  latest: string;
  url: string;
}

// 页面只认数据源，不根据 URL 猜测能否发布。静态导出的 GitHub PR 仍然只读。
export interface WorkbenchSource {
  fetchPayload: (revision?: string) => Promise<Payload>;
  fetchRevisions: () => Promise<RevisionList>;
  /** 点击瞬间可用的页面快照：文件名来自当前 HTML，不等网络。 */
  preview?: () => Payload | null;
  /** false 表示页面不是本地服务，不检查 api/update.json。 */
  updateCheck?: boolean;
  /** 油猴脚本版本；独立页没有，不显示脚本更新入口。 */
  version?: string;
  /** 拉取脚本最新版本。失败时 reject 或返回 null，界面按失败静默。 */
  checkUpdate?: () => Promise<UserscriptUpdateInfo | null>;
  /** 拉取某个版本的更新说明正文；失败时界面不显示摘要。 */
  releaseNotes?: (tag: string) => Promise<string | null>;
  /** 有值表示能发布：显示在「提交 Review」菜单和顶栏的远端来源名。 */
  publishLabel?: string;
  /** GitHub 页面声明的可提交结论；缺省表示未知，不禁用。 */
  allowedEvents?: ReviewEvent[];
  publishReview?: (document: ReviewSession, event: ReviewEvent, body: string) => Promise<string>;
  /** GitHub 已有评论线程；没有该能力时右侧栏只显示本地待提交意见。 */
  threads?: ThreadsSource;
  /** 提交范围切换；只有油猴宿主提供。 */
  range?: RangeSource;
  /** 发布成功后结束工作台；失败时保留现场。 */
  exit?: () => void;
  /** 独立页面模式：返回 GitHub 原页面。 */
  back?: () => void;
  /** 关闭工作台时取消未完成的请求。 */
  dispose?: () => void;
  /** 首屏之后的可选升级（分批正文、GitHub 评论、更完整的页面数据）。 */
  subscribe?: (listener: (payload: Payload, update?: SourceUpdate) => void) => () => void;
  /** 自动刷新：内容未变时返回 null（服务端 304），调用方跳过整页重渲染。 */
  refreshPayload?: (revision?: string) => Promise<Payload | null>;
  /** 读取文件完整内容：GitHub 走 head/base 的 raw，独立页用本地 payload。 */
  fetchFile?: (path: string) => Promise<string>;
  /** 图片预览地址；没有该能力时图片卡片回退到文本提示。 */
  fileURL?: (path: string, side: 'before' | 'after') => string | null;
}

/** GitHub 已有评论线程的数据源。回复/Resolve 缺省表示只读。 */
export interface ThreadsSource {
  fetch: (fresh?: boolean) => Promise<ThreadsPayload>;
  reply?: (thread: Thread, body: string) => Promise<ThreadComment | void>;
  resolve?: (thread: Thread, resolved: boolean) => Promise<void>;
}

// Relative on purpose: the live server, a static export and a PR path such as
// /pr/owner/repo/4/ all resolve api/*.json next to the page.
export function apiPath(name: string): string {
  return `api/${name}`;
}

async function jsonResponse<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => null) as T & { error?: string };
  if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`);
  return body;
}

// 页面会话内记住上一次 payload 的 ETag：自动刷新时带上，服务端可回 304。
// 只按 revision 复用；切换 revision 后旧 ETag 没有意义。
let payloadTag: { revision: string; etag: string } | null = null;

interface PayloadResult {
  payload: Payload | null;
  notModified: boolean;
}

async function requestPayload(revision: string | undefined, conditional: boolean): Promise<PayloadResult> {
  const key = revision ?? '';
  const query = revision ? `?revision=${encodeURIComponent(revision)}` : '';
  const headers: Record<string, string> = {};
  if (conditional && payloadTag && payloadTag.revision === key) headers['If-None-Match'] = payloadTag.etag;
  const response = await fetch(`${apiPath('payload.json')}${query}`, { cache: 'no-store', headers });
  if (conditional && response.status === 304) return { payload: null, notModified: true };
  const payload = await jsonResponse<Payload>(response);
  const etag = response.headers.get('ETag');
  // 用服务端实际生效的 revision 做键：首屏请求不带 revision，但正文属于
  // worktree；后续自动刷新请求 worktree 时必须能命中同一个 ETag。
  if (etag) payloadTag = { revision: payload.session.context.revision || key, etag };
  return { payload, notModified: false };
}

export async function fetchPayload(revision?: string): Promise<Payload> {
  const result = await requestPayload(revision, false);
  return result.payload as Payload;
}

/** 自动刷新入口：内容未变化时返回 null，不触发 payload/replace。 */
export async function refreshPayload(revision?: string): Promise<Payload | null> {
  return (await requestPayload(revision, true)).payload;
}

export async function fetchRevisions(): Promise<RevisionList> {
  return jsonResponse<RevisionList>(await fetch(apiPath('revisions.json'), { cache: 'no-store' }));
}

/** 启动更新检查的结果；静态导出没有该接口，调用方按失败静默处理。 */
export async function fetchUpdateStatus(): Promise<UpdateStatus> {
  return jsonResponse<UpdateStatus>(await fetch(apiPath('update.json'), { cache: 'no-store' }));
}

/** GitHub release 正文。匿名接口够用；调用方只在用户点开更新面板时请求。 */
export async function fetchReleaseNotes(tag: string): Promise<string> {
  const response = await fetch(`https://api.github.com/repos/wlingze/intentflow/releases/tags/${encodeURIComponent(tag)}`, {
    headers: { Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`GitHub ${response.status}`);
  const body = await response.json() as { body?: string | null };
  return body.body ?? '';
}

// 服务端先写完 200 再关闭监听；网络在响应后断开属于成功路径。
export async function shutdownServer(): Promise<void> {
  await jsonResponse<{ status: string }>(await fetch(apiPath('shutdown'), {
    method: 'POST',
    cache: 'no-store',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
  }));
}

export const httpSource: WorkbenchSource = {
  fetchPayload, fetchRevisions, releaseNotes: fetchReleaseNotes, refreshPayload,
  fileURL: (path, side) => `${apiPath('file')}?path=${encodeURIComponent(path)}&side=${side}`,
};

export async function submitReview(request: ReviewSubmission): Promise<{ status: string }> {
  return jsonResponse<{ status: string }>(await fetch(apiPath('submission'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(30000),
  }));
}

export interface SyncStatus {
  state: 'syncing' | 'synced' | 'failed';
  error?: string;
  revision?: string;
  generation: number;
  last_sync?: string;
  changed?: number;
}

export async function fetchSync(): Promise<SyncStatus> {
  return jsonResponse<SyncStatus>(await fetch('api/sync', { cache: 'no-store' }));
}

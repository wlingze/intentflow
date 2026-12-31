import type { components } from './api/schema.gen';

type Schemas = components['schemas'];

export type Confidence = Schemas['Confidence'];
export type Layer = Schemas['Layer'];
export type Severity = Schemas['Severity'];
export type DeltaKind = Schemas['DeltaKind'];
export type CodeStatus = Schemas['CodeStatus'];
export type BehaviorRole = Schemas['BehaviorRole'];
export type BehaviorEdgeKind = Schemas['BehaviorEdgeKind'];
export type Side = Schemas['Side'];

export type Fact = Schemas['Fact'];
export type Delta = Schemas['Delta'];
export type Signal = Schemas['Signal'];
export type AISummary = Schemas['AiSummary'];
export type AIRisk = Schemas['AiRisk'];
export type Review = Schemas['Review'];
export type CodeFile = Schemas['CodeFile'];
export type CodeBundle = Schemas['CodeBundle'];
export type Payload = Schemas['Payload'];
export type Quote = Schemas['Quote'];
export type Comment = Schemas['Comment'];
export type Comparison = Schemas['Comparison'];
export type ComparisonMode = Schemas['ComparisonMode'];
export type Commit = Schemas['Commit'];
export type CommitList = Schemas['CommitList'];
export type SymbolGraph = Schemas['SymbolGraph'];
export type SymbolNode = Schemas['SymbolNode'];
export type SymbolEdge = Schemas['SymbolEdge'];
export type SymbolRef = Schemas['SymbolRef'];
export type SymbolStats = Schemas['SymbolStats'];
export type ScanState = Schemas['ScanState'];
export type ScanResponse = Schemas['ScanResponse'];
export type Finding = Schemas['Finding'];
export type Revision = Schemas['Revision'];
export type RevisionList = Schemas['RevisionList'];
export type ReviewSession = Schemas['ReviewSession'];
export type ReviewContext = Schemas['ReviewContext'];
export type ReviewSubmission = Schemas['ReviewSubmission'];
export type SubmissionComment = Schemas['SubmissionComment'];
export type ReviewSubmissionVerdict = NonNullable<ReviewSubmission['verdict']>;

export interface PersistedReview {
  comments: Comment[];
  dismissed: string[];
  kept: string[];
}

export type DiffLayout = 'split' | 'unified';
export type CodeMode = 'diff' | 'search';

/** 服务端只读的版本状态；静态导出没有该接口。 */
export interface UpdateStatus {
  current: string;
  /** 更新渠道：stable 或 nightly。 */
  channel?: string;
  latest?: string;
  available: boolean;
  url?: string;
  checked_at?: string;
}

/** 一条 GitHub review thread 里的评论。 */
export interface ThreadComment {
  /** GitHub database id；回复接口用它作为 inReplyTo。 */
  id: string;
  nodeId?: string;
  author: string;
  avatar?: string;
  body: string;
  createdAt: number;
  pending?: boolean;
  url?: string;
}

/** GitHub 把行内评论按 thread 分组；已 Resolve 的 thread 仍然保留。 */
export interface Thread {
  /** page_data/threads 的线程 id；没有时退回根评论 id。 */
  id: string;
  rootCommentId: string;
  path?: string;
  side?: Side;
  start?: number;
  end?: number;
  snippet?: string;
  resolved: boolean;
  pending: boolean;
  comments: ThreadComment[];
  canResolve?: boolean;
}

export interface ReviewSummary {
  id: string;
  author: string;
  avatar?: string;
  state: string;
  body: string;
  submittedAt?: number;
  commitId?: string;
  url?: string;
  threadCount?: number;
}

/** GitHub 时间线里的整体讨论（非行内评论）。 */
export interface DiscussionComment {
  id: string;
  author: string;
  avatar?: string;
  body: string;
  createdAt: number;
  url?: string;
}

/** 右侧 Comments 侧栏的数据；source=page 表示 REST 失败后的页面快照。 */
export interface ThreadsPayload {
  threads: Thread[];
  viewer?: string;
  author?: string;
  reviews?: ReviewSummary[];
  discussion?: DiscussionComment[];
  source: 'api' | 'page';
  warning?: string;
}

export type ThreadFilter = 'all' | 'unresolved' | 'mine';

/** 提交范围：全部改动 / 单个提交 / 上次 review 之后。 */
export interface RangeOption {
  id: string;
  label: string;
  detail?: string;
  kind: 'all' | 'commit' | 'last-review';
  sha?: string;
  author?: string;
  at?: number;
}

export interface RangePayload {
  options: RangeOption[];
  current: string;
  error?: string;
}

export interface RangeSource {
  load: () => Promise<RangePayload>;
  select: (id: string) => Promise<Payload>;
  current: () => string;
  /** 把范围写进地址栏，刷新后能恢复；不触发重新挂载。 */
  reflect: (id: string) => void;
}

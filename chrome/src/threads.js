// GitHub 已有 review 线程：REST 读取 + 页面快照回退；
// 回复和 Resolve 走 GitHub 自己的页面 JSON 接口，沿用登录会话。
import { postPageJSON } from './github.js';
import { pageGet } from './webRequest.js';

const API = 'https://api.github.com';

const apiHeaders = {
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
};

function nextLink(headers) {
  return /<([^>]+)>;\s*rel="next"/i.exec(headers || '')?.[1] || '';
}

function apiGet(url, { signal } = {}) {
  return new Promise((resolve, reject) => {
    if (typeof GM_xmlhttpRequest !== 'function') {
      reject(new Error('GM 请求不可用'));
      return;
    }
    let handle;
    const timer = setTimeout(() => { try { handle?.abort?.(); } catch { /* 已结束 */ } reject(new Error(`读取 GitHub API 超时（${url}）`)); }, 20_000);
    const finish = (fn) => (value) => { clearTimeout(timer); fn(value); };
    try {
      handle = GM_xmlhttpRequest({
        method: 'GET', url, headers: apiHeaders, anonymous: true, timeout: 20_000,
        onload: finish((response) => {
          let json = null;
          try { json = JSON.parse(response.responseText); } catch { /* 非 JSON 由调用方按状态处理 */ }
          resolve({ status: response.status, json, headers: response.responseHeaders || '', text: response.responseText || '' });
        }),
        onerror: finish(() => reject(new Error(`读取 GitHub API 失败（${url}）`))),
        ontimeout: finish(() => reject(new Error(`读取 GitHub API 超时（${url}）`))),
      });
    } catch (error) {
      clearTimeout(timer);
      reject(error);
    }
    signal?.addEventListener('abort', () => { try { handle?.abort?.(); } catch { /* 已结束 */ } }, { once: true });
  });
}

async function pages(path, { signal, maxPages = 10 } = {}) {
  let url = `${API}${path}${path.includes('?') ? '&' : '?'}per_page=100`;
  const out = [];
  for (let page = 0; url && page < maxPages; page += 1) {
    const response = await apiGet(url, { signal });
    if (response.status === 403 || response.status === 429) {
      if (/rate limit/i.test(response.text) || /x-ratelimit-remaining:\s*0/i.test(response.headers)) {
        throw new Error('GitHub API 限流，请稍后重试');
      }
      throw new Error(`GitHub API HTTP ${response.status}`);
    }
    if (response.status === 404) throw new Error('仓库或 PR 不可读（私有仓库会退回页面快照）');
    if (response.status === 401) throw new Error('GitHub API 未授权');
    if (response.status < 200 || response.status >= 300) throw new Error(`GitHub API HTTP ${response.status}`);
    if (Array.isArray(response.json)) out.push(...response.json);
    url = nextLink(response.headers);
  }
  return out;
}

function hunkSnippet(hunk) {
  if (!hunk) return '';
  const lines = String(hunk).split('\n').filter((line) => line && !line.startsWith('@@'));
  return lines.slice(-3).map((line) => line.slice(1)).join('\n');
}

function pageComment(comment) {
  return {
    id: String(comment.databaseId ?? comment.id ?? ''),
    nodeId: comment.id,
    author: comment.author?.login || '',
    avatar: comment.author?.avatarUrl || '',
    body: comment.body || '',
    createdAt: Date.parse(comment.createdAt) || 0,
    pending: comment.publishedAt == null,
    url: comment.url || '',
  };
}

function restComment(comment) {
  return {
    id: String(comment.id),
    nodeId: comment.node_id,
    author: comment.user?.login || '',
    avatar: comment.user?.avatar_url || '',
    body: comment.body || '',
    createdAt: Date.parse(comment.created_at || comment.published_at) || 0,
    pending: comment.state === 'PENDING' || comment.published_at == null,
    url: comment.html_url || '',
  };
}

function pageThreadsFrom(json) {
  return (json?.threads || []).map((thread) => {
    const comments = thread.commentsData?.comments || [];
    return {
      id: String(thread.id),
      rootCommentId: String(comments[0]?.databaseId ?? ''),
      path: thread.path || thread.diffEntry?.path || thread.subject?.path,
      side: (thread.diffSide || thread.side) === 'LEFT' ? 'before' : 'after',
      start: thread.startLine ?? undefined,
      end: thread.line ?? undefined,
      snippet: '',
      resolved: !!thread.isResolved,
      pending: comments.length > 0 && comments.every((comment) => comment.publishedAt == null),
      canResolve: true,
      comments: comments.map(pageComment),
    };
  });
}

/** 把 REST 评论按根评论合成 thread，并用页面快照补 isResolved 与线程 id。 */
function mergeThreads(comments, pageThreads) {
  const byId = new Map(comments.map((comment) => [String(comment.id), comment]));
  const roots = comments.filter((comment) => !comment.in_reply_to_id || !byId.has(String(comment.in_reply_to_id)));
  const groups = new Map(roots.map((comment) => [String(comment.id), [comment]]));
  for (const comment of comments) {
    let root = comment.in_reply_to_id ? byId.get(String(comment.in_reply_to_id)) : null;
    const seen = new Set();
    while (root?.in_reply_to_id && byId.has(String(root.in_reply_to_id)) && !seen.has(String(root.id))) {
      seen.add(String(root.id));
      root = byId.get(String(root.in_reply_to_id));
    }
    if (root && root !== comment) groups.get(String(root.id))?.push(comment);
  }
  const pageByNode = new Map();
  for (const thread of pageThreads) {
    for (const comment of thread.comments) pageByNode.set(comment.nodeId || comment.id, thread);
  }
  return roots.map((root) => {
    const page = pageByNode.get(root.node_id) || pageByNode.get(root.id);
    const items = groups.get(String(root.id)) || [root];
    const line = root.line ?? root.original_line ?? undefined;
    const start = root.start_line ?? root.original_start_line ?? undefined;
    return {
      id: String(page?.id ?? `rest-${root.id}`),
      rootCommentId: String(root.id),
      path: root.path,
      side: root.side === 'LEFT' ? 'before' : 'after',
      start: start && line && start <= line ? start : undefined,
      end: line,
      snippet: hunkSnippet(root.diff_hunk),
      resolved: !!page?.resolved,
      pending: items.every((comment) => comment.state === 'PENDING' || comment.published_at == null),
      canResolve: !!page?.id,
      comments: items.map(restComment),
    };
  });
}

async function pageSnapshot(pr, { signal } = {}) {
  const base = `https://github.com/${pr.owner}/${pr.repo}/pull/${pr.number}/page_data`;
  const text = await pageGet(`${base}/threads`, { signal, json: true });
  const threads = pageThreadsFrom(JSON.parse(text));
  const ids = threads.map((thread) => thread.id).filter((id) => /^\d+$/.test(id));
  if (!ids.length) return threads;
  // 线程接口不带 path/line；预览定位接口补齐锚点与片段，且不需要 token。
  try {
    const posText = await pageGet(`${base}/thread_preview_positioning?thread_ids=${encodeURIComponent(ids.join(','))}`, { signal, json: true });
    const positions = JSON.parse(posText).threads || {};
    for (const thread of threads) {
      const pos = positions[thread.id];
      if (!pos || !pos.path) continue;
      thread.path = pos.path;
      thread.side = pos.endDiffSide === 'LEFT' ? 'before' : 'after';
      thread.start = pos.endLine ?? undefined;
      thread.end = pos.endLine ?? undefined;
      thread.snippet = snippetFromLines(pos.diffLines);
    }
  } catch { /* 定位失败时保留无锚点线程，面板会标注整体评论 */ }
  return threads;
}

function snippetFromLines(lines) {
  return (lines || [])
    .filter((line) => line && line.type !== 'HUNK' && typeof line.text === 'string')
    .map((line) => line.text.replace(/^[+-]/, ''))
    .join('\n')
    .slice(0, 400);
}

const reviewCache = new Map();
const pendingReviews = new Map();

function reviewKey(pr) { return `${pr.owner}/${pr.repo}/${pr.number}`; }

/** 发布后清掉缓存，下一次刷新能拿到新 Review 的 SHA。 */
export function invalidateReviews(pr) {
  const key = reviewKey(pr);
  reviewCache.delete(key);
  pendingReviews.delete(key);
}

/** 把页面时间线拆成 Review 记录和整体评论；空的 Review 也是历史。 */
export function conversationFromPage(json) {
  const items = Array.isArray(json?.items) ? json.items : Array.isArray(json) ? json : [];
  const reviews = [];
  const discussion = [];
  for (const item of items) {
    if (!item || item.deleted === true) continue;
    const id = item.databaseId ?? item.id;
    if (id == null || id === '') continue;
    const author = item.author?.login || item.user?.login || '';
    const avatar = item.author?.avatarUrl || item.author?.avatar_url || item.user?.avatar_url || '';
    const at = Date.parse(item.publishedAt || item.createdAt || item.created_at) || 0;
    const body = typeof item.body === 'string' ? item.body : '';
    const type = item.type || item.kind || '';
    if (type === 'review_summary') {
      reviews.push({
        id: String(id), author, avatar, state: item.state || 'COMMENTED', body,
        submittedAt: at, commitId: '', url: item.url || '',
        ...(Array.isArray(item.reviewThreadIds) ? { threadCount: item.reviewThreadIds.length } : {}),
      });
      continue;
    }
    if (type && type !== 'issue') continue;
    if (!body.trim()) continue;
    discussion.push({ id: String(id), author, avatar, body, createdAt: at, url: item.url || '' });
  }
  return { reviews, discussion };
}

/** 页面快照补上 REST 里的提交 SHA 等字段；REST 缺失的记录继续保留。 */
export function mergeReviewHistory(pageReviews, restReviews = []) {
  const restById = new Map(restReviews.map((review) => [String(review.id), review]));
  const seen = new Set();
  const merged = pageReviews.map((review) => {
    const rest = restById.get(String(review.id));
    if (!rest) return review;
    seen.add(String(review.id));
    return {
      ...review,
      author: review.author || rest.author || '',
      avatar: review.avatar || rest.avatar || '',
      state: review.state || rest.state || '',
      body: review.body || rest.body || '',
      submittedAt: review.submittedAt || rest.submittedAt || 0,
      commitId: review.commitId || rest.commitId || '',
      url: review.url || rest.url || '',
    };
  });
  for (const review of restReviews) {
    if (seen.has(String(review.id)) || review.state === 'PENDING') continue;
    merged.push(review);
  }
  return merged.sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0));
}

/** 页面时间线里的 Review 摘要：带 state/正文/作者，不需要 REST 配额。 */
async function pageConversation(pr, { signal } = {}) {
  const url = `https://github.com/${pr.owner}/${pr.repo}/pull/${pr.number}/page_data/conversation_comments?direction=desc`;
  const text = await pageGet(url, { signal, json: true });
  return conversationFromPage(JSON.parse(text));
}

/** 评审摘要：REST 可选；限流或私有仓库读取失败时不影响线程。 */
async function fetchReviews(pr, { signal, fresh = false } = {}) {
  const key = reviewKey(pr);
  const hit = reviewCache.get(key);
  if (!fresh && hit && Date.now() - hit.at < 60_000) return hit.value;
  if (!fresh && pendingReviews.has(key)) return pendingReviews.get(key);
  const base = `/repos/${pr.owner}/${pr.repo}/pulls/${pr.number}`;
  const request = Promise.all([
    pages(`${base}/reviews`, { signal }),
    apiGet(`${API}${base}`, { signal }).then((response) => response.status === 200 ? response.json : null),
  ]).then(([reviews, pull]) => {
    const value = {
      author: pull?.user?.login || '',
      reviews: (reviews || []).map((review) => ({
        id: String(review.id), author: review.user?.login || '', avatar: review.user?.avatar_url || '', state: review.state || '', body: review.body || '',
        submittedAt: Date.parse(review.submitted_at) || 0, commitId: review.commit_id || '', url: review.html_url || '',
      })),
    };
    reviewCache.set(key, { at: Date.now(), value });
    return value;
  }).finally(() => { if (pendingReviews.get(key) === request) pendingReviews.delete(key); });
  pendingReviews.set(key, request);
  return request;
}

/** 「上次 review 之后」的基准 sha；没有 review 时返回空。 */
export async function lastReviewedSha(pr, options = {}) {
  try {
    const { reviews } = await fetchReviews(pr, options);
    const sorted = [...reviews].sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0));
    return sorted.find((review) => review.commitId)?.commitId || '';
  } catch { return ''; }
}

function restDiscussionComment(comment) {
  return {
    id: String(comment.id), author: comment.user?.login || '', avatar: comment.user?.avatar_url || '',
    body: comment.body || '', createdAt: Date.parse(comment.created_at) || 0, url: comment.html_url || '',
  };
}

/** 可选 REST 补充最多等 timeoutMs；页面快照已经可用时不被慢 API 拖住。 */
function boundedReviewFetch(pr, { signal, fresh, timeoutMs = 4_000 } = {}) {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException('已关闭工作台', 'AbortError'));
  const controller = new AbortController();
  const forwardAbort = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', forwardAbort, { once: true });
  let timer;
  let onAbort;
  const timeout = new Promise((_, reject) => {
    onAbort = () => reject(controller.signal.reason ?? new Error('读取 GitHub Review 已取消'));
    controller.signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      pendingReviews.delete(reviewKey(pr));
      controller.abort(new Error('读取 GitHub Review 超时'));
    }, timeoutMs);
  });
  return Promise.race([
    fetchReviews(pr, { signal: controller.signal, fresh }),
    timeout,
  ]).finally(() => {
    clearTimeout(timer);
    controller.signal.removeEventListener('abort', onAbort);
    signal?.removeEventListener('abort', forwardAbort);
  });
}

export async function fetchThreads(pr, { viewer = '', author: pageAuthor = '', signal, fresh = false, reviewTimeoutMs = 4_000 } = {}) {
  // 线程、时间线和 REST 补充并行，页面一到位就能显示，不被 API 配额拖慢。
  const [threadResult, conversationResult, reviewResult] = await Promise.allSettled([
    pageSnapshot(pr, { signal }),
    pageConversation(pr, { signal }),
    boundedReviewFetch(pr, { signal, fresh, timeoutMs: reviewTimeoutMs }),
  ]);
  let pageThreads = [];
  let pageError = '';
  if (threadResult.status === 'fulfilled') pageThreads = threadResult.value;
  else {
    const error = threadResult.reason;
    pageError = error instanceof Error ? error.message : String(error);
  }
  let reviews = [];
  let discussion = [];
  if (conversationResult.status === 'fulfilled') {
    reviews = conversationResult.value.reviews;
    discussion = conversationResult.value.discussion;
  } else {
    try {
      const comments = await pages(`/repos/${pr.owner}/${pr.repo}/issues/${pr.number}/comments`, { signal });
      discussion = (comments || [])
        .filter((comment) => comment && typeof comment.body === 'string' && comment.body.trim())
        .map(restDiscussionComment);
    } catch { /* 整体评论 REST 兜底可选，失败时保留空列表。 */ }
  }
  let author = pageAuthor;
  if (reviewResult.status === 'fulfilled') {
    reviews = mergeReviewHistory(reviews, reviewResult.value.reviews);
    author = reviewResult.value.author || author;
  }
  if (!pageError) {
    const missing = pageThreads.filter((thread) => !thread.path).length;
    return {
      threads: pageThreads,
      viewer,
      author,
      reviews,
      discussion,
      source: 'page',
      ...(missing ? { warning: `${missing} 条线程没有行号，已按整体评论显示` } : {}),
    };
  }
  // 页面接口不可用时退回 REST；仍失败才报错。
  const base = `/repos/${pr.owner}/${pr.repo}/pulls/${pr.number}`;
  try {
    const comments = await pages(`${base}/comments`, { signal });
    return {
      threads: mergeThreads(comments, []),
      viewer,
      author,
      reviews,
      discussion,
      source: 'api',
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${pageError}；REST 也读取失败：${reason}`);
  }
}

/** 回复 thread：GitHub 页面接口用根评论 database id 作为 inReplyTo。 */
export async function replyThread(pr, thread, body, { context, signal } = {}) {
  if (!context?.nonce) throw new Error('当前页面不支持回复；请刷新 PR 页面后重试');
  if (!thread.rootCommentId) throw new Error('这个线程缺少根评论 id，无法回复');
  const base = `/${pr.owner}/${pr.repo}/pull/${pr.number}`;
  const response = await postPageJSON(`${base}/page_data/create_review_comment`, {
    method: 'POST',
    body: { text: body, submitBatch: true, inReplyTo: Number(thread.rootCommentId), path: thread.path },
    nonce: context.nonce, signal, timeout: 15_000, action: '回复评论',
  });
  const comment = response.json?.thread?.commentsData?.comments?.slice(-1)[0];
  return comment ? pageComment(comment) : undefined;
}

/** Resolve / Unresolve：同一套页面接口，threadId 用页面快照里的数字 id。 */
export async function resolveThread(pr, thread, resolved, { context, signal } = {}) {
  if (!context?.nonce) throw new Error('当前页面不支持 Resolve；请刷新 PR 页面后重试');
  if (!/^\d+$/.test(String(thread.id))) throw new Error('这个线程来自只读快照，缺少可操作的线程 id');
  const base = `/${pr.owner}/${pr.repo}/pull/${pr.number}`;
  await postPageJSON(`${base}/page_data/${resolved ? 'resolve_thread' : 'unresolve_thread'}`, {
    method: 'POST',
    body: { threadId: Number(thread.id) },
    nonce: context.nonce, signal, timeout: 15_000,
    action: resolved ? 'Resolve 评论' : '重新打开评论',
  });
}

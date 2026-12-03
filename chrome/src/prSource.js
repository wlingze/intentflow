import { buildPayload } from './payload.js';
import { createPageReader, importComments, mapReview, reviewFingerprint, sameInlineComment, submitReview } from './github.js';
import { pullFromPage, viewerFromPage } from './githubPage.js';
import { indexPatch, parsePatch } from './patch.js';
import { parsePatchAsync } from './patchWorkerClient.js';

function digest(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) { hash ^= text.charCodeAt(i); hash = Math.imul(hash, 0x01000193); }
  return `${(hash >>> 0).toString(16)}-${text.length}`;
}

const normalize = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
const ledgerKey = (pr) => `intentflow.published.v2:${pr.owner}/${pr.repo}/${pr.number}`;
function readLedger(pr) {
  try {
    const value = JSON.parse(sessionStorage.getItem(ledgerKey(pr)));
    return value && typeof value === 'object' ? value : {};
  } catch { return {}; }
}
function writeLedger(pr, value) {
  try {
    const entries = Object.entries(value).filter(([, at]) => Date.now() - Number(at) < 7 * 24 * 3600 * 1000);
    sessionStorage.setItem(ledgerKey(pr), JSON.stringify(Object.fromEntries(entries)));
  } catch { /* 存储满时仍以 GitHub 评论为准。 */ }
}

const mark = (name) => { try { globalThis.performance?.mark(name); } catch { /* 无 Performance API */ } };

// 评论晚到：只换 session.comments 与一条说明，其余状态保持不动。
function withComments(payload, imported) {
  return {
    ...payload,
    session: { ...payload.session, comments: imported },
    review: { ...payload.review, notes: [...payload.review.notes, `已导入 ${imported.length} 条 GitHub 评论。`] },
  };
}

const signature = (built) => built.payload.code.files
  .map((file) => `${file.path}:${file.status}:${file.before.length}:${file.after.length}`)
  .join('|');

/**
 * 首屏只等一次 .diff：页面会话已经知道 base/head，补丁本身带全部行。
 * 评论与页面 JSON 都在首屏之后补，首屏不再等它们。
 * emit 可以多次调用：第一次是首屏，之后是评论或更完整的页面数据。
 */
async function loadPr(reader, pr, live, emit) {
  mark('if:load-start');
  const pull = reader.pull();
  const meta = {
    repository: `github.com/${pr.owner}/${pr.repo}`, branch: `pull/${pr.number}`,
    before: pull.base?.ref || 'base', after: pull.head?.ref || 'head',
    baseRef: pull.base?.sha, headRef: pull.head?.sha,
    title: pull.title || document.title.split(' · ')[0] || `PR #${pr.number}`,
    note: `GitHub PR #${pr.number}：diff 由浏览器脚本在本地解析；展开的未改区间是空占位行。`,
  };
  const parse = async (diff) => {
    if (!String(diff).trim()) throw new Error('PR diff 为空');
    let files;
    try { files = parsePatch(diff).files; } catch (error) {
      throw new Error(`无法解析 GitHub diff：${error instanceof Error ? error.message : String(error)}（${diff.length} 字节）`);
    }
    mark('if:parse-done');
    return buildPayload(files, meta);
  };
  let base = null;
  let imported = null;
  const flush = () => {
    if (!base) return;
    emit(imported?.length ? withComments(base.payload, imported) : base.payload, base.revisions);
  };
  const accept = (built) => {
    if (base && signature(built) === signature(base)) return false;
    base = built;
    flush();
    return true;
  };

  try {
    accept(await parse(await reader.fetchDotDiff()));
    mark('if:first-render');
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    /* .diff 不可用时走下面的页面 JSON */
  }
  if (!base) {
    // .diff 不可用（例如私有库没装跨域桥）：退回页面 JSON，慢但完整。
    accept(await parse(await reader.fetchDiff()));
    mark('if:first-render');
  }

  reader.fetchCommentsOnly().then((comments) => {
    imported = importComments(comments);
    if (imported.length) flush();
  }).catch(() => undefined);

  // 页面 JSON 带状态、改名和大文件正文；晚到就升级一次，不挡首屏。
  const reconcile = async () => {
    try {
      mark(accept(await parse(await reader.fetchDiff())) ? 'if:reconcile-done' : 'if:reconcile-same');
    } catch { /* 首屏已经可用，后台对齐失败不影响阅读 */ }
  };
  if (typeof globalThis.requestIdleCallback === 'function') globalThis.requestIdleCallback(reconcile, { timeout: 4000 });
  else setTimeout(reconcile, 1200);
}

export function createPrSource(pr, { live = document } = {}) {
  const controller = new AbortController();
  const reader = createPageReader(pr, { signal: controller.signal, viewer: viewerFromPage(live), live });
  const listeners = new Set();
  let attempt = null;

  const start = () => {
    if (attempt) return attempt;
    let resolve;
    let reject;
    const ready = new Promise((res, rej) => { resolve = res; reject = rej; });
    const current = { ready };
    attempt = current;
    const emit = (payload, revisions) => {
      resolve({ payload, revisions });
      for (const listener of listeners) { try { listener(payload); } catch { /* 订阅方自己处理 */ } }
    };
    loadPr(reader, pr, live, emit).catch((error) => {
      if (attempt === current) attempt = null;
      reject(error);
    });
    return current;
  };
  // 关闭再打开时沿用同一次读取；失败后重试会重新开始。
  const load = () => start();

  const publish = async (document, event) => {
    const diff = await reader.fetchDiff(true);
    const review = mapReview(document, diff, indexPatch((await parsePatchAsync(diff, { signal: controller.signal })).files));
    if (!review.comments.length && !review.body.trim() && event === 'COMMENT') {
      throw new Error('没有可发布的评论；请先写一条评审意见');
    }
    const posting = [review.body, ...review.comments.map(reviewFingerprint)].join('\n');
    const key = digest(`${event}\n${posting}`);
    const ledger = readLedger(pr);
    const existing = await reader.fetchComments(true);
    const existingInline = existing.filter((item) => item.kind === 'inline');
    const existingReviews = existing.filter((item) => item.kind === 'review');
    const plans = review.comments.filter((comment) => !existingInline.some((item) => sameInlineComment(item, comment)));
    const bodySeen = !!review.body.trim() && existingReviews.some((item) => normalize(item.body) === normalize(review.body));
    if (!plans.length && (!review.body.trim() || bodySeen)) {
      if (ledger[key] || existingInline.length || bodySeen) return `已在 GitHub 上发布，未重复提交（${review.comments.length} 条行内评论）`;
    }
    // 同一份评审已确认过：连点或刷新后重发都不再提交。页面评论被删时
    // 需要用户改正文或清 sessionStorage，优先保证不重复。
    if (ledger[key]) return `已在 GitHub 上发布，未重复提交（${review.comments.length} 条行内评论）`;
    // 摘要已在页面上时不再重复提交摘要，只补缺失的行内评论。
    const body = bodySeen ? '' : review.body;
    const context = await reader.getPublishContext();
    const useJson = !!context?.nonce && !!context?.headOid;
    const token = useJson ? '' : await reader.getToken(false);
    const result = await submitReview(pr, { ...review, body, comments: plans, event }, {
      token, context, getToken: (fresh) => reader.getToken(fresh), signal: controller.signal,
    });

    // 重抓确认：提交接口成功不等于页面上已经能看到。
    const after = await reader.fetchComments(true);
    const missing = plans.filter((comment) => !after.some((item) => sameInlineComment(item, comment) && !item.pending));
    if (missing.length) {
      throw new Error(`GitHub 已接受提交，但重抓只确认 ${plans.length - missing.length}/${plans.length} 条行内评论；未自动重发。缺失：${missing.map((item) => `${item.path}:${item.line}`).join('、')}`);
    }
    const summarySeen = !body.trim() || after.some((item) => item.kind === 'review' && normalize(item.body) === normalize(body));
    ledger[key] = Date.now();
    writeLedger(pr, ledger);
    const skipped = review.skipped ? `，${review.skipped} 条未映射进 diff 的评论写进了摘要` : '';
    const warning = body.trim() && !summarySeen ? '；摘要尚未在重抓页面中出现，请刷新确认' : '';
    return `已提交 ${result.comments} 条行内评论${skipped}${warning}`;
  };
  // 同一页面连点两次只发一次。
  let publishing;
  return {
    publishLabel: 'GitHub',
    fetchPayload: async () => (await load().ready).payload,
    fetchRevisions: async () => (await load().ready).revisions,
    // 首屏之后还有评论和页面 JSON 两次升级，工作台按订阅合并。
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    publishReview: (document, event) => {
      if (publishing) return publishing;
      publishing = publish(document, event).finally(() => { publishing = undefined; });
      return publishing;
    },
    dispose: () => controller.abort(),
  };
}

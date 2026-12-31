import { buildPayload, buildPreviewPayload } from './payload.js';
import { createPageReader, importComments, mapReview, reviewFingerprint, sameInlineComment, submitReview } from './github.js';
import { fetchThreads, invalidateReviews, replyThread, resolveThread } from './threads.js';
import { patchFromPage, previewFilesFromPage, pullFromPage, viewerFromPage } from './githubPage.js';
import { createRangeSource } from './range.js';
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

function metaFor(pr, pull) {
  return {
    repository: `github.com/${pr.owner}/${pr.repo}`, branch: `pull/${pr.number}`,
    before: pull.base?.ref || 'base', after: pull.head?.ref || 'head',
    baseRef: pull.base?.sha, headRef: pull.head?.sha,
    title: pull.title || document.title.split(' · ')[0] || `PR #${pr.number}`,
    note: `GitHub PR #${pr.number}：diff 由浏览器脚本在本地解析；展开的未改区间是空占位行。`,
    // 同一 PR 的分批读取必须共用一个比较范围，否则每批都会重置本地状态。
    comparisonKey: `github.com/${pr.owner}/${pr.repo}#${pr.number}:${pull.base?.sha || pull.base?.ref || ''}:${pull.head?.sha || pull.head?.ref || ''}`,
  };
}

/**
 * 点击瞬间只画外壳：文件名来自当前页面 HTML，正文随后分批到达。
 * emit 可以多次调用：第一次是首屏，之后是每批正文、评论或页面数据。
 * update.pending 告诉工作台哪些文件还是占位，卡片画骨架而不是「无改动」。
 */
async function loadPr(reader, pr, live, emit) {
  mark('if:load-start');
  const meta = metaFor(pr, reader.pull());
  const snapshot = previewFilesFromPage(live);
  const status = new Map(snapshot.map((file) => [file.path, file.status]));
  const order = snapshot.map((file) => file.path);
  const bodies = new Map();
  let imported = [];
  let started = false;
  let streaming = true;
  let chain = Promise.resolve();

  const remember = (file) => {
    if (!status.has(file.path)) status.set(file.path, file.status);
    if (!order.includes(file.path)) order.push(file.path);
    bodies.set(file.path, file);
  };
  const files = () => order.map((path) => bodies.get(path) ?? { path, status: status.get(path) || 'modified', before: '', after: '' });
  // 读取结束后仍没有正文的文件是真的没有正文（大文件接口也没给），
  // 不能一直画骨架。
  const pending = () => streaming ? order.filter((path) => !bodies.has(path)) : [];
  const publish = () => {
    if (!started) return chain;
    chain = chain.then(async () => {
      const built = await buildPayload(files(), meta);
      emit(imported.length ? withComments(built.payload, imported) : built.payload, built.revisions, { pending: pending() });
    }).catch(() => undefined);
    return chain;
  };
  const accept = (patch) => {
    const parsed = parsePatch(patch).files;
    if (!parsed.length) return false;
    for (const file of parsed) remember(file);
    started = true;
    void publish();
    return true;
  };

  // 文件页已经把正文渲染在 HTML 里：延后一拍解析，先让骨架进首帧。
  setTimeout(() => {
    try {
      const rendered = patchFromPage(live);
      if (rendered.trim()) accept(rendered);
    } catch { /* DOM 解析失败时等网络正文 */ }
  }, 0);

  // 评论与 diff 同时开始，互不等待；失败只打点，不影响正文。
  reader.fetchCommentsOnly().then((comments) => {
    imported = importComments(comments);
    mark('if:comments-done');
    return publish();
  }).catch(() => { mark('if:comments-failed'); });

  let mode = 'entries';
  try {
    const result = await reader.streamDiff(accept);
    mode = result.mode;
    streaming = false;
    mark('if:stream-done');
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    // 最后一条路：整页 HTML/JSON 一次读全。已经渲染的正文保留。
    accept(await reader.fetchDiff());
    streaming = false;
    mode = 'entries';
  }
  await chain;

  // .diff 不包含超大文件正文；首屏之后用页面 JSON 对齐一次，补上缺口。
  if (mode === 'diff') {
    const reconcile = async () => {
      try {
        const parsed = parsePatch(await reader.fetchDiff()).files;
        const changed = parsed.length !== bodies.size || parsed.some((file) => {
          const old = bodies.get(file.path);
          return !old || old.before.length !== file.before.length || old.after.length !== file.after.length;
        });
        if (!changed) { mark('if:reconcile-same'); return; }
        for (const file of parsed) remember(file);
        started = true;
        mark('if:reconcile-done');
        await publish();
      } catch { /* 首屏已经可用，后台对齐失败不影响阅读 */ }
    };
    if (typeof globalThis.requestIdleCallback === 'function') globalThis.requestIdleCallback(reconcile, { timeout: 4000 });
    else setTimeout(reconcile, 1200);
  }
}

export function createPrSource(pr, { live = document, onExit, onBack, version, checkUpdate, releaseNotes } = {}) {
  const controller = new AbortController();
  const reader = createPageReader(pr, { signal: controller.signal, viewer: viewerFromPage(live), live });
  const listeners = new Set();
  let attempt = null;
  let snapshot;
  let latest = null;

  // 同步快照：只读文件名和分支，不发请求。页面没有文件名时返回空列表，
  // 工作台仍会画文件树骨架。
  const preview = () => {
    if (snapshot !== undefined) return snapshot;
    try {
      const files = previewFilesFromPage(live).map((file) => ({ path: file.path, status: file.status, before: '', after: '' }));
      snapshot = buildPreviewPayload(files, metaFor(pr, reader.pull())).payload;
    } catch { snapshot = null; }
    return snapshot;
  };

  const start = () => {
    if (attempt) return attempt;
    let resolve;
    let reject;
    const ready = new Promise((res, rej) => { resolve = res; reject = rej; });
    const current = { ready };
    attempt = current;
    const emit = (payload, revisions, update) => {
      latest = payload;
      resolve({ payload, revisions });
      for (const listener of listeners) { try { listener(payload, update); } catch { /* 订阅方自己处理 */ } }
    };
    loadPr(reader, pr, live, emit).catch((error) => {
      if (attempt === current) attempt = null;
      reject(error);
    });
    return current;
  };
  // 关闭再打开时沿用同一次读取；失败后重试会重新开始。
  const load = () => start();
  const range = createRangeSource(pr, {
    pull: reader.pull(), signal: controller.signal, meta: metaFor(pr, reader.pull()),
    fullPayload: async () => latest ?? (await load().ready).payload,
  });
  const initialHash = globalThis.location?.hash || '';
  const restoreHash = () => {
    try {
      const keep = initialHash && !initialHash.startsWith('#intentflow') ? initialHash : '';
      globalThis.history.replaceState(null, '', `${globalThis.location.pathname}${globalThis.location.search}${keep}`);
    } catch { /* 独立页面没有 history */ }
  };

  const publish = async (document, event, bodyPrefix = '') => {
    // 首屏已经解析过 diff 与评论：提交前复用缓存，不再重新拉全量。
    const diff = await reader.fetchDiff();
    const review = mapReview(document, diff, indexPatch((await parsePatchAsync(diff, { signal: controller.signal })).files), bodyPrefix);
    const hasBody = !!review.body.trim();
    if (!review.comments.length && !hasBody && event === 'COMMENT') {
      throw new Error('没有可发布的评论；请先写一条评审意见');
    }
    const posting = [review.body, ...review.comments.map(reviewFingerprint)].join('\n');
    const key = digest(`${event}\n${posting}`);
    const ledger = readLedger(pr);
    const existing = await reader.fetchComments();
    const existingInline = existing.filter((item) => item.kind === 'inline');
    const existingReviews = existing.filter((item) => item.kind === 'review');
    const plans = review.comments.filter((comment) => !existingInline.some((item) => sameInlineComment(item, comment)));
    const bodySeen = hasBody && existingReviews.some((item) => normalize(item.body) === normalize(review.body));
    const isEmptyDecision = !review.comments.length && !hasBody;
    // 只跳过确实重复的那一份；不能用「这个 PR 已有任意行内评论」判断。
    if (!plans.length && hasBody && bodySeen) return `已在 GitHub 上发布，未重复提交（${review.comments.length} 条行内评论）`;
    // 同一份内容连点或刷新后重发都不再提交。空决策不写 ledger，允许以后再通过 / 拒绝。
    if (!isEmptyDecision && ledger[key]) return `已在 GitHub 上发布，未重复提交（${review.comments.length} 条行内评论）`;
    // 摘要已在页面上时不再重复提交摘要，只补缺失的行内评论。
    const body = bodySeen ? '' : review.body;
    const context = await reader.getPublishContext();
    const useJson = !!context?.nonce && !!context?.headOid;
    const token = useJson ? '' : await reader.getToken(false);
    const result = await submitReview(pr, { ...review, body, comments: plans, event }, {
      token, context, getToken: (fresh) => reader.getToken(fresh), signal: controller.signal,
    });
    if (!isEmptyDecision) {
      ledger[key] = Date.now();
      writeLedger(pr, ledger);
      invalidateReviews(pr);
    }
    const skipped = review.skipped ? `，${review.skipped} 条未映射进 diff 的评论写进了摘要` : '';
    const decision = { APPROVE: '通过', REQUEST_CHANGES: '要求修改' }[event];
    if (isEmptyDecision) return `已提交评审：${decision || '评论'}`;
    if (!result.comments) return `已提交评审摘要${skipped}`;
    return `已提交 ${result.comments} 条行内评论${skipped}`;
  };
  // 同一页面连点两次只发一次。
  let publishing;
  let threadContext;
  const publishContext = () => {
    if (!threadContext) {
      threadContext = reader.getPublishContext().catch((error) => { threadContext = undefined; throw error; });
    }
    return threadContext;
  };
  return {
    publishLabel: 'GitHub',
    allowedEvents: (() => {
      const raw = reader.pull().allowedNonCommentReviewTypes;
      if (!Array.isArray(raw)) return undefined;
      return [
        'COMMENT',
        ...(raw.some((value) => /approve/i.test(value)) ? ['APPROVE'] : []),
        ...(raw.some((value) => /request|change/i.test(value)) ? ['REQUEST_CHANGES'] : []),
      ];
    })(),
    threads: {
      fetch: (fresh) => fetchThreads(pr, { viewer: viewerFromPage(live), author: reader.pull().author, signal: controller.signal, fresh }),
      reply: async (thread, body) => replyThread(pr, thread, body, { context: await publishContext(), signal: controller.signal }),
      resolve: async (thread, resolved) => resolveThread(pr, thread, resolved, { context: await publishContext(), signal: controller.signal }),
    },
    range: { load: range.load, select: range.select, current: range.current, reflect: range.reflect },
    back: onBack,
    // 页面在 github.com 上，没有本地服务的 api/update.json。
    updateCheck: false,
    version,
    checkUpdate,
    releaseNotes,
    preview,
    fetchFile: (path) => reader.fetchFile(path),
    fileURL: (path, side) => {
      const pull = reader.pull();
      const ref = side === 'before' ? (pull.base?.sha || pull.base?.ref) : (pull.head?.sha || pull.head?.ref);
      if (!ref) return null;
      const encodedPath = String(path).split('/').map(encodeURIComponent).join('/');
      const encodedRef = String(ref).split('/').map(encodeURIComponent).join('/');
      return `https://github.com/${pr.owner}/${pr.repo}/raw/${encodedRef}/${encodedPath}`;
    },
    fetchPayload: async () => (await load().ready).payload,
    fetchRevisions: async () => (await load().ready).revisions,
    // 首屏之后还有分批正文、评论和页面 JSON 升级，工作台按订阅合并。
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    publishReview: (document, event, body) => {
      if (publishing) return publishing;
      publishing = publish(document, event, body).finally(() => { publishing = undefined; });
      return publishing;
    },
    exit: () => { restoreHash(); onExit?.(); },
    dispose: () => controller.abort(),
  };
}

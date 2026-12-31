import { commentBody } from './payload.js';
import { indexPatch, parsePatch } from './patch.js';

import { gmGet, pageGet, retryRead, sessionReads } from './webRequest.js';
import { changesFromPage, changesMeta, commentsFromConversation, commentsFromPage, commentsFromThreads, markerRe, mergeItems, nativeError, parseHTML, patchFromEntries, patchFromNodes, progressiveSrc, pullFromPage } from './githubPage.js';

export function parsePrUrl(value = globalThis.location?.href || '') {
  if (!value) return null;
  const url = new URL(value);
  const match = /^\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:\/|$)/.exec(url.pathname);
  if (url.origin !== 'https://github.com' || !match) return null;
  return { owner: match[1], repo: match[2], number: Number(match[3]) };
}

export function webReviewPaths(owner, repo, number) {
  const page = `/${owner}/${repo}/pull/${number}`;
  return { page, comment: `${page}/review_comments`, review: `${page}/reviews` };
}

export function createPageReader(pr, { signal, onRetry, storage = globalThis.sessionStorage, viewer = '', live = document, transport = pageGet, diffTransport = (url, options) => gmGet(url, { ...options, patch: true }), rawTransport = (url, options) => gmGet(url, { ...options, patch: true, raw: true }), parse = parseHTML } = {}) {
  const { page } = webReviewPaths(pr.owner, pr.repo, pr.number);
  const cached = sessionReads(`${page}:${viewer}`, storage, signal);
  const read = (path, { json = false } = {}) => retryRead(
    () => transport(new URL(path, 'https://github.com').href, { signal, json }),
    { signal, onRetry },
  );
  const readJSON = async (path) => {
    const text = await read(path, { json: true });
    try { return JSON.parse(text); } catch { throw new Error(`GitHub 返回的不是 JSON（${path}）`); }
  };
  // diff_entries 的 paths 参数：逗号 + 双重 encode，URL 过长才分批。
  const pathBatches = (paths) => {
    const batches = [];
    let batch = [];
    for (const path of paths) {
      const next = [...batch, path];
      const size = encodeURIComponent(next.map((item) => encodeURIComponent(item)).join(',')).length;
      if (batch.length && size > 7000) { batches.push(batch); batch = [path]; }
      else batch = next;
    }
    if (batch.length) batches.push(batch);
    return batches;
  };
  const readEntryBatch = (list, head) => {
    const encoded = encodeURIComponent(list.map((path) => encodeURIComponent(path)).join(','));
    const range = head ? `&range=${encodeURIComponent(head)}` : '';
    return readJSON(`${page}/page_data/diff_entries?paths=${encoded}&ctx=&w=0${range}`);
  };
  // 批量接口对超大/生成文件返回空 diffLines；单文件请求通常能拿全，
  // 仍为空且是新增文件时读 raw 文本并合成 unified diff。
  const fillEntry = async (entry, head) => {
    if (entry?.diffLines?.length) return entry;
    try {
      const one = await readEntryBatch([entry.path], head);
      if (Array.isArray(one) && one[0]?.diffLines?.length) return one[0];
    } catch { /* 单文件仍失败，尝试 raw */ }
    if (entry.status === 'ADDED' && entry.newTreeEntry?.lineCount) {
      try {
        const rawUrl = new URL(`/${pr.owner}/${pr.repo}/raw/${head}/${entry.path}`, 'https://github.com').href;
        const text = await retryRead(() => rawTransport(rawUrl, { signal }), { signal, onRetry });
        const lines = String(text).replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
        if (lines.length && lines.length === entry.newTreeEntry.lineCount) {
          return {
            ...entry,
            diffLines: [
              { type: 'HUNK', text: `@@ -0,0 +1,${lines.length} @@` },
              ...lines.map((line) => ({ type: 'ADDITION', text: `+${line}` })),
            ],
          };
        }
      } catch { /* raw 失败时保留占位 */ }
    }
    return entry;
  };
  const currentPath = () => new URL(live.location?.href || globalThis.location?.href || 'https://github.com/').pathname;
  const ensurePage = (doc) => {
    // 登录页、限流页或错误页不能当成空 diff / 空评论。
    if (!doc.querySelector('title, meta[property="og:title"], .js-file, react-app')) throw new Error(`未收到 GitHub PR 页面（${page}）`);
    if (doc.querySelector('form[action="/session"]') && !doc.querySelector('react-app, .js-file')) throw new Error('GitHub 登录已失效，请重新登录');
  };
  // 旧版 Files 页把 diff 直接渲染成 HTML；保留它作为新版 JSON 不可用时的回退。
  const loadHtml = async () => {
    const first = parse(await read(`${page}/files?diff=unified`));
    ensurePage(first);
    let comments = commentsFromPage(first);
    const pull = pullFromPage(first);
    const pages = [first];
    let next = progressiveSrc(first);
    for (let batch = 0; next && batch < 40; batch += 1) {
      const fragment = parse(await read(next));
      pages.push(fragment);
      comments = mergeItems(comments, commentsFromPage(fragment));
      next = progressiveSrc(fragment);
    }
    const nodes = [];
    const lazy = [];
    for (const doc of pages) {
      for (const file of doc.querySelectorAll('.js-file')) {
        const loader = file.querySelector('.js-diff-entry-loader[data-fragment-url]');
        if (loader && !file.querySelector('td.blob-code')) lazy.push({ file, url: loader.getAttribute('data-fragment-url') });
        else nodes.push(file);
      }
    }
    for (const item of lazy) {
      try {
        const doc = parse(await read(item.url));
        let loaded = [...doc.querySelectorAll('.js-file')];
        if (!loaded.length) {
          // 大文件接口返回的是单个文件的 diff 内容，不带 .js-file 外壳。
          const header = item.file.querySelector('.file-header');
          const path = header?.getAttribute('data-path');
          if (path) {
            const wrapper = parse('<div class="js-file"><div class="file-header"></div><div class="js-file-content"></div></div>');
            const box = wrapper.querySelector('.file-header');
            box.setAttribute('data-path', path);
            const deleted = header.getAttribute('data-file-deleted');
            if (deleted) box.setAttribute('data-file-deleted', deleted);
            const content = wrapper.querySelector('.js-file-content');
            const source = doc.body?.childNodes?.length ? doc.body : doc.documentElement;
            for (const node of [...source.childNodes]) {
              if (node.nodeType === 1 && (node.nodeName === 'HEAD' || node.nodeName === 'BODY')) continue;
              content.append(node);
            }
            loaded = [wrapper.querySelector('.js-file')];
          }
        }
        if (!loaded.length) { nodes.push(item.file); continue; }
        nodes.push(...loaded);
        comments = mergeItems(comments, commentsFromPage(doc));
      } catch { nodes.push(item.file); }
    }
    const diff = patchFromNodes(nodes, new Set());
    if (!diff.trim()) throw new Error(`PR 页面没有可解析的 diff（${page}/files）`);
    if (/\/pull\/\d+\/?$/.test(currentPath())) comments = mergeItems(comments, commentsFromPage(live));
    return { diff, comments, pull };
  };
  // 一次 JSON 请求拿全：paths 用逗号+双重 encode，URL 过长时才分批。
  // 页面同源 fetch，没有 .diff 的跨域 302，也没有 GM 扩展桥开销。
  const loadOneJSON = async () => {
    let doc = live;
    let changes = changesFromPage(live);
    if (!changes) {
      doc = parse(await read(`${page}/changes?diff=unified`));
      ensurePage(doc);
      changes = changesFromPage(doc);
    }
    if (!changes?.summaries?.length) return null;
    const pull = pullFromPage(doc);
    const head = changes.headOid || pull.head?.sha || '';
    const paths = changes.summaries.map((summary) => summary.path).filter(Boolean);
    const batches = pathBatches(paths);
    const readBatch = (list) => readEntryBatch(list, head);
    const [threads, conversation, ...entryBatches] = await Promise.all([
      readJSON(`${page}/page_data/threads`).catch(() => null),
      readJSON(`${page}/page_data/conversation_comments?direction=desc`).catch(() => null),
      ...batches.map(readBatch),
    ]);
    let entries = entryBatches.flat();
    if (!Array.isArray(entries) || !entries.length) throw new Error(`GitHub diff 接口没有返回文件列表（${page}）`);
    // 批量接口对超大/生成文件会返回空 diffLines；单文件请求通常能拿全，
    // 仍为空且是新增文件时读 raw 文本并合成 unified diff。
    const missing = entries.filter((entry) => !entry?.diffLines?.length);
    if (missing.length) {
      const filled = await Promise.all(missing.map((entry) => fillEntry(entry, head)));
      const byPath = new Map(filled.map((entry) => [entry.path, entry]));
      entries = entries.map((entry) => byPath.get(entry.path) || entry);
    }
    const diff = patchFromEntries(entries, changes.summaries);
    if (!diff.trim()) throw new Error(`PR 页面没有可解析的 diff（${page}/changes）`);
    let comments = threads ? commentsFromThreads(threads) : [];
    if (conversation) comments = mergeItems(comments, commentsFromConversation(conversation));
    if (/\/pull\/\d+\/?$/.test(currentPath())) comments = mergeItems(comments, commentsFromPage(live));
    return { diff, comments, pull };
  };

  // 兼容：.diff 一次请求，内容最全；放在 JSON 之后，失败时才用扩展桥。
  const loadFromDiff = async () => {
    const url = new URL(`${page}.diff`, 'https://github.com').href;
    const [diff, threads, conversation] = await Promise.all([
      retryRead(() => diffTransport(url, { signal }), { signal, onRetry }),
      readJSON(`${page}/page_data/threads`).catch(() => null),
      readJSON(`${page}/page_data/conversation_comments?direction=desc`).catch(() => null),
    ]);
    if (!/^diff --git /m.test(diff)) throw new Error(`GitHub .diff 没有返回补丁（${page}.diff）`);
    let comments = threads ? commentsFromThreads(threads) : [];
    if (conversation) comments = mergeItems(comments, commentsFromConversation(conversation));
    if (/\/pull\/\d+\/?$/.test(currentPath())) comments = mergeItems(comments, commentsFromPage(live));
    return { diff, comments, pull: pullFromPage(live) };
  };

  const loadChanges = (fresh) => cached('changes', async () => {
    try {
      const one = await loadOneJSON();
      if (one) return one;
      throw new Error('页面没有内嵌 diff 元数据');
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      globalThis.__intentflowReadError = `${error?.name || 'Error'}: ${error?.message || error}`;
    }
    try { return await loadFromDiff(); } catch (error) {
      if (error?.name === 'AbortError') throw error;
      /* 回退到新版分批 JSON / 旧版 HTML */
    }
    let doc = live;
    let changes = changesFromPage(live);
    if (!changes) {
      doc = parse(await read(`${page}/changes?diff=unified`));
      ensurePage(doc);
      changes = changesFromPage(doc);
    }
    if (!changes) return loadHtml();
    const pull = pullFromPage(doc);
    const head = changes.headOid || pull.head?.sha || '';
    const paths = changes.summaries.map((summary) => summary.path).filter(Boolean);
    const entries = [];
    for (let i = 0; i < paths.length; i += 8) {
      const batch = paths.slice(i, i + 8);
      const encoded = encodeURIComponent(batch.map((path) => encodeURIComponent(path)).join(','));
      const range = head ? `&range=${encodeURIComponent(head)}` : '';
      const data = await readJSON(`${page}/page_data/diff_entries?paths=${encoded}&ctx=&w=0${range}`);
      if (!Array.isArray(data)) throw new Error(`GitHub diff 接口没有返回文件列表（${page}）`);
      entries.push(...data);
    }
    const diff = patchFromEntries(entries, changes.summaries);
    if (!diff.trim()) throw new Error(`PR 页面没有可解析的 diff（${page}/changes）`);
    let comments = [];
    try { comments = commentsFromThreads(await readJSON(`${page}/page_data/threads`)); } catch { /* 没有评论或旧接口 */ }
    if (/\/pull\/\d+\/?$/.test(currentPath())) comments = mergeItems(comments, commentsFromPage(live));
    else {
      try { comments = mergeItems(comments, commentsFromConversation(await readJSON(`${page}/page_data/conversation_comments?direction=desc`))); }
      catch { /* 评论不是 diff 的前置条件 */ }
    }
    return { diff, comments, pull };
  }, fresh);

  // 一次 .diff：带会话 cookie 的请求直接拿整份补丁，比页面 JSON 小一个量级。
  // 公开库优先直连 patch-diff（跳过 github.com 302），私有库或直连失败再走页面。
  const loadDotDiff = (fresh) => cached('dotdiff', async () => {
    const isPublic = live?.querySelector?.('meta[name="octolytics-dimension-repository_public"]')?.getAttribute('content') !== 'false';
    if (isPublic) {
      const direct = `https://patch-diff.githubusercontent.com/raw/${pr.owner}/${pr.repo}/pull/${pr.number}.diff`;
      try {
        const diff = await diffTransport(direct, { signal });
        if (/^diff --git /m.test(diff)) return diff;
      } catch { /* 直连不通就退回 github.com */ }
    }
    const url = new URL(`${page}.diff`, 'https://github.com').href;
    const diff = await retryRead(() => diffTransport(url, { signal }), { signal, onRetry });
    if (!/^diff --git /m.test(diff)) throw new Error(`GitHub .diff 没有返回补丁（${page}.diff）`);
    return diff;
  }, fresh);

  // 分批读取：优先一次 .diff（实测最快）。.diff 不可用时，页面有 diffSummaries
  // 的走 diff_entries 分批：每批一到就回调，大文件补齐放在所有批次之后。
  const streamDiff = async (onPatch) => {
    const local = changesFromPage(live);
    let dotError = null;
    try {
      const diff = await loadDotDiff();
      onPatch(diff);
      return { mode: 'diff', pull: pullFromPage(live), paths: [], missing: 0 };
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      dotError = error;
    }
    if (!local?.summaries?.length) throw dotError;
    const pull = pullFromPage(live);
    const head = local.headOid || pull.head?.sha || '';
    const summaries = local.summaries;
    const paths = summaries.map((summary) => summary.path).filter(Boolean);
    const batches = pathBatches(paths);
    const batchesEntries = new Array(batches.length);
    const loaded = new Map();
    let next = 0;
    const flush = () => {
      for (;;) {
        const batch = loaded.get(next);
        if (!batch) return;
        loaded.delete(next);
        batchesEntries[next] = batch;
        next += 1;
        onPatch(patchFromEntries(batch, summaries));
      }
    };
    await Promise.all(batches.map(async (list, index) => {
      const batch = await readEntryBatch(list, head);
      if (!Array.isArray(batch)) throw new Error(`GitHub diff 接口没有返回文件列表（${page}）`);
      loaded.set(index, batch);
      flush();
    }));
    const flat = batchesEntries.flat();
    const missing = flat.filter((entry) => !entry?.diffLines?.length);
    await Promise.all(missing.map(async (entry) => {
      const filled = await fillEntry(entry, head);
      if (filled !== entry) onPatch(patchFromEntries([filled], summaries));
    }));
    return { mode: 'entries', pull, paths, missing: missing.length };
  };

  // 评论和 diff 没有依赖：两个小请求，不挡首屏。
  const loadCommentsOnly = (fresh) => cached('comments-only', async () => {
    const [threads, conversation] = await Promise.all([
      readJSON(`${page}/page_data/threads`).catch(() => null),
      readJSON(`${page}/page_data/conversation_comments?direction=desc`).catch(() => null),
    ]);
    let comments = threads ? commentsFromThreads(threads) : [];
    if (conversation) comments = mergeItems(comments, commentsFromConversation(conversation));
    if (/\/pull\/\d+\/?$/.test(currentPath())) comments = mergeItems(comments, commentsFromPage(live));
    return comments;
  }, fresh);

  // 完整文件：head 优先，删除的文件回退 base。raw 由 GM 请求跟随重定向。
  const rawFile = async (path, ref) => retryRead(() => rawTransport(
    new URL(`/${pr.owner}/${pr.repo}/raw/${ref}/${path}`, 'https://github.com').href,
    { signal },
  ), { signal, onRetry });
  const fetchFile = async (path) => {
    const pull = pullFromPage(live);
    const refs = [pull.head?.sha || pull.head?.ref, pull.base?.sha || pull.base?.ref].filter(Boolean);
    let last;
    for (const ref of refs) {
      try { return await rawFile(path, ref); } catch (error) { last = error; }
    }
    throw last ?? new Error('页面没有 head/base 引用');
  };

  return {
    fetchFile,
    fetchDiff: async (fresh = false) => (await loadChanges(fresh)).diff,
    fetchDotDiff: (fresh = false) => loadDotDiff(fresh),
    streamDiff,
    fetchCommentsOnly: (fresh = false) => loadCommentsOnly(fresh),
    // 页面已经嵌了 base/head 时不再发请求。
    pull: () => pullFromPage(live),
    changedFiles: () => changesFromPage(live)?.summaries?.length || 0,
    fetchPull: async () => {
      const local = pullFromPage(live);
      if (local.base.ref && local.head.ref) return local;
      return (await loadChanges(false)).pull;
    },
    fetchComments: async (fresh = false) => (await loadChanges(fresh)).comments,
    // 新版 Files 页用页面 fetch nonce + head/base；旧页返回 null 走表单令牌。
    getPublishContext: async () => {
      const local = changesMeta(live);
      if (local) return local;
      try { return changesMeta(parse(await read(`${page}/changes?diff=unified`))); } catch { return null; }
    },
    // 发布必须用新令牌；页面输入框优先，找不到就重抓 PR HTML。
    getToken: async (fresh = false) => {
      if (!fresh) {
        const local = findAuthenticityToken(live);
        if (local) return local;
      }
      return tokenFromHtml(await read(page));
    },
  };
}

export function importComments(items) {
  return items.map((item) => {
    const comment = {
      id: `gh-${item.id}`,
      text: item.body || '',
      title: '',
      source: 'manual',
      signalId: '',
      createdAt: Date.parse(item.created_at) || Date.now(),
    };
    const line = item.line ?? item.original_line;
    const start = item.start_line ?? item.original_start_line;
    if (item.path && Number.isInteger(line) && line >= 1) {
      const side = item.side === 'LEFT' || item.original_side === 'LEFT' ? 'before' : 'after';
      comment.quote = {
        file: item.path,
        side,
        start: Number.isInteger(start) && start >= 1 && start <= line ? start : line,
        end: line,
        snippet: '',
      };
    } else if (item.path) {
      comment.title = item.path;
    }
    return comment;
  });
}

function inRange(ranges, start, end) {
  return ranges.some((range) => start >= range.start && end <= range.end);
}

export function mapReview(doc, diffText, index = indexPatch(parsePatch(diffText).files), bodyPrefix = '') {
  const inline = [];
  const general = [];
  const unmapped = [];

  for (const comment of doc.comments || []) {
    if (!comment || comment.resolved || String(comment.id || '').startsWith('gh-')) continue;
    if (comment.id === 'review-summary' && String(bodyPrefix).trim()) continue;
    const text = commentBody(comment);
    if (!text) continue;
    const quote = comment.quote;
    if (!quote || !quote.file) {
      general.push(text);
      continue;
    }
    const ranges = index.get(quote.file);
    const side = quote.side === 'before' ? 'LEFT' : 'RIGHT';
    const list = ranges ? (side === 'LEFT' ? ranges.old : ranges.new) : [];
    const start = Number(quote.start);
    const end = Number(quote.end);
    if (!ranges || !Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || !inRange(list, start, end)) {
      unmapped.push(`- \`${quote.file}\` ${start}-${end}（${side === 'LEFT' ? '改动前' : '改动后'}）：${text}`);
      continue;
    }
    if (start === end) {
      inline.push({ path: quote.file, body: text, line: end, side });
    } else {
      inline.push({ path: quote.file, body: text, start_line: start, start_side: side, line: end, side });
    }
  }

  const body = [];
  if (String(bodyPrefix).trim()) body.push(String(bodyPrefix).trim());
  if (general.length) body.push(`## 整体意见\n\n${general.join('\n\n')}`);
  if (unmapped.length) body.push(`## 未映射到当前 diff 的评论\n\n${unmapped.join('\n')}`);
  return { body: body.join('\n\n'), comments: inline, skipped: unmapped.length };
}

export function reviewCommentFields(comment) {
  const fields = {
    'pull_request_review_comment[body]': comment.body ?? '',
    'pull_request_review_comment[path]': comment.path ?? '',
    'pull_request_review_comment[line]': String(comment.line ?? ''),
    'pull_request_review_comment[side]': comment.side ?? 'RIGHT',
  };
  if (comment.start_line) {
    fields['pull_request_review_comment[start_line]'] = String(comment.start_line);
    fields['pull_request_review_comment[start_side]'] = comment.start_side ?? comment.side ?? 'RIGHT';
  }
  return fields;
}

export function reviewFields(review) {
  return {
    'pull_request_review[body]': review.body ?? '',
    'pull_request_review[event]': review.event ?? 'COMMENT',
  };
}

export function findAuthenticityToken(root = document) {
  // 页面上同时有多个 form 的令牌，最前面那个可能是空值或模板；逐个取非空值。
  for (const input of root.querySelectorAll('input[name="authenticity_token"]')) {
    const value = String(input.value ?? input.getAttribute?.('value') ?? '').trim();
    if (value) return value;
  }
  const meta = root.querySelector('meta[name="csrf-token"]')?.getAttribute('content')?.trim();
  if (meta) return meta;
  // 新版页面把令牌放在内嵌 JSON 里；只看 data 脚本，避免匹配到脚本源码。
  for (const script of root.querySelectorAll('script[type="application/json"], script[type="application/ld+json"]')) {
    const match = /"authenticity_token"\s*:\s*"([^"]+)"/.exec(script.textContent || '');
    if (match) return match[1];
  }
  return '';
}

// 服务端返回的 HTML 里一定有令牌；DOMParser 不可用时退回正则。
export function tokenFromHtml(html) {
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const direct = findAuthenticityToken(doc);
    if (direct) return direct;
  } catch { /* 无 DOMParser 或解析失败 */ }
  const match = /name="authenticity_token"[^>]*value="([^"]+)"/.exec(html) || /"authenticity_token"\s*:\s*"([^"]+)"/.exec(html);
  return match ? match[1] : '';
}

const responseId = (text, prefix) => {
  try {
    const json = JSON.parse(text);
    if (Number.isInteger(json?.id)) return String(json.id);
  } catch { /* HTML */ }
  const match = new RegExp(`${prefix}(\\d+)`).exec(text);
  return match ? match[1] : '';
};

const aborted = () => new DOMException('已关闭工作台', 'AbortError');

// 网页表单不是公开 API：不能重试 POST，超时后结果未知。
async function postNativeForm(path, fields, token, { signal, fetchImpl = fetch, timeout = 15_000 } = {}) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
  const onAbort = () => controller.abort(signal?.reason);
  signal?.throwIfAborted();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const response = await fetchImpl(path, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: controller.signal,
      headers: {
        Accept: 'text/html,application/json',
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: new URLSearchParams({ authenticity_token: token, ...fields }).toString(),
    });
    const text = await response.text();
    if (new URL(response.url || path, globalThis.location?.href || 'https://github.com/').pathname.startsWith('/login')) {
      throw new Error('GitHub 登录已失效，请重新登录');
    }
    if (!response.ok) {
      const error = new Error(nativeError(response.status, text));
      error.status = response.status;
      error.body = text;
      throw error;
    }
    return { status: response.status, url: response.url, text };
  } catch (error) {
    if (signal?.aborted) throw aborted();
    if (timedOut) throw new Error(`提交 GitHub 超时（结果未知，请刷新 PR 确认；未自动重试）`);
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

const jsonEvent = (event) => ({ APPROVE: 'approve', REQUEST_CHANGES: 'request changes' }[event] || 'comment');

// 新版 Files 页的写接口是 same-origin JSON；POST/PUT 不重试，超时结果未知。
export async function postPageJSON(path, { method = 'POST', body, nonce, signal, fetchImpl = fetch, timeout = 15_000, action = '提交' } = {}) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
  const onAbort = () => controller.abort(signal?.reason);
  signal?.throwIfAborted();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const response = await fetchImpl(path, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'github-is-react': 'true',
        'github-verified-fetch': 'true',
        'x-fetch-nonce': nonce,
      },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    if (new URL(response.url || path, globalThis.location?.href || 'https://github.com/').pathname.startsWith('/login')) {
      throw new Error('GitHub 登录已失效，请重新登录');
    }
    if (!response.ok) {
      const error = new Error(nativeError(response.status, text));
      error.status = response.status;
      error.body = text;
      throw error;
    }
    let json = null;
    try { json = JSON.parse(text); } catch { /* 成功但无 JSON 正文 */ }
    return { status: response.status, url: response.url, text, json };
  } catch (error) {
    if (signal?.aborted) throw aborted();
    if (timedOut) throw new Error(`${action}超时（15 秒；结果未知，请刷新 PR 确认；草稿仍保留，可重试）`);
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function submitReviewJson(pr, review, { context, signal, fetchImpl = fetch, timeout = 15_000 } = {}) {
  const base = `/${pr.owner}/${pr.repo}/pull/${pr.number}`;
  const headOid = context?.headOid || '';
  const baseOid = context?.baseOid || '';
  if (!context?.nonce || !headOid) throw new Error('缺少新版 GitHub 页面的发布上下文；请刷新 PR 页面后重试');
  const send = (method, path, body, action) => postPageJSON(path, { method, body, nonce: context.nonce, signal, fetchImpl, timeout, action });
  const ids = [];
  let posted = 0;
  try {
    for (const comment of review.comments ?? []) {
      const line = Number(comment.line);
      if (!comment.path || !Number.isInteger(line) || line < 1) {
        throw new Error(`行内评论缺少有效行号（${comment.path || '未知文件'}）`);
      }
      const side = comment.side === 'LEFT' ? 'left' : 'right';
      const start = Number(comment.start_line) || 0;
      const positioning = {
        type: 'line',
        baseCommitOid: baseOid,
        headCommitOid: headOid,
        path: comment.path,
        line,
        commitOid: headOid,
      };
      if (start > 0 && start < line) {
        positioning.startLine = start;
        positioning.startSide = side;
      }
      const response = await send('POST', `${base}/page_data/create_review_comment`, {
        comparisonEndOid: headOid,
        comparisonStartOid: baseOid,
        text: comment.body ?? '',
        submitBatch: false,
        line,
        path: comment.path,
        positioning,
        side,
        subjectType: 'line',
      }, '创建行内评论');
      posted += 1;
      const id = response.json?.thread?.id ?? response.json?.thread?.commentsData?.comments?.[0]?.databaseId;
      if (id != null) ids.push({ kind: 'inline', id: String(id) });
    }
    const response = await send('PUT', `${base}/page_data/submit_review`, {
      body: review.body ?? '',
      event: jsonEvent(review.event),
      headSha: headOid,
    }, '提交评审');
    const reviewId = /#pullrequestreview-(\d+)/.exec(response.json?.redirectUrl || '')?.[1]
      || String(response.json?.review?.id ?? '');
    if (reviewId) ids.push({ kind: 'review', id: reviewId });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const suffix = posted ? `（已创建 ${posted} 条待提交评论，可在 GitHub 页面继续）` : '';
    // 自审的 422 是 GitHub 的规则，不是请求格式错误；直接给出可操作的说明。
    const selfReview = error?.status === 422 && /Oh no|422/i.test(`${message} ${error?.body || ''}`)
      ? '；GitHub 拒绝了对自己的 PR 通过/要求修改。请改用「评论」，或让其他评审者操作'
      : '';
    throw new Error(`${message}${selfReview}${suffix}`);
  }
  return { comments: posted, event: review.event || 'COMMENT', ids };
}

export async function submitReview(pr, review, { token, getToken, context, signal, fetchImpl = fetch, timeout = 15_000 } = {}) {
  if (context?.nonce && context?.headOid) {
    return submitReviewJson(pr, review, { context, signal, fetchImpl, timeout });
  }
  const paths = webReviewPaths(pr.owner, pr.repo, pr.number);
  let current = token || '';
  if (!current && getToken) current = await getToken(false);
  if (!current) throw new Error('没有找到 GitHub 表单令牌；请刷新 PR 页面后重试');
  const send = async (path, fields, allowTokenRetry = true) => {
    try {
      return await postNativeForm(path, fields, current, { signal, fetchImpl, timeout });
    } catch (error) {
      if (allowTokenRetry && error?.status === 422 && /authenticity|csrf|token/i.test(String(error.message)) && getToken) {
        current = await getToken(true);
        if (!current) throw error;
        return postNativeForm(path, fields, current, { signal, fetchImpl, timeout });
      }
      throw error;
    }
  };
  const ids = [];
  let posted = 0;
  try {
    for (const comment of review.comments ?? []) {
      const response = await send(paths.comment, reviewCommentFields(comment));
      posted += 1;
      const id = responseId(response.text, 'discussion_r');
      if (id) ids.push({ kind: 'inline', id });
    }
    const response = await send(paths.review, reviewFields(review));
    const reviewId = responseId(response.text, 'pullrequestreview-');
    if (reviewId) ids.push({ kind: 'review', id: reviewId });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const suffix = posted ? `（已创建 ${posted} 条待提交评论，可在 GitHub 页面继续）` : '';
    // 自审的 422 是 GitHub 的规则，不是请求格式错误；直接给出可操作的说明。
    const selfReview = error?.status === 422 && /Oh no|422/i.test(`${message} ${error?.body || ''}`)
      ? '；GitHub 拒绝了对自己的 PR 通过/要求修改。请改用「评论」，或让其他评审者操作'
      : '';
    throw new Error(`${message}${selfReview}${suffix}`);
  }
  return { comments: posted, event: review.event || 'COMMENT', ids };
}

// 一行评论的稳定指纹：路径、锚点、正文。用于跳过重复发布。
export function reviewFingerprint(comment) {
  const body = String(comment.body ?? '').replace(markerRe, '').replace(/\s+/g, ' ').trim();
  return [comment.path || '', comment.side || 'RIGHT', comment.start_line || '', comment.line || '', body].join('\u0000');
}

export function sameInlineComment(item, comment) {
  if (!item || item.kind !== 'inline') return false;
  const a = String(item.body ?? '').replace(markerRe, '').replace(/\s+/g, ' ').trim();
  const b = String(comment.body ?? '').replace(markerRe, '').replace(/\s+/g, ' ').trim();
  // 新版 page_data/threads 只给线程和正文，不给 path/line；正文相同即视为同一条。
  if (!item.path || !Number(item.line)) return a === b;
  if ((item.path || '') !== (comment.path || '')) return false;
  if ((item.side === 'LEFT' ? 'LEFT' : 'RIGHT') !== (comment.side === 'LEFT' ? 'LEFT' : 'RIGHT')) return false;
  if (Number(item.line) !== Number(comment.line)) return false;
  if ((Number(item.start_line) || null) !== (Number(comment.start_line) || null)) return false;
  return a === b;
}

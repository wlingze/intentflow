// 只把 GitHub 页面投影为数据。远端 HTML 不挂到工作台，也不写入浏览器存储。
export function parseHTML(html) { return new DOMParser().parseFromString(html, 'text/html'); }
const value = (node) => node?.textContent?.trim() || '';
const branch = (node) => node?.getAttribute('data-ref') || value(node?.querySelector('.css-truncate-target')) || value(node);
export const records = (doc) => {
  if (!recordCache.has(doc)) {
    recordCache.set(doc, Array.from(doc.querySelectorAll('script[type="application/json"][data-target$=".embeddedData"]'), (el) => {
      try { return JSON.parse(el.textContent).payload; } catch { return null; }
    }).filter(Boolean));
  }
  return recordCache.get(doc);
};
const recordCache = new WeakMap();

export function pullFromPage(doc) {
  const pull = records(doc).map((p) => p.pullRequestsLayoutRoute?.pullRequest || p.pullRequest).find(Boolean) || {};
  const refs = doc.querySelectorAll('.commit-ref');
  return {
    title: doc.querySelector('meta[property="og:title"]')?.getAttribute('content') || pull.title || value(doc.querySelector('title')),
    base: { ref: pull.baseBranch || pull.baseRefName || branch(doc.querySelector('.base-ref') || refs[0]), sha: pull.baseSha || '' },
    head: { ref: pull.headBranch || pull.headRefName || branch(doc.querySelector('.head-ref') || refs[1]), sha: pull.headSha || '' },
    author: pull.author?.login || '',
    allowedNonCommentReviewTypes: Array.isArray(pull.viewerAllowedNonCommentReviewTypes) ? pull.viewerAllowedNonCommentReviewTypes : null,
  };
}

export function viewerFromPage(doc) {
  const meta = doc.querySelector('meta[name="user-login"]')?.getAttribute('content')?.trim();
  if (meta) return meta;
  for (const payload of records(doc)) {
    const login = payload.pullRequestsLayoutRoute?.user?.login || payload.user?.login;
    if (login) return login;
  }
  return '';
}

export const markerRe = /<!--\s*intentflow-review:([\w-]+)\s*-->/g;
export const marker = (key) => `<!-- intentflow-review:${key} -->`;
const line = (n) => Number.isSafeInteger(+n) && +n > 0 ? +n : null;
const kindPrefix = { issue: 'issue-', review: 'review-', inline: '' };
function item(kind, id, body, fields, markup = '') {
  const markers = [...new Set(Array.from(`${body}\n${markup}`.matchAll(markerRe), (m) => m[1]))];
  return { id: kindPrefix[kind] + id, kind, body: body.replace(markerRe, '').trim(), markers, ...fields };
}

function embeddedComments(payload, out) {
  // 只识别评论节点，不把 PR 描述、diff 源码或编辑器草稿当成评论。
  const walk = (node, thread = {}) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const v of node) walk(v, thread); return; }
    const type = node.__typename || node.type;
    const kind = { IssueComment: 'issue', PullRequestReviewComment: 'inline', PullRequestReview: 'review' }[type];
    const id = node.databaseId ?? node.database_id ?? node.id;
    if (kind && id && (typeof node.body === 'string' || typeof node.bodyText === 'string')) {
      const anchor = { ...thread, ...node };
      out.push(item(kind, id, node.body || node.bodyText || '', {
        author: node.author?.login || node.user?.login || '', created_at: node.createdAt,
        pending: node.state === 'PENDING' || node.isPending === true,
        ...(kind === 'inline' ? { path: anchor.path, line: line(anchor.line), side: anchor.diffSide || anchor.side,
          start_line: line(anchor.startLine), start_side: anchor.startDiffSide || anchor.startSide, original_line: line(anchor.originalLine) } : {}),
      }));
    }
    const scope = type === 'PullRequestReviewThread' ? node : thread;
    for (const [key, child] of Object.entries(node)) if (key !== 'diffs' && typeof child === 'object') walk(child, scope);
  };
  walk(payload);
}

export function commentsFromPage(doc) {
  const out = [];
  const ids = '[id^="issuecomment-"], [id^="pullrequestreview-"], [id^="discussion_r"]';
  const selector = '.comment-body, .js-comment-body, .review-body, [data-testid="comment-body"]';
  for (const el of doc.querySelectorAll(ids)) {
    const match = /^(issuecomment-|pullrequestreview-|discussion_r)(\d+)$/.exec(el.id);
    if (!match || el.closest('.comment-body, .markdown-body, template')) continue;
    const kind = { 'discussion_r': 'inline', 'issuecomment-': 'issue', 'pullrequestreview-': 'review' }[match[1]];
    const own = el.querySelector(selector);
    const box = own ? el : (el.closest('.review-comment, .timeline-comment, .js-comment-container, .TimelineItem, [data-comment-id]') || el.nextElementSibling);
    const body = own || box?.querySelector(selector);
    if (!body) continue;
    const thread = box.closest('[data-path], [data-file-path], .js-file, .js-resolvable-timeline-thread-container');
    const link = thread?.querySelector('a[href*="#diff-"]')?.getAttribute('href') || box.querySelector('a[href*="#diff-"]')?.getAttribute('href') || '';
    const pos = /([LR])(\d+)(?:-([LR])(\d+))?$/.exec(link);
    const row = box.closest('[data-line-number], [data-line], tr');
    const path = thread?.getAttribute('data-path') || thread?.getAttribute('data-file-path') || thread?.querySelector('.file-header')?.getAttribute('data-path');
    const anchor = (key) => box.getAttribute(key) || row?.getAttribute(key) || thread?.getAttribute(key);
    // 已存在的 pending 评论在编辑框里保存原始正文；渲染后的正文看不到标记。
    const raw = box.querySelector('.js-comment-update textarea[name$="[body]"]')?.textContent;
    out.push(item(kind, match[2], value(body) || raw || '', {
      author: value(box.querySelector('.author, [data-testid="comment-author"]')), created_at: box.querySelector('relative-time')?.getAttribute('datetime'),
      pending: !!box.closest('.is-pending, [data-pending="true"]') || !!box.querySelector('.pending-review-comment-label'),
      ...(kind === 'inline' ? { path, line: line(anchor('data-line-number') || anchor('data-line') || pos?.[4] || pos?.[2]),
        side: anchor('data-side') || ((pos?.[3] || pos?.[1]) === 'L' ? 'LEFT' : 'RIGHT'),
        start_line: line(anchor('data-start-line') || (pos?.[4] && pos[2])) } : {}),
    }, `${body.innerHTML}\n${raw || ''}`));
  }
  for (const payload of records(doc)) embeddedComments(payload, out);
  return mergeItems(out);
}

export function mergeItems(...groups) {
  const seen = new Map();
  for (const item of groups.flat()) {
    const old = seen.get(item.id);
    // Files 页或结构化数据的锚点通常比 Conversation 页完整。
    if (!old || !old.line || item.line) seen.set(item.id, item);
  }
  return [...seen.values()];
}

// GitHub 全量 diff 分页：第一屏之后由 include-fragment 逐批补进页面。
export function progressiveSrc(doc) {
  return doc.querySelector('include-fragment.js-diff-progressive-loader[src]')?.getAttribute('src') || '';
}

const codeKind = (td) => {
  const classes = td.classList;
  if (classes.contains('blob-code-empty')) return '';
  if (classes.contains('blob-code-addition')) return '+';
  if (classes.contains('blob-code-deletion')) return '-';
  if (classes.contains('blob-code-context')) return ' ';
  const mark = td.getAttribute('data-code-marker');
  return mark === '+' || mark === '-' || mark === ' ' ? mark : '';
};

function codeText(td) {
  const inner = td.querySelector('.blob-code-inner') || td;
  let text = inner.textContent ?? '';
  text = text.replace(/\r/g, '').replace(/\n$/, '');
  if (text === '\u200b') text = '';
  return text;
}

function quotePath(path) {
  if (!/[ "\\\t\n]/.test(path)) return path;
  return `"${path.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\t/g, '\\t').replace(/\n/g, '\\n')}"`;
}

function pushLine(lines, kind, text) {
  if (!kind) return;
  lines.push({ kind, text });
}

// 把 Files 页已经渲染的 diff 还原成统一补丁。页面取 ?diff=unified；
// 若用户偏好是分栏，也按左右两列合并，避免退回整页预览。
export function patchFromPage(doc, seen = new Set()) {
  return patchFromNodes(doc.querySelectorAll('.js-file'), seen);
}

export function patchFromNodes(nodes, seen = new Set()) {
  const chunks = [];
  for (const file of nodes) {
    const header = file.querySelector('.file-header[data-path]') || file.querySelector('.file-header');
    const path = header?.getAttribute('data-path') || file.closest('[data-file-path]')?.getAttribute('data-file-path');
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const rows = file.querySelectorAll('.js-file-content tr');
    const hunks = [];
    let hunk = null;
    const flush = () => {
      if (!hunk) return;
      let oldCount = 0; let newCount = 0;
      for (const entry of hunk.lines) {
        if (entry.kind === ' ') { oldCount += 1; newCount += 1; }
        else if (entry.kind === '-') oldCount += 1;
        else if (entry.kind === '+') newCount += 1;
      }
      const range = /@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(hunk.header);
      if (range && (Number(range[2] ?? 1) !== oldCount || Number(range[4] ?? 1) !== newCount)) {
        // 页面的 hunk 头可能省略空区间；以实际行数为准，保证补丁可解析。
        hunk.header = hunk.header.replace(/@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/, `@@ -${range[1]},${oldCount} +${range[3]},${newCount} @@`);
      }
      hunks.push(hunk);
      hunk = null;
    };
    let added = 0; let removed = 0; let context = 0;
    for (const tr of rows) {
      const hunkCell = tr.querySelector('td.blob-code-hunk');
      if (hunkCell) {
        const text = value(hunkCell);
        const match = /@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@[^\n]*/.exec(text);
        if (match) { flush(); hunk = { header: match[0], lines: [] }; }
        continue;
      }
      if (!hunk) continue;
      const cells = [...tr.children].filter((cell) => cell.classList.contains('blob-code'));
      if (!cells.length) continue;
      if (cells.length === 1) {
        const kind = codeKind(cells[0]);
        if (!kind) continue;
        pushLine(hunk.lines, kind, codeText(cells[0]));
        if (kind === '+') added += 1; else if (kind === '-') removed += 1; else context += 1;
        continue;
      }
      // 分栏：两个代码格。删除在左，添加在右，上下文两边都有。
      const left = cells[0]; const right = cells[1];
      const lk = codeKind(left); const rk = codeKind(right);
      if (lk === '-') { pushLine(hunk.lines, '-', codeText(left)); removed += 1; }
      else if (lk === ' ') { pushLine(hunk.lines, ' ', codeText(left)); context += 1; }
      if (rk === '+') { pushLine(hunk.lines, '+', codeText(right)); added += 1; }
      else if (rk === ' ' && lk !== ' ') { pushLine(hunk.lines, ' ', codeText(right)); context += 1; }
    }
    flush();

    const deleted = header?.getAttribute('data-file-deleted') === 'true';
    const isAdded = !deleted && added > 0 && removed === 0 && context === 0;
    const body = `${file.querySelector('.js-file-content')?.textContent || ''}`;
    const binary = /Binary file (?:not shown|is too large)/.test(body);
    const filePath = quotePath(path);
    let out = `diff --git ${quotePath(`a/${path}`)} ${quotePath(`b/${path}`)}\n`;
    if (binary) {
      out += `Binary files ${quotePath(`a/${path}`)} and ${quotePath(`b/${path}`)} differ\n`;
      chunks.push(out);
      continue;
    }
    out += `--- ${isAdded ? '/dev/null' : quotePath(`a/${path}`)}\n`;
    out += `+++ ${deleted ? '/dev/null' : quotePath(`b/${path}`)}\n`;
    for (const entry of hunks) {
      out += `${entry.header}\n`;
      out += entry.lines.map((l) => `${l.kind}${l.text}`).join('\n');
      if (entry.lines.length) out += '\n';
    }
    chunks.push(out);
  }
  return chunks.join('');
}

export function nativeError(status, text, parse = parseHTML) {
  let message = '';
  try {
    const json = JSON.parse(text);
    message = [json.message, json.error?.message || (typeof json.error === 'string' && json.error),
      ...(Array.isArray(json.errors) ? json.errors.map((e) => typeof e === 'string' ? e : e.message) : [])].filter(Boolean).join('；');
  } catch { /* HTML 或纯文本 */ }
  if (!message && /</.test(text)) {
    const doc = parse(text);
    message = value(doc.querySelector('.flash-error, .js-flash-error, [role="alert"], .error')) || value(doc.querySelector('title'));
  }
  if (!message && !/[<>]/.test(text)) message = text.trim();
  return `GitHub HTTP ${status}${message ? `：${message.slice(0, 320)}` : '（未返回错误正文）'}`;
}

// 发布用上下文：新 UI 的 JSON 接口要 head/base 与页面 fetch nonce。
export function changesMeta(doc) {
  for (const payload of records(doc)) {
    const route = payload.pullRequestsChangesRoute;
    if (!route?.diffSummaries?.length) continue;
    const full = route.comparison?.fullDiff || route.comparison?.selectedRange || {};
    return {
      headOid: full.headOid || '',
      baseOid: full.baseOid || '',
      nonce: doc.querySelector('meta[name="fetch-nonce"]')?.getAttribute('content') || '',
    };
  }
  return null;
}

// 新版 Files 页：服务端只给 React 外壳，文件列表和 diff 走 page_data JSON。
export function changesFromPage(doc) {
  for (const payload of records(doc)) {
    const route = payload.pullRequestsChangesRoute;
    if (route?.diffSummaries?.length) {
      const full = route.comparison?.fullDiff || route.comparison?.selectedRange || {};
      return { summaries: route.diffSummaries, headOid: full.headOid || '', baseOid: full.baseOid || '' };
    }
  }
  return null;
}

// diffLines[].text 已带 + / - / 空格标记，HUNK 行是 @@ 头，直接拼补丁。
const FILE_STATUS = { ADDED: 'added', REMOVED: 'removed', DELETED: 'removed', MODIFIED: 'modified', RENAMED: 'renamed' };

/**
 * 点击瞬间能拿到的文件清单：新版页面在 diffSummaries，旧版在文件树 DOM。
 * 只读文本，不解析 diff 行，保证首帧不因大页面卡住。
 */
export function previewFilesFromPage(doc) {
  const out = [];
  const seen = new Set();
  const add = (path, status) => {
    const next = String(path ?? '').trim();
    if (!next || seen.has(next)) return;
    seen.add(next);
    out.push({ path: next, status: FILE_STATUS[String(status).toUpperCase()] || 'modified' });
  };
  const changes = changesFromPage(doc);
  if (changes?.summaries?.length) {
    for (const summary of changes.summaries) add(summary.path, summary.changeType);
    return out;
  }
  for (const item of doc.querySelectorAll('li[data-tree-entry-type="file"], li[data-tree-entry-type="symlink"], li[data-tree-entry-type="submodule"]')) {
    const path = value(item.querySelector('[data-filterable-item-text]')) || value(item.querySelector('.ActionList-item-label'));
    if (!path) continue;
    const icon = (item.querySelector('svg[title]')?.getAttribute('title') || '').toLowerCase();
    const deleted = item.getAttribute('data-file-deleted') === 'true' || icon.includes('removed') || icon.includes('deleted');
    add(path, deleted ? 'removed' : icon.includes('added') ? 'added' : icon.includes('renamed') ? 'renamed' : 'modified');
  }
  return out;
}

export function patchFromEntries(entries, summaries = []) {
  const byPath = new Map(summaries.map((summary) => [summary.path, summary]));
  const chunks = [];
  for (const entry of entries) {
    if (!entry?.path) continue;
    const summary = byPath.get(entry.path);
    const status = entry.status || summary?.changeType || '';
    const oldPath = entry.oldTreeEntry?.path || entry.path;
    const added = status === 'ADDED' || (!entry.oldTreeEntry && !!entry.newTreeEntry);
    const removed = status === 'REMOVED' || (!entry.newTreeEntry && !!entry.oldTreeEntry);
    let out = `diff --git ${quotePath(`a/${oldPath}`)} ${quotePath(`b/${entry.path}`)}\n`;
    if (entry.isBinary) {
      out += `Binary files ${quotePath(`a/${oldPath}`)} and ${quotePath(`b/${entry.path}`)} differ\n`;
      chunks.push(out);
      continue;
    }
    out += `--- ${added ? '/dev/null' : quotePath(`a/${oldPath}`)}\n`;
    out += `+++ ${removed ? '/dev/null' : quotePath(`b/${entry.path}`)}\n`;
    const lines = (entry.diffLines || []).map((line) => String(line.text ?? '').replace(/\r/g, '').replace(/\n$/, ''));
    if (lines.length) out += `${lines.join('\n')}\n`;
    chunks.push(out);
  }
  return chunks.join('');
}

// /page_data/threads 的结构在不同版本略有差异；只取稳定字段。
export function commentsFromThreads(data) {
  const out = [];
  const threads = data?.threads || data?.data?.threads || data?.pullRequest?.reviewThreads?.nodes || [];
  for (const thread of threads) {
    const path = thread.path || thread.filePath || thread.diffEntry?.path || thread.subject?.path;
    const line = lineOf(thread.line ?? thread.endLine ?? thread.position?.line ?? thread.subject?.line);
    const start = lineOf(thread.startLine ?? thread.position?.startLine ?? thread.subject?.startLine);
    const side = (thread.diffSide || thread.side || thread.subject?.side) === 'LEFT' ? 'LEFT' : 'RIGHT';
    const comments = thread.commentsData?.comments || thread.comments || thread.nodes || thread.reviewComments || [];
    for (const comment of comments) {
      const id = comment.databaseId ?? comment.database_id ?? comment.id;
      const body = comment.body ?? comment.bodyText ?? '';
      if (!id || typeof body !== 'string') continue;
      out.push(item('inline', String(id), body, {
        author: comment.author?.login || comment.user?.login || '',
        created_at: comment.createdAt || comment.created_at,
        pending: comment.isPending === true || comment.state === 'PENDING' || thread.isPending === true,
        path, line, side, start_line: start,
      }));
    }
  }
  return mergeItems(out);
}

export function commentsFromConversation(data) {
  const items = data?.items || data?.comments || data?.data?.items || [];
  const out = [];
  for (const comment of items) {
    if (!comment || comment.deleted === true) continue;
    const id = comment.databaseId ?? comment.database_id ?? comment.id;
    const body = comment.body ?? comment.bodyText ?? '';
    if (!id || typeof body !== 'string') continue;
    const kind = /review/i.test(comment.type || comment.kind || '') ? 'review' : 'issue';
    out.push(item(kind, String(id), body, {
      author: comment.author?.login || comment.user?.login || '',
      created_at: comment.createdAt || comment.created_at,
    }));
  }
  return mergeItems(out);
}

function lineOf(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

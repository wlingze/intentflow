import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DOMParser } from 'linkedom';

globalThis.DOMParser = DOMParser;
import { createPageReader, reviewFingerprint, sameInlineComment, submitReview } from './github.js';
import { changesMeta } from './githubPage.js';

const parse = (html) => new DOMParser().parseFromString(html, 'text/html');

const filesPage = `<html><head><title>PR 7</title><meta property="og:title" content="Demo"></head><body>
  <script type="application/json" data-target="react-app.embeddedData">{"payload":{"pullRequestsLayoutRoute":{"pullRequest":{"baseBranch":"main","baseSha":"s1","headBranch":"feat","headSha":"s2"}}}}</script>
  <div class="js-file"><div class="file-header" data-path="a.txt" data-file-deleted="false"></div>
    <div class="js-file-content"><table><tbody>
      <tr><td class="blob-num"></td><td class="blob-code blob-code-inner blob-code-hunk">@@ -1 +1,2 @@</td></tr>
      <tr><td class="blob-num" data-line-number="1"></td><td class="blob-num" data-line-number="1"></td><td class="blob-code blob-code-context"><span class="blob-code-inner">a</span></td></tr>
      <tr><td class="blob-num"></td><td class="blob-num" data-line-number="2"></td><td class="blob-code blob-code-addition"><span class="blob-code-inner">b</span></td></tr>
    </tbody></table></div>
  </div>
  <include-fragment class="js-diff-progressive-loader" src="/o/r/diffs?start_entry=1"></include-fragment>
</body></html>`;

const fragmentPage = `<div class="js-file"><div class="file-header" data-path="c.txt" data-file-deleted="false"></div>
  <div class="js-file-content"><table><tbody>
    <tr><td class="blob-num"></td><td class="blob-code blob-code-inner blob-code-hunk">@@ -1 +1 @@</td></tr>
    <tr><td class="blob-num" data-line-number="1"></td><td class="blob-num" data-line-number="1"></td><td class="blob-code blob-code-context"><span class="blob-code-inner">c</span></td></tr>
  </tbody></table></div>
</div>`;

const changesShell = `<html><head><title>PR 7</title><meta property="og:title" content="Demo"></head><body><react-app></react-app>
  <script type="application/json" data-target="react-app.embeddedData">{"payload":{"pullRequestsChangesRoute":{"diffSummaries":[{"path":"a.txt","changeType":"MODIFIED"},{"path":"c.txt","changeType":"MODIFIED"}],"comparison":{"fullDiff":{"headOid":"s2","baseOid":"s1"}}},"pullRequestsLayoutRoute":{"pullRequest":{"baseBranch":"main","baseSha":"s1","headBranch":"feat","headSha":"s2"}}}}</script>
</body></html>`;

const diffEntries = JSON.stringify([
  { path: 'a.txt', status: 'MODIFIED', oldTreeEntry: { path: 'a.txt' }, newTreeEntry: { path: 'a.txt' }, diffLines: [
    { type: 'HUNK', text: '@@ -1 +1,2 @@' }, { type: 'CONTEXT', text: ' a' }, { type: 'ADDITION', text: '+b' },
  ] },
  { path: 'c.txt', status: 'MODIFIED', oldTreeEntry: { path: 'c.txt' }, newTreeEntry: { path: 'c.txt' }, diffLines: [
    { type: 'HUNK', text: '@@ -1 +1 @@' }, { type: 'CONTEXT', text: ' c' },
  ] },
]);

const threadsJSON = JSON.stringify({ threads: [{ path: 'a.txt', line: 2, diffSide: 'RIGHT', comments: [
  { databaseId: 10, body: 'note', author: { login: 'x' }, createdAt: '2026-01-02T03:04:05Z' },
] }] });
const conversationJSON = JSON.stringify({ items: [
  { databaseId: 9, body: 'talk', author: { login: 'y' }, createdAt: '2026-01-02T03:04:05Z' },
] });

function memoryStorage() {
  const map = new Map();
  return { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => map.set(key, value) };
}

test('createPageReader reads the new Files UI JSON', async () => {
  const calls = [];
  const transport = async (url, options) => {
    calls.push([url, options?.json === true]);
    if (url.includes('/changes?diff=unified')) return changesShell;
    if (url.includes('/page_data/diff_entries')) return diffEntries;
    if (url.includes('/page_data/threads')) return threadsJSON;
    if (url.includes('/page_data/conversation_comments')) return conversationJSON;
    throw new Error(`unexpected ${url}`);
  };
  const live = parse('<title>PR 7</title>');
  live.location = { href: 'https://github.com/o/r/pull/7/changes' };
  const reader = createPageReader({ owner: 'o', repo: 'r', number: 7 }, {
    live, transport, diffTransport: async () => { throw new Error('no .diff in this fixture'); },
    parse, storage: memoryStorage(), signal: new AbortController().signal,
  });
  const diff = await reader.fetchDiff();
  assert.match(diff, /diff --git a\/a\.txt b\/a\.txt/);
  assert.match(diff, /@@ -1 \+1,2 @@/);
  assert.match(diff, /diff --git a\/c\.txt b\/c\.txt/);
  assert.equal(calls.length, 4);
  assert.ok(calls.some(([url]) => url.includes('/page_data/diff_entries')));
  assert.ok(calls.filter(([, json]) => json).length >= 2);
  assert.ok(calls.every(([url]) => !url.includes('api.github.com') && !url.includes('.diff')));
  const pull = await reader.fetchPull();
  assert.deepEqual(pull.base, { ref: 'main', sha: 's1' });
  const comments = await reader.fetchComments();
  assert.equal(comments.length, 2);
  assert.equal(comments.find((item) => item.id === '10').line, 2);
  assert.equal(comments.find((item) => item.id === 'issue-9').body, 'talk');
  await reader.fetchDiff();
  assert.equal(calls.length, 4);
  await reader.fetchDiff(true);
  assert.equal(calls.length, 8);
});

test('streamDiff emits each path batch as soon as it lands', async () => {
  const summaries = Array.from({ length: 40 }, (_, index) => ({ path: `deep/${'d'.repeat(200)}/${index}.txt`, changeType: 'MODIFIED' }));
  const shell = `<html><head><title>PR 7</title></head><body><react-app></react-app>
    <script type="application/json" data-target="react-app.embeddedData">${JSON.stringify({ payload: {
      pullRequestsChangesRoute: { diffSummaries: summaries, comparison: { fullDiff: { headOid: 's2', baseOid: 's1' } } },
      pullRequestsLayoutRoute: { pullRequest: { baseBranch: 'main', baseSha: 's1', headBranch: 'feat', headSha: 's2' } },
    } })}</script></body></html>`;
  const entries = (paths) => JSON.stringify(paths.map((path) => ({
    path, status: 'MODIFIED', oldTreeEntry: { path }, newTreeEntry: { path },
    diffLines: [{ type: 'HUNK', text: '@@ -1 +1 @@' }, { type: 'CONTEXT', text: ' a' }],
  })));
  const asked = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const transport = async (url) => {
    const paths = new URL(url).searchParams.get('paths').split(',').map(decodeURIComponent).map(decodeURIComponent);
    asked.push(paths);
    if (asked.length === 1) return entries(paths);
    await held;
    return entries(paths);
  };
  const live = parse(shell);
  live.location = { href: 'https://github.com/o/r/pull/7/changes' };
  const reader = createPageReader({ owner: 'o', repo: 'r', number: 7 }, {
    live, transport, diffTransport: async () => { throw new Error('no .diff for this fixture'); },
    parse, storage: memoryStorage(), signal: new AbortController().signal,
  });
  const patches = [];
  const done = reader.streamDiff((patch) => patches.push(patch));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(asked.length, 2, '两个批次并行发出');
  assert.equal(patches.length, 1, '先到的批次先渲染');
  assert.equal(patches[0].includes(asked[1][0]), false, '第二批不在第一批里');
  release();
  await done;
  assert.equal(patches.length, 2);
  assert.ok(patches.every((patch) => patch.startsWith('diff --git ')));
});

test('createPageReader prefers one .diff request and reads comments in parallel', async () => {
  const calls = [];
  const diffTransport = async (url) => {
    calls.push(['diff', url]);
    return `diff --git a/a.txt b/a.txt
--- a/a.txt
+++ b/a.txt
@@ -1 +1,2 @@
 a
+b
`;
  };
  const transport = async (url, options) => {
    calls.push([options?.json ? 'json' : 'page', url]);
    if (url.includes('/page_data/threads')) return threadsJSON;
    if (url.includes('/page_data/conversation_comments')) return conversationJSON;
    throw new Error(`unexpected ${url}`);
  };
  const live = parse('<title>PR 7</title>');
  live.location = { href: 'https://github.com/o/r/pull/7/changes' };
  const reader = createPageReader({ owner: 'o', repo: 'r', number: 7 }, {
    live, transport, diffTransport, parse, storage: memoryStorage(), signal: new AbortController().signal,
  });
  const diff = await reader.fetchDiff();
  assert.match(diff, /\+b/);
  assert.equal(calls.filter(([kind]) => kind === 'diff').length, 1);
  assert.equal(calls.filter(([kind]) => kind === 'json').length, 2);
  assert.equal(calls.some(([kind, url]) => kind === 'diff' && url.endsWith('/pull/7.diff')), true);
  assert.equal(calls.some(([, url]) => url.includes('/page_data/diff_entries')), false);
  const comments = await reader.fetchComments();
  assert.equal(comments.length, 2);
});

test('fetchDotDiff reads the patch host directly for a public repo', async () => {
  const calls = [];
  const diffTransport = async (url) => { calls.push(url); return 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-a\n+b\n'; };
  const live = parse('<title>PR 7</title><meta name="octolytics-dimension-repository_public" content="true">');
  const reader = createPageReader({ owner: 'o', repo: 'r', number: 7 }, {
    live, transport: async () => { throw new Error('no page read'); }, diffTransport,
    parse, storage: memoryStorage(), signal: new AbortController().signal,
  });
  assert.match(await reader.fetchDotDiff(), /\+b/);
  assert.deepEqual(calls, ['https://patch-diff.githubusercontent.com/raw/o/r/pull/7.diff']);
  await reader.fetchDotDiff();
  assert.equal(calls.length, 1);
});

test('fetchDotDiff skips the patch host for a private repo and falls back when it fails', async () => {
  const calls = [];
  const diffTransport = async (url) => {
    calls.push(url);
    if (url.startsWith('https://patch-diff')) throw new Error('404');
    return 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-a\n+b\n';
  };
  const privateLive = parse('<title>PR 7</title><meta name="octolytics-dimension-repository_public" content="false">');
  const reader = createPageReader({ owner: 'o', repo: 'r', number: 7 }, {
    live: privateLive, transport: async () => { throw new Error('no page read'); }, diffTransport,
    parse, storage: memoryStorage(), signal: new AbortController().signal,
  });
  assert.match(await reader.fetchDotDiff(), /\+b/);
  assert.deepEqual(calls, ['https://github.com/o/r/pull/7.diff']);

  const publicCalls = [];
  const failing = createPageReader({ owner: 'o', repo: 'r', number: 7 }, {
    live: parse('<title>PR 7</title><meta name="octolytics-dimension-repository_public" content="true">'),
    transport: async () => { throw new Error('no page read'); },
    diffTransport: async (url) => { publicCalls.push(url); if (url.startsWith('https://patch-diff')) throw new Error('offline'); return 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-a\n+b\n'; },
    parse, storage: memoryStorage(), signal: new AbortController().signal,
  });
  assert.match(await failing.fetchDotDiff(), /\+b/);
  assert.equal(publicCalls.length, 2);
  assert.match(publicCalls[1], /^https:\/\/github\.com\//);
});

test('createPageReader falls back to the old HTML diff page', async () => {
  const calls = [];
  const transport = async (url) => {
    calls.push(url);
    if (url.includes('/changes?diff=unified') || url.includes('/files?diff=unified')) return filesPage;
    if (url.includes('/diffs?')) return fragmentPage;
    throw new Error(`unexpected ${url}`);
  };
  const live = parse('<title>PR 7</title>');
  live.location = { href: 'https://github.com/o/r/pull/7' };
  const reader = createPageReader({ owner: 'o', repo: 'r', number: 7 }, {
    live, transport, diffTransport: async () => { throw new Error('no .diff in this fixture'); },
    parse, storage: memoryStorage(), signal: new AbortController().signal,
  });
  const diff = await reader.fetchDiff();
  assert.match(diff, /diff --git a\/a\.txt b\/a\.txt/);
  assert.match(diff, /diff --git a\/c\.txt b\/c\.txt/);
  assert.ok(calls.some((url) => url.includes('/files?diff=unified')));
});

test('createPageReader surfaces a readable error for an empty diff', async () => {
  const reader = createPageReader({ owner: 'o', repo: 'r', number: 7 }, {
    live: parse('<title>PR</title>'),
    transport: async () => '<html><title>No files</title><body></body></html>',
    diffTransport: async () => { throw new Error('no .diff in this fixture'); },
    parse, storage: memoryStorage(), signal: new AbortController().signal,
  });
  await assert.rejects(reader.fetchDiff(), /没有可解析的 diff/);
});

test('review fingerprints ignore markers and whitespace', () => {
  const a = { path: 'a.txt', side: 'RIGHT', line: 2, body: 'hi\n<!-- intentflow-review:abc -->' };
  const b = { path: 'a.txt', side: 'RIGHT', line: 2, body: ' hi ' };
  assert.equal(reviewFingerprint(a), reviewFingerprint(b));
  assert.equal(sameInlineComment({ kind: 'inline', path: 'a.txt', side: 'RIGHT', line: 2, body: 'hi' }, b), true);
  assert.equal(sameInlineComment({ kind: 'issue', body: 'hi' }, b), false);
  // 新版 threads 不带 path/line，正文相同就视为同一条。
  assert.equal(sameInlineComment({ kind: 'inline', path: null, line: null, body: 'hi' }, b), true);
});

function jsonResponse(path, text, { status = 200 } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    url: `https://github.com${path}`,
    text: async () => text,
    json: async () => JSON.parse(text),
  };
}

function formResponse(path, text, { status = 200 } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    url: `https://github.com${path}`,
    text: async () => text,
  };
}

test('submitReview posts inline comments then the review, with one token retry', async () => {
  const calls = [];
  const fetchImpl = async (path, options) => {
    const fields = new URLSearchParams(options.body);
    calls.push({ path, token: fields.get('authenticity_token'), fields });
    if (calls.length === 1) return formResponse(path, '{"message":"Invalid authenticity token"}', { status: 422 });
    if (path.endsWith('/review_comments')) return formResponse(path, '<div id="discussion_r55"></div>');
    return formResponse(path, '<div id="pullrequestreview-77"></div>');
  };
  const review = {
    body: 'summary',
    event: 'COMMENT',
    comments: [{ path: 'a.txt', body: 'hi', line: 2, side: 'RIGHT' }],
  };
  const result = await submitReview({ owner: 'o', repo: 'r', number: 7 }, review, {
    token: 't0', getToken: async (fresh) => fresh ? 't1' : 't0', fetchImpl,
  });
  assert.equal(calls.length, 3);
  assert.equal(calls[0].token, 't0');
  assert.equal(calls[1].token, 't1');
  assert.equal(calls[2].token, 't1');
  assert.equal(calls[2].fields.get('pull_request_review[event]'), 'COMMENT');
  assert.equal(calls[2].fields.get('pull_request_review[body]'), 'summary');
  assert.deepEqual(result.ids, [{ kind: 'inline', id: '55' }, { kind: 'review', id: '77' }]);
});

test('submitReview uses the new page JSON endpoints when a fetch nonce is present', async () => {
  const calls = [];
  const fetchImpl = async (path, options) => {
    const body = JSON.parse(options.body);
    calls.push({ path, method: options.method, headers: options.headers, body });
    if (path.endsWith('/create_review_comment')) return jsonResponse(path, JSON.stringify({ thread: { id: 55 } }));
    return jsonResponse(path, JSON.stringify({ message: 'Your review was submitted successfully.', redirectUrl: '/o/r/pull/7#pullrequestreview-77' }));
  };
  const review = {
    body: 'summary', event: 'COMMENT',
    comments: [{ path: 'a.txt', body: 'hi', line: 2, side: 'RIGHT' }],
  };
  const result = await submitReview({ owner: 'o', repo: 'r', number: 7 }, review, {
    context: { headOid: 'h1', baseOid: 'b1', nonce: 'nonce-1' }, fetchImpl,
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].path, '/o/r/pull/7/page_data/create_review_comment');
  assert.equal(calls[0].headers['x-fetch-nonce'], 'nonce-1');
  assert.equal(calls[0].headers['github-is-react'], 'true');
  assert.deepEqual(calls[0].body, {
    comparisonEndOid: 'h1', comparisonStartOid: 'b1', text: 'hi', submitBatch: false, line: 2,
    path: 'a.txt',
    positioning: { type: 'line', baseCommitOid: 'b1', headCommitOid: 'h1', path: 'a.txt', line: 2, commitOid: 'h1' },
    side: 'right', subjectType: 'line',
  });
  assert.equal(calls[1].method, 'PUT');
  assert.deepEqual(calls[1].body, { body: 'summary', event: 'comment', headSha: 'h1' });
  assert.deepEqual(result.ids, [{ kind: 'inline', id: '55' }, { kind: 'review', id: '77' }]);
});

test('submitReview sends the native event spelling for request changes', async () => {
  const calls = [];
  const fetchImpl = async (path, options) => {
    calls.push({ path, body: JSON.parse(options.body) });
    return jsonResponse(path, JSON.stringify({ message: 'ok' }));
  };
  await submitReview({ owner: 'o', repo: 'r', number: 7 }, {
    body: 'please change', event: 'REQUEST_CHANGES', comments: [],
  }, { context: { headOid: 'h1', baseOid: 'b1', nonce: 'n' }, fetchImpl });
  assert.deepEqual(calls[0].body, { body: 'please change', event: 'request changes', headSha: 'h1' });
});

test('submitReview allows an empty approve review and keeps GitHub errors verbatim', async () => {
  const calls = [];
  const fetchImpl = async (path, options) => {
    calls.push(JSON.parse(options.body));
    return jsonResponse(path, '{"error":"Invalid event"}', { status: 422, statusText: 'Unprocessable Content' });
  };
  await assert.rejects(submitReview({ owner: 'o', repo: 'r', number: 7 }, {
    body: '', event: 'APPROVE', comments: [],
  }, { context: { headOid: 'h1', baseOid: 'b1', nonce: 'n' }, fetchImpl }), /Invalid event/);
  assert.deepEqual(calls[0], { body: '', event: 'approve', headSha: 'h1' });
});

test('submitReview maps a multiline range into positioning start fields', async () => {
  let body;
  const fetchImpl = async (path, options) => {
    if (path.endsWith('/create_review_comment')) { body = JSON.parse(options.body); return jsonResponse(path, '{}'); }
    return jsonResponse(path, '{}');
  };
  await submitReview({ owner: 'o', repo: 'r', number: 7 }, {
    body: '', event: 'COMMENT', comments: [{ path: 'a.txt', body: 'range', start_line: 10, line: 12, side: 'RIGHT' }],
  }, { context: { headOid: 'h1', baseOid: 'b1', nonce: 'n' }, fetchImpl });
  assert.equal(body.positioning.startLine, 10);
  assert.equal(body.positioning.startSide, 'right');
  assert.equal(body.line, 12);
});

test('submitReview surfaces JSON errors and does not retry a failed create', async () => {
  let calls = 0;
  await assert.rejects(submitReview({ owner: 'o', repo: 'r', number: 7 }, {
    body: '', event: 'COMMENT', comments: [{ path: 'a.txt', body: 'hi', line: 2, side: 'RIGHT' }],
  }, {
    context: { headOid: 'h1', baseOid: 'b1', nonce: 'n' },
    fetchImpl: async (path) => { calls += 1; return jsonResponse(path, JSON.stringify({ message: 'Line not found' }), { status: 422 }); },
  }), /HTTP 422：Line not found/);
  assert.equal(calls, 1);
});

test('submitReview reports pending comments when the review submit fails', async () => {
  await assert.rejects(submitReview({ owner: 'o', repo: 'r', number: 7 }, {
    body: 'summary', event: 'COMMENT', comments: [{ path: 'a.txt', body: 'hi', line: 2, side: 'RIGHT' }],
  }, {
    context: { headOid: 'h1', baseOid: 'b1', nonce: 'n' },
    fetchImpl: async (path) => path.endsWith('/create_review_comment')
      ? jsonResponse(path, '{"thread":{"id":9}}')
      : jsonResponse(path, '{"message":"boom"}', { status: 500 }),
  }), /HTTP 500：boom（已创建 1 条待提交评论/);
});

test('changesMeta reads head, base and fetch nonce from the new files page', () => {
  const html = changesShell.replace('<head>', '<head><meta name="fetch-nonce" content="nonce-1">');
  assert.deepEqual(changesMeta(parse(html)), { headOid: 's2', baseOid: 's1', nonce: 'nonce-1' });
  assert.equal(changesMeta(parse(filesPage)), null);
});

test('submitReview never retries a POST after HTTP 500', async () => {
  let calls = 0;
  await assert.rejects(submitReview({ owner: 'o', repo: 'r', number: 7 }, {
    body: '', event: 'COMMENT', comments: [{ path: 'a.txt', body: 'hi', line: 2, side: 'RIGHT' }],
  }, {
    token: 't', fetchImpl: async (path) => { calls += 1; return formResponse(path, '<div class="flash-error">boom</div>', { status: 500 }); },
  }), /HTTP 500：boom/);
  assert.equal(calls, 1);
});

test('submitReview refuses to post without a token', async () => {
  await assert.rejects(submitReview({ owner: 'o', repo: 'r', number: 7 }, { body: '', event: 'COMMENT', comments: [] }, {
    token: '', getToken: async () => '', fetchImpl: async () => assert.fail('must not post'),
  }), /没有找到 GitHub 表单令牌/);
});

test('only threads.js reads api.github.com, and it declares the GM connect', () => {
  const dir = new URL('./', import.meta.url);
  const sources = readdirSync(dir).filter((name) => name.endsWith('.js') && !name.endsWith('.test.js'));
  for (const name of sources) {
    const text = readFileSync(new URL(name, dir), 'utf8');
    if (name === 'threads.js') {
      // 已有评论走 REST；私有仓库或限流时退回页面快照。
      assert.ok(text.includes('api.github.com'), 'threads.js should read the REST API');
      continue;
    }
    assert.equal(text.includes('api.github.com'), false, `${name} still reads api.github.com`);
  }
  const build = readFileSync(new URL('../scripts/build.mjs', import.meta.url), 'utf8');
  assert.ok(/@connect\s+api\.github\.com/.test(build), 'userscript header must allow api.github.com');
});

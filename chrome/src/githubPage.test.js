import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from 'linkedom';
import { commentsFromThreads, commentsFromPage, nativeError, patchFromPage, previewFilesFromPage, progressiveSrc, pullFromPage, viewerFromPage } from './githubPage.js';
import { parsePatch } from './patch.js';

const parse = (html) => new DOMParser().parseFromString(html, 'text/html');

const unified = `<div class="js-file">
  <div class="file-header" data-path="src/a.js" data-file-deleted="false"></div>
  <div class="js-file-content"><table><tbody>
    <tr class="js-expandable-line"><td class="blob-num"></td><td class="blob-code blob-code-inner blob-code-hunk">@@ -1,2 +1,3 @@ function a()</td></tr>
    <tr><td class="blob-num" data-line-number="1"></td><td class="blob-num" data-line-number="1"></td><td class="blob-code blob-code-context"><span class="blob-code-inner">one</span></td></tr>
    <tr><td class="blob-num" data-line-number="2"></td><td class="blob-num"></td><td class="blob-code blob-code-deletion"><span class="blob-code-inner">two</span></td></tr>
    <tr><td class="blob-num"></td><td class="blob-num" data-line-number="2"></td><td class="blob-code blob-code-addition"><span class="blob-code-inner">TWO</span></td></tr>
    <tr><td class="blob-num" data-line-number="3"></td><td class="blob-num" data-line-number="3"></td><td class="blob-code blob-code-context"><span class="blob-code-inner">three</span></td></tr>
  </tbody></table></div>
</div>
<div class="js-file">
  <div class="file-header" data-path="docs/new file.md" data-file-deleted="false"></div>
  <div class="js-file-content"><table><tbody>
    <tr><td class="blob-num"></td><td class="blob-code blob-code-inner blob-code-hunk">@@ -0,0 +1,2 @@</td></tr>
    <tr><td class="blob-num"></td><td class="blob-num" data-line-number="1"></td><td class="blob-code blob-code-addition"><span class="blob-code-inner"># New</span></td></tr>
    <tr><td class="blob-num"></td><td class="blob-num" data-line-number="2"></td><td class="blob-code blob-code-addition"><span class="blob-code-inner">line</span></td></tr>
  </tbody></table></div>
</div>
<div class="js-file">
  <div class="file-header" data-path="old.txt" data-file-deleted="true"></div>
  <div class="js-file-content"><table><tbody>
    <tr><td class="blob-num"></td><td class="blob-code blob-code-inner blob-code-hunk">@@ -1 +0,0 @@</td></tr>
    <tr><td class="blob-num" data-line-number="1"></td><td class="blob-num"></td><td class="blob-code blob-code-deletion"><span class="blob-code-inner">gone</span></td></tr>
  </tbody></table></div>
</div>
<include-fragment class="js-diff-progressive-loader" src="/o/r/diffs?start_entry=3"></include-fragment>`;

const split = `<div class="js-file">
  <div class="file-header" data-path="src/b.js" data-file-deleted="false"></div>
  <div class="js-file-content"><table><tbody>
    <tr><td class="blob-num"></td><td class="blob-code blob-code-inner blob-code-hunk">@@ -2,2 +2,2 @@</td></tr>
    <tr><td class="blob-num" data-line-number="2"></td><td class="blob-code blob-code-context"><span class="blob-code-inner">keep</span></td><td class="blob-num" data-line-number="2"></td><td class="blob-code blob-code-context"><span class="blob-code-inner">keep</span></td></tr>
    <tr><td class="blob-num" data-line-number="3"></td><td class="blob-code blob-code-deletion"><span class="blob-code-inner">old</span></td><td class="blob-num" data-line-number="3"></td><td class="blob-code blob-code-addition"><span class="blob-code-inner">new</span></td></tr>
    <tr><td class="blob-num"></td><td class="blob-code blob-code-empty"></td><td class="blob-num" data-line-number="4"></td><td class="blob-code blob-code-addition"><span class="blob-code-inner">tail</span></td></tr>
  </tbody></table></div>
</div>`;

test('patchFromPage rebuilds a unified patch from rendered rows', () => {
  const patch = patchFromPage(parse(unified));
  assert.match(patch, /diff --git a\/src\/a\.js b\/src\/a\.js/);
  assert.match(patch, /@@ -1,3 \+1,3 @@ function a\(\)/);
  assert.match(patch, /-two\n\+TWO/);
  assert.match(patch, /--- \/dev\/null\n\+\+\+ "b\/docs\/new file\.md"/);
  assert.equal((patch.match(/^diff --git /gm) || []).length, 3);
  const files = parsePatch(patch).files;
  assert.deepEqual(files.map((file) => file.path), ['docs/new file.md', 'old.txt', 'src/a.js']);
  assert.equal(files.find((file) => file.path === 'docs/new file.md').status, 'added');
  assert.equal(files.find((file) => file.path === 'old.txt').status, 'removed');
  assert.equal(files.find((file) => file.path === 'src/a.js').after, 'one\nTWO\nthree');
  assert.equal(progressiveSrc(parse(unified)), '/o/r/diffs?start_entry=3');
});

test('patchFromPage merges split rows and skips empty cells', () => {
  const files = parsePatch(patchFromPage(parse(split))).files;
  assert.equal(files.length, 1);
  assert.equal(files[0].after, '\nkeep\nnew\ntail');
  assert.equal(files[0].before, '\nkeep\nold');
});

test('patchFromPage does not duplicate progressive files', () => {
  const seen = new Set();
  assert.equal((patchFromPage(parse(unified), seen).match(/^diff --git /gm) || []).length, 3);
  assert.equal(patchFromPage(parse(unified), seen), '');
  assert.equal(progressiveSrc(parse(split)), '');
});

test('pullFromPage prefers embedded PR data and can read branch refs', () => {
  const doc = parse(`<html><head><meta property="og:title" content="Fix it"></head><body>
    <script type="application/json" data-target="react-app.embeddedData">{"payload":{"pullRequestsLayoutRoute":{"pullRequest":{"title":"Fix it","baseBranch":"main","baseSha":"a1","headBranch":"feat","headSha":"b2"}}}}</script>
  </body></html>`);
  assert.deepEqual(pullFromPage(doc), {
    title: 'Fix it',
    base: { ref: 'main', sha: 'a1' },
    head: { ref: 'feat', sha: 'b2' },
    author: '',
    allowedNonCommentReviewTypes: null,
  });
  const classic = parse('<div class="commit-ref"><span class="css-truncate-target">base-branch</span></div><div class="commit-ref">head-branch</div>');
  assert.equal(pullFromPage(classic).base.ref, 'base-branch');
  assert.equal(pullFromPage(classic).head.ref, 'head-branch');
});

test('commentsFromPage reads inline and issue comments once', () => {
  const doc = parse(`<div data-path="src/a.js" data-line-number="12" data-side="RIGHT">
      <div id="discussion_r123" class="review-comment">
        <span class="author">alice</span><relative-time datetime="2026-01-02T03:04:05Z"></relative-time>
        <div class="comment-body markdown-body">inline text</div>
        <div class="js-comment-update"><textarea name="comment[body]">raw <!-- intentflow-review:abc --></textarea></div>
      </div>
    </div>
    <div id="issuecomment-9"><span class="author">bob</span><div class="comment-body">issue text</div></div>
    <div id="pullrequestreview-5"><div class="review-body">looks good</div></div>`);
  const items = commentsFromPage(doc);
  assert.equal(items.length, 3);
  const inline = items.find((item) => item.id === '123');
  assert.equal(inline.kind, 'inline');
  assert.equal(inline.path, 'src/a.js');
  assert.equal(inline.line, 12);
  assert.equal(inline.body, 'inline text');
  const issue = items.find((item) => item.id === 'issue-9');
  assert.equal(issue.body, 'issue text');
  const review = items.find((item) => item.id === 'review-5');
  assert.equal(review.body, 'looks good');
});

test('viewerFromPage reads meta and embedded user', () => {
  assert.equal(viewerFromPage(parse('<meta name="user-login" content="me">')), 'me');
  assert.equal(viewerFromPage(parse('<script type="application/json" data-target="react-app.embeddedData">{"payload":{"user":{"login":"you"}}}</script>')), 'you');
  assert.equal(viewerFromPage(parse('<p>none</p>')), '');
});

test('nativeError shows GitHub text and status', () => {
  assert.match(nativeError(422, '{"message":"Validation failed","errors":[{"message":"Body is invalid"}]}'), /HTTP 422：Validation failed；Body is invalid/);
  assert.match(nativeError(500, '<html><body><div class="flash-error">Server exploded</div></body></html>', parse), /HTTP 500：Server exploded/);
  assert.match(nativeError(403, 'Forbidden'), /HTTP 403：Forbidden/);
});

test('commentsFromThreads reads the new commentsData.comments shape', () => {
  const items = commentsFromThreads({ threads: [{ id: 't1', subjectType: 'LINE', commentsData: { comments: [{ databaseId: 42, body: 'anchorless', state: 'submitted' }] } }] });
  assert.equal(items.length, 1);
  assert.equal(items[0].body, 'anchorless');
  assert.equal(items[0].path, undefined);
  assert.equal(items[0].line, null);
});

test('previewFilesFromPage reads summaries and the classic file tree without a request', () => {
  const summarized = parse(`<script type="application/json" data-target="react-app.embeddedData">{"payload":{"pullRequestsChangesRoute":{"diffSummaries":[{"path":"src/a.ts","changeType":"ADDED"},{"path":"gone.txt","changeType":"REMOVED"}]}}}</script>`);
  assert.deepEqual(previewFilesFromPage(summarized), [
    { path: 'src/a.ts', status: 'added' },
    { path: 'gone.txt', status: 'removed' },
  ]);
  const tree = parse(`<ul>
    <li data-tree-entry-type="file" data-file-deleted="false"><span data-filterable-item-text hidden>.gitignore</span><span class="ActionList-item-label">.gitignore</span><svg title="modified"><use href="#x"></use></svg></li>
    <li data-tree-entry-type="file" data-file-deleted="true"><span class="ActionList-item-label">old.go</span><svg title="removed"><use href="#x"></use></svg></li>
    <li data-tree-entry-type="file" data-file-deleted="false"><span class="ActionList-item-label">new.go</span><svg title="added"><use href="#x"></use></svg></li>
  </ul>`);
  assert.deepEqual(previewFilesFromPage(tree), [
    { path: '.gitignore', status: 'modified' },
    { path: 'old.go', status: 'removed' },
    { path: 'new.go', status: 'added' },
  ]);
  assert.deepEqual(previewFilesFromPage(parse('<title>nothing</title>')), []);
});

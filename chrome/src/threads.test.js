import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationFromPage, fetchThreads, mergeReviewHistory } from './threads.js';

test('conversationFromPage keeps empty reviews, decisions and issue comments', () => {
  const result = conversationFromPage({
    items: [
      {
        id: 101, type: 'review_summary', state: 'COMMENTED', body: '',
        author: { login: 'alice', avatarUrl: 'https://a/1.png' },
        createdAt: '2026-11-01T08:00:00Z', reviewThreadIds: ['t1', 't2'],
      },
      {
        id: 102, type: 'review_summary', state: 'CHANGES_REQUESTED', body: '请补测试',
        author: { login: 'bob' }, publishedAt: '2026-11-02T08:00:00Z',
      },
      {
        id: 201, type: 'issue', body: '整体讨论内容', author: { login: 'carol' },
        createdAt: '2026-11-03T08:00:00Z', url: 'https://github.com/o/r/pull/1#issuecomment-201',
      },
      { id: 202, type: 'issue', body: '   ', author: { login: 'carol' } },
      { id: 203, type: 'issue', body: '已删除', deleted: true, author: { login: 'carol' } },
      { id: 204, type: 'review_summary', state: 'APPROVED', body: '通过', author: { login: 'dave' } },
    ],
  });

  assert.equal(result.reviews.length, 3);
  assert.deepEqual(result.reviews[0], {
    id: '101', author: 'alice', avatar: 'https://a/1.png', state: 'COMMENTED', body: '',
    submittedAt: Date.parse('2026-11-01T08:00:00Z'), commitId: '', url: '', threadCount: 2,
  });
  assert.equal(result.reviews[1].body, '请补测试');
  assert.equal(result.reviews[1].submittedAt, Date.parse('2026-11-02T08:00:00Z'));
  assert.equal(result.discussion.length, 1);
  assert.deepEqual(result.discussion[0], {
    id: '201', author: 'carol', avatar: '', body: '整体讨论内容',
    createdAt: Date.parse('2026-11-03T08:00:00Z'),
    url: 'https://github.com/o/r/pull/1#issuecomment-201',
  });
});

test('mergeReviewHistory enriches page snapshots with REST commit SHAs and missing reviews', () => {
  const page = [
    { id: '1', author: 'alice', avatar: '', state: 'COMMENTED', body: '', submittedAt: 10, commitId: '', url: '' },
    { id: '2', author: 'bob', avatar: '', state: 'APPROVED', body: 'LGTM', submittedAt: 20, commitId: '', url: '' },
  ];
  const rest = [
    { id: '1', author: 'alice', avatar: 'https://a/1.png', state: 'COMMENTED', body: 'REST 补充', submittedAt: 10, commitId: 'a'.repeat(40) },
    { id: '3', author: 'carol', avatar: '', state: 'CHANGES_REQUESTED', body: '补测试', submittedAt: 30, commitId: 'b'.repeat(40) },
    { id: '4', author: 'me', avatar: '', state: 'PENDING', body: '草稿', submittedAt: 40, commitId: '' },
  ];
  const merged = mergeReviewHistory(page, rest);

  assert.equal(merged.length, 3);
  assert.equal(merged[0].id, '3');
  assert.equal(merged[1].id, '2');
  assert.equal(merged[1].commitId, '');
  const first = merged.find((review) => review.id === '1');
  assert.equal(first.commitId, 'a'.repeat(40));
  assert.equal(first.body, 'REST 补充');
  assert.equal(first.avatar, 'https://a/1.png');
});

const conversationItems = {
  items: [
    {
      id: 301, type: 'review_summary', state: 'COMMENTED', body: '页面总结',
      author: { login: 'alice' }, createdAt: '2026-11-01T08:00:00Z',
    },
    {
      id: 401, type: 'issue', body: '页面整体评论',
      author: { login: 'carol' }, createdAt: '2026-11-02T08:00:00Z',
    },
  ],
};

function pageResponse(url, body) {
  return {
    ok: true, type: 'basic', url, headers: new Headers(),
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

function withGlobals(fetchImpl, gmImpl) {
  const previousFetch = globalThis.fetch;
  const previousGM = globalThis.GM_xmlhttpRequest;
  globalThis.fetch = fetchImpl;
  globalThis.GM_xmlhttpRequest = gmImpl;
  return () => {
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
    if (previousGM === undefined) delete globalThis.GM_xmlhttpRequest;
    else globalThis.GM_xmlhttpRequest = previousGM;
  };
}

test('fetchThreads keeps page conversation when REST review enrichment times out', async () => {
  let aborted = 0;
  const restore = withGlobals(
    async (url) => {
      const pathname = new URL(String(url)).pathname;
      if (pathname.endsWith('/page_data/threads')) return pageResponse(String(url), { threads: [] });
      if (pathname.endsWith('/page_data/conversation_comments')) return pageResponse(String(url), conversationItems);
      throw new Error(`unexpected fetch ${url}`);
    },
    (options) => ({
      abort: () => { aborted += 1; options.onerror?.(); },
    }),
  );
  try {
    const started = Date.now();
    const result = await fetchThreads({ owner: 'o', repo: 'r', number: 9301 }, { reviewTimeoutMs: 20 });
    assert.ok(Date.now() - started < 1000, 'REST 超时不能拖住页面快照');
    assert.equal(result.source, 'page');
    assert.equal(result.reviews.length, 1);
    assert.equal(result.reviews[0].body, '页面总结');
    assert.equal(result.reviews[0].commitId, '');
    assert.equal(result.discussion.length, 1);
    assert.equal(result.discussion[0].body, '页面整体评论');
    assert.ok(aborted >= 1, '超时后应中止底层 GM 请求');
  } finally {
    restore();
  }
});

test('fetchThreads keeps page conversation when REST review enrichment fails', async () => {
  const restore = withGlobals(
    async (url) => {
      const pathname = new URL(String(url)).pathname;
      if (pathname.endsWith('/page_data/threads')) return pageResponse(String(url), { threads: [] });
      if (pathname.endsWith('/page_data/conversation_comments')) return pageResponse(String(url), conversationItems);
      throw new Error(`unexpected fetch ${url}`);
    },
    (options) => {
      options.onerror?.();
      return { abort: () => undefined };
    },
  );
  try {
    const result = await fetchThreads({ owner: 'o', repo: 'r', number: 9302 }, { reviewTimeoutMs: 100 });
    assert.equal(result.source, 'page');
    assert.equal(result.reviews.length, 1);
    assert.equal(result.reviews[0].body, '页面总结');
    assert.equal(result.discussion[0].body, '页面整体评论');
  } finally {
    restore();
  }
});

test('fetchThreads falls back to REST issue comments when conversation endpoint fails', async () => {
  const restore = withGlobals(
    async (url) => {
      const pathname = new URL(String(url)).pathname;
      if (pathname.endsWith('/page_data/threads')) return pageResponse(String(url), { threads: [] });
      if (pathname.endsWith('/page_data/conversation_comments')) {
        return { ok: false, status: 500, type: 'basic', url: String(url), headers: new Headers(), text: async () => '' };
      }
      throw new Error(`unexpected fetch ${url}`);
    },
    (options) => {
      const { url } = options;
      if (url.includes('/issues/9303/comments')) {
        options.onload?.({
          status: 200, finalUrl: url, responseHeaders: '',
          responseText: JSON.stringify([{
            id: 77, body: 'REST 整体评论', author: undefined,
            user: { login: 'carol', avatar_url: 'https://a/c.png' },
            created_at: '2026-11-02T00:00:00Z', html_url: 'https://github.com/o/r/pull/9303#issuecomment-77',
          }]),
        });
      } else if (url.endsWith('/pulls/9303')) {
        options.onload?.({ status: 200, finalUrl: url, responseHeaders: '', responseText: JSON.stringify({ user: { login: 'alice' } }) });
      } else if (url.includes('/pulls/9303/reviews')) {
        options.onload?.({ status: 200, finalUrl: url, responseHeaders: '', responseText: '[]' });
      } else {
        options.onerror?.();
      }
      return { abort: () => undefined };
    },
  );
  try {
    const result = await fetchThreads({ owner: 'o', repo: 'r', number: 9303 }, { reviewTimeoutMs: 100 });
    assert.equal(result.source, 'page');
    assert.equal(result.discussion.length, 1);
    assert.deepEqual(result.discussion[0], {
      id: '77', author: 'carol', avatar: 'https://a/c.png', body: 'REST 整体评论',
      createdAt: Date.parse('2026-11-02T00:00:00Z'),
      url: 'https://github.com/o/r/pull/9303#issuecomment-77',
    });
  } finally {
    restore();
  }
});

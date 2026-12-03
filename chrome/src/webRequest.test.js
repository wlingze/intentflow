import test from 'node:test';
import assert from 'node:assert/strict';
import { WebError, gmGet, pageGet, retryRead, sessionReads } from './webRequest.js';

const url = 'https://github.com/o/r/pull/1/files';
const response = (text, { status = 200, type = 'basic', final = url } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  type,
  url: final,
  headers: { get: () => null },
  text: async () => text,
});

test('pageGet uses the page fetch with the GitHub session', async () => {
  let seen;
  const text = await pageGet(url, {
    fetchImpl: async (target, options) => { seen = { target, options }; return response('hello'); },
  });
  assert.equal(text, 'hello');
  assert.equal(seen.target, url);
  assert.equal(seen.options.credentials, 'include');
  assert.equal(seen.options.headers.Accept, 'text/html');
});

test('pageGet falls back to GM only after a network failure', async () => {
  let gmCalls = 0;
  const text = await pageGet(url, {
    fetchImpl: async () => { throw new TypeError('Failed to fetch'); },
    gm: (options) => { gmCalls += 1; options.onload({ status: 200, responseText: 'gm', finalUrl: url }); },
  });
  assert.equal(text, 'gm');
  assert.equal(gmCalls, 1);
});

test('pageGet reports both failures with the URL', async () => {
  await assert.rejects(
    pageGet(url, {
      fetchImpl: async () => { throw new TypeError('Failed to fetch'); },
      gm: (options) => options.onerror(),
    }),
    (error) => error instanceof WebError && error.message.includes(url) && error.message.includes('GM'),
  );
});

test('pageGet does not retry HTTP errors through GM', async () => {
  let gmCalls = 0;
  await assert.rejects(
    pageGet(url, {
      fetchImpl: async () => response('nope', { status: 404 }),
      gm: () => { gmCalls += 1; },
    }),
    (error) => error instanceof WebError && error.status === 404 && error.message.includes('HTTP 404'),
  );
  assert.equal(gmCalls, 0);
});

test('pageGet times out and can be cancelled', async () => {
  const hang = (target, options) => new Promise((_, reject) => {
    options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });
  await assert.rejects(pageGet(url, { fetchImpl: hang, timeout: 20, fallbackToGm: false }), /页面请求超时/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(pageGet(url, { signal: controller.signal, fetchImpl: hang, fallbackToGm: false }), (error) => error.name === 'AbortError');
});

test('gmGet keeps the session and rejects other origins', async () => {
  await assert.rejects(gmGet('https://api.github.com/repos/o/r', { gm: () => undefined }), /拒绝读取/);
  let anonymous;
  const text = await gmGet(url, {
    gm: (options) => { anonymous = options.anonymous; options.onload({ status: 200, responseText: 'ok', finalUrl: url }); },
  });
  assert.equal(text, 'ok');
  assert.equal(anonymous, false);
});

test('gmGet allows the patch host only for patch reads', async () => {
  const raw = 'https://patch-diff.githubusercontent.com/raw/o/r/pull/7.diff';
  // 默认不许跨域：补丁主机只在 patch 读取里放行。
  await assert.rejects(gmGet(raw, { gm: () => undefined }), /拒绝读取/);
  const diff = await gmGet(raw, {
    patch: true,
    gm: (options) => options.onload({ status: 200, responseText: 'diff --git a/a b/a', finalUrl: raw }),
  });
  assert.match(diff, /^diff --git /);
});

test('retryRead retries transient failures with backoff and jitter', async () => {
  let attempts = 0;
  const waits = [];
  const result = await retryRead(async () => {
    attempts += 1;
    if (attempts < 3) throw new WebError('busy', { status: 503 });
    return 'done';
  }, { wait: async (ms) => { waits.push(ms); }, random: () => 0.5, signal: new AbortController().signal });
  assert.equal(result, 'done');
  assert.equal(attempts, 3);
  assert.deepEqual(waits.map((ms) => Math.round(ms)), [750, 1350]);
  await assert.rejects(retryRead(async () => { throw new WebError('missing', { status: 404 }); }, { wait: async () => assert.fail('must not wait') }), /missing/);
});

test('retryRead does not wait past Retry-After', async () => {
  let attempts = 0;
  await assert.rejects(retryRead(async () => {
    attempts += 1;
    throw new WebError('slow down', { status: 429, retryAfter: 60_000 });
  }, { wait: async () => assert.fail('must not wait') }), /slow down/);
  assert.equal(attempts, 1);
});

function memoryStorage() {
  const map = new Map();
  return { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => map.set(key, value), removeItem: (key) => map.delete(key) };
}

test('sessionReads caches values and dedupes concurrent loads', async () => {
  let loads = 0;
  let now = 1000;
  const storage = memoryStorage();
  const signal = new AbortController().signal;
  const get = sessionReads('k', storage, signal, 100, () => now);
  let release;
  const pending = get('slow', () => { loads += 1; return new Promise((resolve) => { release = resolve; }); });
  const same = get('slow', () => { loads += 1; return 'other'; });
  assert.equal(pending, same);
  release('value');
  assert.equal(await pending, 'value');
  assert.equal(await get('slow', () => { loads += 1; return 'again'; }), 'value');
  assert.equal(loads, 1);
  now += 101;
  assert.equal(await get('slow', () => { loads += 1; return 'fresh'; }), 'fresh');
  assert.equal(loads, 2);
  assert.equal(await get('slow', () => { loads += 1; return 'bypass'; }, true), 'bypass');
  assert.equal(loads, 3);
});

test('sessionReads never caches a rejected load', async () => {
  const get = sessionReads('k', memoryStorage(), new AbortController().signal);
  await assert.rejects(get('x', async () => { throw new Error('down'); }), /down/);
  assert.equal(await get('x', async () => 'up'), 'up');
});

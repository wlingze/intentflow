// 读取一律走页面上下文 fetch：和用户手动打开同一路径、同一会话。
// GM_xmlhttpRequest 走扩展网络栈，代理或网络策略不同，只作兜底。
const TIMEOUT = 20_000;
export const PATCH_ORIGIN = 'https://patch-diff.githubusercontent.com';

export class WebError extends Error {
  constructor(message, { status = 0, url = '', retryAfter = 0 } = {}) {
    super(message);
    this.name = 'WebError';
    this.status = status;
    this.url = url;
    this.retryAfter = retryAfter;
  }
}

const aborted = () => new DOMException('已关闭工作台', 'AbortError');

export function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const cancel = () => { clearTimeout(timer); reject(aborted()); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', cancel); resolve(); }, ms);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

// 只重试读取。POST 超时表示结果未知，不能按网络错误自动重发。
export async function retryRead(read, { signal, onRetry, wait = delay, random = Math.random, attempts = 3 } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    signal?.throwIfAborted();
    try {
      return await read();
    } catch (error) {
      signal?.throwIfAborted();
      if (error?.name === 'AbortError') throw error;
      const transient = error instanceof WebError && (error.status === 0 || [408, 429].includes(error.status) || error.status >= 500);
      if (!transient || attempt >= attempts || error.retryAfter > TIMEOUT) throw error;
      const ms = Math.max(error.retryAfter, (2 ** (attempt - 1) + random() / 2) * 600);
      onRetry?.({ attempt: attempt + 1, ms, message: error.message });
      await wait(ms, signal);
    }
  }
}

function retryAfter(headers) {
  const raw = /^retry-after:\s*([^\r\n]+)/im.exec(headers || '')?.[1];
  if (!raw) return 0;
  return /^\d+$/.test(raw.trim()) ? Number(raw) * 1000 : Math.max(0, Date.parse(raw) - Date.now()) || 0;
}

export async function gmGet(url, { signal, patch = false, raw = false, json = false, gm = GM_xmlhttpRequest, timeout = TIMEOUT } = {}) {
  const origin = new URL(url).origin;
  // 补丁可以直连 patch-diff：省掉 github.com 的 302，公开库首屏快约一倍。
  const allowed = origin === 'https://github.com' || (patch && origin === PATCH_ORIGIN);
  if (!allowed) throw new WebError(`拒绝读取 ${url}`, { url });
  return new Promise((resolve, reject) => {
    if (typeof gm !== 'function') { reject(new WebError(`读取 GitHub 失败：GM 请求不可用（${url}）`, { url })); return; }
    signal?.throwIfAborted();
    let handle;
    let done = false;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      fn(value);
    };
    const cancel = () => { finish(reject, aborted()); handle?.abort(); };
    const timedOut = () => { finish(reject, new WebError(`读取 GitHub 超时（${url}）`, { status: 408, url })); handle?.abort(); };
    // 某些 GM 实现在后台标签页不发 ontimeout；同样终止底层请求。
    const timer = setTimeout(timedOut, timeout);
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      handle = gm({
        method: 'GET', url, timeout, anonymous: false, nocache: true,
        headers: json
        ? { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
        : { Accept: patch ? 'text/plain' : 'text/html' },
        ontimeout: timedOut,
        onabort: () => finish(reject, aborted()),
        onerror: () => finish(reject, new WebError(`读取 GitHub 网络错误（${url}）`, { url })),
        onload: (r) => {
          const final = new URL(r.finalUrl || url);
          if (final.origin !== 'https://github.com' && !(patch && final.origin === 'https://patch-diff.githubusercontent.com') && !(raw && final.origin === 'https://raw.githubusercontent.com')) {
            finish(reject, new WebError(`GitHub 返回了意外的重定向（${url}）`, { url })); return;
          }
          if (/^\/(?:login|session)(?:\/|$)/.test(final.pathname)) {
            finish(reject, new WebError(`GitHub 要求登录（${url}）`, { status: 401, url })); return;
          }
          if (r.status < 200 || r.status >= 300) {
            finish(reject, new WebError(`读取 GitHub 返回 HTTP ${r.status}（${url}）`, { status: r.status, url, retryAfter: retryAfter(r.responseHeaders) }));
            return;
          }
          finish(resolve, r.responseText);
        },
      });
    } catch (error) {
      finish(reject, new WebError(`读取 GitHub 失败：${error instanceof Error ? error.message : String(error)}（${url}）`, { url }));
    }
  });
}

export async function pageGet(url, { signal, patch = false, json = false, timeout = TIMEOUT, fetchImpl = globalThis.fetch, gm, fallbackToGm = true } = {}) {
  const origin = new URL(url).origin;
  if (origin !== 'https://github.com') throw new WebError(`拒绝读取 ${url}`, { url });
  signal?.throwIfAborted();
  let timedOut = false;
  const controller = new AbortController();
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
  const onAbort = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  let pageError;
  try {
    if (typeof fetchImpl !== 'function') throw new Error('页面 fetch 不可用');
    const response = await fetchImpl(url, {
      credentials: 'include',
      redirect: 'follow',
      signal: controller.signal,
      headers: json
        ? { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
        : { Accept: patch ? 'text/plain' : 'text/html' },
    });
    if (response.type === 'opaque') throw new Error('跨域响应不可读');
    if (!response.ok) {
      throw new WebError(`读取 GitHub 返回 HTTP ${response.status}（${url}）`, { status: response.status, url, retryAfter: Number(response.headers?.get?.('retry-after')) * 1000 || 0 });
    }
    const text = await response.text();
    if (new URL(response.url || url).pathname.startsWith('/login')) throw new WebError(`GitHub 要求登录（${url}）`, { status: 401, url });
    return text;
  } catch (error) {
    if (signal?.aborted) throw aborted();
    if (error instanceof WebError) throw error;
    pageError = timedOut ? '页面请求超时' : '页面请求失败（网络或跨域限制）';
    if (!fallbackToGm) throw new WebError(`${pageError}（${url}）`, { url });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
  try {
    return await gmGet(url, { signal, patch, gm });
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw aborted();
    const detail = error instanceof Error ? error.message : String(error);
    throw new WebError(`${pageError}，GM 回退也失败：${detail}`, { url });
  }
}

// 同一浏览器会话内跨工作台复用；内存层避免每次重开都解析几 MB JSON。
// 按 storage 对象隔离，测试或不同会话不会串缓存。
const memoryByStorage = new WeakMap();
const memoryFallback = new Map();

// 一个挂载周期共享未完成的读取；跨周期只复用未过期的解析结果，绝不缓存网页表单。
export function sessionReads(prefix, storage, signal, ttl = 300_000, now = Date.now) {
  const pending = new Map();
  const memoryReads = storage && typeof storage === 'object'
    ? (memoryByStorage.get(storage) || memoryByStorage.set(storage, new Map()).get(storage))
    : memoryFallback;
  return function get(key, load, fresh = false) {
    signal?.throwIfAborted();
    if (!fresh && pending.has(key)) return pending.get(key);
    const name = `intentflow.web.v2:${prefix}:${key}`;
    const current = now();
    if (!fresh) {
      const cached = memoryReads.get(name);
      if (cached && cached.expires > current) return Promise.resolve(cached.value);
    }
    try {
      const entry = !fresh && JSON.parse(storage?.getItem(name));
      if (entry && entry.expires > current) {
        memoryReads.set(name, entry);
        return Promise.resolve(entry.value);
      }
    } catch { /* 禁用存储时仍然能查看。 */ }
    let started;
    try { started = Promise.resolve(load()); } catch (error) { started = Promise.reject(error); }
    const result = started.then((value) => {
      signal?.throwIfAborted();
      const entry = { expires: now() + ttl, value };
      memoryReads.set(name, entry);
      try { storage?.setItem(name, JSON.stringify(entry)); } catch { /* 大 diff 超过配额。 */ }
      return value;
    }).finally(() => pending.delete(key));
    pending.set(key, result);
    return result;
  };
}

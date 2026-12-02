import PatchWorker from './patchWorker?worker&inline';
import { parsePatch } from './patch.js';

let worker;
let workerBroken = false;
let seq = 0;
const pending = new Map();
const cache = new Map();

function digest(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) { hash ^= text.charCodeAt(i); hash = Math.imul(hash, 0x01000193); }
  return `${(hash >>> 0).toString(16)}-${text.length}`;
}

function getWorker() {
  if (worker || workerBroken) return worker;
  try {
    worker = new PatchWorker();
    worker.onmessage = (event) => {
      const item = pending.get(event.data?.id);
      if (!item) return;
      pending.delete(event.data.id);
      if (event.data.error) item.reject(new Error(event.data.error));
      else item.resolve({ files: event.data.files });
    };
    worker.onerror = (event) => {
      workerBroken = true;
      for (const item of pending.values()) item.reject(new Error(event.message || 'diff worker failed'));
      pending.clear();
      try { worker.terminate(); } catch { /* 已关闭 */ }
      worker = undefined;
    };
  } catch {
    workerBroken = true;
    worker = undefined;
  }
  return worker;
}

// 大 diff 的解析放到 Worker；失败时回退主线程，保证脚本仍可用。
export function parsePatchAsync(diff, { signal } = {}) {
  const text = String(diff);
  const key = digest(text);
  if (cache.has(key)) return Promise.resolve(cache.get(key));
  signal?.throwIfAborted();
  const instance = getWorker();
  if (!instance) {
    try {
      const parsed = { files: parsePatch(text).files };
      cache.set(key, parsed);
      return Promise.resolve(parsed);
    } catch (error) {
      return Promise.reject(error);
    }
  }
  return new Promise((resolve, reject) => {
    const id = ++seq;
    const onAbort = () => { pending.delete(id); reject(new DOMException('已关闭工作台', 'AbortError')); };
    signal?.addEventListener('abort', onAbort, { once: true });
    pending.set(id, {
      resolve: (value) => { signal?.removeEventListener('abort', onAbort); cache.set(key, value); resolve(value); },
      reject: (error) => { signal?.removeEventListener('abort', onAbort); reject(error); },
    });
    try { instance.postMessage({ id, diff: text }); } catch (error) {
      pending.delete(id); signal?.removeEventListener('abort', onAbort); reject(error);
    }
  });
}

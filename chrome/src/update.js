// 稳定的脚本地址：指向固定 tag `userscript` 的滚动 release。
// 每次发布替换同名 release 与 tag，下载地址保持不变。
export const UPDATE_URL = 'https://github.com/wlingze/intentflow/releases/download/userscript/intentflow.user.js';

const HEADER = /^\/\/\s*@version\s+(\S+)\s*$/m;
const MAX_BYTES = 4096;
const TIMEOUT = 8000;
const RELEASE_PAGE = 'https://github.com/wlingze/intentflow/releases/tag';

/** 从 userscript 头里读 @version；读不到返回空串。 */
export function parseVersion(text) {
  const match = HEADER.exec(String(text ?? ''));
  return match ? match[1] : '';
}

/** 从 release 页面 HTML 取正文行；页面结构变化时返回空串，不报错。 */
export function parseReleaseNotes(html, createDoc = (text) => new DOMParser().parseFromString(text, 'text/html')) {
  if (!html) return '';
  const body = createDoc(String(html)).querySelector('.markdown-body');
  if (!body) return '';
  return [...body.querySelectorAll('p, li, h1, h2, h3, h4')]
    .map((node) => (node.textContent ?? '').trim())
    .filter(Boolean)
    .join('\n');
}

/**
 * 拉取某个 release 的说明。只读 github.com 的 release 页面：脚本不额外
 * 消耗 API 配额，也不扩大权限范围。
 */
export function fetchReleaseNotes(version, { gm = globalThis.GM_xmlhttpRequest, timeout = TIMEOUT, parse = parseReleaseNotes } = {}) {
  const tag = /^v/i.test(String(version ?? '')) ? version : `v${version}`;
  return new Promise((resolve, reject) => {
    if (typeof gm !== 'function') { reject(new Error('GM 请求不可用')); return; }
    try {
      gm({
        method: 'GET',
        url: `${RELEASE_PAGE}/${encodeURIComponent(tag)}`,
        timeout,
        anonymous: false,
        nocache: true,
        headers: { Accept: 'text/html' },
        onload: (response) => {
          const status = response?.status ?? 0;
          if (status < 200 || status >= 400) { reject(new Error(`HTTP ${status}`)); return; }
          try {
            resolve(parse(response.responseText || ''));
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        },
        onerror: () => reject(new Error('网络错误')),
        ontimeout: () => reject(new Error('读取更新说明超时')),
        onabort: () => reject(new Error('已取消')),
      });
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

/**
 * 拉取稳定地址上的脚本头，解析最新版本。只取前 4 KB：
 * 版本在文件头，不必下载整份脚本。失败由调用方静默。
 */
export function fetchLatestVersion({
  gm = globalThis.GM_xmlhttpRequest,
  url = UPDATE_URL,
  timeout = TIMEOUT,
} = {}) {
  return new Promise((resolve, reject) => {
    if (typeof gm !== 'function') {
      reject(new Error('GM 请求不可用'));
      return;
    }
    let settled = false;
    let handle;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      finish(reject, new Error('检查更新超时'));
      handle?.abort?.();
    }, timeout);
    try {
      handle = gm({
        method: 'GET',
        url,
        timeout,
        anonymous: false,
        nocache: true,
        headers: { Accept: 'text/plain', Range: `bytes=0-${MAX_BYTES - 1}` },
        onload: (response) => {
          const status = response?.status ?? 0;
          if (status < 200 || status >= 400) {
            finish(reject, new Error(`HTTP ${status}`));
            return;
          }
          finish(resolve, parseVersion(response.responseText) || null);
        },
        onerror: () => finish(reject, new Error('网络错误')),
        ontimeout: () => finish(reject, new Error('检查更新超时')),
        onabort: () => finish(reject, new Error('已取消')),
      });
    } catch (error) {
      finish(reject, error instanceof Error ? error : new Error(String(error)));
    }
  });
}

// 稳定的脚本地址：指向固定 tag `userscript` 的滚动 release。
// 每次发布替换同名 release 与 tag，下载地址保持不变。
export const UPDATE_URL = 'https://github.com/wlingze/intentflow/releases/download/userscript/intentflow.user.js';

const HEADER = /^\/\/\s*@version\s+(\S+)\s*$/m;
const MAX_BYTES = 4096;
const TIMEOUT = 8000;

/** 从 userscript 头里读 @version；读不到返回空串。 */
export function parseVersion(text) {
  const match = HEADER.exec(String(text ?? ''));
  return match ? match[1] : '';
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

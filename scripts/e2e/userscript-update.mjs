// 油猴脚本自更新 UI：真实浏览器里验证「有新版本」「已是最新」「离线静默」。
// 用法：SCREENSHOT_DIR=<目录> NODE_PATH=<playwright 全局包> \
//   node scripts/e2e/userscript-update.mjs [bundle]
// 页面与 GM 请求都在本地模拟；版本头从稳定地址的响应里解析。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchBrowser, root, shotDir } from './lib.mjs';

const bundlePath = process.argv[2] ? join(root, process.argv[2]) : join(root, 'chrome/dist/intentflow.user.js');
const bundle = readFileSync(bundlePath, 'utf8');
const currentVersion = bundle.match(/@version\s+(\S+)/)?.[1] ?? '';
const shots = shotDir('update');
const UPDATE_URL = 'https://github.com/wlingze/intentflow/releases/download/userscript/intentflow.user.js';
const url = 'https://github.com/offline/fixture/pull/7';
const patch = `diff --git a/a.go b/a.go
index 0000000..1111111 100644
--- a/a.go
+++ b/a.go
@@ -1,3 +1,3 @@
 package a
-var x = 1
+var x = 2
 var y = 3
`;
const html = `<!doctype html><meta charset="utf-8"><title>Offline update fixture</title>
<meta name="octolytics-dimension-repository_public" content="false">
<header></header><nav><ul><li><a id="prs-files-anchor-tab" href="${url}/changes">Files changed</a></li></ul></nav>
<script type="application/json" data-target="react-app.embeddedData">{"payload":{"pullRequestsLayoutRoute":{"pullRequest":{"title":"Offline PR","baseBranch":"main","headBranch":"feature"}}}}</script>`;

const browser = await launchBrowser();
const results = {};

async function openPage(header) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, offline: true, serviceWorkers: 'block' });
  await context.route('**/*', (route) => {
    const request = route.request();
    const path = request.url().split('?')[0];
    if (request.method() !== 'GET') return route.abort();
    if (path === url || path === `${url}/changes` || path === `${url}/files`) return route.fulfill({ contentType: 'text/html', body: html });
    if (path === `${url}.diff`) return route.fulfill({ contentType: 'text/plain', body: patch });
    if (path.endsWith('/page_data/threads') || path.endsWith('/page_data/conversation_comments')) return route.fulfill({ json: { threads: [], items: [] } });
    return route.fulfill({ status: 404, body: '' });
  });
  await context.addInitScript(({ header: versionHeader }) => {
    window.GM_xmlhttpRequest = (opts) => {
      if (opts.url === 'https://github.com/wlingze/intentflow/releases/download/userscript/intentflow.user.js') {
        if (versionHeader === 'offline') { opts.onerror?.(); return { abort() {} }; }
        setTimeout(() => opts.onload({ status: 200, finalUrl: opts.url, responseText: versionHeader }), 30);
        return { abort() {} };
      }
      const controller = new AbortController();
      fetch(opts.url, { signal: controller.signal })
        .then(async (response) => opts.onload({ status: response.status, finalUrl: response.url, responseText: await response.text() }))
        .catch(() => opts.onerror?.());
      return { abort: () => controller.abort() };
    };
  }, { header });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(url);
  await page.addScriptTag({ content: bundle });
  await page.locator('[data-intentflow-tab]').click({ timeout: 30000 });
  await page.waitForFunction(() => {
    const shadow = document.getElementById('intentflow-userscript-root')?.shadowRoot;
    return !!shadow?.querySelector('[aria-label^="油猴脚本版本"]');
  }, { timeout: 60000 });
  return { context, page, errors };
}

try {
  // 1. 有新版本：显示版本号 + 绿点，菜单给出当前 / 最新与「立即更新」。
  const newer = await openPage('// ==UserScript==\n// @version      9.9.9\n// ==/UserScript==\n');
  await newer.page.click('[aria-label^="油猴脚本版本"]');
  const available = await newer.page.evaluate(() => {
    const shadow = document.getElementById('intentflow-userscript-root').shadowRoot;
    const chip = shadow.querySelector('[aria-label^="油猴脚本版本"]');
    const menu = shadow.querySelector('[role="menu"][aria-label="脚本更新"]');
    const link = menu?.querySelector('a');
    return {
      chip: chip?.textContent?.trim(),
      update: chip?.getAttribute('data-update'),
      rows: [...(menu?.querySelectorAll('div > span') ?? [])].map((span) => span.textContent),
      values: [...(menu?.querySelectorAll('b') ?? [])].map((item) => item.textContent),
      link: link ? { text: link.textContent, href: link.getAttribute('href') } : null,
    };
  });
  assert.equal(available.chip, `v${currentVersion}`, `当前版本显示错误：${available.chip}`);
  assert.equal(available.update, 'true', '有新版本时应标记更新态');
  assert.ok(available.values.includes('9.9.9'), `菜单应显示最新版本：${available.values.join(',')}`);
  assert.deepEqual(available.link, { text: '立即更新', href: UPDATE_URL }, '「立即更新」应指向稳定下载地址');
  await newer.page.screenshot({ path: join(shots, 'update-available.png') });
  results.available = available;
  assert.deepEqual(newer.errors, [], `页面报错：${newer.errors.join('\n')}`);
  await newer.context.close();

  // 2. 已是最新：没有更新动作，给出明确文案。
  const current = await openPage(`// ==UserScript==\n// @version      ${currentVersion}\n// ==/UserScript==\n`);
  await current.page.click('[aria-label^="油猴脚本版本"]');
  const latest = await current.page.evaluate(() => {
    const shadow = document.getElementById('intentflow-userscript-root').shadowRoot;
    const menu = shadow.querySelector('[role="menu"][aria-label="脚本更新"]');
    return {
      update: shadow.querySelector('[aria-label^="油猴脚本版本"]')?.getAttribute('data-update'),
      text: menu?.textContent ?? '',
      link: !!menu?.querySelector('a'),
    };
  });
  assert.equal(latest.update, null, '相同版本不应标记更新态');
  assert.match(latest.text, /已是最新版本/, `缺少最新版本提示：${latest.text}`);
  assert.equal(latest.link, false, '已是最新时不应有「立即更新」');
  await current.page.screenshot({ path: join(shots, 'update-current.png') });
  results.current = latest;
  assert.deepEqual(current.errors, [], `页面报错：${current.errors.join('\n')}`);
  await current.context.close();

  // 3. 离线：自动检查失败保持静默，不出现错误提示。
  const offline = await openPage('offline');
  await offline.page.click('[aria-label^="油猴脚本版本"]');
  const silent = await offline.page.evaluate(() => {
    const shadow = document.getElementById('intentflow-userscript-root').shadowRoot;
    const menu = shadow.querySelector('[role="menu"][aria-label="脚本更新"]');
    return { text: menu?.textContent ?? '', error: !!menu?.querySelector('[data-error]') };
  });
  assert.equal(silent.error, false, '自动检查失败不应显示错误');
  assert.match(silent.text, /离线时不会打扰你/, '离线时应保持静默说明');
  results.offline = silent;
  assert.deepEqual(offline.errors, [], `页面报错：${offline.errors.join('\n')}`);
  await offline.context.close();

  console.log(JSON.stringify({ ...results, screenshots: ['update-available.png', 'update-current.png'] }, null, 2));
  console.log('ok: 有新版本 / 已是最新 / 离线静默三种状态');
} finally {
  await browser.close();
}

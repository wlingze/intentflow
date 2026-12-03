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
    return !!shadow?.querySelector('[data-review-scroll]');
  }, { timeout: 60000 });
  return { context, page, errors };
}

try {
  // 1. 有新版本：标题旁的小标记；点开是版本对比、说明与「立即更新」。
  const newer = await openPage('// ==UserScript==\n// @version      9.9.9\n// ==/UserScript==\n');
  await newer.page.waitForFunction(() => {
    const shadow = document.getElementById('intentflow-userscript-root')?.shadowRoot;
    return !!shadow?.querySelector('button[aria-label^="有新版本"]');
  }, { timeout: 30000 });
  const marker = await newer.page.evaluate(() => {
    const shadow = document.getElementById('intentflow-userscript-root').shadowRoot;
    const badge = shadow.querySelector('button[aria-label^="有新版本"]');
    return {
      badge: badge.textContent.trim(),
      height: Math.round(badge.getBoundingClientRect().height),
      topHeight: Math.round(shadow.querySelector('header').getBoundingClientRect().height),
    };
  });
  await newer.page.click('button[aria-label^="有新版本"]');
  const available = await newer.page.evaluate(() => {
    const shadow = document.getElementById('intentflow-userscript-root').shadowRoot;
    const panel = shadow.querySelector('[role="dialog"][aria-label="版本更新"]');
    return {
      text: panel?.textContent ?? '',
      links: [...(panel?.querySelectorAll('a') ?? [])].map((link) => ({ text: link.textContent, href: link.getAttribute('href') })),
    };
  });
  assert.equal(marker.badge, '9.9.9', `标记应显示新版本：${marker.badge}`);
  assert.ok(marker.height <= 20, `标记高度应贴合标题行：${marker.height}px`);
  assert.equal(marker.topHeight, 64, `顶栏高度不应变化：${marker.topHeight}px`);
  assert.match(available.text, /9\.9\.9/, `面板应显示最新版本：${available.text}`);
  assert.deepEqual(available.links.find((link) => link.text === '立即更新'), { text: '立即更新', href: UPDATE_URL }, '「立即更新」应指向稳定下载地址');
  assert.deepEqual(available.links.find((link) => link.text === '查看完整更新说明'), { text: '查看完整更新说明', href: 'https://github.com/wlingze/intentflow/releases/tag/v9.9.9' });
  await newer.page.screenshot({ path: join(shots, 'update-available.png') });
  results.available = { ...marker, ...available };
  assert.deepEqual(newer.errors, [], `页面报错：${newer.errors.join('\n')}`);
  await newer.context.close();

  // 2. 已是最新：不显示任何更新标记。
  const current = await openPage(`// ==UserScript==\n// @version      ${currentVersion}\n// ==/UserScript==\n`);
  await current.page.waitForTimeout(1200);
  const latest = await current.page.evaluate(() => {
    const shadow = document.getElementById('intentflow-userscript-root').shadowRoot;
    return {
      badges: shadow.querySelectorAll('button[aria-label^="有新版本"]').length,
      topHeight: Math.round(shadow.querySelector('header').getBoundingClientRect().height),
    };
  });
  assert.equal(latest.badges, 0, '同版本不应显示更新标记');
  assert.equal(latest.topHeight, 64, `顶栏高度不应变化：${latest.topHeight}px`);
  await current.page.screenshot({ path: join(shots, 'update-current.png') });
  results.current = latest;
  assert.deepEqual(current.errors, [], `页面报错：${current.errors.join('\n')}`);
  await current.context.close();

  // 3. 离线：自动检查失败保持静默。
  const offline = await openPage('offline');
  await offline.page.waitForTimeout(1200);
  const silent = await offline.page.evaluate(() => {
    const shadow = document.getElementById('intentflow-userscript-root').shadowRoot;
    return {
      badges: shadow.querySelectorAll('button[aria-label^="有新版本"]').length,
      errors: shadow.querySelectorAll('[data-error]').length,
    };
  });
  assert.equal(silent.badges, 0, '检查失败不应出现更新标记');
  assert.equal(silent.errors, 0, '检查失败不应显示错误');
  results.offline = silent;
  assert.deepEqual(offline.errors, [], `页面报错：${offline.errors.join('\n')}`);
  await offline.context.close();

  console.log(JSON.stringify({ ...results, screenshots: ['update-available.png', 'update-current.png'] }, null, 2));
  console.log('ok: 有新版本 / 已是最新 / 离线静默三种状态');
} finally {
  await browser.close();
}

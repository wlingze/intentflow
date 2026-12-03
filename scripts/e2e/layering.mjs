// GitHub 原生「Finish your review」弹窗与独立页面的层级：弹窗期间让开、关闭恢复。
// 用法：SCREENSHOT_DIR=<目录> NODE_PATH=<playwright 全局包> \
//   node scripts/e2e/layering.mjs [after-bundle] [before-bundle]
// 页面、PR 数据与弹窗都是本地夹具；两种 bundle 用同一份页面做修前/修后对比。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launchBrowser, root, shotDir } from './lib.mjs';

const afterBundle = readFileSync(resolve(process.argv[2] ?? join(root, 'chrome/dist/intentflow.user.js')), 'utf8');
const beforePath = process.argv[3];
if (!beforePath) throw new Error('用法：node scripts/e2e/layering.mjs [after-bundle] <before-bundle>');
const beforeBundle = readFileSync(resolve(beforePath), 'utf8');
const shots = shotDir('layering');
const url = 'https://github.com/offline/fixture/pull/9';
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
const html = `<!doctype html><meta charset="utf-8"><title>Offline layering fixture</title>
<meta name="octolytics-dimension-repository_public" content="false">
<style>
  html, body { margin: 0; }
  header { height: 48px; background: #f6f8fa; }
  nav { height: 40px; background: #fff; border-bottom: 1px solid #d0d7de; }
  nav ul { margin: 0; display: flex; gap: 16px; list-style: none; }
  #review-popover { position: absolute; top: 96px; right: 24px; width: min(760px, 70vw); z-index: 500; background: #fff; border: 1px solid #d0d7de; border-radius: 8px; box-shadow: 0 8px 24px rgba(31,35,40,.2); }
  #review-popover h3 { margin: 0; padding: 12px 16px; border-bottom: 1px solid #d0d7de; font: 600 14px sans-serif; }
  #review-popover textarea { display: block; width: calc(100% - 32px); height: 220px; margin: 16px; }
</style>
<header></header><nav><ul><li><a id="prs-files-anchor-tab" href="${url}/changes">Files changed</a></li></ul></nav>
<section id="review-popover" role="dialog" aria-label="Finish your review">
  <h3>Finish your review</h3>
  <textarea name="pull_request_review[body]" placeholder="Leave a comment"></textarea>
</section>
<script type="application/json" data-target="react-app.embeddedData">{"payload":{"pullRequestsLayoutRoute":{"pullRequest":{"title":"Offline PR","baseBranch":"main","headBranch":"feature"}}}}</script>`;

const browser = await launchBrowser();
const results = {};

async function openPage(bundle, width) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, offline: true, serviceWorkers: 'block' });
  await context.route('**/*', (route) => {
    const request = route.request();
    const path = request.url().split('?')[0];
    if (request.method() !== 'GET') return route.abort();
    if (path === url || path === `${url}/changes` || path === `${url}/files`) return route.fulfill({ contentType: 'text/html', body: html });
    if (path === `${url}.diff`) return route.fulfill({ contentType: 'text/plain', body: patch });
    if (path.endsWith('/page_data/threads') || path.endsWith('/page_data/conversation_comments')) return route.fulfill({ json: { threads: [], items: [] } });
    return route.fulfill({ status: 404, body: '' });
  });
  await context.addInitScript(() => {
    window.GM_xmlhttpRequest = (opts) => {
      const controller = new AbortController();
      fetch(opts.url, { signal: controller.signal })
        .then(async (response) => opts.onload({ status: response.status, finalUrl: response.url, responseText: await response.text() }))
        .catch(() => opts.onerror?.());
      return { abort: () => controller.abort() };
    };
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => { throw error; });
  await page.goto(url);
  await page.addScriptTag({ content: bundle });
  // 新版用 PR tab 栏，旧版用右下角悬浮入口；两种构建都能挂载。
  await page.locator('[data-intentflow-tab], #intentflow-launch').first().click({ timeout: 30000 });
  await page.waitForFunction(() => {
    const shadow = document.getElementById('intentflow-userscript-root')?.shadowRoot;
    return !!shadow?.querySelector('[data-review-scroll] [data-hunk-head]');
  }, { timeout: 60000 });
  await page.waitForTimeout(700);
  return { context, page };
}

async function geometry(page) {
  return page.evaluate(() => {
    const host = document.getElementById('intentflow-userscript-root');
    const popover = document.getElementById('review-popover');
    const hostRect = host.getBoundingClientRect();
    const popoverRect = popover ? popover.getBoundingClientRect() : { top: 0, bottom: 0 };
    return {
      hostTop: Math.round(hostRect.top),
      hostHeight: Math.round(hostRect.height),
      popoverTop: Math.round(popoverRect.top),
      popoverBottom: Math.round(popoverRect.bottom),
      overlap: Math.round(Math.min(hostRect.bottom, popoverRect.bottom) - Math.max(hostRect.top, popoverRect.top)),
      zIndex: getComputedStyle(host).zIndex,
      hostDisplay: getComputedStyle(host).display,
      viewport: innerHeight,
    };
  });
}

try {
  // 1. 修前：工作台从 tab 栏下缘开始，和弹窗重叠。
  const before = await openPage(beforeBundle, 1440);
  results.before = await geometry(before.page);
  assert.ok(results.before.hostHeight > 0, '修前工作台应有高度');
  assert.ok(results.before.hostTop < results.before.popoverBottom, '修前应复现重叠');
  await before.page.screenshot({ path: join(shots, 'layering-before-1440.png') });
  await before.context.close();

  // 2. 修后：独立页面。GitHub 原生弹窗打开时先藏起工作台，关闭后恢复全屏。
  for (const width of [1440, 1100]) {
    const after = await openPage(afterBundle, width);
    const layout = await geometry(after.page);
    results[`after-${width}`] = layout;
    // 夹具的弹窗默认打开：工作台隐藏，弹窗完整可见（不重叠）。
    assert.equal(layout.hostDisplay, 'none', `${width}px 下弹窗打开时工作台没有让开`);
    assert.ok(layout.popoverBottom <= layout.viewport, `${width}px 下弹窗超出视口`);
    await after.page.screenshot({ path: join(shots, `layering-after-${width}.png`) });
    // 关闭弹窗：工作台恢复全屏。
    await after.page.evaluate(() => document.getElementById('review-popover').remove());
    await after.page.waitForTimeout(700);
    const restored = await geometry(after.page);
    assert.equal(restored.hostDisplay, 'flex', `${width}px 下弹窗关闭后工作台没有恢复`);
    assert.equal(restored.hostTop, 0, `${width}px 下恢复后没有铺满视口`);
    assert.ok(restored.hostHeight >= restored.viewport - 2, `${width}px 下恢复后高度不足`);
    results[`after-${width}`].restored = { display: restored.hostDisplay, top: restored.hostTop, height: restored.hostHeight };
    await after.context.close();
  }

  console.log(JSON.stringify({
    ...results,
    screenshots: ['layering-before-1440.png', 'layering-after-1440.png', 'layering-after-1100.png'],
  }, null, 2));
  console.log('ok: 原生弹窗打开时工作台让开，关闭后恢复全屏（1440px / 1100px）');
} finally {
  await browser.close();
}

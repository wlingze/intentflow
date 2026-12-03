// 工具条与 Review 面板：侧栏开关、回到顶部、面板形态、深色与 1100px。
// 用法：SCREENSHOT_DIR=<目录> NODE_PATH=<playwright 全局包> \
//   node scripts/e2e/workbench-ui.mjs [bundle]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchBrowser, root, shotDir } from './lib.mjs';

const bundle = readFileSync(process.argv[2] ? join(root, process.argv[2]) : join(root, 'chrome/dist/intentflow.user.js'), 'utf8');
const shots = shotDir('ui');
const browser = await launchBrowser();
const url = 'https://github.com/wlingze/intentflow-review-e2e/pull/6/changes';
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.route(/github\.com\/wlingze\/intentflow-review-e2e\/pull\/6(\/changes)?$/, async (route) => {
  const response = await route.fetch();
  const headers = { ...response.headers() };
  delete headers['content-security-policy'];
  await route.fulfill({ response, headers });
});
await context.addInitScript(() => {
  window.GM_xmlhttpRequest = (opts) => {
    const controller = new AbortController();
    fetch(opts.url, { signal: controller.signal, headers: opts.headers }).then(async (r) => opts.onload({ status: r.status, finalUrl: r.url, responseText: await r.text() })).catch(opts.onerror);
    return { abort: () => controller.abort() };
  };
});
const page = await context.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(String(error)));
const shadow = () => page.evaluate(() => {
  const s = document.getElementById('intentflow-userscript-root').shadowRoot;
  const scroller = s.querySelector('[data-review-scroll]');
  return { scrollTop: Math.round(scroller.scrollTop), clientHeight: Math.round(scroller.clientHeight) };
});

try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.addScriptTag({ content: bundle });
  await page.waitForSelector('[data-intentflow-tab]', { timeout: 30000 });
  await page.locator('[data-intentflow-tab]').click();
  await page.waitForFunction(() => {
    const s = document.getElementById('intentflow-userscript-root')?.shadowRoot;
    return s?.querySelector('[data-review-scroll] [data-file]');
  }, { timeout: 90000 });
  await page.waitForTimeout(800);

  // 顶部工具条不再有文件导航开关。
  assert.equal(await page.locator('[aria-label="面板开关"] [aria-label="文件导航"]').count(), 0, '顶部仍有文件导航开关');
  assert.equal(await page.locator('[aria-label="面板开关"] [aria-label="评审信息"]').count(), 1, '评审信息开关丢了');
  await page.screenshot({ path: join(shots, 'toolbar.png') });

  // 回到顶部：滚动超过一屏才可用；按钮与 Home 都能回顶。
  await page.evaluate(() => { const s = document.getElementById('intentflow-userscript-root').shadowRoot; const el = s.querySelector('[data-review-scroll]'); el.scrollTop = el.clientHeight * 2; });
  await page.waitForTimeout(900);
  const scrolled = await shadow();
  assert.ok(scrolled.scrollTop > scrolled.clientHeight, '没有滚过一屏');
  const toTop = page.locator('[aria-label="回到顶部"]');
  assert.ok(await toTop.isEnabled(), '回到顶部按钮不可用');
  await page.screenshot({ path: join(shots, 'toolbar-scrolled.png') });
  await toTop.click();
  await page.waitForTimeout(900);
  assert.ok((await shadow()).scrollTop < 4, `按钮没有回顶：${(await shadow()).scrollTop}`);
  await page.evaluate(() => { const s = document.getElementById('intentflow-userscript-root').shadowRoot; s.querySelector('[data-review-scroll]').scrollTop = 1600; });
  await page.waitForTimeout(400);
  await page.keyboard.press('Home');
  await page.waitForTimeout(800);
  assert.ok((await shadow()).scrollTop < 4, `Home 没有回顶：${(await shadow()).scrollTop}`);

  // 左栏开关在文件列表头部，收起后留窄轨道。
  await page.evaluate(() => { const s = document.getElementById('intentflow-userscript-root').shadowRoot; s.querySelector('button[aria-label="收起文件导航"]')?.click(); });
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => !!document.getElementById('intentflow-userscript-root').shadowRoot.querySelector('button[aria-label="展开文件导航"]')), true, '收起后没有展开入口');
  await page.screenshot({ path: join(shots, 'sidebar-collapsed.png') });
  await page.locator('[aria-label="展开文件导航"]').click();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => !!document.getElementById('intentflow-userscript-root').shadowRoot.querySelector('button[aria-label="收起文件导航"]')), true, '没有恢复文件列表');

  // Review 面板：空态与有意见，1440 / 1100 / 深色。
  if (!(await page.evaluate(() => !!document.getElementById('intentflow-userscript-root').shadowRoot.querySelector('#review-panel')))) {
    await page.locator('[aria-label="面板开关"] [aria-label="评审信息"]').click();
    await page.waitForTimeout(300);
  }
  await page.screenshot({ path: join(shots, 'panel-empty-1440.png') });
  const composer = page.locator('textarea[placeholder^="写一条评审意见"]');
  await composer.click();
  await page.keyboard.insertText('needs a boundary check before the merge.');
  await page.getByRole('button', { name: '增加意见', exact: true }).click();
  await page.waitForTimeout(500);
  assert.ok(await page.locator('#review-panel').innerText().then((text) => text.includes('needs a boundary check')), '意见没有进面板');
  assert.ok(await page.locator('#review-panel').innerText().then((text) => text.includes('1 条意见')), '底部没有意见数');
  await page.screenshot({ path: join(shots, 'panel-comment-1440.png') });

  await page.setViewportSize({ width: 1100, height: 900 });
  await page.waitForTimeout(500);
  const narrow = await page.evaluate(() => {
    const s = document.getElementById('intentflow-userscript-root').shadowRoot;
    return { panel: !!s.querySelector('#review-panel'), overflow: s.querySelector('[class*="shell"]').scrollWidth - window.innerWidth };
  });
  assert.equal(narrow.panel, true, '1100px 下面板不见了');
  assert.ok(narrow.overflow <= 2, `1100px 横向溢出：${narrow.overflow}`);
  await page.screenshot({ path: join(shots, 'panel-1100.png') });

  await page.locator('[aria-label^="主题："]').click();
  await page.getByRole('menuitemradio', { name: '深色' }).click();
  await page.waitForTimeout(400);
  const theme = await page.evaluate(() => document.getElementById('intentflow-userscript-root').getAttribute('data-theme') ?? document.getElementById('intentflow-userscript-root').shadowRoot.host.getAttribute('data-theme'));
  assert.equal(theme, 'dark', `深色没有生效：${theme}`);
  await page.screenshot({ path: join(shots, 'panel-dark.png') });
  assert.deepEqual(errors, [], `页面报错：${errors.join('\n')}`);
  console.log(JSON.stringify({ toolbar: 'no files toggle', toTop: true, home: true, rail: true, panel: true, narrow, theme, screenshots: ['toolbar.png', 'toolbar-scrolled.png', 'sidebar-collapsed.png', 'panel-empty-1440.png', 'panel-comment-1440.png', 'panel-1100.png', 'panel-dark.png'] }, null, 2));
  console.log('ok: 侧栏开关、回到顶部、Review 面板、1100px、深色');
} finally {
  await browser.close();
}

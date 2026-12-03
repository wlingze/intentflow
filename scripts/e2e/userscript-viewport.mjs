// 在无外部网卡的网络命名空间运行。传入本地 userscript 与 #1056 补丁；不使用已打开的浏览器。
// NODE_PATH=<playwright 所在目录> node scripts/e2e/userscript-viewport.mjs BUNDLE PATCH [--baseline|--style-element]
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { networkInterfaces } from 'node:os';

assert(Object.values(networkInterfaces()).flat().every((net) => net.internal), '必须在隔离网络命名空间运行');
const { chromium } = createRequire(import.meta.url)('playwright');
const [bundlePath, patchPath, mode] = process.argv.slice(2);
const bundle = readFileSync(bundlePath, 'utf8');
const patch = readFileSync(patchPath, 'utf8');
const fileCount = (patch.match(/^diff --git /gm) || []).length;
assert.equal(fileCount, 124, '回归需要 #1056 的 124 文件补丁');
const url = 'https://github.com/offline/fixture/pull/1056'; // 此 origin 只用于 URL 匹配，所有请求由 route.fulfill 本地返回。
const html = `<!doctype html><meta charset="utf-8"><title>Offline viewport fixture</title>
<meta name="octolytics-dimension-repository_public" content="false">
<style id="fixture">html{overflow:auto}body{margin:0;height:1683px;overflow:clip}header{height:96px}nav{height:48px}ul{margin:0;display:flex;gap:20px;list-style:none}</style>
<header></header><nav><ul><li><a id="prs-files-anchor-tab" href="${url}/changes">Files changed</a></li></ul></nav>
<script type="application/json" data-target="react-app.embeddedData">{"payload":{"pullRequestsLayoutRoute":{"pullRequest":{"title":"Offline PR","baseBranch":"main","headBranch":"feature"}}}}</script>`;
const result = { version: bundle.match(/@version\s+(\S+)/)?.[1], sha256: createHash('sha256').update(bundle).digest('hex'), fileCount };
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || chromium.executablePath(), headless: true,
  args: ['--enable-automation', '--disable-background-networking', '--disable-extensions', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND'] });
const pages = () => browser.contexts().reduce((n, c) => n + c.pages().length, 0);
result.chromium = browser.version();
result.tabsBefore = pages();
try {
  const control = await browser.newBrowserCDPSession(); // pipe 只连本次 launch 的子进程。
  const cmd = await control.send('Browser.getBrowserCommandLine');
  result.tempProfile = cmd.arguments.find((a) => a.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length);
  assert(result.tempProfile?.startsWith(`${process.env.TMPDIR}/`) && existsSync(result.tempProfile));
  await control.detach();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, offline: true, serviceWorkers: 'block' });
  await context.route('**/*', (route) => {
    const request = route.request();
    const path = request.url().split('?')[0];
    if (request.method() !== 'GET') return route.abort();
    if (path === url || path === url + '/changes' || path === url + '/files') return route.fulfill({ contentType: 'text/html', body: html });
    if (path === url + '.diff') return route.fulfill({ contentType: 'text/plain', body: patch });
    if (path === url + '/page_data/threads' || path === url + '/page_data/conversation_comments') return route.fulfill({ json: { threads: [], items: [] } });
    return route.fulfill({ status: 404, body: '' });
  });
  await context.addInitScript(() => {
    window.GM_xmlhttpRequest = (opts) => {
      const controller = new AbortController();
      fetch(opts.url, { signal: controller.signal }).then(async (r) => opts.onload({ status: r.status, finalUrl: r.url, responseText: await r.text() })).catch(opts.onerror);
      return { abort: () => controller.abort() };
    };
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(url);
  if (mode === '--style-element') await page.evaluate(() => { delete ShadowRoot.prototype.adoptedStyleSheets; });
  await page.addScriptTag({ content: bundle });
  const tab = page.locator('[data-intentflow-tab]');
  const ready = () => page.waitForFunction(() => {
    const shadow = document.getElementById('intentflow-userscript-root')?.shadowRoot;
    return shadow?.querySelectorAll('[data-tree-path]').length === 124 && shadow.querySelector('[data-virtual-row] [data-source]');
  });
  const layout = () => page.evaluate(() => {
    const host = document.getElementById('intentflow-userscript-root');
    const scroll = host.shadowRoot.querySelector('[data-review-scroll]');
    const stage = scroll.parentElement;
    const box = (el) => ({ client: el.clientHeight, scroll: el.scrollHeight, y: el.getBoundingClientRect().y, overflow: getComputedStyle(el).overflowY });
    return { viewport: innerHeight, navBottom: document.querySelector('nav').getBoundingClientRect().bottom, host: box(host), stage: box(stage), scroll: box(scroll),
      stylePath: host.shadowRoot.querySelector('style') ? 'style-element' : 'adopted-sheet',
      pageY: scrollY, pageHeight: document.documentElement.scrollHeight, mountedFiles: scroll.querySelectorAll('[data-file]').length };
  });
  const check = (m) => {
    assert.equal(m.host.y, Math.max(0, m.navBottom));
    assert.equal(m.host.client + m.host.y, m.viewport);
    assert.equal(m.host.overflow, 'hidden');
    assert.equal(m.host.scroll, m.host.client);
    assert.equal(m.stage.scroll, m.stage.client);
    assert.equal(m.scroll.y + m.scroll.client, m.viewport);
    assert(m.scroll.client > m.viewport / 2 && m.scroll.scroll > m.scroll.client * 10, '只有 diff 正文应溢出');
    assert(m.mountedFiles > 0 && m.mountedFiles < fileCount, '不能一次堆叠全部卡片');
  };
  await tab.click();
  await ready();
  result.withPageStyles = await layout();
  // 模拟 GitHub 替换 head 中的注入样式。只移除页面样式，不改 host、Shadow DOM 或任何几何属性。
  await page.evaluate(() => document.querySelectorAll('head > style:not(#fixture)').forEach((s) => s.remove()));
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  result.withoutPageStyles = await layout();
  if (mode !== '--baseline') {
    check(result.withPageStyles);
    check(result.withoutPageStyles);
    assert.equal(result.withoutPageStyles.stylePath, mode === '--style-element' ? 'style-element' : 'adopted-sheet');
  }
  // 不采集补丁正文。记录露在吸顶卡头下方的首个行号，避免在空占位上滚动也算通过。
  const reading = () => page.evaluate(() => {
    const scope = document.getElementById('intentflow-userscript-root').shadowRoot;
    const s = scope.querySelector('[data-review-scroll]');
    const viewport = s.getBoundingClientRect();
    for (const row of s.querySelectorAll('[data-virtual-row]')) {
      const line = row.querySelector('[data-line]');
      if (!line) continue;
      const r = row.getBoundingClientRect(), card = row.closest('[data-file]');
      if (r.bottom <= Math.max(viewport.top, card.querySelector('header').getBoundingClientRect().bottom) || r.top >= viewport.bottom) continue;
      const index = [...scope.querySelectorAll('[data-tree-path]')].findIndex((el) => el.dataset.treePath === card.dataset.file);
      return [index + 1, Number(line.dataset.line)];
    }
    return null;
  });
  // 在正文上使用浏览器滚轮输入，不调用 scrollTo 来伪造成功。
  const wheel = async (delta) => {
    const r = await page.locator('[data-review-scroll]').boundingBox();
    await page.mouse.move(r.x + r.width / 2, Math.min(850, r.y + Math.min(200, r.height / 2)));
    await page.evaluate(() => {
      const s = document.getElementById('intentflow-userscript-root').shadowRoot.querySelector('[data-review-scroll]');
      const sample = () => [s.scrollTop, window.scrollY];
      const frames = [sample()];
      const tick = () => { frames.push(sample()); id = requestAnimationFrame(tick); };
      let id = requestAnimationFrame(tick);
      window.finishWheel = () => { cancelAnimationFrame(id); frames.push(sample()); return frames; };
    });
    await page.mouse.wheel(0, delta);
    // 连续采样覆盖滚轮处理和后续重排，避免只比较一帧的 scrollTop。
    await page.evaluate(() => new Promise((done) => { let left = 18; const next = () => --left ? requestAnimationFrame(next) : done(); requestAnimationFrame(next); }));
    const frames = await page.evaluate(() => window.finishWheel());
    const tops = frames.map(([top]) => top);
    const from = tops[0], to = tops.at(-1);
    return { delta, from, to, backwards: tops.slice(1).some((t, i) => (t - tops[i]) * Math.sign(delta) < -1), pageMoved: frames.some(([, y]) => y !== frames[0][1]) };
  };
  result.wheels = [];
  for (const delta of mode === '--baseline' ? [400] : [400, 400, 400, 400, 400, -400, -400, -400, -400, -400]) {
    const step = await wheel(delta);
    result.wheels.push(step);
    if (mode !== '--baseline') {
      assert(Math.abs(step.to - step.from - delta) <= 2, `滚动没有到达预期位置：${JSON.stringify(step)}`);
      assert(!step.backwards && !step.pageMoved, '不应回跳或滚动外层页面');
      step.firstVisibleLine = await reading();
      assert(step.firstVisibleLine, '滚动后视口中必须仍有可读的 diff 行');
    }
  }
  if (mode !== '--baseline') {
    assert(new Set(result.wheels.map((s) => String(s.firstVisibleLine))).size >= 5, '可见行应随滚轮推进');
    await page.setViewportSize({ width: 1440, height: 700 });
    await page.waitForFunction(() => document.getElementById('intentflow-userscript-root').getBoundingClientRect().bottom === innerHeight);
    result.resized = await layout();
    check(result.resized);
    // 滚动条拖到末尾也必须能看到页脚，而不是仅滚到 GitHub 页面底部。
    const scroll = page.locator('[data-review-scroll]');
    await scroll.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await page.waitForFunction(() => {
      const s = document.getElementById('intentflow-userscript-root').shadowRoot.querySelector('[data-review-scroll]');
      const files = s.querySelectorAll('[data-file]');
      const tree = s.getRootNode().querySelectorAll('[data-tree-path]');
      return files.length && tree[tree.length - 1].dataset.treePath === files[files.length - 1].dataset.file &&
        s.querySelector('footer').getBoundingClientRect().bottom <= s.getBoundingClientRect().bottom + 1;
    });
    result.bottom = await scroll.evaluate((el) => ({ top: el.scrollTop, max: el.scrollHeight - el.clientHeight, footerVisible: el.querySelector('footer').getBoundingClientRect().bottom > el.getBoundingClientRect().top, pageY: window.scrollY }));
    assert(result.bottom.footerVisible && Math.abs(result.bottom.max - result.bottom.top) <= 2 && !result.bottom.pageY);
    // 外页独立滚走 tab 栏时，宿主应能使用整个视口。
    await page.evaluate(() => window.scrollTo(0, 240));
    await page.waitForFunction(() => document.getElementById('intentflow-userscript-root').clientHeight === innerHeight);
    result.navOffscreen = await layout();
    check(result.navOffscreen);
  }
  assert.deepEqual(errors, []);
} finally {
  for (const c of browser.contexts()) await c.close();
  result.tabsAfter = pages();
  await browser.close(); // launch 的临时 user-data-dir 由 Playwright 在此删除。
  result.profileDeleted = Boolean(result.tempProfile) && !existsSync(result.tempProfile);
  console.log(JSON.stringify(result, null, 2));
  if (result.tempProfile) assert(result.profileDeleted, '临时 profile 未清除');
}

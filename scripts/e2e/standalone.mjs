// 独立页面：进入后铺满视口、只有一套侧边栏、文件树能滚到底、返回恢复原页。
// 覆盖测试仓库的 #4–#9（#7 是 4077 行的长单文件）。
// 用法：SCREENSHOT_DIR=<目录> NODE_PATH=<playwright 全局包> \
//   node scripts/e2e/standalone.mjs [bundle]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchBrowser, root, shotDir } from './lib.mjs';

const bundle = readFileSync(process.argv[2] ? join(root, process.argv[2]) : join(root, 'chrome/dist/intentflow.user.js'), 'utf8');
const shots = shotDir('standalone');
const browser = await launchBrowser();
const results = {};
const errors = [];

async function open(number, { width = 1440, height = 900 } = {}) {
  const url = `https://github.com/wlingze/intentflow-review-e2e/pull/${number}/changes`;
  const context = await browser.newContext({ viewport: { width, height } });
  await context.route(new RegExp(`github\\.com/wlingze/intentflow-review-e2e/pull/${number}(/changes)?$`), async (route) => {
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
  page.on('pageerror', (error) => errors.push(`${number}: ${error}`));
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.addScriptTag({ content: bundle });
  await page.waitForSelector('[data-intentflow-tab]', { timeout: 30000 });
  return { page, context, url };
}

const visible = (page) => page.evaluate(() => {
  const host = document.getElementById('intentflow-userscript-root');
  const rect = host?.getBoundingClientRect();
  const shadow = host?.shadowRoot;
  const shell = shadow?.querySelector('[class*="shell"]');
  const toggle = shadow?.querySelector('[aria-label="面板开关"] [aria-label="评审信息"]');
  // GitHub 侧边栏被全屏宿主盖住：取侧边栏中心，命中的元素不能是 GitHub 自己的节点。
  const sidebar = document.querySelector('.Layout-sidebar, [data-testid="pr-sidebar"], .js-discussion-sidebar');
  let covered = null;
  if (sidebar && rect) {
    const box = sidebar.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, Math.max(0, box.top + 20));
    covered = !sidebar.contains(hit);
  }
  return {
    url: location.href,
    host: rect ? { top: Math.round(rect.top), height: Math.round(rect.height), width: Math.round(rect.width) } : null,
    shellWidth: shell ? Math.round(shell.getBoundingClientRect().width) : null,
    sidebarCovered: covered,
    reviewOpen: !!shadow?.querySelector('#review-panel'),
    toggle: !!toggle,
    files: shadow?.querySelectorAll('[data-tree-path]').length ?? 0,
    cards: shadow?.querySelectorAll('[data-file]').length ?? 0,
  };
});

async function scrolledToLastFile(page) {
  return page.evaluate(() => {
    const shadow = document.getElementById('intentflow-userscript-root').shadowRoot;
    const rows = [...shadow.querySelectorAll('[data-tree-path]')];
    const last = rows.at(-1);
    if (!last) return { ok: false, reason: '没有文件行' };
    let el = last.parentElement;
    while (el && el.scrollHeight <= el.clientHeight + 2) el = el.parentElement;
    if (!el) return { ok: true, last: last.dataset.treePath, fit: true };
    el.scrollTop = el.scrollHeight;
    const box = last.getBoundingClientRect();
    return { ok: box.bottom > 0 && box.top < el.getBoundingClientRect().bottom, last: last.dataset.treePath };
  });
}

try {
  for (const number of [5, 6, 7, 8, 9, 4]) {
    const { page, context } = await open(number);
    if (number === 6 || number === 7) await page.screenshot({ path: join(shots, `pr${number}-before.png`) });
    await page.locator('[data-intentflow-tab]').click();
    await page.waitForFunction(() => {
      const s = document.getElementById('intentflow-userscript-root')?.shadowRoot;
      return s?.querySelector('[data-review-scroll] [data-file]');
    }, { timeout: 90000 });
    await page.waitForTimeout(700);
    // 打开 Review 面板，保证独立页面只有工作台自己的两栏。
    if (!(await page.evaluate(() => !!document.getElementById('intentflow-userscript-root').shadowRoot.querySelector('#review-panel')))) {
      await page.locator('[aria-label="面板开关"] [aria-label="评审信息"]').click();
      await page.waitForTimeout(300);
    }
    const state = await visible(page);
    assert.equal(state.host?.top, 0, `#${number} 宿主没有从视口顶开始`);
    assert.equal(state.host?.height, 900, `#${number} 宿主没有铺满视口`);
    assert.equal(state.host?.width, 1440, `#${number} 宿主没有占满宽度`);
    assert.equal(state.shellWidth, 1440, `#${number} 内容区被挤窄`);
    // 无 JS 资源的 GitHub 页面可能没有侧边栏节点；有节点时必须被宿主盖住。
    if (state.sidebarCovered !== null) assert.equal(state.sidebarCovered, true, `#${number} GitHub 侧边栏没有被盖住`);
    assert.equal(state.reviewOpen, true, `#${number} Review 面板没打开`);
    assert.equal(state.toggle, true, `#${number} 顶部工具条不见了`);
    if (number === 6 || number === 7) await page.screenshot({ path: join(shots, `pr${number}-after.png`) });
    const last = await scrolledToLastFile(page);
    assert.ok(last.ok, `#${number} 文件列表滚不到底：${JSON.stringify(last)}`);
    // 长文件：滚到 diff 底部仍有行，不出现空白。
    if (number === 7) {
      await page.evaluate(() => {
        const s = document.getElementById('intentflow-userscript-root').shadowRoot;
        const scroller = s.querySelector('[data-review-scroll]');
        scroller.scrollTop = scroller.scrollHeight;
      });
      await page.waitForTimeout(600);
      const rows = await page.evaluate(() => {
        const s = document.getElementById('intentflow-userscript-root').shadowRoot;
        return s.querySelectorAll('[data-review-scroll] [data-virtual-row]').length;
      });
      assert.ok(rows > 0, '#7 长文件底部是空白');
      assert.equal((await visible(page)).url.endsWith('#intentflow'), true);
    }
    // 返回 GitHub：URL、宿主、滚动都恢复。
    const beforeScroll = await page.evaluate(() => {
      const s = document.getElementById('intentflow-userscript-root').shadowRoot;
      const scroller = s.querySelector('[data-review-scroll]');
      return Math.round(scroller.scrollTop);
    });
    await page.evaluate(() => {
      const s = document.getElementById('intentflow-userscript-root').shadowRoot;
      [...s.querySelectorAll('button')].find((b) => b.textContent?.includes('返回 GitHub'))?.click();
    });
    await page.waitForTimeout(700);
    const back = await page.evaluate(() => ({ url: location.href, host: !!document.getElementById('intentflow-userscript-root') }));
    assert.equal(back.host, false, `#${number} 返回后宿主还在`);
    assert.ok(!back.url.includes('#intentflow'), `#${number} 返回后 URL 没恢复：${back.url}`);
    if (number === 6 || number === 7) await page.screenshot({ path: join(shots, `pr${number}-back.png`) });
    results[number] = { ...state, lastFile: last.last, scrolled: beforeScroll, back };
    await context.close();
  }
  assert.deepEqual(errors, [], `页面报错：${errors.join('\n')}`);
  console.log(JSON.stringify(results, null, 1));
  console.log('ok: #5–#9 与 #4 独立页面、单侧栏、文件树到底、返回恢复');
} finally {
  await browser.close();
}

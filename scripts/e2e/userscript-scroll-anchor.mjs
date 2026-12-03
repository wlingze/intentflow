// 油猴脚本侧的折叠锚定：真实 PR 页面 + 真实 63 文件补丁，验证收起长文件后
// 视口停在下一个文件卡头；最后一个文件到底提示；「全部已读」视口不动。
// 用法：SCREENSHOT_DIR=<目录> NODE_PATH=<playwright 全局包> \
//   node scripts/e2e/userscript-scroll-anchor.mjs [bundle]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchBrowser, markLine, root, shotDir } from './lib.mjs';

const bundlePath = process.argv[2] ? join(root, process.argv[2]) : join(root, 'chrome/dist/intentflow.user.js');
const bundle = readFileSync(bundlePath, 'utf8');
const url = 'https://github.com/wlingze/intentflow-review-e2e/pull/4/changes';
const shots = shotDir('scroll');
const browser = await launchBrowser();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });

// 页面 CSP 会拦 addScriptTag；只去掉文档的 CSP，其余请求照旧。
await context.route(/github\.com\/wlingze\/intentflow-review-e2e\/pull\/4(\/changes)?$/, async (route) => {
  const response = await route.fetch();
  const headers = { ...response.headers() };
  delete headers['content-security-policy'];
  await route.fulfill({ response, headers });
});
// 真实油猴环境由扩展注入 GM_xmlhttpRequest；这里用 fetch 等价替代。
await context.addInitScript(() => {
  window.GM_xmlhttpRequest = (opts) => {
    const controller = new AbortController();
    fetch(opts.url, { signal: controller.signal, headers: opts.headers })
      .then(async (response) => opts.onload({ status: response.status, finalUrl: response.url, responseText: await response.text() }))
      .catch(opts.onerror);
    return { abort: () => controller.abort() };
  };
});

const page = await context.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(String(error)));
try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.addScriptTag({ content: bundle });
  await page.waitForSelector('[data-intentflow-tab]', { timeout: 30000 });
  await page.locator('[data-intentflow-tab]').click();
  await page.waitForFunction(() => {
    const shadow = document.getElementById('intentflow-userscript-root')?.shadowRoot;
    return shadow?.querySelectorAll('[data-tree-path]').length > 2 && shadow.querySelector('[data-review-scroll] [data-file]');
  }, { timeout: 90000 });
  await page.waitForTimeout(800);

  const geometry = () => page.evaluate(() => {
    const scroller = document.getElementById('intentflow-userscript-root').shadowRoot.querySelector('[data-review-scroll]');
    const bounds = scroller.getBoundingClientRect();
    return {
      top: Math.round(bounds.top),
      scrollTop: Math.round(scroller.scrollTop),
      scrollHeight: Math.round(scroller.scrollHeight),
      clientHeight: Math.round(scroller.clientHeight),
      cards: [...scroller.querySelectorAll('[data-file]')].map((card) => ({
        path: card.dataset.file,
        top: Math.round(card.getBoundingClientRect().top - bounds.top),
        height: Math.round(card.getBoundingClientRect().height),
        viewed: card.querySelector('header input[type="checkbox"]')?.checked ?? false,
      })),
    };
  });
  const scrollCardTo = async (path, offset) => {
    await page.evaluate(({ path: target, offset: y }) => {
      const scroller = document.getElementById('intentflow-userscript-root').shadowRoot.querySelector('[data-review-scroll]');
      const card = scroller.querySelector(`[data-file="${CSS.escape(target)}"]`);
      if (!card) return;
      scroller.scrollTop += card.getBoundingClientRect().top - scroller.getBoundingClientRect().top - y;
    }, { path, offset });
    await page.waitForTimeout(250);
  };
  const collapse = async (path) => {
    await page.evaluate((target) => {
      const shadow = document.getElementById('intentflow-userscript-root').shadowRoot;
      shadow.querySelector(`[data-file="${CSS.escape(target)}"] header input[type="checkbox"]`)?.click();
    }, path);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    await page.waitForTimeout(180);
  };
  const order = await page.evaluate(() => [...document.getElementById('intentflow-userscript-root').shadowRoot.querySelectorAll('[data-tree-path]')].map((element) => element.dataset.treePath));
  assert.equal(order.length, 63, '真实 PR 的文件数应为 63');

  const anchorOffset = 40;
  // 先滚到列表中段：长文件在顶部时无法再向上补偿 40px，锚点位置不可达。
  await page.evaluate(() => {
    const scroller = document.getElementById('intentflow-userscript-root').shadowRoot.querySelector('[data-review-scroll]');
    scroller.scrollTop = scroller.scrollHeight * 0.25;
  });
  await page.waitForTimeout(400);
  const longest = await page.evaluate(() => {
    const shadow = document.getElementById('intentflow-userscript-root').shadowRoot;
    return [...shadow.querySelectorAll('[data-file]')].map((card) => ({ path: card.dataset.file, height: card.scrollHeight })).sort((a, b) => b.height - a.height)[0].path;
  });
  await scrollCardTo(longest, anchorOffset);
  const before = await geometry();
  const start = before.cards.find((card) => card.path === longest);
  assert.ok(start, '没有定位到长文件');
  assert.equal(start.top, anchorOffset, '长文件没有对齐到锚点');
  const first = await markLine(page, before.top + anchorOffset, '下一个文件头部');
  await page.screenshot({ path: join(shots, 'userscript-anchor-before.png') });

  let current = longest;
  let previousTop = anchorOffset;
  const anchors = [];
  for (let step = 0; step < 3; step++) {
    const next = order[order.indexOf(current) + 1];
    assert.ok(next, '没有下一个文件');
    await collapse(current);
    const after = await geometry();
    const landed = after.cards.find((card) => card.path === next);
    assert.ok(landed, `第 ${step + 1} 次收起后下一个文件没有挂载：${next}`);
    assert.ok(Math.abs(landed.top - previousTop) <= 2, `第 ${step + 1} 次收起后视口漂移：${landed.top} vs ${previousTop}`);
    anchors.push({ collapsed: current, next, top: landed.top });
    previousTop = landed.top;
    current = next;
  }
  await markLine(page, before.top + previousTop, '下一个文件头部');
  await page.screenshot({ path: join(shots, 'userscript-anchor-after.png') });

  const last = order.at(-1);
  await page.evaluate(() => {
    const scroller = document.getElementById('intentflow-userscript-root').shadowRoot.querySelector('[data-review-scroll]');
    scroller.scrollTop = scroller.scrollHeight;
  });
  await page.waitForTimeout(450);
  await collapse(last);
  const bottom = await geometry();
  assert.ok(bottom.scrollTop + bottom.clientHeight >= bottom.scrollHeight - 4, `没有停在列表底部：${bottom.scrollTop}+${bottom.clientHeight} < ${bottom.scrollHeight}`);
  const toast = await page.evaluate(() => document.getElementById('intentflow-userscript-root').shadowRoot.querySelector('[role="status"]')?.textContent ?? '');
  assert.match(toast, /已到最后一个文件/, `缺少底部提示：${toast}`);

  await page.evaluate(() => { document.getElementById('intentflow-userscript-root').shadowRoot.querySelector('[data-review-scroll]').scrollTop = 0; });
  await page.waitForTimeout(300);
  const batchBefore = await geometry();
  const pinnedPath = batchBefore.cards.find((card) => card.top + card.height > 0)?.path;
  const pinnedTop = batchBefore.cards.find((card) => card.path === pinnedPath)?.top ?? 0;
  await page.evaluate(() => {
    const shadow = document.getElementById('intentflow-userscript-root').shadowRoot;
    [...shadow.querySelectorAll('button')].find((button) => button.textContent?.trim() === '全部已读')?.click();
  });
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await page.waitForTimeout(250);
  const batchAfter = await geometry();
  const pinned = batchAfter.cards.find((card) => card.path === pinnedPath);
  assert.ok(pinned, '批量收起后锚点文件没有挂载');
  assert.ok(Math.abs(pinned.top - pinnedTop) <= 2, `批量收起后视口漂移：${pinned.top} vs ${pinnedTop}`);
  assert.deepEqual(errors, [], `页面报错：${errors.join('\n')}`);

  console.log(JSON.stringify({ version: bundle.match(/@version\s+(\S+)/)?.[1], files: order.length, longest, anchors, bottom: { ...bottom, toast, last }, batch: { path: pinnedPath, before: pinnedTop, after: pinned.top }, first }, null, 2));
  console.log('ok: 油猴侧连续 3 次收起、最后一个文件、批量已读的锚定');
} finally {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await browser.close();
}

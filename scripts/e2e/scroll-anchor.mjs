// 折叠后的滚动锚定：收起长文件后，视口停在下一个文件的开头。
// 用法：SCREENSHOT_DIR=<目录> NODE_PATH=<playwright 全局包> \
//   node scripts/e2e/scroll-anchor.mjs [binary]
// 真实 PR 里有 60+ 个文件与超长文件；列表是虚拟滚动的，必须用真实布局验证。
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { launchBrowser, markLine, pullPatch, root, shotDir, startWorkbench } from './lib.mjs';

const binary = join(root, process.argv[2] || 'bin/intentflow');
const shots = shotDir('scroll');
const patch = await pullPatch('wlingze/intentflow-review-e2e', 4);
const server = await startWorkbench(binary, ['diff'], { positional: [patch] });
const browser = await launchBrowser();

const geometry = (page) => page.evaluate(() => {
  const scroller = document.querySelector('[data-review-scroll]');
  const bounds = scroller.getBoundingClientRect();
  const cards = [...scroller.querySelectorAll('[data-file]')].map((card) => ({
    path: card.dataset.file,
    top: Math.round(card.getBoundingClientRect().top - bounds.top),
    height: Math.round(card.getBoundingClientRect().height),
    viewed: card.querySelector('header input[type="checkbox"]')?.checked ?? false,
  }));
  return {
    scrollTop: Math.round(scroller.scrollTop),
    scrollHeight: Math.round(scroller.scrollHeight),
    clientHeight: Math.round(scroller.clientHeight),
    top: Math.round(bounds.top),
    cards,
  };
});

async function scrollCardTo(page, path, offset) {
  await page.evaluate(({ path: target, offset: y }) => {
    const scroller = document.querySelector('[data-review-scroll]');
    const card = scroller.querySelector(`[data-file="${CSS.escape(target)}"]`);
    if (!card) return;
    const bounds = scroller.getBoundingClientRect();
    scroller.scrollTop += card.getBoundingClientRect().top - bounds.top - y;
  }, { path, offset });
  await page.waitForTimeout(250);
}

async function collapseCard(page, path) {
  await page.evaluate((target) => {
    const card = document.querySelector(`[data-file="${CSS.escape(target)}"]`);
    card?.querySelector('header input[type="checkbox"]')?.click();
  }, path);
  // 两帧 + 一次高度收敛：锚定在校正后还应保持。
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await page.waitForTimeout(180);
}

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(`http://127.0.0.1:${server.port}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => document.querySelectorAll('[data-file]').length > 1, { timeout: 90000 });
  await page.waitForTimeout(600);

  // 找到最长的文件：连续收起 3 次，每次都停在下一个文件的开头。
  // 文件顺序从文件树读：树是完整列表，卡片是虚拟窗口。
  const anchorOffset = 40;
  const order = await page.evaluate(() => [...document.querySelectorAll('[data-tree-path]')].map((element) => element.dataset.treePath));
  const longest = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('[data-file]')];
    return cards.map((card) => ({ path: card.dataset.file, height: card.scrollHeight })).sort((a, b) => b.height - a.height)[0].path;
  });
  const longestIndex = order.indexOf(longest);
  assert.ok(longestIndex >= 0 && longestIndex < order.length - 1, '长文件应是完整列表里的非末尾文件');
  const nextPath = order[longestIndex + 1];
  await scrollCardTo(page, longest, anchorOffset);
  const before = await geometry(page);
  const index = before.cards.findIndex((card) => card.path === longest);
  assert.ok(index >= 0, '没有定位到长文件');
  assert.equal(before.cards[index].top, anchorOffset, '长文件没有对齐到锚点');
  await markLine(page, before.top + anchorOffset, '下一个文件头部');
  await page.screenshot({ path: join(shots, 'anchor-before.png') });

  let previousTop = anchorOffset;
  let current = longest;
  const anchors = [];
  for (let step = 0; step < 3; step++) {
    const state = await geometry(page);
    const target = state.cards.find((card) => card.path === current);
    assert.ok(target, `第 ${step + 1} 次收起前找不到当前文件：${current}`);
    const next = order[order.indexOf(current) + 1];
    assert.ok(next, '没有下一个文件');
    await collapseCard(page, current);
    const after = await geometry(page);
    const landed = after.cards.find((card) => card.path === next);
    assert.ok(landed, `第 ${step + 1} 次收起后下一个文件没有挂载：${next}`);
    assert.ok(Math.abs(landed.top - previousTop) <= 2, `第 ${step + 1} 次收起后视口漂移：${landed.top} vs ${previousTop}`);
    anchors.push({ collapsed: current, next, top: landed.top });
    previousTop = landed.top;
    current = next;
  }
  await markLine(page, before.top + previousTop, '下一个文件头部');
  await page.screenshot({ path: join(shots, 'anchor-after.png') });

  // 最后一个文件：滚到底部并提示。
  const last = { path: order.at(-1) };
  await scrollCardTo(page, last.path, 0);
  await page.evaluate(() => { document.querySelector('[data-review-scroll]').scrollTop = document.querySelector('[data-review-scroll]').scrollHeight; });
  await page.waitForTimeout(250);
  await collapseCard(page, last.path);
  const bottom = await geometry(page);
  assert.ok(bottom.scrollTop + bottom.clientHeight >= bottom.scrollHeight - 4, `没有停在列表底部：${bottom.scrollTop}+${bottom.clientHeight} < ${bottom.scrollHeight}`);
  const toast = await page.evaluate(() => document.querySelector('[role="status"]')?.textContent ?? '');
  const lastState = await page.evaluate((target) => {
    const scroller = document.querySelector('[data-review-scroll]');
    const card = scroller.querySelector(`[data-file="${CSS.escape(target)}"]`);
    return { checked: card?.querySelector('header input[type="checkbox"]')?.checked, height: card ? Math.round(card.getBoundingClientRect().height) : null };
  }, last.path);
  assert.match(toast, /已到最后一个文件/, `缺少底部提示：${toast}`);

  // 批量已读：视口保持不动，锚定当前可见的第一个文件。
  await page.evaluate(() => { document.querySelector('[data-review-scroll]').scrollTop = 0; });
  await page.waitForTimeout(300);
  const batchBefore = await geometry(page);
  const firstVisible = batchBefore.cards.find((card) => card.top + card.height > 0)?.path;
  const firstTop = batchBefore.cards.find((card) => card.path === firstVisible)?.top ?? 0;
  await page.getByRole('button', { name: '全部已读', exact: true }).click();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await page.waitForTimeout(250);
  const batchAfter = await geometry(page);
  const pinned = batchAfter.cards.find((card) => card.path === firstVisible);
  assert.ok(pinned, '批量收起后锚点文件没有挂载');
  assert.ok(Math.abs(pinned.top - firstTop) <= 2, `批量收起后视口漂移：${pinned.top} vs ${firstTop}`);

  assert.deepEqual(errors, [], `页面报错：${errors.join('\n')}`);
  console.log(JSON.stringify({
    longest,
    anchors,
    bottom: { scrollTop: bottom.scrollTop, scrollHeight: bottom.scrollHeight, clientHeight: bottom.clientHeight, last: last.path, height: lastState.height, toast },
    batch: { firstVisible, before: firstTop, after: pinned.top },
    screenshots: ['anchor-before.png', 'anchor-after.png'],
  }, null, 2));
  console.log('ok: 连续 3 次收起、最后一个文件、批量已读的锚定');
} finally {
  await browser.close();
  server.stop();
}

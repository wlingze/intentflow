// 上一处 / 下一处改动导航：真实 PR 上连续跳 5 次、首尾边界、折叠区跳转。
// 用法：SCREENSHOT_DIR=<目录> NODE_PATH=<playwright 全局包> node scripts/e2e/diffnav.mjs [binary]
// 真实布局与虚拟滚动只能这样验证；PR 补丁从 GitHub 现取。
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { launchBrowser, markLine, pullPatch, root, shotDir, startWorkbench } from './lib.mjs';

const binary = join(root, process.argv[2] || 'bin/intentflow');
const shots = shotDir('nav');
const patch = await pullPatch('wlingze/intentflow-review-e2e', 4);
const server = await startWorkbench(binary, ['diff'], { positional: [patch] });
const browser = await launchBrowser();

const readState = () => page.evaluate(() => ({
  counter: document.querySelector('[aria-label="改动导航"] > span')?.textContent ?? '',
}));
const clickNav = (page, direction) => page.evaluate((dir) => {
  document.querySelector(`[aria-label="代码改动"] button[aria-label="${dir === 'next' ? '下一处改动' : '上一处改动'}"]`)?.click();
}, direction);
const visible = (page) => page.evaluate(() => {
  const scroller = document.querySelector('[data-review-scroll]');
  const bounds = scroller.getBoundingClientRect();
  const head = document.querySelector('[data-hunk-current]');
  if (!head) return { head: false };
  const rect = head.getBoundingClientRect();
  return { head: true, inView: rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1, top: rect.top - bounds.top };
});

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(`http://127.0.0.1:${server.port}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => document.querySelectorAll('[data-hunk-head]').length > 0, { timeout: 90000 });
  await page.waitForTimeout(600);
  const readState = () => page.evaluate(() => ({
    counter: document.querySelector('[aria-label="改动导航"] > span')?.textContent ?? '',
  }));

  const total = await page.evaluate(() => {
    const text = document.querySelector('[aria-label="改动导航"] > span')?.textContent ?? '';
    return Number(text.split('/').at(-1).trim());
  });
  assert.ok(total > 10, `改动块太少（${total}），无法验证连续跳转`);

  // 1. 连续按「下一处」5 次，每次都必须落在改动块头上并可见。
  const counters = [];
  for (let step = 1; step <= 5; step++) {
    await clickNav(page, 'next');
    await page.waitForTimeout(180);
    const state = await readState();
    const expected = `${step} / ${total}`;
    assert.equal(state.counter, expected, `第 ${step} 次跳转计数错误`);
    const view = await visible(page);
    assert.ok(view.head && view.inView, `第 ${step} 次跳转后目标块头不在视口内：${JSON.stringify(view)}`);
    counters.push(state.counter);
  }
  const targetTop = (await visible(page)).top;
  await markLine(page, (await page.evaluate(() => document.querySelector('[data-review-scroll]').getBoundingClientRect().top + 100)), '目标行');
  await page.screenshot({ path: join(shots, 'nav-five-jumps.png') });

  // 2. 末端边界：停到最后一处，再按一次给出提示且不越界。
  for (let step = 0; step < total; step++) {
    const state = await readState();
    if (state.counter === `${total} / ${total}`) break;
    await clickNav(page, 'next');
    await page.waitForTimeout(40);
  }
  assert.equal((await readState()).counter, `${total} / ${total}`, '没有停在最后一处改动');
  const nextDisabled = await page.evaluate(() => document.querySelector('[aria-label="代码改动"] button[aria-label="下一处改动"]').disabled);
  assert.equal(nextDisabled, true, '最后一处时「下一处」应禁用');
  await page.keyboard.press('Alt+ArrowDown');
  await page.waitForTimeout(150);
  const endToast = await page.evaluate(() => document.querySelector('[role="status"]')?.textContent ?? '');
  assert.match(endToast, /已经是最后一处改动/, `末端提示错误：${endToast}`);
  assert.equal((await readState()).counter, `${total} / ${total}`, '末端越界');

  // 3. 首端边界：回到第一处，再按一次给出提示。
  for (let step = 0; step < total; step++) {
    if ((await readState()).counter === `1 / ${total}`) break;
    await clickNav(page, 'prev');
    await page.waitForTimeout(40);
  }
  assert.equal((await readState()).counter, `1 / ${total}`, '没有停在第一处改动');
  const prevDisabled = await page.evaluate(() => document.querySelector('[aria-label="代码改动"] button[aria-label="上一处改动"]').disabled);
  assert.equal(prevDisabled, true, '第一处时「上一处」应禁用');
  await page.keyboard.press('Alt+ArrowUp');
  await page.waitForTimeout(150);
  const startToast = await page.evaluate(() => document.querySelector('[role="status"]')?.textContent ?? '');
  assert.match(startToast, /已经是第一处改动/, `首端提示错误：${startToast}`);

  // 4. 折叠条：从折叠区中间跳到相邻改动，而不是只展开本区块。
  // 列表是虚拟滚动的，先滚动到一段折叠区，让它的折叠条挂载。
  const gap = await page.evaluate(async () => {
    const scroller = document.querySelector('[data-review-scroll]');
    const find = () => [...document.querySelectorAll('button')].find((button) => /^已折叠 \d+ 行/.test(button.textContent ?? ''));
    for (let step = 0; step < 160; step++) {
      const label = find();
      if (label) {
        label.scrollIntoView({ block: 'center' });
        return { hidden: label.textContent };
      }
      scroller.scrollTop += Math.max(800, Math.round(scroller.clientHeight * 3));
      await new Promise((done) => requestAnimationFrame(() => setTimeout(done, 70)));
    }
    return null;
  });
  assert.ok(gap, '真实 PR 上应至少有一段折叠区');
  await page.waitForTimeout(250);
  const beforeGap = await page.evaluate(() => {
    const label = [...document.querySelectorAll('button')].find((button) => /^已折叠 \d+ 行/.test(button.textContent ?? ''));
    const bar = label.parentElement;
    const head = document.querySelector('[data-hunk-current]');
    return { bar: bar.getBoundingClientRect().top, head: head?.getBoundingClientRect().top ?? null };
  });
  await page.evaluate(() => {
    const label = [...document.querySelectorAll('button')].find((button) => /^已折叠 \d+ 行/.test(button.textContent ?? ''));
    label.parentElement.querySelector('button[aria-label="下一处改动"]').click();
  });
  await page.waitForTimeout(220);
  const afterGap = await page.evaluate(() => {
    const scroller = document.querySelector('[data-review-scroll]');
    const bounds = scroller.getBoundingClientRect();
    // 目标行用琥珀色标记；块头可能被虚拟窗口裁掉，目标行必须可见。
    const line = document.querySelector('[class*="target"]');
    return {
      counter: document.querySelector('[aria-label="改动导航"] > span')?.textContent ?? '',
      visible: !!line && line.getBoundingClientRect().top >= bounds.top - 1 && line.getBoundingClientRect().bottom <= bounds.bottom + 1,
      top: line ? Math.round(line.getBoundingClientRect().top - bounds.top) : null,
    };
  });
  assert.ok(afterGap.visible, `折叠条「下一处」没有定位到目标行：${JSON.stringify(afterGap)}`);
  assert.match(afterGap.counter, /^\d+ \/ \d+$/, '折叠条跳转后计数没有更新');

  // 5. 折叠条「上一处」回到刚才的折叠区上方。
  await page.evaluate(() => {
    const label = [...document.querySelectorAll('button')].find((button) => /^已折叠 \d+ 行/.test(button.textContent ?? ''));
    label.scrollIntoView({ block: 'center' });
  });
  await page.waitForTimeout(150);
  await page.evaluate(() => {
    const label = [...document.querySelectorAll('button')].find((button) => /^已折叠 \d+ 行/.test(button.textContent ?? ''));
    label.parentElement.querySelector('button[aria-label="上一处改动"]').click();
  });
  await page.waitForTimeout(220);
  const afterGapUp = await page.evaluate(() => {
    const scroller = document.querySelector('[data-review-scroll]');
    const bounds = scroller.getBoundingClientRect();
    const line = document.querySelector('[class*="target"]');
    return { visible: !!line && line.getBoundingClientRect().top >= bounds.top - 1 && line.getBoundingClientRect().bottom <= bounds.bottom + 1 };
  });
  assert.ok(afterGapUp.visible, '折叠条「上一处」没有定位到目标行');

  assert.deepEqual(errors, [], `页面报错：${errors.join('\n')}`);
  console.log(JSON.stringify({
    total,
    counters,
    targetTop,
    gap: gap.hidden,
    gapDownTop: Math.round(beforeGap.bar),
    gapAfterTop: Math.round(afterGap.top ?? -1),
    screenshots: ['nav-five-jumps.png'],
  }, null, 2));
  console.log('ok: 导航连续 5 次、首尾边界、折叠区上下跳转');
} finally {
  await browser.close();
  server.stop();
}

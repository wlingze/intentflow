// 评论框里的按键不能出工作台：真实 PR 页 + 真油猴 bundle。
// 复现：Shadow DOM 把 keydown 的 target 重定位成宿主 div，GitHub 的
// 全局快捷键把评论里的 g/a/b 当成页面快捷键，整页跳到 /agents。
// 用法：SCREENSHOT_DIR=<目录> NODE_PATH=<playwright 全局包> \
//   node scripts/e2e/typing-guard.mjs [bundle]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchBrowser, root, shotDir } from './lib.mjs';

const bundlePath = process.argv[2] ? join(root, process.argv[2]) : join(root, 'chrome/dist/intentflow.user.js');
const bundle = readFileSync(bundlePath, 'utf8');
const url = 'https://github.com/wlingze/intentflow-review-e2e/pull/4/changes';
const shots = shotDir('typing');
const browser = await launchBrowser();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.route(/github\.com\/wlingze\/intentflow-review-e2e\/pull\/4(\/changes)?$/, async (route) => {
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
  // 模拟 GitHub 的 document 级快捷键：只统计冒泡到 document 的按键。
  window.__leaked = [];
  document.addEventListener('keydown', (event) => window.__leaked.push(event.key));
});
const page = await context.newPage();
const navigations = [];
page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) navigations.push(frame.url()); });
const errors = [];
page.on('pageerror', (error) => errors.push(String(error)));
const shadow = () => page.evaluate(() => {
  const root = document.getElementById('intentflow-userscript-root')?.shadowRoot;
  const active = root?.activeElement;
  return { url: location.href, tag: active?.tagName, label: active?.getAttribute?.('aria-label'), placeholder: active?.getAttribute?.('placeholder'), value: active?.value, leaked: window.__leaked.slice() };
});
const typeSlow = async (text) => {
  for (const ch of text) { await page.keyboard.type(ch); await page.waitForTimeout(320); }
};

try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.addScriptTag({ content: bundle });
  await page.waitForSelector('[data-intentflow-tab]', { timeout: 30000 });
  await page.locator('[data-intentflow-tab]').click();
  await page.waitForFunction(() => {
    const root = document.getElementById('intentflow-userscript-root')?.shadowRoot;
    return root?.querySelector('[data-review-scroll] [data-virtual-row] button[aria-label^="评论 "]');
  }, { timeout: 120000 });
  await page.waitForTimeout(600);
  await page.evaluate(() => {
    document.getElementById('intentflow-userscript-root').shadowRoot
      .querySelector('[data-review-scroll] [data-virtual-row] button[aria-label^="评论 "]').click();
  });
  await page.waitForTimeout(400);
  let state = await shadow();
  assert.equal(state.label, '行内评论', '行内评论框没有拿到焦点');
  await typeSlow('gab');
  state = await shadow();
  assert.equal(state.url, `${url}#intentflow`, `页面被快捷键带走了：${state.url}`);
  assert.equal(state.value, 'gab', `输入丢字：${state.value}`);
  assert.equal(state.tag, 'TEXTAREA', '输入过程中焦点丢了');
  assert.deepEqual(state.leaked.filter((key) => key.length === 1), [], `按键泄漏到 document：${state.leaked.join('')}`);
  await page.screenshot({ path: join(shots, 'inline-typed.png') });

  // 右侧 Review 面板的评论框走同一条容器拦截。
  const panelOpen = await page.evaluate(() => {
    const root = document.getElementById('intentflow-userscript-root').shadowRoot;
    return !!root.querySelector('textarea[placeholder^="写一条评审意见"]');
  });
  if (!panelOpen) await page.locator('[aria-label="面板开关"] [aria-label="评审信息"]').click();
  await page.waitForFunction(() => {
    const root = document.getElementById('intentflow-userscript-root')?.shadowRoot;
    return root?.querySelector('textarea[placeholder^="写一条评审意见"]');
  }, { timeout: 10000 });
  await page.evaluate(() => {
    const root = document.getElementById('intentflow-userscript-root').shadowRoot;
    root.querySelector('textarea[placeholder^="写一条评审意见"]').focus();
  });
  await typeSlow('ga');
  state = await shadow();
  assert.equal(state.url, `${url}#intentflow`, `侧栏评论框把页面带走了：${state.url}`);
  assert.equal(state.value, 'ga', `侧栏评论框丢字：${state.value}`);
  assert.deepEqual(state.leaked.filter((key) => key.length === 1), [], `侧栏按键泄漏：${state.leaked.join('')}`);
  await page.screenshot({ path: join(shots, 'panel-typed.png') });
  assert.deepEqual(errors, [], `页面报错：${errors.join('\n')}`);
  console.log(JSON.stringify({
    value: 'gab',
    panelValue: 'ga',
    leaked: state.leaked,
    navigations: [...new Set(navigations)],
    screenshots: ['inline-typed.png', 'panel-typed.png'],
  }, null, 2));
  console.log('ok: 行内与侧栏评论框逐字符输入不跳转、不丢字');
} finally {
  await browser.close();
}

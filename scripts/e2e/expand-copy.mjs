// 「展开全部」与「复制路径」：真实 PR（head raw）+ 本地 serve（payload 全文）。
// 用法：SCREENSHOT_DIR=<目录> NODE_PATH=<playwright 全局包> \
//   node scripts/e2e/expand-copy.mjs [bundle]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchBrowser, root, shotDir, startWorkbench } from './lib.mjs';

const bundle = readFileSync(process.argv[2] ? join(root, process.argv[2]) : join(root, 'chrome/dist/intentflow.user.js'), 'utf8');
const shots = shotDir('expand');
const binary = join(root, 'bin/intentflow');
const browser = await launchBrowser();

async function prPage({ blockRaw = false } = {}) {
  const url = 'https://github.com/wlingze/intentflow-review-e2e/pull/4/changes';
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route(/github\.com\/wlingze\/intentflow-review-e2e\/pull\/4(\/changes)?$/, async (route) => {
    const response = await route.fetch();
    const headers = { ...response.headers() };
    delete headers['content-security-policy'];
    await route.fulfill({ response, headers });
  });
  if (blockRaw) await context.route('**/raw/**', (route) => route.abort());
  await context.addInitScript((blocked) => {
    window.GM_xmlhttpRequest = (opts) => {
      const controller = new AbortController();
      fetch(opts.url, { signal: controller.signal, headers: opts.headers }).then(async (r) => opts.onload({ status: r.status, finalUrl: r.url, responseText: await r.text() })).catch(opts.onerror);
      return { abort: () => controller.abort() };
    };
    window.__copied = null;
    navigator.clipboard.writeText = async (text) => { window.__copied = text; };
    window.__blockRaw = blocked;
  }, blockRaw);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.addScriptTag({ content: bundle });
  await page.waitForSelector('[data-intentflow-tab]', { timeout: 30000 });
  await page.locator('[data-intentflow-tab]').click();
  await page.waitForFunction(() => {
    const s = document.getElementById('intentflow-userscript-root')?.shadowRoot;
    return s?.querySelectorAll('[data-tree-path]').length > 2;
  }, { timeout: 90000 });
  await page.evaluate(() => document.getElementById('intentflow-userscript-root').shadowRoot.querySelector('[data-tree-path="cmd/intentflow/main.go"]')?.click());
  await page.waitForFunction(() => {
    const s = document.getElementById('intentflow-userscript-root')?.shadowRoot;
    return s?.querySelector('[data-file="cmd/intentflow/main.go"] header button[aria-label^="复制路径"]');
  }, { timeout: 90000 });
  return { page, context, errors };
}

const cardState = (page) => page.evaluate(() => {
  const s = document.getElementById('intentflow-userscript-root').shadowRoot;
  const card = s.querySelector('[data-file="cmd/intentflow/main.go"]');
  return {
    gaps: card.querySelectorAll('div[class*="gap"]').length,
    buttons: [...card.querySelectorAll('header button')].map((b) => b.textContent?.trim()).filter(Boolean),
    hasTail: card.textContent?.includes('func displayPath(abs string) string {'),
    copied: window.__copied,
    error: card.querySelector('[role="alert"]')?.textContent ?? '',
  };
});

try {
  const { page, context, errors } = await prPage();
  assert.ok((await cardState(page)).gaps > 0, '主文件的 diff 应有折叠区');
  await page.evaluate(() => {
    const s = document.getElementById('intentflow-userscript-root').shadowRoot;
    [...s.querySelector('[data-file="cmd/intentflow/main.go"]').querySelectorAll('header button')].find((b) => b.textContent?.trim() === '展开全部')?.click();
  });
  await page.waitForFunction(() => {
    const s = document.getElementById('intentflow-userscript-root').shadowRoot;
    return [...s.querySelector('[data-file="cmd/intentflow/main.go"]').querySelectorAll('header button')].some((b) => b.textContent?.trim() === '收起');
  }, null, { timeout: 60000 });
  let state = await cardState(page);
  assert.equal(state.gaps, 0, '展开后不应再有折叠区');
  assert.ok(state.buttons.includes('复制路径'), '文件头应有复制路径');
  await page.screenshot({ path: join(shots, 'expanded.png') });
  // 文件尾部（patch 之外）也必须补出来。
  await page.evaluate(() => {
    const s = document.getElementById('intentflow-userscript-root').shadowRoot;
    const scroller = s.querySelector('[data-review-scroll]');
    const card = s.querySelector('[data-file="cmd/intentflow/main.go"]');
    scroller.scrollTop += card.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom - 300;
  });
  await page.waitForTimeout(900);
  state = await cardState(page);
  assert.ok(state.hasTail, '完整文件的尾部没有出现');
  await page.evaluate(() => {
    const s = document.getElementById('intentflow-userscript-root').shadowRoot;
    [...s.querySelector('[data-file="cmd/intentflow/main.go"]').querySelectorAll('header button')].find((b) => b.textContent?.trim() === '复制路径')?.click();
  });
  await page.waitForTimeout(300);
  state = await cardState(page);
  assert.equal(state.copied, 'cmd/intentflow/main.go', `剪贴板内容不对：${state.copied}`);
  assert.ok(state.buttons.includes('已复制'), '复制后应显示已复制');
  await page.screenshot({ path: join(shots, 'copy-path.png') });
  assert.deepEqual(errors, []);
  await context.close();

  // 原始文件读取失败：明确报错 + 重试可用。
  const failed = await prPage({ blockRaw: true });
  await failed.page.evaluate(() => {
    const s = document.getElementById('intentflow-userscript-root').shadowRoot;
    [...s.querySelector('[data-file="cmd/intentflow/main.go"]').querySelectorAll('header button')].find((b) => b.textContent?.trim() === '展开全部')?.click();
  });
  await failed.page.waitForFunction(() => {
    const s = document.getElementById('intentflow-userscript-root').shadowRoot;
    return s.querySelector('[data-file="cmd/intentflow/main.go"] [role="alert"]');
  }, null, { timeout: 30000 });
  const failedState = await cardState(failed.page);
  assert.match(failedState.error, /读取文件内容失败/);
  assert.ok((await failed.page.evaluate(() => {
    const s = document.getElementById('intentflow-userscript-root').shadowRoot;
    return [...s.querySelectorAll('[data-file="cmd/intentflow/main.go"] [role="alert"] button')].some((b) => b.textContent?.trim() === '重试');
  })), '失败态没有重试按钮');
  await failed.page.screenshot({ path: join(shots, 'expand-error.png') });
  await failed.context.close();

  // 本地 serve：payload 自带完整文件，不读 GitHub。
  const dir = '/mnt/data/cache/itf-e2e-local';
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const lines = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`);
  writeFileSync(join(dir, 'a.txt'), `${lines.join('\n')}\n`);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['add', 'a.txt'], { cwd: dir });
  execFileSync('git', ['-c', 'user.email=e2e@example.com', '-c', 'user.name=e2e', 'commit', '-qm', 'init'], { cwd: dir });
  lines[4] = 'line 5 changed';
  lines[29] = 'line 30 changed';
  writeFileSync(join(dir, 'a.txt'), `${lines.join('\n')}\n`);
  const server = await startWorkbench(binary, ['serve'], { cwd: dir });
  const local = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const localErrors = [];
  local.on('pageerror', (error) => localErrors.push(String(error)));
  await local.goto(`http://127.0.0.1:${server.port}`, { waitUntil: 'domcontentloaded' });
  await local.waitForFunction(() => document.querySelector('[data-file="a.txt"]'), { timeout: 30000 });
  const beforeLocal = await local.evaluate(() => document.querySelector('[data-file="a.txt"]').textContent.includes('line 1'));
  assert.equal(beforeLocal, false, '未展开时首行应在折叠区里');
  await local.evaluate(() => {
    const card = document.querySelector('[data-file="a.txt"]');
    [...card.querySelectorAll('header button')].find((b) => b.textContent?.trim() === '展开全部')?.click();
  });
  await local.waitForFunction(() => {
    const card = document.querySelector('[data-file="a.txt"]');
    return card?.textContent.includes('line 1') && card.textContent.includes('line 40');
  }, null, { timeout: 10000 });
  const localState = await local.evaluate(() => {
    const card = document.querySelector('[data-file="a.txt"]');
    return { tail: card.textContent.includes('line 40'), buttons: [...card.querySelectorAll('header button')].map((b) => b.textContent?.trim()).filter(Boolean) };
  });
  assert.ok(localState.tail, '本地文件尾部没有展开');
  assert.ok(localState.buttons.includes('收起'));
  await local.screenshot({ path: join(shots, 'local-serve.png') });
  assert.deepEqual(localErrors, []);
  await local.close();
  server.stop();

  console.log(JSON.stringify({ pr: state, failed: failedState.error, local: localState, screenshots: ['expanded.png', 'copy-path.png', 'expand-error.png', 'local-serve.png'] }, null, 2));
  console.log('ok: 展开完整文件（PR + 本地）、失败重试、复制路径');
} finally {
  await browser.close();
}

// 本地工作台没有 GitHub 目标，也没有 `review --wait` 的接收端：完成评审
// 面板底部应是「复制 / 复制并关闭」，复制内容与 Markdown 导出一致。
// 用法：NODE_PATH=<playwright 全局包> node scripts/e2e/local-copy.mjs [binary]
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, findChrome, root, startWorkbench } from './lib.mjs';

const binary = resolve(process.argv[2] || join(root, 'bin/intentflow'));
const before = join(root, 'scripts/e2e/fixtures/tree/before');
const after = join(root, 'scripts/e2e/fixtures/tree/after');
const timeout = (promise, ms, label) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(label)), ms)),
]);

if (!existsSync(binary)) throw new Error(`${binary} 不存在，先运行 make build`);

(async () => {
  const server = await startWorkbench(binary, ['--before', before, '--after', after]);
  const browser = await chromium.launch({ executablePath: findChrome(), args: ['--no-sandbox'] });
  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    // 「复制并关闭」会确认一次；e2e 直接同意。
    page.on('dialog', (dialog) => void dialog.accept());

    await page.goto(`http://127.0.0.1:${server.port}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.locator('[data-file] [data-line]').first().waitFor({ state: 'visible', timeout: 30000 });
    await page.getByRole('button', { name: '提交 Review' }).click();
    const menu = page.getByRole('dialog', { name: '完成评审' });
    await menu.waitFor({ state: 'visible', timeout: 30000 });

    assert.equal(await menu.getByRole('button', { name: '提交并关闭' }).count(), 0, '本地模式不应再有提交按钮');
    assert.equal(await menu.getByRole('button', { name: '复制并关闭' }).count(), 1, '缺少「复制并关闭」');
    const copy = menu.getByRole('button', { name: '复制', exact: true });
    assert.equal(await copy.count(), 1, '缺少「复制」');
    if (process.env.SCREENSHOT_DIR) {
      mkdirSync(process.env.SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: join(process.env.SCREENSHOT_DIR, 'local-copy-menu.png'), fullPage: false });
    }

    await copy.click();
    await page.getByRole('status').filter({ hasText: 'Markdown 已复制' }).waitFor({ timeout: 5000 });
    const markdown = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(markdown, /^# Review: /, '复制内容不是 Markdown 导出');
    assert.match(markdown, /仓库：/, '复制内容缺少仓库信息');
    assert.equal(await menu.isVisible(), true, '复制后不应关闭面板');

    const exited = new Promise((done) => server.child.on('exit', (code) => done(code)));
    await menu.getByRole('button', { name: '复制并关闭' }).click();
    const code = await timeout(exited, 15000, '复制并关闭后服务没有退出');
    assert.equal(code, 0, `服务退出码 ${code}: ${server.output()}`);
    await page.getByRole('heading', { name: '服务已关闭' }).waitFor({ timeout: 10000 });

    const relevant = errors.filter((message) => !message.includes('ERR_CONNECTION_REFUSED') && !message.includes('Scripts may close only'));
    assert.deepEqual(relevant, [], `页面报错: ${relevant.join('; ')}`);
    console.log('ok local copy menu → clipboard + shutdown');
  } finally {
    await browser.close();
    if (server.child.exitCode === null) server.stop();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});

// 启动更新提示：预置缓存让服务直接返回最新版本，验证提示与关闭。
// 用法：NODE_PATH=<playwright 全局包> node scripts/e2e/update.mjs [binary]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const binary = resolve(root, process.argv[2] || 'bin/intentflow');
const before = join(root, 'scripts/e2e/fixtures/tree/before');
const after = join(root, 'scripts/e2e/fixtures/tree/after');
const timeoutMs = 15000;

if (!existsSync(binary)) throw new Error(`${binary} 不存在，先运行 make build`);

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), '.cache', 'ms-playwright');
  if (!existsSync(root)) return undefined;
  const candidates = [];
  for (const entry of readdirSync(root)) {
    if (!entry.startsWith('chromium-')) continue;
    candidates.push(
      join(root, entry, 'chrome-linux64', 'chrome'),
      join(root, entry, 'chrome-linux', 'chrome'),
      join(root, entry, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
    );
  }
  return candidates.find((path) => existsSync(path));
}

function writeCache(cacheHome, latest) {
  const dir = join(cacheHome, 'intentflow');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'update-check.json'), JSON.stringify({
    checked_at: new Date().toISOString(),
    latest,
    url: `https://example.test/releases/${latest}`,
  }));
}

function startServer(cacheHome) {
  const env = { ...process.env, XDG_CACHE_HOME: cacheHome };
  delete env.INTENTFLOW_NO_UPDATE_CHECK;
  const child = spawn(binary, [
    '--before', before,
    '--after', after,
    '--host', '127.0.0.1',
    '--port', '0',
    '--no-open',
  ], { stdio: ['ignore', 'pipe', 'pipe'], env });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const exit = new Promise((resolveExit) => child.on('exit', (code, signal) => resolveExit({ code, signal })));
  const port = new Promise((resolvePort, rejectPort) => {
    const timer = setTimeout(() => rejectPort(new Error(`工作台启动超时:\n${output}`)), timeoutMs);
    const check = () => {
      const match = output.match(/端口:\s*(\d+)/);
      if (!match) return;
      clearTimeout(timer);
      resolvePort(Number(match[1]));
    };
    child.stdout.on('data', check);
    child.stderr.on('data', check);
  });
  return { child, port, exit };
}

async function stopServer(server) {
  server.child.kill('SIGTERM');
  const result = await Promise.race([
    server.exit,
    new Promise((resolveExit) => setTimeout(() => resolveExit({ timeout: true }), 5000)),
  ]);
  if (result.timeout) server.child.kill('SIGKILL');
}

(async () => {
  const cacheHome = mkdtempSync(join(tmpdir(), 'intentflow-update-'));
  const browser = await chromium.launch({ executablePath: findChrome(), args: ['--no-sandbox'] });
  try {
    writeCache(cacheHome, 'v9.9.9');
    let server = startServer(cacheHome);
    try {
      const port = await server.port;
      const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
      await page.route('https://api.github.com/repos/wlingze/intentflow/releases/tags/*', (route) => route.fulfill({
        json: { body: '- 评论框支持 Ctrl/Cmd + Enter\n- 更新提示改成标题旁的小标记\n- 第三行\n- 第四行\n- 第五行不显示' },
      }));
      await page.goto(`http://127.0.0.1:${port}`, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      const badge = page.locator('button[aria-label^="有新版本"]');
      await badge.waitFor({ state: 'visible', timeout: timeoutMs });
      assert.match(await badge.textContent() ?? '', /v9\.9\.9/, 'badge text');
      // 小标记不能把顶栏撑高（--top-h 是 64px）。
      const topHeight = await page.locator('header').first().evaluate((el) => Math.round(el.getBoundingClientRect().height));
      assert.equal(topHeight, 64, `顶栏高度变了：${topHeight}px`);
      await badge.click();
      const panel = page.locator('[role="dialog"][aria-label="版本更新"]');
      await panel.waitFor({ state: 'visible', timeout: 5000 });
      const panelText = await panel.textContent();
      assert.match(panelText ?? '', /v9\.9\.9/, `panel text = ${panelText}`);
      assert.match(panelText ?? '', /评论框支持/, '面板缺少更新说明摘要');
      assert.equal(await panel.locator('li').count(), 4, '摘要只保留 4 行');
      assert.equal(
        await panel.getByRole('link', { name: '查看完整更新说明' }).getAttribute('href'),
        'https://example.test/releases/v9.9.9',
      );
      assert.equal(
        await panel.getByRole('link', { name: '立即更新' }).getAttribute('href'),
        'https://example.test/releases/v9.9.9',
      );
      await panel.getByRole('button', { name: '不再提示这个版本' }).click();
      await badge.waitFor({ state: 'detached', timeout: 5000 });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(800);
      assert.equal(await page.locator('button[aria-label^="有新版本"]').count(), 0, 'dismissed badge returned after reload');
      await page.close();
    } finally {
      await stopServer(server);
    }

    // 缓存版本不比当前版本新：提示条完全不出现。
    writeCache(cacheHome, 'v0.0.1');
    server = startServer(cacheHome);
    try {
      const port = await server.port;
      const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
      await page.goto(`http://127.0.0.1:${port}`, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      await page.locator('[data-file]').first().waitFor({ state: 'attached', timeout: timeoutMs });
      await page.waitForTimeout(800);
      assert.equal(await page.locator('button[aria-label^="有新版本"]').count(), 0, 'badge shown without a newer release');
      await page.close();
    } finally {
      await stopServer(server);
    }
    console.log('update badge: ok');
  } finally {
    await browser.close();
    rmSync(cacheHome, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });

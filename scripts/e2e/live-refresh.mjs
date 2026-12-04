// 本地实时刷新：worktree 改动自动出现在 default 范围；二进制被重新构建后
// 服务 exec 成新版本，页面按 build id 自动重载。
// 用法：NODE_PATH=<playwright 全局包> node scripts/e2e/live-refresh.mjs [binary]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, findChrome, root, startWorkbench } from './lib.mjs';

const binary = resolve(process.argv[2] || join(root, 'bin/intentflow'));
const work = process.env.INTENTFLOW_E2E_DIR || '/mnt/data/cache/intentflow-e2e';
const timeout = (promise, ms, label) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(label)), ms)),
]);

if (!existsSync(binary)) throw new Error(`${binary} 不存在，先运行 make build`);

function git(repo, ...args) {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
}

// 和 go build 一样先写临时文件再 rename：直接覆盖运行中的文件会 ETXTBSY。
function replaceBinary(source, target) {
  const temp = `${target}.new`;
  copyFileSync(source, temp);
  chmodSync(temp, 0o755);
  renameSync(temp, target);
}

function tempRepo() {
  mkdirSync(work, { recursive: true });
  const dir = mkdtempSync(join(work, 'live-'));
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'e2e@example.com');
  git(repo, 'config', 'user.name', 'e2e');
  writeFileSync(join(repo, 'store.go'), 'package store\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'init');
  return { dir, repo };
}

(async () => {
  const { dir, repo } = tempRepo();
  // 从临时副本启动：覆盖副本等价于 scripts/build.sh 重写 bin/intentflow。
  const served = join(dir, 'intentflow');
  replaceBinary(binary, served);
  const server = await startWorkbench(served, ['serve', '-t', repo]);
  const browser = await chromium.launch({ executablePath: findChrome(), args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    let loads = 0;
    page.on('load', () => { loads += 1; });

    const url = `http://127.0.0.1:${server.port}/`;
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.locator('[data-shell]').waitFor({ state: 'visible', timeout: 30000 });
    const buildBefore = (await (await fetch(`${url}api/payload`)).json()).capabilities.build;

    // 1) 干净仓库默认停在「全部改动」；编辑后应自动切到 worktree。
    const start = Date.now();
    appendFileSync(join(repo, 'store.go'), 'func Find(name string) string { return name }\n');
    await page.locator('[data-file]').filter({ hasText: 'store.go' }).first().waitFor({ state: 'visible', timeout: 15000 });
    const elapsed = Date.now() - start;
    await page.getByRole('status').filter({ hasText: '已切到「未提交的改动」' }).waitFor({ timeout: 5000 });
    assert.ok(await page.getByText('func Find(name string) string').first().isVisible(), '编辑内容没有显示');
    // 本机常态 1–3s；主机 IO 繁忙时见过 5.8s，阈值放宽到 10s。
    assert.ok(elapsed < 10000, `刷新耗时 ${elapsed}ms，超过 10s`);
    if (process.env.SCREENSHOT_DIR) {
      mkdirSync(process.env.SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: join(process.env.SCREENSHOT_DIR, 'live-refresh.png'), fullPage: false });
    }

    // 2) 覆盖正在运行的二进制：服务重启，页面自动重载。
    const reloaded = new Promise((resolveLoad) => {
      const before = loads;
      const check = () => (loads > before ? resolveLoad() : setTimeout(check, 100));
      check();
    });
    replaceBinary(binary, served);
    await timeout(reloaded, 25000, '二进制变化后页面没有自动重载');
    await page.locator('[data-shell]').waitFor({ state: 'visible', timeout: 15000 });
    const buildAfter = (await (await fetch(`${url}api/payload`)).json()).capabilities.build;
    assert.notEqual(buildAfter, buildBefore, '服务重启后 build id 没有变化');
    assert.equal(server.child.exitCode, null, '服务重启后进程不应退出');

    const relevant = errors.filter((message) => !message.includes('ERR_INCOMPLETE_CHUNKED_ENCODING'));
    assert.deepEqual(relevant, [], `页面报错: ${relevant.join('; ')}`);
    console.log('ok live refresh', JSON.stringify({ worktreeMs: elapsed, reloads: loads - 1, buildBefore, buildAfter }));
  } finally {
    await browser.close();
    if (server.child.exitCode === null) server.stop();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});

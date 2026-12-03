// 端到端脚本的公共启动器：Playwright 定位、工作台进程、真实 PR 补丁。
// 这些检查依赖真实布局与滚动，单元测试覆盖不到。
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
export const { chromium } = require('playwright');

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

// 找到已安装的 Chromium：先看 CHROME_PATH，再找 Playwright 的缓存目录。
export function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const browsers = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), '.cache', 'ms-playwright');
  if (!existsSync(browsers)) return undefined;
  const candidates = [];
  for (const entry of readdirSync(browsers)) {
    if (!entry.startsWith('chromium-')) continue;
    candidates.push(
      join(browsers, entry, 'chrome-linux64', 'chrome'),
      join(browsers, entry, 'chrome-linux', 'chrome'),
      join(browsers, entry, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
    );
  }
  return candidates.find((path) => existsSync(path));
}

export function launchBrowser() {
  return chromium.launch({ executablePath: findChrome(), args: ['--no-sandbox'] });
}

/** 截图目录必须显式给出：报告与截图不写进仓库。 */
export function shotDir(name) {
  const base = process.env.SCREENSHOT_DIR;
  if (!base) throw new Error('设置 SCREENSHOT_DIR 才会保存截图');
  const target = join(base, name);
  mkdirSync(target, { recursive: true });
  return target;
}

/**
 * 启动 intentflow 并等它打印随机端口。
 * Go 的 flag 在第一个位置参数后停止解析，所以补丁路径必须由 positional 传。
 */
export function startWorkbench(binary, args, { positional = [], timeout = 90000, cwd } = {}) {
  if (!existsSync(binary)) throw new Error(`${binary} 不存在，先运行 make build`);
  const child = spawn(binary, [...args, '--host', '127.0.0.1', '--port', '0', '--no-open', ...positional], {
    stdio: ['ignore', 'pipe', 'pipe'],
    cwd,
  });
  let output = '';
  let settled = false;
  return new Promise((resolveStart, rejectStart) => {
    const finish = (error, port) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) rejectStart(error);
      else resolveStart({ child, port, output: () => output, stop: () => child.kill('SIGTERM') });
    };
    const timer = setTimeout(() => finish(new Error(`工作台启动超时:\n${output}`)), timeout);
    const read = (chunk) => {
      output += chunk;
      const match = output.match(/端口:\s*(\d+)/) || output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (match) finish(null, Number(match[1]));
    };
    child.stdout.on('data', read);
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('exit', (code) => finish(new Error(`工作台退出 ${code}:\n${output}`)));
  });
}

/** 拉取真实 PR 的补丁到临时目录；没有网络时给出明确错误。 */
export async function pullPatch(repository, number) {
  const url = `https://github.com/${repository}/pull/${number}.diff`;
  let response;
  try {
    response = await fetch(url, { redirect: 'follow' });
  } catch (error) {
    throw new Error(`下载 ${url} 失败：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) throw new Error(`下载 ${url} 失败：HTTP ${response.status}`);
  const dir = mkdtempSync(join(tmpdir(), 'intentflow-e2e-'));
  const path = join(dir, `pr-${number}.diff`);
  writeFileSync(path, await response.text());
  return path;
}

/** 在页面上画一条定位线，截图里能标出锚点位置。 */
export async function markLine(page, top, label) {
  await page.evaluate(({ top: y, label: text }) => {
    const previous = document.getElementById('e2e-anchor');
    previous?.remove();
    const line = document.createElement('div');
    line.id = 'e2e-anchor';
    line.style.cssText = `position:fixed;left:0;right:0;top:${y}px;z-index:99999;height:0;border-top:2px dashed #ff2d55;pointer-events:none;`;
    const tag = document.createElement('span');
    tag.textContent = text;
    tag.style.cssText = 'position:absolute;right:12px;top:-18px;padding:1px 6px;border-radius:4px;background:#ff2d55;color:#fff;font:11px/1.5 ui-monospace,monospace;';
    line.append(tag);
    document.body.append(line);
  }, { top, label });
}

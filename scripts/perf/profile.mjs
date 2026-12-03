#!/usr/bin/env node
/**
 * CPU 采样：定位首屏与滚动的热点。只用于开发分析，不参与验收。
 * node scripts/perf/profile.mjs --target workbench|dirindex --fixture ... --bin ...
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const SELECTOR = { workbench: '[data-virtual-row]', dirindex: '[data-branch-row]' };

function args() {
  const out = { target: 'workbench', fixture: '', bin: '', cpu: 4, phase: 'load', out: '', dist: '' };
  const list = process.argv.slice(2);
  for (let index = 0; index < list.length; index++) {
    if (!list[index].startsWith('--')) continue;
    const key = list[index].slice(2);
    out[key] = ['cpu'].includes(key) ? Number(list[index + 1]) : list[index + 1];
    index++;
  }
  return out;
}

function findChrome() {
  const browsers = `${process.env.HOME}/.cache/ms-playwright`;
  for (const entry of readdirSync(browsers)) {
    if (!entry.startsWith('chromium-')) continue;
    for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
      const path = `${browsers}/${entry}/${sub}`;
      if (existsSync(path)) return path;
    }
  }
  return undefined;
}

async function startServer(bin, fixture, target, dist) {
  const list = target === 'workbench'
    ? ['serve', '--target', resolve(fixture, 'repo'), '--base', 'main', '--head', 'WORKTREE']
    : ['dirindex', '--dir', resolve(fixture)];
  if (dist) list.push('--dist', resolve(dist));
  const child = spawn(bin, [...list, '--host', '127.0.0.1', '--port', '0', '--no-open'], {
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, INTENTFLOW_NO_UPDATE_CHECK: '1' },
  });
  let output = '';
  return new Promise((resolveStart, reject) => {
    const timer = setTimeout(() => reject(new Error(output)), 120000);
    const read = (chunk) => {
      output += chunk;
      const match = output.match(/端口:\s*(\d+)/);
      if (!match) return;
      clearTimeout(timer);
      resolveStart({ child, port: Number(match[1]) });
    };
    child.stdout.on('data', read);
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('exit', (code) => reject(new Error(`exit ${code}\n${output}`)));
  });
}

function aggregate(profile) {
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  const self = new Map();
  for (let index = 0; index < profile.samples.length; index++) {
    const node = byId.get(profile.samples[index]);
    if (!node) continue;
    const frame = node.callFrame;
    const key = `${frame.functionName || '(anon)'} ${frame.url.split('/').pop()}:${frame.lineNumber + 1}`;
    self.set(key, (self.get(key) ?? 0) + (profile.timeDeltas[index] ?? 0));
  }
  return [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30)
    .map(([key, micros]) => `${(micros / 1000).toFixed(1).padStart(8)}ms  ${key}`);
}

async function main() {
  const opt = args();
  const server = await startServer(opt.bin, opt.fixture, opt.target, opt.dist);
  const browser = await chromium.launch({ executablePath: findChrome(), args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
  if (opt.target === 'dirindex') {
    for (;;) {
      const data = await (await fetch(`http://127.0.0.1:${server.port}/api/repos.json`)).json();
      if (!data.scanning && data.branches.length) break;
      await new Promise((next) => setTimeout(next, 250));
    }
  }
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: opt.cpu });
  await cdp.send('Profiler.start');
  await page.goto(`http://127.0.0.1:${server.port}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector(SELECTOR[opt.target], { timeout: 120000 });
  await page.waitForTimeout(600);
  if (opt.phase === 'scroll') {
    await page.evaluate(async (selector) => {
      const el = selector === 'document' ? document.scrollingElement : document.querySelector(selector);
      for (let index = 0; index < 120; index++) {
        el.scrollTop += 160;
        await new Promise((next) => requestAnimationFrame(next));
      }
    }, opt.target === 'dirindex' ? 'document' : '[data-review-scroll]');
  }
  const { profile } = await cdp.send('Profiler.stop');
  const text = aggregate(profile).join('\n');
  console.log(text);
  if (opt.out) { writeFileSync(resolve(opt.out), text + '\n'); writeFileSync(resolve(opt.out + '.json'), JSON.stringify(profile)); }
  await browser.close();
  server.child.kill('SIGTERM');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

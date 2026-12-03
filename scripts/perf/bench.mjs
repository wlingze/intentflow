#!/usr/bin/env node
/**
 * 渲染压测：目录主页（200 个项目）与工作台（4000+ 行 diff）。
 *
 * 用法：
 *   node scripts/perf/bench.mjs --target workbench --fixture /path/to/fixture \
 *     --bin bin/intentflow --runs 5 --cpu 4 --out /path/report.json
 *   node scripts/perf/bench.mjs --target dirindex --fixture /path/to/fixture \
 *     --bin bin/intentflow --runs 5 --cpu 4 --out /path/report.json
 *
 * 指标：首屏（首行进 DOM）、长任务、JS 堆、DOM 节点、传输字节、滚动帧
 * 间隔、布局/样式重算次数。每轮换新浏览器、关 HTTP 缓存、固定视口和
 * CPU 降速，结果是同条件对比，不代表用户机器的绝对值。
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), '../..');
const SELECTOR = {
  workbench: '[data-virtual-row]',
  dirindex: '[data-branch-row], div[role="table"] > div[role="row"]:not(:first-child)',
};
const SCROLL = {
  workbench: { selector: '[data-review-scroll]', step: 160, frames: 120 },
  dirindex: { selector: 'document', step: 220, frames: 120 },
};

function parseArgs(argv) {
  const out = { target: '', fixture: '', bin: '', runs: 5, cpu: 4, out: '', label: '', settle: 600, viewport: '1600x1000' };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const value = argv[index + 1];
    if (!key || value === undefined) continue;
    index++;
    if (key in out) out[key] = ['runs', 'cpu', 'settle'].includes(key) ? Number(value) : value;
  }
  return out;
}

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const browsers = process.env.PLAYWRIGHT_BROWSERS_PATH || `${process.env.HOME}/.cache/ms-playwright`;
  if (!existsSync(browsers)) return undefined;
  const candidates = [];
  for (const entry of readdirSync(browsers)) {
    if (!entry.startsWith('chromium-')) continue;
    candidates.push(`${browsers}/${entry}/chrome-linux64/chrome`, `${browsers}/${entry}/chrome-linux/chrome`);
  }
  return candidates.find((path) => existsSync(path));
}

function startServer(bin, args) {
  const child = spawn(bin, [...args, '--host', '127.0.0.1', '--port', '0', '--no-open'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, INTENTFLOW_NO_UPDATE_CHECK: '1' },
  });
  let output = '';
  return new Promise((resolveStart, reject) => {
    const timer = setTimeout(() => reject(new Error(`服务启动超时：\n${output}`)), 120000);
    const read = (chunk) => {
      output += chunk;
      const match = output.match(/端口:\s*(\d+)/);
      if (!match) return;
      clearTimeout(timer);
      resolveStart({ child, port: Number(match[1]), output: () => output });
    };
    child.stdout.on('data', read);
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`服务退出 ${code}：\n${output}`)); });
  });
}

async function waitForWarm(base) {
  const started = Date.now();
  for (;;) {
    const response = await fetch(`${base}/api/repos.json`).catch(() => null);
    if (response?.ok) {
      const data = await response.json();
      if (!data.scanning && Array.isArray(data.branches) && data.branches.length > 0) {
        return { warmMs: Date.now() - started, branches: data.branches.length };
      }
    }
    if (Date.now() - started > 180000) throw new Error('目录扫描超时');
    await new Promise((next) => setTimeout(next, 250));
  }
}

// 页面内初始化：长任务与首行时间。晚于测试开始的观察者也能拿到 buffered 长任务。
/* eslint-disable no-undef */
function initScript(selector) {
  const state = { longTasks: [], firstRow: 0 };
  window.__bench = state;
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) state.longTasks.push({ start: entry.startTime, duration: entry.duration });
    }).observe({ type: 'longtask', buffered: true });
  } catch { /* 浏览器不支持 */ }
  const check = () => {
    if (state.firstRow) return;
    if (!document.querySelector(selector)) return;
    state.firstRow = performance.now();
    try { performance.mark('bench:first-row'); } catch { /* 忽略 */ }
  };
  new MutationObserver(check).observe(document, { childList: true, subtree: true });
  // 自动刷新成功的 toast；才能把「改文件 → 首帧更新」的耗时量出来。
  new MutationObserver(() => {
    if (!state.refreshStart || state.refreshDone) return;
    const toast = document.querySelector('.ui-toast');
    if (toast && (toast.textContent || '').includes('检测到本地修改')) state.refreshDone = performance.now();
  }).observe(document, { childList: true, subtree: true, characterData: true });
  addEventListener('DOMContentLoaded', check);
  addEventListener('load', check);
}
/* eslint-enable no-undef */

function median(values) {
  const list = values.filter((value) => typeof value === 'number' && Number.isFinite(value)).sort((a, b) => a - b);
  if (!list.length) return null;
  return list[Math.floor(list.length / 2)];
}

function stats(values) {
  const list = values.filter((value) => typeof value === 'number' && Number.isFinite(value)).sort((a, b) => a - b);
  if (!list.length) return null;
  return { median: median(list), min: list[0], max: list.at(-1) };
}

async function metricsOf(cdp) {
  const { metrics } = await cdp.send('Performance.getMetrics');
  const map = Object.fromEntries(metrics.map((entry) => [entry.name, entry.value]));
  return {
    jsHeapMB: round(map.JSHeapUsedSize / 1048576),
    layoutCount: map.LayoutCount ?? 0,
    styleCount: map.RecalcStyleCount ?? 0,
    layoutMs: round((map.LayoutDuration ?? 0) * 1000),
    styleMs: round((map.RecalcStyleDuration ?? 0) * 1000),
    scriptMs: round((map.ScriptDuration ?? 0) * 1000),
    taskMs: round((map.TaskDuration ?? 0) * 1000),
  };
}

function round(value, digits = 1) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return value;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

async function measureOnce(browser, url, opts) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  if (opts.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: opts.cpu });
  await page.addInitScript(initScript, SELECTOR[opts.target]);

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForSelector(SELECTOR[opts.target], { state: 'attached', timeout: 120000 });
  await page.waitForTimeout(opts.settle);
  await cdp.send('HeapProfiler.enable');
  await cdp.send('HeapProfiler.collectGarbage');

  const loaded = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const paints = Object.fromEntries(performance.getEntriesByType('paint').map((entry) => [entry.name, entry.startTime]));
    const marks = Object.fromEntries(performance.getEntriesByType('mark').map((entry) => [entry.name, entry.startTime]));
    const resources = performance.getEntriesByType('resource').map((entry) => ({
      name: entry.name.split('/').pop(),
      type: entry.initiatorType,
      transfer: entry.transferSize,
      decoded: entry.decodedBodySize || entry.encodedBodySize,
    }));
    const bench = window.__bench ?? { longTasks: [], firstRow: 0 };
    return {
      ttfb: nav?.responseStart ?? 0,
      dcl: nav?.domContentLoadedEventEnd ?? 0,
      load: nav?.loadEventEnd ?? 0,
      fcp: paints['first-contentful-paint'] ?? 0,
      firstRow: bench.firstRow,
      longTasks: bench.longTasks,
      marks,
      resources,
      nodes: document.querySelectorAll('*').length,
      rows: document.querySelectorAll('[data-virtual-row]').length,
      memory: performance.memory ? performance.memory.usedJSHeapSize / 1048576 : null,
    };
  });
  const before = await metricsOf(cdp);
  const beat = Date.now();
  const scroll = await page.evaluate(async ({ selector, step, frames }) => {
    const target = selector === 'document' ? document.scrollingElement : document.querySelector(selector);
    if (!target) return null;
    target.scrollTop = 0;
    await new Promise((next) => requestAnimationFrame(next));
    const samples = [];
    let longTasksBefore = window.__bench ? window.__bench.longTasks.length : 0;
    let last = performance.now();
    for (let index = 0; index < frames; index++) {
      target.scrollTop += step;
      await new Promise((next) => requestAnimationFrame(next));
      const now = performance.now();
      samples.push(now - last);
      last = now;
    }
    const all = window.__bench ? window.__bench.longTasks : [];
    return {
      samples,
      longTasks: all.slice(longTasksBefore),
      scrollTop: target.scrollTop,
      scrollHeight: target.scrollHeight,
    };
  }, SCROLL[opts.target]);
  const scrollMs = Date.now() - beat;
  const after = await metricsOf(cdp);

  // 改动一个文件 → 看自动刷新是否重拉全量、首帧多久。只在 workbench 量。
  // 304 不会弹 toast，所以完成时刻以网络响应为准，再等 DOM 稳定。
  // 两次刷新：内容改变（200）与内容不变只有 mtime 改变（304）。
  let refresh = null;
  if (opts.target === 'workbench') {
    const file = resolve(opts.fixture, 'repo', 'zz_refresh.txt');
    const trigger = async (content) => {
      const answered = page.waitForResponse((response) => response.url().includes('payload.json'), { timeout: 60000 }).catch(() => null);
      await page.evaluate(() => { window.__bench.refreshStart = performance.now(); window.__bench.refreshDone = 0; });
      const started = Date.now();
      writeFileSync(file, content);
      const response = await answered;
      const responseMs = Date.now() - started;
      await page.waitForTimeout(700);
      const data = await page.evaluate(() => {
        const entries = performance.getEntriesByType('resource').filter((entry) => entry.name.includes('payload.json'));
        const last = entries.at(-1);
        const tasks = (window.__bench.longTasks || []).filter((entry) => entry.start >= window.__bench.refreshStart);
        return {
          refreshMs: window.__bench.refreshDone ? window.__bench.refreshDone - window.__bench.refreshStart : null,
          payloadKB: last ? last.transferSize / 1024 : null,
          payloadDecodedKB: last ? (last.decodedBodySize || last.encodedBodySize) / 1024 : null,
          payloadRequests: entries.length,
          longTasksMs: tasks.reduce((sum, entry) => sum + entry.duration, 0),
          longTasksMaxMs: Math.max(0, ...tasks.map((entry) => entry.duration)),
        };
      });
      data.status = response ? response.status() : 0;
      data.responseMs = responseMs;
      return data;
    };
    const marker = `refresh-${Date.now()}-${Math.floor(Math.random() * 1e6)}\n`;
    const changed = await trigger(marker);
    // 内容完全相同，只有 mtime 变化：watcher 仍会触发，但 ETag 应回 304。
    await new Promise((next) => setTimeout(next, 20));
    const same = await trigger(marker);
    refresh = { changed, same };
    await page.waitForTimeout(1200);
  }
  // 交互时延：除了双 rAF（含一帧等待，约 33ms 地板），再记「提交到 DOM
  // 变化」的时刻；后者才反映 React 渲染本身的耗时。
  const interactions = opts.target === 'dirindex' ? await page.evaluate(async () => {
    const result = { pageSwitch: [], pageSwitchApply: [], filter: [], filterApply: [], filterRows: [] };
    const rowCount = () => document.querySelectorAll('div[role="table"] [role="row"]').length - 1;
    const buttons = [...document.querySelectorAll('button')];
    const next = buttons.find((button) => button.textContent?.includes('下一页'));
    const prev = buttons.find((button) => button.textContent?.includes('上一页'));
    const rowsHost = () => document.querySelector('[data-branch-row]')?.parentElement
      ?? document.querySelector('div[role="table"]');
    const observe = () => {
      let first = 0;
      const host = rowsHost();
      const observer = host ? new MutationObserver(() => { if (!first) first = performance.now(); }) : null;
      observer?.observe(host, { childList: true, subtree: true });
      return () => { observer?.disconnect(); return first; };
    };
    const applyOf = async (act) => {
      const start = performance.now();
      const stop = observe();
      act();
      await new Promise((next) => requestAnimationFrame(() => requestAnimationFrame(next)));
      const first = stop();
      return { wait: performance.now() - start, apply: first ? first - start : null };
    };
    if (next) {
      for (let index = 0; index < 4 && !next.disabled; index++) {
        const sample = await applyOf(() => next.click());
        result.pageSwitch.push(sample.wait);
        if (sample.apply !== null) result.pageSwitchApply.push(sample.apply);
      }
      for (let index = 0; index < 4 && !prev.disabled; index++) {
        const sample = await applyOf(() => prev.click());
        result.pageSwitch.push(sample.wait);
        if (sample.apply !== null) result.pageSwitchApply.push(sample.apply);
      }
    }
    const input = document.querySelector('input[type="search"]');
    if (input) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const words = ['p', 'pr', 'pro', 'proj', 'project', 'project-0', 'project-01', 'project-001'];
      for (const word of words) {
        const sample = await applyOf(() => {
          setter.call(input, word);
          input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        result.filter.push(sample.wait);
        if (sample.apply !== null) result.filterApply.push(sample.apply);
        result.filterRows.push(rowCount());
      }
    }
    return result;
  }) : null;
  await context.close();
  const frameSamples = scroll?.samples ?? [];
  const frameMean = frameSamples.length ? frameSamples.reduce((sum, value) => sum + value, 0) / frameSamples.length : 0;
  const sortedFrames = [...frameSamples].sort((a, b) => a - b);
  const longInScroll = scroll?.longTasks ?? [];
  const resources = loaded.resources;
  const byType = (type) => resources.filter((entry) => entry.type === type).reduce((sum, entry) => sum + (entry.transfer || 0), 0);
  const byExt = (ext) => resources.filter((entry) => entry.name.endsWith(ext)).reduce((sum, entry) => sum + (entry.transfer || 0), 0);
  return {
    firstRowMs: round(loaded.firstRow),
    marks: Object.fromEntries(Object.entries(loaded.marks).map(([name, value]) => [name, round(value)])),
    ttfbMs: round(loaded.ttfb),
    dclMs: round(loaded.dcl),
    loadMs: round(loaded.load, 0),
    fcpMs: round(loaded.fcp),
    longTasks: {
      count: loaded.longTasks.length,
      totalMs: round(loaded.longTasks.reduce((sum, entry) => sum + entry.duration, 0)),
      maxMs: round(Math.max(0, ...loaded.longTasks.map((entry) => entry.duration))),
      list: loaded.longTasks.map((entry) => [round(entry.start), round(entry.duration)]),
    },
    nodes: loaded.nodes,
    heapMB: round(loaded.memory ?? before.jsHeapMB),
    heapAfterLoadMB: round(before.jsHeapMB),
    heapAfterScrollMB: round(after.jsHeapMB),
    layoutCountLoad: before.layoutCount,
    styleCountLoad: before.styleCount,
    layoutMsLoad: before.layoutMs,
    styleMsLoad: before.styleMs,
    scriptMsLoad: before.scriptMs,
    taskMsLoad: before.taskMs,
    layoutDuringScroll: round(after.layoutCount - before.layoutCount, 0),
    styleDuringScroll: round(after.styleCount - before.styleCount, 0),
    layoutMsDuringScroll: round(after.layoutMs - before.layoutMs),
    styleMsDuringScroll: round(after.styleMs - before.styleMs),
    scriptMsDuringScroll: round(after.scriptMs - before.scriptMs),
    taskMsDuringScroll: round(after.taskMs - before.taskMs),
    scroll: frameSamples.length ? {
      frames: frameSamples.length,
      fps: round(1000 / frameMean),
      p50FrameMs: round(median(sortedFrames)),
      p95FrameMs: round(sortedFrames[Math.floor(sortedFrames.length * 0.95)]),
      maxFrameMs: round(sortedFrames.at(-1)),
      longFrames: sortedFrames.filter((value) => value > 33.4).length,
      longTasks: longInScroll.length,
      longTasksMs: round(longInScroll.reduce((sum, entry) => sum + entry.duration, 0)),
      longTasksList: longInScroll.map((entry) => [round(entry.start), round(entry.duration)]),
      scrollMs,
      rows: loaded.rows,
    } : null,
    transfer: {
      totalKB: round(resources.reduce((sum, entry) => sum + (entry.transfer || 0), 0) / 1024),
      jsKB: round(byExt('.js') / 1024),
      cssKB: round(byExt('.css') / 1024),
      fetchKB: round(byType('fetch') / 1024),
      requests: resources.length,
      top: [...resources].sort((a, b) => (b.transfer || 0) - (a.transfer || 0)).slice(0, 8)
        .map((entry) => ({ name: entry.name, KB: round((entry.transfer || 0) / 1024), decodedKB: round((entry.decoded || 0) / 1024) })),
    },
    interactions: interactions ? {
      pageSwitchMs: median(interactions.pageSwitch),
      pageSwitchApplyMs: median(interactions.pageSwitchApply),
      filterMs: median(interactions.filter),
      filterApplyMs: median(interactions.filterApply),
      pageSwitchSamples: interactions.pageSwitch,
      filterSamples: interactions.filter,
      filterRows: interactions.filterRows,
    } : null,
    refresh: refresh ? {
      changed: {
        status: refresh.changed.status,
        responseMs: refresh.changed.responseMs,
        payloadKB: round(refresh.changed.payloadKB),
        payloadDecodedKB: round(refresh.changed.payloadDecodedKB),
        longTasksMaxMs: round(refresh.changed.longTasksMaxMs),
      },
      same: {
        status: refresh.same.status,
        responseMs: refresh.same.responseMs,
        payloadKB: round(refresh.same.payloadKB),
        payloadDecodedKB: round(refresh.same.payloadDecodedKB),
        longTasksMaxMs: round(refresh.same.longTasksMaxMs),
      },
    } : null,
  };
}

function summarize(runs) {
  const keys = Object.keys(runs[0]);
  const out = {};
  for (const key of keys) {
    const value = runs[0][key];
    if (typeof value === 'number') {
      out[key] = stats(runs.map((run) => run[key]));
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      out[key] = summarizeObject(runs.map((run) => run[key]));
    }
  }
  return out;
}

function summarizeObject(values) {
  const out = {};
  const keys = Object.keys(values[0] ?? {});
  for (const key of keys) {
    const list = values.map((value) => value?.[key]);
    if (list.every((value) => typeof value === 'number')) out[key] = stats(list);
    else if (list.every((value) => value && typeof value === 'object' && !Array.isArray(value))) out[key] = summarizeObject(list);
  }
  return out;
}

function printSummary(target, label, summary, conditions) {
  console.log(`\n== ${target} · ${label || 'run'} ==`);
  console.log(`条件：${conditions}`);
  console.log('指标'.padEnd(26), 'median'.padStart(10), 'min'.padStart(10), 'max'.padStart(10));
  const rows = [
    ['firstRowMs', 'firstRowMs'],
    ['fcpMs', 'fcpMs'],
    ['dclMs', 'dclMs'],
    ['loadMs', 'loadMs'],
    ['longTasks.count', 'longTasks.count'],
    ['longTasks.maxMs', 'longTasks.maxMs'],
    ['heapMB', 'heapMB'],
    ['nodes', 'nodes'],
    ['scroll.fps', 'scroll.fps'],
    ['scroll.p95FrameMs', 'scroll.p95FrameMs'],
    ['scroll.longFrames', 'scroll.longFrames'],
    ['scroll.longTasks', 'scroll.longTasks'],
    ['layoutDuringScroll', 'layoutDuringScroll'],
    ['styleDuringScroll', 'styleDuringScroll'],
    ['scriptMsDuringScroll', 'scriptMsDuringScroll'],
    ['taskMsDuringScroll', 'taskMsDuringScroll'],
    ['transfer.totalKB', 'transfer.totalKB'],
    ['transfer.jsKB', 'transfer.jsKB'],
    ['transfer.fetchKB', 'transfer.fetchKB'],
    ['refresh.changed.responseMs', 'refresh.changed.responseMs'],
    ['refresh.changed.payloadKB', 'refresh.changed.payloadKB'],
    ['refresh.same.responseMs', 'refresh.same.responseMs'],
    ['refresh.same.payloadKB', 'refresh.same.payloadKB'],
  ];
  for (const [name, path] of rows) {
    const value = path.split('.').reduce((node, part) => node?.[part], summary);
    if (!value || typeof value.median !== 'number') continue;
    console.log(name.padEnd(26), String(value.median).padStart(10), String(value.min).padStart(10), String(value.max).padStart(10));
  }
  const marks = summary.marks ?? {};
  const names = Object.keys(marks).filter((name) => marks[name] && typeof marks[name].median === 'number');
  if (names.length) console.log('marks:', names.map((name) => `${name}=${marks[name].median}`).join(' '));
  const inter = summary.interactions;
  if (inter?.pageSwitchMs?.median) {
    console.log(`pageSwitch wait=${inter.pageSwitchMs.median}ms apply=${inter.pageSwitchApplyMs?.median}ms filter wait=${inter.filterMs?.median}ms apply=${inter.filterApplyMs?.median}ms`);
  }}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!['workbench', 'dirindex'].includes(opts.target)) throw new Error('--target 必须是 workbench 或 dirindex');
  if (!opts.fixture) throw new Error('缺少 --fixture');
  if (!opts.bin) throw new Error('缺少 --bin');
  const bin = resolve(opts.bin);
  if (!existsSync(bin)) throw new Error(`${bin} 不存在，先运行 scripts/build.sh`);

  const args = opts.target === 'workbench'
    ? ['serve', '--target', resolve(opts.fixture, 'repo'), '--base', 'main', '--head', 'WORKTREE']
    : ['dirindex', '--dir', resolve(opts.fixture)];
  const server = await startServer(bin, args);
  const base = `http://127.0.0.1:${server.port}`;
  let warm = null;
  try {
    if (opts.target === 'dirindex') warm = await waitForWarm(base);
    const runs = [];
    const started = Date.now();
    for (let index = 0; index < opts.runs; index++) {
      const browser = await chromium.launch({
        executablePath: findChrome(),
        args: ['--no-sandbox', '--enable-precise-memory-info'],
      });
      try {
        const run = await measureOnce(browser, `${base}/`, opts);
        runs.push(run);
        console.log(`run ${index + 1}/${opts.runs}: firstRow=${run.firstRowMs}ms fps=${run.scroll?.fps} heap=${run.heapMB}MB js=${run.transfer.jsKB}KB`);
      } finally {
        await browser.close();
      }
    }
    const summary = summarize(runs);
    const conditions = `cpu=${opts.cpu}x viewport=${opts.viewport} runs=${opts.runs} cache=off settle=${opts.settle}ms${warm ? ` warm=${warm.warmMs}ms branches=${warm.branches}` : ''}`;
    printSummary(opts.target, opts.label, summary, conditions);
    if (opts.out) {
      mkdirSync(dirname(resolve(opts.out)), { recursive: true });
      writeFileSync(resolve(opts.out), JSON.stringify({
        target: opts.target, label: opts.label, conditions, bin, fixture: resolve(opts.fixture),
        warm, reproducibleMs: Date.now() - started, runs, summary,
      }, null, 2));
      console.log(`→ ${resolve(opts.out)}`);
    }
  } finally {
    server.child.kill('SIGTERM');
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

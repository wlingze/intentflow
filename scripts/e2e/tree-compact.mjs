// 文件树单链压缩：真实 PR 上 1440px / 1120px 的压缩前后对比。
// 用法：SCREENSHOT_DIR=<目录> NODE_PATH=<playwright 全局包> \
//   node scripts/e2e/tree-compact.mjs <after-binary> <before-binary>
// before 用 master 构建的二进制，after 用当前分支。
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { launchBrowser, pullPatch, root, shotDir, startWorkbench } from './lib.mjs';

const afterBinary = join(root, process.argv[2] || 'bin/intentflow');
const beforeBinary = process.argv[3];
if (!beforeBinary) throw new Error('用法：node scripts/e2e/tree-compact.mjs <after> <before>');
const shots = shotDir('tree');
const patch = await pullPatch('wlingze/intentflow-review-e2e', 4);
const browser = await launchBrowser();
const results = {};

async function openTree(page, port) {
  await page.goto(`http://127.0.0.1:${port}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => document.querySelectorAll('[data-tree-dir]').length > 0, { timeout: 90000 });
  await page.waitForTimeout(500);
  // 两种构建都展开全部目录，对比的是同一棵完整树。
  const opened = await page.evaluate(() => {
    const button = document.querySelector('button[aria-label="展开全部目录"]');
    if (button) { button.click(); return true; }
    const details = document.querySelector('[data-tree-dir]')?.closest('details');
    if (details && !details.open) { details.querySelector('summary')?.click(); return true; }
    return false;
  });
  assert.equal(opened, true, '目录没有展开');
  await page.waitForTimeout(600);
  return page.evaluate(() => [...document.querySelectorAll('[data-tree-dir]')].map((element) => ({
    path: element.dataset.treeDir,
    name: element.querySelector(':scope > span')?.textContent ?? '',
    depth: Number((getComputedStyle(element).paddingLeft || '0px').replace('px', '')),
  })));
}

try {
  for (const [label, binary] of [['before', beforeBinary], ['after', afterBinary]]) {
    const server = await startWorkbench(binary, ['diff'], { positional: [patch] });
    try {
      for (const width of [1440, 1120]) {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        const rows = await openTree(page, server.port);
        results[`${label}-${width}`] = rows;
        await page.locator('#file-sidebar').screenshot({ path: join(shots, `tree-${label}-${width}.png`) });
        await page.close();
      }
    } finally {
      server.stop();
    }
  }

  const compacted = (rows) => rows.filter((row) => row.name.includes('/'));
  assert.equal(compacted(results['before-1440']).length, 0, '压缩前不应出现合并路径');
  assert.ok(compacted(results['after-1440']).length > 0, '压缩后应出现单链合并行');
  assert.ok(compacted(results['after-1120']).length > 0, '窄屏压缩后也应出现合并行');

  // 路径拼接：合并行的 name 是相对父级的链，parent/name 必须等于 data-tree-dir。
  for (const row of compacted(results['after-1440'])) {
    const parent = results['after-1440'].find((candidate) => candidate.path !== row.path && row.path.startsWith(`${candidate.path}/`) && candidate.depth === row.depth - 12);
    if (!parent) continue;
    assert.equal(`${parent.path}/${row.name}`, row.path, `压缩链路径拼接错误：${parent.path} + ${row.name}`);
  }
  assert.ok(results['after-1440'].length < results['before-1440'].length, '压缩后目录行数应减少');
  console.log(JSON.stringify({
    beforeRows: results['before-1440'].length,
    afterRows: results['after-1440'].length,
    compacted: compacted(results['after-1440']).map((row) => row.path).slice(0, 4),
    screenshots: ['tree-before-1440.png', 'tree-after-1440.png', 'tree-before-1120.png', 'tree-after-1120.png'],
  }, null, 2));
  console.log('ok: 单链压缩在 1440px / 1120px 下路径正确');
} finally {
  await browser.close();
}

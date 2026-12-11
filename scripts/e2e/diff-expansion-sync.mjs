// 本地 fixture 验证源码缓存与真实横向滚动，不访问 GitHub。
// SCREENSHOT_DIR=<目录> NODE_PATH=<playwright 所在目录> node scripts/e2e/diff-expansion-sync.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchBrowser, root, shotDir } from './lib.mjs';

const { build } = createRequire(join(root, 'packages/ui/package.json'))('esbuild');
const temporary = mkdtempSync(join(tmpdir(), 'intentflow-expansion-'));
const shots = shotDir('diff-expansion-sync');
const full = Array.from({ length: 120 }, (_, i) => `line ${i + 1} ${'shared context '.repeat(16)}`);
full[19] = `new one ${'long after '.repeat(40)}`;
full[79] = 'new two';
const after = full.slice(0, 83).map((text, i) => (i >= 16 && i <= 22) || i >= 76 ? text : '');
const before = [...after];
before[19] = 'old one'; before[79] = 'old two';
const files = [{ path: '00-cache.txt', status: 'modified', language: 'text', partial: true, before: before.join('\n'), after: after.join('\n') },
  ...Array.from({ length: 8 }, (_, i) => ({ path: `file-${i}.txt`, status: 'added', language: 'text', before: '', after: Array.from({ length: 40 }, (_, n) => `${i} line ${n}`).join('\n') }))];
const payload = { code: { root: '', skipped: [], truncated: false, files }, review: { comparison: {} },
  session: { version: 1, comments: [], viewed: [], reviewed_hunks: [], updated_at: '', context: {
    session_id: 'local-expansion', comparison_id: 'local-expansion', repository: 'local', branch: 'main', base: 'base', head: 'head', revision: 'range', subdir: '', diff_digest: 'fixture',
  } }, submission: { enabled: false } };
writeFileSync(join(temporary, 'entry.tsx'), `
import { createRoot } from 'react-dom/client';
import { AppProvider } from ${JSON.stringify(join(root, 'frontend/src/state/AppProvider.tsx'))};
import { DiffStage } from ${JSON.stringify(join(root, 'frontend/src/components/DiffStage.tsx'))};
import '@intentflow/ui/styles.css';
window.__fetchCount = 0;
const source = {
  fetchPayload: async () => (${JSON.stringify(payload)}),
  fetchRevisions: async () => ({ base: 'base', head: 'head', current: 'range', dirty: false, revisions: [] }),
  fetchFile: async () => { window.__fetchCount++; await new Promise(resolve => setTimeout(resolve, 120)); return ${JSON.stringify(full.join('\n'))}; },
};
createRoot(document.getElementById('root')).render(<AppProvider source={source}><DiffStage /></AppProvider>);
`);
await build({ entryPoints: [join(temporary, 'entry.tsx')], outfile: join(temporary, 'app.js'), bundle: true, jsx: 'automatic',
  nodePaths: [join(root, 'frontend/node_modules')], define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent' });
const html = '<!doctype html><html data-theme="light"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><style>body{margin:0}#root{display:flex;height:100vh;flex-direction:column}</style><div id="root"></div><script src="/app.js"></script></html>';
const server = createServer((request, response) => {
  const file = request.url === '/app.js' ? 'app.js' : request.url === '/app.css' ? 'app.css' : null;
  response.setHeader('Content-Type', file === 'app.js' ? 'text/javascript' : file === 'app.css' ? 'text/css' : 'text/html');
  response.end(file ? readFileSync(join(temporary, file)) : html);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await launchBrowser();
  for (const first of ['up', 'down', 'all']) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    const card = page.locator('[data-file="00-cache.txt"]');
    const up = () => card.getByRole('button', { name: '向上展开 5 行', exact: true }).first();
    const down = () => card.getByRole('button', { name: '向下展开 5 行', exact: true }).first();
    const all = () => card.getByRole('button', { name: '展开全部', exact: true });
    await (first === 'up' ? up() : first === 'down' ? down() : all()).click();
    await page.waitForFunction(() => window.__fetchCount === 1 && !document.querySelector('[aria-busy="true"]'));
    if (first === 'all') await card.getByRole('button', { name: '收起', exact: true }).click();
    await up().click();
    await down().click();
    await all().click();
    await card.getByRole('button', { name: '收起', exact: true }).click();
    assert.equal(await page.evaluate(() => window.__fetchCount), 1, `${first}: 展开入口重复读取源码`);

    if (first === 'up') {
      const left = card.locator('[data-diff-rail="before"]');
      const right = card.locator('[data-diff-rail="after"]');
      await right.evaluate((element) => { element.scrollLeft = 160; });
      await page.waitForFunction(() => document.querySelector('[data-file="00-cache.txt"] [data-side="after"]')?.parentElement.scrollLeft === 160);
      assert.equal(await left.evaluate((element) => element.scrollLeft), 0);
      await page.getByRole('button', { name: '左右同步滚动', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('[data-file="00-cache.txt"] [data-diff-rail="before"]')?.scrollLeft === 160);
      const thumb = await card.locator('[data-scroll-thumb="after"]').boundingBox();
      assert.ok(thumb, '右侧拖动条不可见');
      await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2);
      await page.mouse.down();
      await page.mouse.move(thumb.x + thumb.width / 2 + 65, thumb.y + thumb.height / 2, { steps: 8 });
      await page.mouse.up();
      await page.waitForFunction(() => document.querySelector('[data-file="00-cache.txt"] [data-diff-rail="after"]')?.scrollLeft > 170);
      const positions = await card.evaluate((element) => {
        const left = element.querySelector('[data-diff-rail="before"]');
        const right = element.querySelector('[data-diff-rail="after"]');
        return { left: left.scrollLeft, right: right.scrollLeft, maxLeft: left.scrollWidth - left.clientWidth };
      });
      assert.ok(Math.abs(positions.left - Math.min(positions.right, positions.maxLeft)) <= 1, JSON.stringify(positions));
      await left.evaluate((element) => { element.scrollLeft = 0; });
      await page.waitForFunction(() => [...document.querySelectorAll('[data-file="00-cache.txt"] [data-scroll-side]')].every((element) => element.scrollLeft === 0));
      await page.screenshot({ path: join(shots, 'linked-scroll.png') });
      await page.locator('[data-review-scroll]').evaluate((element) => { element.scrollTop = element.scrollHeight; });
      await card.waitFor({ state: 'detached' });
      await page.locator('[data-review-scroll]').evaluate((element) => { element.scrollTop = 0; });
      await up().click();
      assert.equal(await page.evaluate(() => window.__fetchCount), 1, '卡片重新挂载后重复读取源码');
      await page.reload();
      await page.waitForFunction(() => [...document.querySelectorAll('button')].some((button) => button.textContent === '左右同步滚动' && button.getAttribute('aria-pressed') === 'true'));
    }
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`ok: ${first} 首次展开后共享源码缓存`);
  }
  console.log('ok: 真实横向拖动、双栏同步、回到零偏移、虚拟重挂及偏好保存');
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
  rmSync(temporary, { recursive: true, force: true });
}

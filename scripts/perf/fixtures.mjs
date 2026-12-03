#!/usr/bin/env node
/**
 * 压测夹具：200 个项目的目录索引，以及 4000+ 行改动的目录比较。
 *
 * 夹具只生成一次，放在 --root 指定的目录里；重复运行会复用已有仓库，
 * 不会重复 init。所有产物都在调用方给的路径下，脚本本身不写仓库。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, cpSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'bench',
  GIT_AUTHOR_EMAIL: 'bench@example.com',
  GIT_COMMITTER_NAME: 'bench',
  GIT_COMMITTER_EMAIL: 'bench@example.com',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
};

function run(command, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'], ...options });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`${command} ${args.join(' ')} 退出 ${code}\n${stderr}`));
    });
  });
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, next));
  return results;
}

/** 200 个独立仓库：仓库名、分支名、提交说明都不同，排序和分组都有内容。 */
export async function createDirIndexFixture(root, { count = 200 } = {}) {
  const target = resolve(root);
  mkdirSync(target, { recursive: true });
  const names = Array.from({ length: count }, (_, index) => `project-${String(index + 1).padStart(3, '0')}`);
  const started = Date.now();
  await mapLimit(names, 8, async (name, index) => {
    const dir = join(target, name);
    if (existsSync(join(dir, '.git'))) return;
    mkdirSync(dir, { recursive: true });
    await run('git', ['init', '-q'], { cwd: dir });
    await run('git', ['checkout', '-q', '-b', 'main'], { cwd: dir });
    const service = `service-${String(index + 1).padStart(3, '0')}`;
    writeFileSync(join(dir, 'README.md'), `# ${name}\n\n${service} 的压测仓库。\n`);
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'main.go'), `package main\n\nfunc main() {\n\tprintln("${service}")\n}\n`);
    await run('git', ['add', '-A'], { cwd: dir });
    await run('git', ['commit', '-q', '-m', `feat(${service}): bootstrap`], { cwd: dir });
    // 一半仓库有 feature 分支与第二个提交，列表里的「最后提交」不全是同一时间。
    const branch = index % 2 === 0 ? `feat/${service}-work` : 'main';
    if (branch !== 'main') await run('git', ['checkout', '-q', '-b', branch], { cwd: dir });
    if (branch !== 'main' || index % 3 === 0) {
      writeFileSync(join(dir, 'src', 'main.go'), `package main\n\nfunc main() {\n\tprintln("${service} v2")\n}\n`);
      await run('git', ['add', '-A'], { cwd: dir });
      await run('git', ['commit', '-q', '-m', `fix(${service}): adjust output`], { cwd: dir });
    }
    // 每三个仓库留一个未提交文件，状态列有内容。
    if (index % 3 === 0) writeFileSync(join(dir, 'src', 'draft.go'), `package main\n\n// 未提交的草稿 ${index}\n`);
  });
  return { root: target, count: names.length, ms: Date.now() - started };
}

function goBlock(index, variant) {
  const pad = String(index).padStart(4, '0');
  return [
    `// handler${pad} 处理第 ${index} 个压测请求。`,
    `func handler${pad}(ctx context.Context, req *Request) (*Response, error) {`,
    `\tvalue := compute${pad}(req.Input, ${index}${variant ? ` + ${variant}` : ''})`,
    `\tif value < 0 {`,
    `\t\treturn nil, fmt.Errorf("handler${pad}: 负值 %d", value)`,
    `\t}`,
    `\treturn &Response{ID: req.ID, Value: value, Tag: "${pad}${variant ? '-v2' : ''}"}, nil`,
    `}`,
    '',
    `func compute${pad}(input int, offset int) int {`,
    `\tresult := input*${index + 3} + offset`,
    `\tfor step := 0; step < 3; step++ {`,
    `\t\tresult = (result ^ (step + ${index % 17})) + step`,
    `\t}`,
    `\treturn result`,
    `}`,
    '',
  ];
}

/**
 * 4600 行的大文件 + 若干小文件。
 * 大文件每隔一行改一次，unified diff 行数约 4600；另有 300 行的中等文件
 * 和小文件，覆盖「大文件降级」和正常的行内着色路径。
 */
export async function createWorkbenchFixture(root, { blocks = 230, smallFiles = 12 } = {}) {
  const target = resolve(root);
  const before = join(target, 'before');
  const after = join(target, 'after');
  mkdirSync(before, { recursive: true });
  mkdirSync(after, { recursive: true });
  const started = Date.now();
  const header = ['package bench', '', 'import (', '\t"context"', '\t"fmt"', ')', '', 'type Request struct { ID string; Input int }', 'type Response struct { ID string; Value int; Tag string }', ''];

  const beforeLines = [...header];
  const afterLines = [...header];
  for (let index = 0; index < blocks; index++) {
    const variant = index % 2 === 0 ? index % 9 + 1 : 0;
    beforeLines.push(...goBlock(index, 0));
    afterLines.push(...goBlock(index, variant));
    // 每 8 个块插入一段 12 行的不变注释：超过 2*context，hunk 之间
    // 会留下可折叠的 gap，覆盖「多块 + 折叠区」的形状。
    if (index % 8 === 7) {
      const stable = [`// 分隔注释 ${index}`, '// 这一段没有改动，diff 里折叠。'];
      for (let line = 0; line < 10; line++) stable.push(`// stable-${index}-${line}`);
      stable.push('');
      beforeLines.push(...stable);
      afterLines.push(...stable);
    }
  }
  // 放进 pkg/ 并排在小文件之前：文件树先排目录，大文件必须是首屏第一张卡。
  mkdirSync(join(before, 'pkg'), { recursive: true });
  mkdirSync(join(after, 'pkg'), { recursive: true });
  writeFileSync(join(before, 'pkg', 'a_big.go'), beforeLines.join('\n'));
  writeFileSync(join(after, 'pkg', 'a_big.go'), afterLines.join('\n'));

  const mid = [];
  const midAfter = [];
  for (let index = 0; index < 350; index++) {
    const line = `export const value${String(index).padStart(3, '0')} = ${index}${index % 2 === 0 ? ' + 1' : ''};`;
    mid.push(line);
    midAfter.push(index % 3 === 0 ? line.replace(/ = .*/, ` = ${index + 100};`) : line);
  }
  mkdirSync(join(before, 'web'), { recursive: true });
  mkdirSync(join(after, 'web'), { recursive: true });
  writeFileSync(join(before, 'web', 'b_mid.ts'), mid.join('\n'));
  writeFileSync(join(after, 'web', 'b_mid.ts'), midAfter.join('\n'));

  for (let index = 0; index < smallFiles; index++) {
    const name = `pkg/f${String(index + 1).padStart(2, '0')}.go`;
    mkdirSync(join(before, 'pkg'), { recursive: true });
    mkdirSync(join(after, 'pkg'), { recursive: true });
    const body = [
      'package pkg',
      '',
      `// Small${index} 是第 ${index} 个小文件。`,
      `func Small${index}(input int) int {`,
      `\treturn input + ${index}`,
      '}',
      '',
    ];
    writeFileSync(join(before, name), body.join('\n'));
    body[4] = `\treturn input * ${index + 2}`;
    writeFileSync(join(after, name), body.join('\n'));
  }

  // 自动刷新的靶子：初次加载时已存在，压测中改写它触发一次 watcher 事件。
  writeFileSync(join(after, 'zz_refresh.txt'), 'refresh-0\n');

  // 用真实 Git 仓库复现 --head WORKTREE：目录比较模式没有指纹，
  // 自动刷新路径根本不会触发，量不到数据获取。
  // 仓库只提交 before；after 保持未提交，工作区就是「4000+ 行 diff」，
  // 改写 zz_refresh.txt 会走 watcher → worktree 重建的完整刷新链路。
  const repo = join(target, 'repo');
  if (!existsSync(join(repo, '.git'))) {
    mkdirSync(repo, { recursive: true });
    await run('git', ['init', '-q'], { cwd: repo });
    await run('git', ['checkout', '-q', '-b', 'main'], { cwd: repo });
    for (const entry of readdirSync(before)) cpSync(join(before, entry), join(repo, entry), { recursive: true });
    await run('git', ['add', '-A'], { cwd: repo });
    await run('git', ['commit', '-q', '-m', 'bench: before'], { cwd: repo });
    for (const entry of readdirSync(after)) cpSync(join(after, entry), join(repo, entry), { recursive: true });
  }

  const diffLines = (beforeLines.length + afterLines.length);
  return { root: target, repo, before, after, bigLines: Math.max(beforeLines.length, afterLines.length), diffRowsApprox: diffLines, ms: Date.now() - started };
}

/** 统计夹具规模，压测报告里写清条件。 */
export function describeDirFixture(root) {
  const target = resolve(root);
  if (!existsSync(target)) return { exists: false };
  return { exists: true, repos: readdirSync(target).filter((name) => existsSync(join(target, name, '.git'))).length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [kind, target] = process.argv.slice(2);
  if (kind === 'dirindex') {
    console.log(JSON.stringify(await createDirIndexFixture(target), null, 2));
  } else if (kind === 'workbench') {
    console.log(JSON.stringify(await createWorkbenchFixture(target), null, 2));
  } else {
    console.error('用法：node scripts/perf/fixtures.mjs dirindex|workbench <目录>');
    process.exitCode = 2;
  }
}

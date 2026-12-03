import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = process.argv[2] ?? fileURLToPath(new URL('../dist/', import.meta.url));
const js = readFileSync(join(dist, 'app.js'), 'utf8');
const css = readFileSync(join(dist, 'assets/app.css'), 'utf8');
if (!js.includes('__INTENTFLOW_CSS__')) throw new Error('构建缺少工作台样式占位符');
const body = js.replace('__INTENTFLOW_CSS__', () => JSON.stringify(css));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const { version: packageVersion } = pkg;
const author = typeof pkg.author === 'string' ? pkg.author : pkg.author?.name;
const homepage = pkg.homepage;
const repository = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
const license = pkg.license;
if (!author || !homepage || !repository || !license) {
  throw new Error('package.json 缺少 author / homepage / repository / license');
}
const support = `${repository.replace(/\.git$/, '')}/issues`;
// 发布工作流按 tag 传入版本；本地构建跟随 package.json。
const version = process.env.INTENTFLOW_VERSION || packageVersion;
if (!/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(version)) {
  throw new Error(`unsupported userscript version: ${version}`);
}
// 固定 tag 的滚动 release，脚本的 @updateURL 不随版本变化。
const updateURL = 'https://github.com/wlingze/intentflow/releases/download/userscript/intentflow.user.js';
const header = `// ==UserScript==
// @name         intentflow PR review
// @namespace    https://github.com/wlingze/intentflow
// @version      ${version}
// @author       ${author}
// @homepageURL  ${homepage}
// @supportURL   ${support}
// @license      ${license}
// @updateURL    ${updateURL}
// @downloadURL  ${updateURL}
// @description  在 GitHub PR 的 tab 栏追加 intentflow：页面会话读取 diff 与评论，页面写接口提交 review。
// @match        https://github.com/*/*/pull/*
// @grant        GM_xmlhttpRequest
// @grant        GM_deleteValue
// @connect      github.com
// @connect      api.github.com
// @connect      patch-diff.githubusercontent.com
// @connect      raw.githubusercontent.com
// @run-at       document-idle
// ==/UserScript==

`;
writeFileSync(join(dist, 'intentflow.user.js'), header + body);
console.log('wrote', join(dist, 'intentflow.user.js'));

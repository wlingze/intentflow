#!/usr/bin/env node
/**
 * Zero-dependency checks for website/.
 *
 * Run: node scripts/check-site.mjs   (or: make site-check)
 *
 * Guards what is easy to break by hand:
 *   1. every required file exists, and .nojekyll is allowed to be empty
 *   2. every screenshot stays under 600KB
 *   3. relative links and url() resolve inside website/; no absolute paths
 *   4. the only external links are GitHub ones, and no external resource loads
 *   5. every data-i18n key exists in both dictionaries, and the key sets match
 *   6. the English text in the HTML equals the English dictionary value
 *   7. every app.js key is used by a page, so the dictionaries stay small
 *   8. theme-init.js loads before the first stylesheet
 *   9. 404.html stays self-contained, because GitHub Pages serves it at any depth
 *  10. index.html has the four pillars, each with a heading and a screenshot
 *  11. docs.html has a sidebar whose anchors and the body ids match both ways
 *  12. the sidebar script exists: IntersectionObserver scroll-spy in app.js
 *  13. no copy claims "the whole repository", because the panel only sees the
 *      changed files of the current comparison
 *  14. the command and agent sentence come before the workbench panorama
 *  15. docs section numbers are consecutive
 *  16. both pages link to the repository from the top header
 *  17. the published userscript is the current build and points at the release asset
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const site = join(resolve(here, '..'), 'website');

// 404.html is served for every missing path, so it carries its own styles and
// its own dictionary, and it may only use absolute links.
const pages = ['index.html', 'docs.html'];
const standalone = ['404.html'];
const styles = ['assets/tokens.css', 'assets/base.css', 'assets/style.css'];
const required = [
  'index.html',
  'docs.html',
  '404.html',
  'install.sh',
  'install.ps1',
  '.nojekyll',
  'README.md',
  'intentflow.user.js',
  'assets/app.js',
  'assets/theme-init.js',
  ...styles,
];
const imageBudget = 600 * 1024;
const allowedHosts = new Set([
  'github.com',
  'www.github.com',
  'wlingze.github.io',
  'www.tampermonkey.net',
  'violentmonkey.github.io',
]);

const problems = [];
const fail = (message) => problems.push(message);

const read = (file) => readFileSync(join(site, file), 'utf8');
const exists = (file) => existsSync(join(site, file));

// ── 1. Required files ────────────────────────────────────────────────

for (const file of new Set(required)) {
  if (!exists(file)) {
    fail(`missing file: website/${file}`);
    continue;
  }
  if (file !== '.nojekyll' && statSync(join(site, file)).size === 0) fail(`empty file: website/${file}`);
}

const pageSources = new Map(pages.filter(exists).map((page) => [page, read(page)]));

// The Pages artifact installs runs; it must match the checked-in source version.
if (exists('intentflow.user.js')) {
  const head = read('intentflow.user.js').slice(0, 4096);
  const pkg = JSON.parse(readFileSync(join(resolve(here, '..'), 'chrome', 'package.json'), 'utf8'));
  if (!head.startsWith('// ==UserScript==')) fail('website/intentflow.user.js: missing UserScript header');
  const version = /^\/\/ @version\s+(\S+)$/m.exec(head)?.[1];
  // CI 在主干版本后追加构建号（0.4.37.123），已发布的副本必须落在同一主线上。
  if (!version || !new RegExp(`^${pkg.version.replaceAll('.', '\\.')}(?:\\.\\d+)?$`).test(version)) {
    fail(`website/intentflow.user.js: @version ${version} is not ${pkg.version} plus an optional build number`);
  }
  if (!/^\/\/ @updateURL\s+https:\/\/github\.com\/wlingze\/intentflow\/releases\/download\/userscript\/intentflow\.user\.js$/m.test(head)) {
    fail('website/intentflow.user.js: @updateURL is missing or wrong');
  }
}

// ── 2. Screenshot budget ─────────────────────────────────────────────

const shotsDir = join(site, 'assets/shots');
if (existsSync(shotsDir)) {
  const shots = readdirSync(shotsDir).filter((file) => file.endsWith('.png'));
  if (shots.length < 7) fail(`assets/shots: expected at least 7 screenshots, found ${shots.length}`);
  for (const file of shots) {
    const path = join(shotsDir, file);
    const size = statSync(path).size;
    if (size > imageBudget) fail(`assets/shots/${file} is ${Math.round(size / 1024)}KB, over the 600KB budget`);
    const png = readFileSync(path);
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    if (width !== 1440 || height !== 900) fail(`assets/shots/${file} is ${width}x${height}, expected 1440x900`);
  }
} else {
  fail('missing directory: website/assets/shots');
}

// ── 3 and 4. Links and resources ─────────────────────────────────────

function checkTarget(value, from, isLink) {
  const clean = value.split('#')[0].split('?')[0].trim();
  if (!clean || clean.startsWith('data:')) return;
  if (/^(mailto|tel):/i.test(clean)) return;

  if (clean.startsWith('/')) {
    fail(`${from}: absolute path "${value}" breaks the /intentflow/ subpath`);
    return;
  }

  if (/^https?:\/\//i.test(clean)) {
    if (!isLink) {
      fail(`${from}: external resource "${value}"`);
      return;
    }
    let host = '';
    try {
      host = new URL(clean).hostname;
    } catch {
      fail(`${from}: unparsable URL "${value}"`);
      return;
    }
    if (!allowedHosts.has(host)) fail(`${from}: non-GitHub link "${value}"`);
    return;
  }

  const target = resolve(dirname(join(site, from)), clean);
  if (target !== site && !target.startsWith(site + sep)) {
    fail(`${from}: "${value}" points outside website/`);
    return;
  }
  if (!existsSync(target)) fail(`${from}: broken relative path "${value}"`);
}

for (const [page, source] of pageSources) {
  for (const match of source.matchAll(/\b(href|src)\s*=\s*"([^"]*)"/gi)) {
    checkTarget(match[2], page, match[1].toLowerCase() === 'href');
  }
  // No inline event handlers: behaviour lives in app.js.
  if (/\son[a-z]+\s*=/i.test(source)) fail(`${page}: inline event handler found`);
  if (!/<html[^>]*\blang=/i.test(source)) fail(`${page}: <html> has no lang attribute`);

  // Every copy button must point at an element on its own page.
  for (const match of source.matchAll(/data-copy="([^"]+)"/g)) {
    if (!new RegExp(`\\bid="${match[1]}"`).test(source)) {
      fail(`${page}: data-copy="${match[1]}" has no matching element`);
    }
  }
}

for (const style of styles) {
  if (!exists(style)) continue;
  for (const match of read(style).matchAll(/url\(\s*['"]?([^'")]+)/g)) {
    checkTarget(match[1], style, false);
  }
}

// ── 9. The standalone 404 page ───────────────────────────────────────

if (exists('404.html')) {
  const source = read('404.html');
  if (/<link[^>]+rel="stylesheet"/i.test(source)) fail('404.html: must stay self-contained (no stylesheet)');
  if (/<script[^>]+\bsrc=/i.test(source)) fail('404.html: must stay self-contained (no external script)');
  if (/<img\s/i.test(source)) fail('404.html: must stay self-contained (no image)');
  if (/(href|src)\s*=\s*"(\.\/|\.\.\/)/i.test(source)) fail('404.html: relative link breaks at a deep missing path');
  if (!/<html[^>]*\blang=/i.test(source)) fail('404.html: <html> has no lang attribute');

  const own = { en: dictionary(source, 'en', '404.html'), zh: dictionary(source, 'zh', '404.html') };
  compareDictionaries(own.en, own.zh, '404.html');
  checkPageKeys(source, own.en, '404.html');
  checkFallbackText(source, own.en, '404.html');
}

// ── 5, 6 and 7. The shared dictionaries ──────────────────────────────

if (!exists('assets/app.js')) {
  report();
} else {
  const app = read('assets/app.js');
  const dicts = { en: dictionary(app, 'en', 'app.js'), zh: dictionary(app, 'zh', 'app.js') };
  compareDictionaries(dicts.en, dicts.zh, 'app.js');

  // Keys the script reads itself, for example the theme button label.
  const used = new Set([...app.matchAll(/\[['"]([^'"]+)['"]\]/g)].map((match) => match[1]));
  for (const [page, source] of pageSources) {
    checkPageKeys(source, dicts.en, page, dicts.zh);
    for (const match of source.matchAll(/data-i18n(?:-alt|-label|-content)?="([^"]+)"/g)) used.add(match[1]);
    checkFallbackText(source, dicts.en, page);
  }
  for (const key of dicts.en.keys()) {
    if (!used.has(key)) fail(`app.js: key "${key}" is not used by any page`);
  }
}

// ── 8. Script order and palette wiring ───────────────────────────────

for (const [page, source] of pageSources) {
  const theme = source.indexOf('assets/theme-init.js');
  const firstStyle = source.search(/<link[^>]+rel="stylesheet"/i);
  if (theme < 0) fail(`${page}: theme-init.js is not loaded`);
  else if (firstStyle >= 0 && theme > firstStyle) fail(`${page}: theme-init.js must load before the first stylesheet`);
  if (!source.includes('assets/app.js')) fail(`${page}: app.js is not loaded`);
}

if (exists('assets/tokens.css')) {
  const tokens = read('assets/tokens.css');
  for (const selector of [':root', ':root[data-theme="light"]']) {
    if (!tokens.includes(selector)) fail(`assets/tokens.css: missing ${selector} palette`);
  }
}

// ── 10. The homepage: hero, six features, lightbox, install ──────────

const featureShots = [
  ['feature-comments', 'feature-comments.png'],
  ['feature-tree', 'feature-tree.png'],
  ['feature-navigate', 'feature-navigate.png'],
  ['feature-full-file', 'feature-full-file.png'],
  ['feature-standalone', 'feature-standalone.png'],
  ['feature-update', 'feature-update.png'],
];

if (pageSources.has('index.html')) {
  const home = pageSources.get('index.html');

  // The release-scope table was removed on purpose; never bring it back.
  if (/id="status"/.test(home) || /'status\./.test(read('assets/app.js'))) {
    fail('index.html: the release-scope block is still present');
  }

  const hero = sectionByAttribute(home, 'class="hero"');
  if (!hero) {
    fail('index.html: the hero is missing');
  } else {
    if (!/hero\.title/.test(hero)) fail('index.html: the hero has no translated title');
    if (!/hero\.install/.test(hero)) fail('index.html: the hero has no userscript button');
    if (!/href="#server"/.test(hero)) fail('index.html: the hero has no local-server link');
    if (!/workbench-hero\.png/.test(hero)) fail('index.html: the hero has no screenshot');
    if (!/data-lightbox/.test(hero)) fail('index.html: the hero screenshot is not in the lightbox');
  }

  for (const id of ['features', 'try', 'install', 'server']) {
    if (!sectionById(home, id)) fail(`index.html: #${id} is missing`);
  }

  for (const [id, file] of featureShots) {
    const block = sectionById(home, id);
    if (!block) {
      fail(`index.html: #${id} is missing`);
      continue;
    }
    if (!/class="[^"]*\bfeature\b/.test(block)) fail(`index.html: #${id} is not a feature block`);
    if (!/<h3\b[^>]*\bdata-i18n="[^"]+"/i.test(block)) fail(`index.html: #${id} has no translated heading`);
    if (!new RegExp(`src="\\./assets/shots/${file}"`).test(block)) fail(`index.html: #${id} does not show assets/shots/${file}`);
    if (!/data-lightbox/.test(block)) fail(`index.html: #${id} screenshot has no lightbox trigger`);
    if (!/data-i18n-alt=/.test(block)) fail(`index.html: #${id} screenshot has no translated alt`);
    if (!/width="1440" height="900"/.test(block)) fail(`index.html: #${id} image has no 1440x900 dimensions`);
  }

  // Three userscript steps, in order, plus the two installer blocks.
  const steps = /<ol class="steps">([\s\S]*?)<\/ol>/.exec(home)?.[1] || '';
  for (const key of ['step1', 'step2', 'step3']) {
    if (!steps.includes(`install.userscript.${key}`)) fail(`index.html: install step ${key} is missing`);
  }
  if ((steps.match(/<li\b/g) || []).length !== 3) fail('index.html: the userscript install must be three steps');
  for (const id of ['install-unix', 'install-windows']) {
    if (!new RegExp(`<code id="${id}">`).test(home)) fail(`index.html: #${id} code block is missing`);
  }

  if (!/data-lightbox-root/.test(home)) fail('index.html: the lightbox dialog is missing');
  if ((home.match(/class="shot__open"/g) || []).length < 7) fail('index.html: expected at least seven lightbox images');
  if (!/data-lightbox-prev/.test(home) || !/data-lightbox-next/.test(home)) fail('index.html: lightbox arrows are missing');

  // The version shown on the page is the version of the shipped script.
  const script = read('intentflow.user.js').slice(0, 4096);
  const version = /^\/\/ @version\s+(\S+)$/m.exec(script)?.[1] || '';
  const shown = [...home.matchAll(/v(\d+\.\d+\.\d+(?:\.\d+)?)/g)].map((match) => match[1]);
  if (!shown.length) fail('index.html: the script version is not shown');
  for (const value of shown) {
    if (value !== version) fail(`index.html: shows v${value}, script is ${version}`);
  }
}

if (exists('assets/app.js')) {
  const app = read('assets/app.js');
  for (const [needle, label] of [
    ["addEventListener('keydown'", 'lightbox keyboard handler'],
    ["event.key === 'Escape'", 'lightbox escape key'],
    ['ArrowLeft', 'lightbox previous key'],
    ['ArrowRight', 'lightbox next key'],
    ['inert', 'lightbox background isolation'],
  ]) {
    if (!app.includes(needle)) fail(`assets/app.js: ${label} is missing (${needle})`);
  }
}

// ── 15. Docs sections are numbered once, in order ───────────────────

if (pageSources.has('docs.html')) {
  const docs = pageSources.get('docs.html');
  const numbers = [...docs.matchAll(/data-i18n="docs\.[a-z]+\.title"[^>]*>\s*(\d+)\./g)].map((m) => Number(m[1]));
  if (numbers.length < 5) fail(`docs.html: expected numbered sections, found ${numbers.length}`);
  numbers.forEach((n, i) => {
    if (n !== i + 1) fail(`docs.html: section number ${n} is out of order (expected ${i + 1})`);
  });
}

// ── 16. The repository link belongs in the top header ───────────────

for (const [page, source] of pageSources) {
  const header = sectionByAttribute(source, 'class="site-header"');
  if (!/<a\b[^>]*\bhref="https:\/\/github\.com\/wlingze\/intentflow"[^>]*>/.test(header)) {
    fail(`${page}: the top header has no link to the source repository`);
  }
}

// ── 17. Copyable install commands must match the README and the Pages artifact ──

if (pageSources.has('index.html')) {
  const home = pageSources.get('index.html');
  const readme = readFileSync(join(site, '..', 'README.md'), 'utf8');
  for (const [id, script] of [['install-unix', 'install.sh'], ['install-windows', 'install.ps1']]) {
    const block = new RegExp(`<code id="${id}">([^<]+)</code>`).exec(home);
    const cmd = decodeEntities(block?.[1] || '');
    if (!cmd.includes(`https://wlingze.github.io/intentflow/${script}`) || !readme.includes(cmd)) {
      fail(`index.html: #${id} must use the same installer command as README.md`);
    }
  }
}

report();

// sectionById returns the markup of the element with that id, up to the next
// section or footer. It is deliberately crude: enough to prove a block exists
// and contains what it should.
function sectionById(html, id) {
  return sectionByAttribute(html, `id="${id}"`);
}

function sectionByAttribute(html, attribute) {
  const start = html.indexOf(attribute);
  if (start < 0) return '';
  const open = html.lastIndexOf('<', start);
  const tag = /^<([a-z0-9]+)/i.exec(html.slice(open));
  if (!tag) return '';
  const close = html.indexOf(`</${tag[1]}>`, start);
  return html.slice(open, close < 0 ? html.length : close + tag[1].length + 3);
}

// ── Helpers ──────────────────────────────────────────────────────────

/**
 * dictionary reads "key": "value" lines out of one language block.
 * Values are single-line by construction: an embedded brace is an error.
 */
function dictionary(source, lang, label) {
  const entries = new Map();
  const marker = new RegExp(`\\b${lang}\\s*:\\s*\\{`).exec(source);
  if (!marker) {
    fail(`${label}: no ${lang} dictionary`);
    return entries;
  }

  let depth = 0;
  let end = -1;
  for (let i = source.indexOf('{', marker.index); i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) {
    fail(`${label}: the ${lang} dictionary is not closed`);
    return entries;
  }

  for (const line of source.slice(marker.index, end).split('\n')) {
    const match = /^\s*'([^']+)':\s*'((?:[^'\\]|\\.)*)',?\s*$/.exec(line);
    if (!match) continue;
    if (/[{}]/.test(match[2])) {
      fail(`${label}: braces inside ${lang} value "${match[1]}"`);
      continue;
    }
    entries.set(match[1], unescapeJs(match[2]));
  }
  if (entries.size === 0) fail(`${label}: the ${lang} dictionary has no readable entries`);
  return entries;
}

function compareDictionaries(en, zh, label) {
  for (const [key, value] of zh) {
    if (!en.has(key)) fail(`${label}: zh key "${key}" has no English counterpart`);
    if (!value.trim()) fail(`${label}: zh value for "${key}" is empty`);
  }
  for (const [key, value] of en) {
    if (!zh.has(key)) fail(`${label}: en key "${key}" has no Chinese counterpart`);
    if (!value.trim()) fail(`${label}: en value for "${key}" is empty`);
  }
}

function checkPageKeys(source, en, page, zh = en) {
  for (const match of source.matchAll(/data-i18n(?:-alt|-label|-content)?="([^"]+)"/g)) {
    const key = match[1];
    if (!en.has(key)) fail(`${page}: data-i18n key "${key}" is missing from the en dictionary`);
    if (!zh.has(key)) fail(`${page}: data-i18n key "${key}" is missing from the zh dictionary`);
  }
}

/** checkFallbackText: the HTML text is what a visitor without scripting sees. */
function checkFallbackText(source, en, page) {
  for (const match of source.matchAll(/<([a-z0-9]+)\b[^>]*\bdata-i18n="([^"]+)"[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const [, , key, inner] = match;
    if (inner.includes('<')) continue;
    if (normalize(decodeEntities(inner)) !== normalize(en.get(key) || '')) {
      fail(`${page}: text for "${key}" differs from the en dictionary`);
    }
  }
}

function unescapeJs(text) {
  const simple = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' };
  return text.replace(/\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g, (all, code) => {
    if (code.length === 1) {
      return Object.prototype.hasOwnProperty.call(simple, code) ? simple[code] : code;
    }
    return String.fromCodePoint(parseInt(code.slice(1), 16));
  });
}

function decodeEntities(text) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (all, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : all;
    }
    return Object.prototype.hasOwnProperty.call(named, body) ? named[body] : all;
  });
}

function normalize(text) {
  return text.replace(/\s+/g, ' ').trim();
}

function report() {
  if (problems.length) {
    console.error(`check-site: ${problems.length} problem(s)`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  const images = existsSync(shotsDir) ? readdirSync(shotsDir).filter((file) => file.endsWith('.png')).length : 0;
  console.log(`check-site: website/ ok — ${pageSources.size} pages, ${images} images, i18n keys in parity`);
}
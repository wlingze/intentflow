// Build the same contract payload the Go exporter writes. The frontend only
// needs api/payload.json and api/revisions.json, so the userscript supplies
// those two documents from the parsed patch.

const MAX_TOTAL_BYTES = 24 * 1024 * 1024;

const LANGUAGES = {
  '.go': 'go', '.mod': 'go', '.sum': 'text', '.ts': 'typescript', '.tsx': 'tsx',
  '.js': 'javascript', '.jsx': 'jsx', '.mjs': 'javascript', '.cjs': 'javascript',
  '.json': 'json', '.yaml': 'yaml', '.yml': 'yaml', '.toml': 'toml', '.md': 'markdown',
  '.css': 'css', '.scss': 'scss', '.html': 'html', '.py': 'python', '.rs': 'rust',
  '.java': 'java', '.kt': 'kotlin', '.c': 'c', '.h': 'c', '.cc': 'cpp', '.cpp': 'cpp',
  '.cxx': 'cpp', '.hpp': 'cpp', '.cs': 'csharp', '.sh': 'shell', '.bash': 'shell',
  '.zsh': 'shell', '.sql': 'sql', '.swift': 'swift', '.rb': 'ruby', '.php': 'php',
  '.scala': 'scala', '.lua': 'lua', '.cmake': 'cmake', '.gradle': 'groovy',
  '.kts': 'kotlin', '.tf': 'hcl', '.tfvars': 'hcl', '.mk': 'makefile',
  '.proto': 'protobuf', '.txt': 'text', '.xml': 'xml', '.docker': 'docker',
};

function languageOf(path) {
  const base = path.split('/').pop().toLowerCase();
  if (base === 'dockerfile') return 'docker';
  if (base === 'makefile') return 'makefile';
  if (base === 'cmakelists.txt') return 'cmake';
  const dot = base.lastIndexOf('.');
  const ext = dot >= 0 ? base.slice(dot) : '';
  return LANGUAGES[ext] ?? (ext ? ext.slice(1) : 'text');
}

function allocate(sizes, max) {
  const order = sizes.map((_, index) => index).sort((a, b) => sizes[a] - sizes[b] || a - b);
  const keep = new Array(sizes.length).fill(false);
  let total = 0;
  for (const index of order) {
    if (total + sizes[index] > max) continue;
    keep[index] = true;
    total += sizes[index];
  }
  return keep;
}

function codeBundle(files, label) {
  const sizes = files.map((file) => file.before.length + file.after.length);
  const keep = allocate(sizes, MAX_TOTAL_BYTES);
  const out = { files: [], root: label, skipped: [], truncated: false };
  files.forEach((file, index) => {
    const code = {
      after: keep[index] ? file.after : '',
      before: keep[index] ? file.before : '',
      language: file.binary ? 'binary' : languageOf(file.path),
      ...(file.oldPath ? { old_path: file.oldPath } : {}),
      path: file.path,
      // patch 只包含 hunk，未改区间是空占位行。
      partial: true,
      status: file.status,
    };
    if (!keep[index]) {
      out.truncated = true;
      out.skipped.push(file.path);
    }
    out.files.push(code);
  });
  return out;
}

function goJSON(value) {
  // encoding/json escapes HTML-sensitive characters; match it so a userscript
  // session keeps the same ids as the Go exporter.
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (ch) => ({
    '<': '\\u003c', '>': '\\u003e', '&': '\\u0026', '\u2028': '\\u2028', '\u2029': '\\u2029',
  }[ch]));
}

async function sha256(value) {
  const data = new TextEncoder().encode(goJSON(value));
  const hash = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

// 24 位同步摘要：预览要在点击瞬间完成，等不了 WebCrypto。
function shortId(value) {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  const text = String(value);
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x85ebca6b);
  }
  const hex = (n) => (n >>> 0).toString(16).padStart(8, '0');
  return hex(b) + hex(a) + hex(a ^ b);
}

function contextOf(repository, branch, base, head, meta, digest) {
  const context = {
    base, branch, comparison_id: '', diff_digest: digest, head, repository,
    revision: 'range', session_id: shortId([repository, branch, ''].join('\n')), subdir: '',
  };
  // 油猴按 PR 的 base/head 固定比较范围：分批读取时不能换 id，否则每批都会
  // 重置已查看、评论和本地编辑。没有 comparisonKey 时仍按内容生成。
  context.comparison_id = meta.comparisonKey ? shortId(meta.comparisonKey) : shortId(JSON.stringify(context));
  return context;
}

async function reviewContext(repository, branch, base, head, code, meta) {
  return contextOf(repository, branch, base, head, meta, await sha256(code.files));
}

function emptyReview(before, after, comparison) {
  return {
    after,
    ai: { focus: [], generated_at: '', model: '', modules: [], risks: [], status: 'unavailable', summary: '' },
    baseBehind: 0,
    baseLabel: '',
    baseUpstream: '',
    before,
    behavior: {
      edges: [], entry: '', lanes: [], nodes: [], scenarios: [], stageCount: 0,
      stats: { added: 0, edges: 0, modified: 0, nodes: 0, removed: 0, scenarios: 0 },
    },
    comparison,
    findings: [],
    intent: { added: [], removed: [] },
    logic: { added: [], removed: [] },
    needsRebase: false,
    notes: [],
    project: { added: [], removed: [] },
    scan: { files: 0, findings: 0, finished_at: '', message: '', mode: 'diff', rules: 0, started_at: '', status: 'skipped' },
    signals: [],
    symbols: {
      edges: [], nodes: [], unresolved: [],
      stats: { calls: 0, functions: 0, types: 0, unresolved: 0 },
    },
  };
}

// payload / review / revisions 的形状只写一份；预览与正式读取必须完全一致。
function assemble(files, meta) {
  const before = meta.before || '补丁前';
  const after = meta.after || '补丁后';
  const repository = meta.repository || 'patch';
  const branch = meta.branch || 'patch';
  const title = meta.title || `${files.length} 个文件`;
  const code = codeBundle(files, `${before} → ${after}`);
  const note = meta.note || 'GitHub PR：diff 由浏览器脚本在本地解析；展开的未改区间是空占位行。';
  const comparison = {
    afterLabel: after,
    ...(meta.baseRef ? { baseRef: meta.baseRef } : {}),
    beforeLabel: before,
    commits: [],
    ...(meta.headRef ? { headRef: meta.headRef } : {}),
    mode: 'git',
    note,
    ...(repository !== 'patch' ? { repo: repository } : {}),
    selected: [],
  };
  const review = emptyReview(before, after, comparison);
  review.notes = [note];
  const revisions = {
    base: before,
    current: 'range',
    dirty: false,
    head: after,
    revisions: [{ author: '', date: '', files: files.length, id: 'range', kind: 'range', label: '补丁', sha: '', short: '', subject: title }],
  };
  return { before, after, code, note, repository, branch, review, revisions };
}

export async function buildPayload(files, meta) {
  const shape = assemble(files, meta);
  const context = await reviewContext(shape.repository, shape.branch, shape.before, shape.after, shape.code, meta);
  return {
    payload: {
      code: shape.code,
      review: shape.review,
      session: { comments: [], context, reviewed_hunks: [], updated_at: '', version: 1, viewed: [] },
    },
    revisions: shape.revisions,
  };
}

// 点击瞬间的页面快照：只有文件名（可能还有已渲染的正文），没有等待。
export function buildPreviewPayload(files, meta) {
  const shape = assemble(files, meta);
  const digest = shortId(shape.code.files.map((file) => `${file.path}\n${file.before.length}\n${file.after.length}`).join('\n'));
  const context = contextOf(shape.repository, shape.branch, shape.before, shape.after, meta, digest);
  return {
    payload: {
      code: shape.code,
      review: shape.review,
      session: { comments: [], context, reviewed_hunks: [], updated_at: '', version: 1, viewed: [] },
    },
    revisions: shape.revisions,
  };
}

export function commentBody(comment) {
  const text = String(comment.text ?? '').trim();
  const title = String(comment.title ?? '').trim();
  if (!title) return text;
  return text ? `**${title}**\n\n${text}` : title;
}

export { languageOf };

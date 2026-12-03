import { buildPayload } from './payload.js';
import { parsePatch } from './patch.js';
import { lastReviewedSha } from './threads.js';
import { gmGet, pageGet } from './webRequest.js';

const short = (sha = '') => String(sha).slice(0, 7);

/** 地址栏里的 #intentflow?range=<sha|all>；没有时是全部改动。 */
export function hashRange() {
  const match = /(?:^|[?&#])range=([^&]+)/.exec(globalThis.location?.hash || '');
  return match ? decodeURIComponent(match[1]) : 'all';
}

async function commitsOf(pr, { signal } = {}) {
  const url = `https://github.com/${pr.owner}/${pr.repo}/pull/${pr.number}/page_data/commits`;
  const text = await pageGet(url, { signal, json: true });
  const groups = JSON.parse(text).commitGroups || [];
  return groups.flatMap((group) => group.commits || []);
}

async function patchOf(url, { signal } = {}) {
  const text = await gmGet(url, { signal, patch: true });
  return String(text || '');
}

/**
 * 提交范围：全部改动、单个提交、上次 review 之后。
 * 单提交用 commit/<sha>.diff，后者用 compare/<from>...<head>.diff；
 * 两者都是页面同源链接，不额外消耗 REST 配额。
 */
export function createRangeSource(pr, { pull = {}, signal, fullPayload, meta } = {}) {
  let options = [];
  let current = hashRange();
  let loaded = false;

  async function loadOptions() {
    let error = '';
    let commits = [];
    try { commits = await commitsOf(pr, { signal }); } catch (cause) {
      error = `读取提交列表失败：${cause instanceof Error ? cause.message : String(cause)}`;
    }
    const list = [{ id: 'all', label: '全部改动', kind: 'all', detail: `${pull.base?.ref || 'base'} → ${pull.head?.ref || 'head'}` }];
    const last = commits.length ? await lastReviewedSha(pr, { signal }) : '';
    if (last && commits.some((commit) => commit.oid === last)) {
      list.push({
        id: `last:${last}`, label: '上次 review 之后', kind: 'last-review', sha: last,
        detail: `从 ${short(last)} 到 ${short(pull.head?.sha || '')}`,
      });
    }
    for (const commit of commits) {
      const author = commit.authors?.[0]?.login || commit.committer?.login || '';
      list.push({
        id: commit.oid, label: commit.shortMessage || short(commit.oid), kind: 'commit', sha: commit.oid,
        author, at: Date.parse(commit.committedDate) || 0,
        detail: `${short(commit.oid)}${author ? ` · ${author}` : ''}`,
      });
    }
    options = list;
    loaded = true;
    if (!options.some((option) => option.id === current)) {
      if (current !== 'all') error = `${error ? `${error}；` : ''}链接里的范围不存在，已回到全部改动`;
      current = 'all';
    }
    return { options, current, ...(error ? { error } : {}) };
  }

  async function select(id) {
    if (!loaded) await loadOptions();
    const option = options.find((item) => item.id === id);
    if (!option) throw new Error('这个范围已失效，请刷新页面后重试');
    if (option.kind === 'all') {
      current = 'all';
      return fullPayload ? fullPayload() : null;
    }
    let patch;
    let baseRef;
    let headRef;
    let before;
    let after;
    if (option.kind === 'commit') {
      const sha = option.sha || option.id;
      patch = await patchOf(`https://github.com/${pr.owner}/${pr.repo}/commit/${sha}.diff`, { signal });
      baseRef = `${sha}^`;
      headRef = sha;
      before = '父提交';
      after = short(sha);
    } else {
      const from = option.sha;
      const to = pull.head?.sha || '';
      if (!from || !to) throw new Error('缺少上次 review 或当前 head 的提交号');
      patch = await patchOf(`https://github.com/${pr.owner}/${pr.repo}/compare/${from}...${to}.diff`, { signal });
      baseRef = from;
      headRef = to;
      before = `上次 review ${short(from)}`;
      after = short(to);
    }
    const files = patch.trim() ? parsePatch(patch).files : [];
    const rangeMeta = {
      ...meta,
      before, after, baseRef, headRef,
      comparisonKey: `${meta.comparisonKey}:range:${option.id}`,
      note: `GitHub PR #${pr.number}：当前显示「${option.label}」；diff 由浏览器脚本在本地解析。`,
    };
    const built = await buildPayload(files, rangeMeta);
    current = option.id;
    return built.payload;
  }

  function reflect(id) {
    current = id;
    const hash = `#intentflow?range=${encodeURIComponent(id)}`;
    if (globalThis.location?.hash === hash) return;
    try { globalThis.history.replaceState(null, '', hash); } catch { /* 独立页面没有 history */ }
  }

  return { load: loadOptions, select, reflect, current: () => current };
}

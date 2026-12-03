import '@intentflow/ui/styles.css';
import { mountWorkbench } from 'intentflow-frontend/workbench';
import { parsePrUrl } from './github.js';
import { clearStageMarks } from 'intentflow-frontend/lib/marks';
import { setGitHubReviewOpen } from 'intentflow-frontend/lib/githubReview';
import { createPrSource } from './prSource.js';
import { UPDATE_URL, fetchLatestVersion, fetchReleaseNotes } from './update.js';

const HASH = '#intentflow';
// 范围切换会把地址写成 #intentflow?range=<sha>，仍然算工作台打开。
const isIntentflowHash = () => location.hash === HASH || location.hash.startsWith(`${HASH}?`);
const TAB = 'data-intentflow-tab';
const workbenchCss = `${__INTENTFLOW_CSS__}\n#root, #root > div { height: 100%; min-height: 0; }`;
let active = null; // { host, root, source, key }
let tabEl = null;
let tabItem = null;
let stylesAdded = false;
let sheet;
// GitHub 原生评审弹窗：打开时工作台让位（整体下移到弹窗下缘）。
let reviewRect = null;
let reviewOpen = false;
let reviewTimer = 0;
const REVIEW_FIELD = 'textarea[name^="pull_request_review"], #review_body, #pull_request_review_body, [data-review-form] textarea';

function addStyles() {
  if (stylesAdded) return;
  stylesAdded = true;
  const style = document.createElement('style');
  style.textContent = `
a[${TAB}] { cursor: pointer; }
a[${TAB}][data-intentflow-active="true"] { color: var(--fgColor-default, #1f2328); font-weight: 600; box-shadow: inset 0 -2px var(--borderColor-accent-emphasis, #fd8c73); }
`;
  document.head.append(style);
}

function findTabList() {
  const files = document.getElementById('prs-files-anchor-tab')
    || [...document.querySelectorAll('a[href]')].find((link) => /\/(?:files|changes)$/.test(new URL(link.href).pathname) && /Files changed/i.test(link.textContent || ''));
  if (!files || !files.parentElement) return null;
  // 新版 UI 的 tab 在 <li> 里；必须插到 <li> 的兄弟位置，否则被 overflow 裁掉。
  const item = files.closest('li') || files;
  if (!item.parentElement) return null;
  return { files, item, list: item.parentElement };
}

function ensureTab() {
  const found = findTabList();
  if (!found) return null;
  const currentList = tabItem?.parentElement || (tabEl?.closest('li')?.parentElement ?? tabEl?.parentElement);
  if (tabEl?.isConnected && currentList === found.list) {
    removeStrayTabs();
    return tabEl;
  }
  tabItem?.remove();
  tabEl = null;
  addStyles();
  const tab = document.createElement('a');
  tab.className = found.files.className.replace(/\b(?:selected|selected__\w+)\b/g, '').replace(/\s+/g, ' ').trim();
  tab.href = HASH;
  tab.textContent = 'intentflow';
  tab.setAttribute(TAB, '');
  tab.setAttribute('data-turbo', 'false');
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-label', 'intentflow 工作台');
  tab.removeAttribute('id');
  tab.removeAttribute('aria-current');
  tab.removeAttribute('data-telemetry-action');
  tab.removeAttribute('data-discover');
  tab.addEventListener('click', (event) => {
    // 只保留本次点击的时刻；同名旧标记会让阶段差值取错。
    try { performance.clearMarks('if:tab-click'); performance.mark('if:tab-click'); } catch { /* 无 Performance API */ }
    event.preventDefault();
    event.stopPropagation();
    if (isIntentflowHash()) {
      if (history.state?.intentflow) history.back();
      else {
        history.replaceState(history.state, '', `${location.pathname}${location.search}`);
        sync();
      }
      return;
    }
    history.pushState({ ...history.state, intentflow: true }, '', `${location.pathname}${location.search}${HASH}`);
    sync();
  });
  if (found.item !== found.files) {
    const item = document.createElement('li');
    item.className = found.item.className.replace(/\b(?:selected|selected__\w+)\b/g, '').replace(/\s+/g, ' ').trim();
    item.setAttribute('data-intentflow-tab-item', '');
    item.append(tab);
    found.list.append(item);
    tabItem = item;
  } else {
    found.list.append(tab);
  }
  tabEl = tab;
  removeStrayTabs();
  return tab;
}

function removeStrayTabs() {
  for (const node of document.querySelectorAll('[data-intentflow-tab]')) {
    if (node === tabEl) continue;
    (node.closest('[data-intentflow-tab-item]') || node).remove();
  }
}

// 独立页面：工作台铺满视口，GitHub 的 PR 外壳被完整盖住，不参与布局。
function sizeHost(host) {
  const viewport = window.innerHeight;
  const height = `${viewport}px`;
  if (host.style.top !== '0px') host.style.top = '0px';
  if (host.style.height !== height) host.style.height = height;
}

// 找到 GitHub 评审弹窗的定位容器：textarea 的绝对/固定定位祖先。
function findReviewPopover() {
  for (const field of document.querySelectorAll(REVIEW_FIELD)) {
    const rect = field.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    let node = field;
    while (node && node !== document.body) {
      const position = getComputedStyle(node).position;
      if (position === 'absolute' || position === 'fixed') return node;
      node = node.parentElement;
    }
    return field;
  }
  return null;
}

// 弹窗由 GitHub 的 React 树按需挂载/卸载，只能轮询；只查几个选择器，成本恒定。
function syncReviewDialog() {
  if (!active) return;
  const popover = findReviewPopover();
  const open = Boolean(popover);
  reviewRect = popover ? popover.getBoundingClientRect() : null;
  if (open !== reviewOpen) {
    reviewOpen = open;
    setGitHubReviewOpen(open);
    // 原生评审弹窗是 GitHub 的 portal，工作台全屏时先让开，关闭后恢复。
    if (active) active.host.style.display = open ? 'none' : 'flex';
  }
  position();
}

let positionFrame = 0;
function position() {
  if (!active || positionFrame) return;
  positionFrame = requestAnimationFrame(() => {
    positionFrame = 0;
    if (active) sizeHost(active.host);
  });
}

function mount(pr) {
  clearStageMarks();
  try { performance.mark('if:mount-start'); } catch { /* 无 Performance API */ }
  const host = document.createElement('div');
  host.id = 'intentflow-userscript-root';
  // GitHub 可替换 head 中的样式。直接设置本次挂载的宿主，首帧就给 Shadow DOM 确定高度。
  Object.assign(host.style, {
    // 独立页面：从视口顶到视口底，盖住 GitHub 的 tab 栏、侧边栏与时间线。
    position: 'fixed', top: '0', left: '0', right: '0', height: '100dvh', zIndex: '1000', display: 'flex', flexDirection: 'column',
    boxSizing: 'border-box', minHeight: '0', overflow: 'hidden',
    background: 'var(--bg, #fff)', boxShadow: '0 -1px 0 var(--line, #d0d7de)',
  });
  sizeHost(host);
  const shadow = host.attachShadow({ mode: 'open' });
  // 47 KB 样式每次重开都解析会拖慢首屏；支持时只解析一次并复用。
  if (typeof CSSStyleSheet === 'function' && typeof ShadowRoot === 'function' && 'adoptedStyleSheets' in ShadowRoot.prototype) {
    if (!sheet) {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(workbenchCss);
    }
    shadow.adoptedStyleSheets = [sheet];
  } else {
    const style = document.createElement('style');
    style.textContent = workbenchCss;
    shadow.append(style);
  }
  const container = document.createElement('div');
  container.id = 'root';
  shadow.append(container);
  document.body.append(host);
  try { performance.mark('if:mount-host'); } catch { /* 无 Performance API */ }
  const goBack = () => {
    if (history.state?.intentflow) history.back();
    else {
      history.replaceState(history.state, '', `${location.pathname}${location.search}`);
      sync();
    }
  };
  const source = createPrSource(pr, {
    onExit: leaveWorkbench,
    onBack: goBack,
    version: __INTENTFLOW_VERSION__,
    checkUpdate: async () => {
      const latest = await fetchLatestVersion();
      return latest ? { latest, url: UPDATE_URL } : null;
    },
    releaseNotes: (version) => fetchReleaseNotes(version),
  });
  try { performance.mark('if:source-ready'); } catch { /* 无 Performance API */ }
  // 样式和 React 首帧期间先读；AppProvider 随后拿到同一个 promise。
  try { performance.mark('if:fetch-start'); } catch { /* 无 Performance API */ }
  source.fetchPayload().catch(() => { /* AppProvider 会显示错误 */ });
  try { performance.mark('if:fetch-called'); } catch { /* 无 Performance API */ }
  const root = mountWorkbench(container, source);
  try { performance.mark('if:root-render'); } catch { /* 无 Performance API */ }
  active = { host, root, source, key: `${pr.owner}/${pr.repo}#${pr.number}` };
  document.addEventListener('scroll', position, { passive: true, capture: true });
  window.addEventListener('resize', position);
  clearInterval(reviewTimer);
  reviewTimer = window.setInterval(syncReviewDialog, 400);
  syncReviewDialog();
}

// 发布成功后不再留在工作台：回到 PR 顶部，tab 仍在，可再次打开。
function leaveWorkbench() {
  if (!active) return;
  const host = active.host;
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
  if (isIntentflowHash()) history.replaceState(history.state, '', `${location.pathname}${location.search}`);
  markTab(false);
  if (reduce) { destroy(); return; }
  // 宿主淡出后再卸载，避免直接闪回 GitHub 造成跳帧。
  host.style.transition = 'opacity 160ms ease';
  host.style.opacity = '0';
  window.setTimeout(() => { if (active?.host === host) destroy(); }, 170);
}

function destroy() {
  if (!active) return;
  document.removeEventListener('scroll', position, { capture: true });
  window.removeEventListener('resize', position);
  try { active.source.dispose?.(); } catch { /* 已关闭 */ }
  try { active.root.unmount(); } catch { /* 页面已被 Turbo 替换 */ }
  active.host.remove();
  active = null;
  cancelAnimationFrame(positionFrame);
  positionFrame = 0;
  clearInterval(reviewTimer);
  reviewTimer = 0;
  reviewRect = null;
  reviewOpen = false;
  setGitHubReviewOpen(false);
}

function markTab(open) {
  if (!tabEl) return;
  tabEl.dataset.intentflowActive = open ? 'true' : 'false';
  if (open) tabEl.setAttribute('aria-current', 'page');
  else tabEl.removeAttribute('aria-current');
}

function removeTab() {
  tabItem?.remove();
  tabEl?.remove();
  tabEl = null;
  tabItem = null;
}

function sync() {
  const pr = parsePrUrl();
  if (!pr) { destroy(); removeTab(); return; }
  const tab = ensureTab();
  const open = isIntentflowHash();
  const key = `${pr.owner}/${pr.repo}#${pr.number}`;
  if (open) {
    // 等 GitHub 把 tab 栏渲染出来再接管，避免遮住 PR 头部。
    if (!tab && !active) return;
    if (!active || active.key !== key) { destroy(); mount(pr); }
    markTab(true);
    position();
  } else {
    if (active) destroy();
    markTab(false);
  }
}

// 清理旧版扩展存储，不读取值。
if (typeof GM_deleteValue === 'function') {
  try { GM_deleteValue('intentflow.github.token'); } catch { /* 存储不可用 */ }
}

window.addEventListener('hashchange', sync);
window.addEventListener('popstate', sync);
window.addEventListener('turbo:load', sync);
document.addEventListener('turbo:before-render', destroy);
document.addEventListener('turbo:before-cache', destroy);
// GitHub 客户端导航不一定触发 turbo:load；只在 PR 页面轻量轮询。
setInterval(sync, 800);
sync();

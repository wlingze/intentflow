// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UpdateBadge, summaryLines } from './UpdateBadge';

const { fetchUpdateStatus, fetchReleaseNotes, source } = vi.hoisted(() => ({
  fetchUpdateStatus: vi.fn(),
  fetchReleaseNotes: vi.fn(),
  source: { current: {} as Record<string, unknown> },
}));

vi.mock('../lib/api', () => ({ fetchUpdateStatus, fetchReleaseNotes }));
vi.mock('../state/AppProvider', () => ({ useWorkbenchSource: () => source.current }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const serverUpdate = (latest = 'v9.9.9') => ({
  current: 'v0.1.0',
  latest,
  available: true,
  url: `https://example.test/releases/${latest}`,
  checked_at: '2026-12-03T00:00:00Z',
});

beforeEach(() => {
  window.localStorage.clear();
  fetchUpdateStatus.mockReset().mockResolvedValue({ current: 'v0.1.0', available: false, checked_at: '2026-12-03T00:00:00Z' });
  fetchReleaseNotes.mockReset().mockResolvedValue('');
  source.current = { updateCheck: true };
});

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

async function mount() {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(<UpdateBadge />));
  // 等版本检查的 promise 落地。
  await act(async () => { await Promise.resolve(); });
  return container;
}

const badge = () => container!.querySelector<HTMLButtonElement>('button[aria-label^="有新版本"]');

describe('顶栏更新标记', () => {
  it('没有新版本时不渲染任何东西', async () => {
    const node = await mount();
    expect(node.innerHTML).toBe('');
  });

  it('有新版本时标题旁只出现小标记，不带整条提示', async () => {
    fetchUpdateStatus.mockResolvedValue(serverUpdate());
    const node = await mount();
    expect(badge()?.textContent).toContain('v9.9.9');
    expect(node.querySelector('.bar')).toBeNull();
    expect(node.textContent).not.toContain('新版本');
  });

  it('点开面板显示版本对比、说明摘要与两个入口', async () => {
    fetchUpdateStatus.mockResolvedValue(serverUpdate());
    fetchReleaseNotes.mockResolvedValue('# 变更\n- 修复登录问题\n- 加速 diff 渲染\n- 补充键盘快捷键\n- 第五行不该出现\n- 第六行也不该出现');
    await mount();
    await act(async () => badge()!.click());
    expect(fetchReleaseNotes).toHaveBeenCalledWith('v9.9.9');
    const panel = container!.querySelector('[role="dialog"][aria-label="版本更新"]')!;
    expect(panel.textContent).toContain('v0.1.0');
    expect(panel.textContent).toContain('v9.9.9');
    const notes = [...panel.querySelectorAll('li')].map((item) => item.textContent);
    expect(notes).toEqual(['变更', '修复登录问题', '加速 diff 渲染', '补充键盘快捷键']);
    const links = [...panel.querySelectorAll('a')];
    expect(links.find((link) => link.textContent === '查看完整更新说明')?.getAttribute('href')).toBe('https://example.test/releases/v9.9.9');
    expect(links.find((link) => link.textContent === '立即更新')?.getAttribute('href')).toBe('https://example.test/releases/v9.9.9');
  });

  it('Esc 与点空白都能关闭面板', async () => {
    fetchUpdateStatus.mockResolvedValue(serverUpdate());
    await mount();
    await act(async () => badge()!.click());
    expect(container!.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(container!.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => badge()!.click());
    expect(container!.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => window.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
    expect(container!.querySelector('[role="dialog"]')).toBeNull();
  });

  it('「不再提示这个版本」写进 localStorage；下个版本再出现', async () => {
    fetchUpdateStatus.mockResolvedValue(serverUpdate());
    await mount();
    await act(async () => badge()!.click());
    const dismiss = [...container!.querySelectorAll('button')].find((button) => button.textContent === '不再提示这个版本')!;
    await act(async () => dismiss.click());
    expect(window.localStorage.getItem('intentflow.update.dismissed')).toBe('v9.9.9');
    expect(badge()).toBeNull();

    // 同一版本重开店：仍然隐藏。
    await act(async () => root!.unmount());
    root = createRoot(container!);
    await act(async () => root!.render(<UpdateBadge />));
    await act(async () => { await Promise.resolve(); });
    expect(badge()).toBeNull();

    // 新版本：重新提示。
    fetchUpdateStatus.mockReset().mockResolvedValue(serverUpdate('v9.9.10'));
    await act(async () => root!.unmount());
    root = createRoot(container!);
    await act(async () => root!.render(<UpdateBadge />));
    await act(async () => { await Promise.resolve(); });
    expect(badge()?.textContent).toContain('v9.9.10');
  });

  it('油猴脚本用 @updateURL 作为立即更新入口', async () => {
    source.current = {
      version: '0.4.0',
      checkUpdate: async () => ({ latest: '0.5.0', url: 'https://example.test/intentflow.user.js' }),
    };
    await mount();
    await act(async () => { await Promise.resolve(); });
    expect(badge()?.textContent).toContain('0.5.0');
    await act(async () => badge()!.click());
    const links = [...container!.querySelectorAll('[role="dialog"] a')];
    expect(links.find((link) => link.textContent === '立即更新')?.getAttribute('href')).toBe('https://example.test/intentflow.user.js');
    expect(links.find((link) => link.textContent === '查看完整更新说明')?.getAttribute('href')).toBe('https://github.com/wlingze/intentflow/releases/tag/v0.5.0');
  });

  it('说明拉不到时只显示版本与链接', async () => {
    fetchUpdateStatus.mockResolvedValue(serverUpdate());
    fetchReleaseNotes.mockRejectedValue(new Error('403'));
    await mount();
    await act(async () => badge()!.click());
    const panel = container!.querySelector('[role="dialog"]')!;
    expect(panel.querySelectorAll('li')).toHaveLength(0);
    expect(panel.textContent).toContain('查看完整更新说明');
  });
});

describe('说明摘要', () => {
  it('去掉 Markdown 记号并截断空白行', () => {
    expect(summaryLines('\n# 标题\n\n* 第一点\n> [链接](https://x.test)\n', 3)).toEqual(['标题', '第一点', '链接']);
  });
});

// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProvider, useApp, type AppState } from '../state/AppProvider';
import type { WorkbenchSource } from '../lib/api';
import type { Payload } from '../types';
import { DiffStage } from './DiffStage';

vi.mock('@intentflow/ui/file-icon', () => ({ FileIcon: () => null }));
vi.mock('./DiffHorizontalScroll', () => ({ DiffHorizontalScroll: () => null }));

let root: Root;
let container: HTMLDivElement;
let frames: Map<number, FrameRequestCallback>;
let source: WorkbenchSource;
let update: (payload: Payload) => void;
let latest: AppState;
let payload: Payload;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Probe() {
  latest = useApp();
  return <DiffStage />;
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  frames = new Map();
  let id = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++id, callback); return id; });
  vi.stubGlobal('cancelAnimationFrame', (key: number) => frames.delete(key));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
  HTMLElement.prototype.scrollTo = function (options?: ScrollToOptions | number) {
    if (typeof options === 'object') this.scrollTop = options.top ?? this.scrollTop;
  };
  HTMLElement.prototype.scrollIntoView = () => {};
  payload = {
    code: { root: '', skipped: [], truncated: false, files: Array.from({ length: 8 }, (_, i) => ({
      path: `file-${i}.txt`, status: 'added', language: 'text', before: '',
      after: Array.from({ length: 40 }, (_, n) => `file ${i} line ${n + 1}`).join('\n'),
    })) },
    review: { comparison: {} } as Payload['review'],
    session: { version: 1, comments: [], viewed: [], reviewed_hunks: [], updated_at: '', context: {
      session_id: 'reviewed-test', comparison_id: 'compare-test', repository: 'test', branch: 'main',
      base: 'base', head: 'head', revision: 'range', subdir: '', diff_digest: 'diff',
    } },
    submission: { enabled: false },
  };
  source = {
    fetchPayload: async () => payload,
    fetchRevisions: async () => ({ base: 'base', head: 'head', current: 'range', dirty: false, revisions: [] }),
    subscribe: (listener) => { update = listener; return () => {}; },
  };
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function settle() {
  for (let pass = 0; pass < 12 && frames.size; pass++) {
    await act(async () => {
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach((callback) => callback(0));
      vi.runAllTicks();
    });
  }
}

async function mount() {
  await act(async () => root.render(<AppProvider source={source}><Probe /></AppProvider>));
  await settle();
}

async function click(element: HTMLElement) {
  expect(element).toBeTruthy();
  await act(async () => { element.click(); vi.runAllTicks(); });
  await settle();
}

function reviewed(index: number) {
  return container.querySelector<HTMLInputElement>(`[data-file="file-${index}.txt"] input[type="checkbox"]`)!;
}

function toggle(index: number) {
  return container.querySelector<HTMLButtonElement>(`[data-file="file-${index}.txt"] [data-file-head] button[aria-expanded]`)!;
}

function button(text: string) {
  return [...container.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent === text)!;
}

async function scroll(top: number) {
  const scroller = container.querySelector<HTMLElement>('[data-review-scroll]')!;
  await act(async () => { scroller.scrollTop = top; scroller.dispatchEvent(new Event('scroll')); });
  await settle();
}

describe('已查看按钮（真实状态与存储）', () => {
  it('左右同步开关只在分栏显示，并在重新进入后保留设置', async () => {
    await mount();
    expect(button('左右同步滚动').getAttribute('aria-pressed')).toBe('false');
    await click(button('左右同步滚动'));
    expect(latest.code.syncScroll).toBe(true);
    await click(button('统一'));
    expect(button('左右同步滚动')).toBeUndefined();
    await click(button('分栏'));
    expect(button('左右同步滚动').getAttribute('aria-pressed')).toBe('true');
    await click(button('自动换行'));
    expect(button('左右同步滚动').disabled).toBe(true);
    await click(button('自动换行'));
    await act(async () => root.render(null));
    await mount();
    expect(button('左右同步滚动').getAttribute('aria-pressed')).toBe('true');
    expect(button('左右同步滚动').disabled).toBe(false);
  });

  it('勾选后滚动卸载、后台刷新和重新进入均保留标记与收起状态', async () => {
    await mount();
    await click(toggle(1));
    await click(reviewed(0));
    expect(reviewed(0).checked).toBe(true);
    expect(toggle(0).getAttribute('aria-expanded')).toBe('false');
    expect(toggle(1).getAttribute('aria-expanded')).toBe('false');
    await scroll(4000);
    expect(toggle(0)).toBeNull();
    await act(async () => update({ ...payload, code: { ...payload.code, files: payload.code.files.map((file) => ({ ...file })) } }));
    await scroll(0);
    expect(reviewed(0).checked).toBe(true);
    expect(toggle(0).getAttribute('aria-expanded')).toBe('false');
    expect(toggle(1).getAttribute('aria-expanded')).toBe('false');
    await act(async () => root.render(null));
    await mount();
    expect(reviewed(0).checked).toBe(true);
    expect(toggle(0).getAttribute('aria-expanded')).toBe('false');
  });

  it('取消已查看只打开当前文件，其他手动收起的文件不受影响', async () => {
    await mount();
    await click(toggle(1));
    await click(reviewed(0));
    await click(reviewed(0));
    expect(reviewed(0).checked).toBe(false);
    expect(toggle(0).getAttribute('aria-expanded')).toBe('true');
    expect(toggle(1).getAttribute('aria-expanded')).toBe('false');
    expect(latest.viewed).toEqual([]);
    expect(latest.reviewedHunks).toEqual([]);
    await scroll(4000);
    await scroll(0);
    expect(reviewed(0).checked).toBe(false);
    expect(toggle(0).getAttribute('aria-expanded')).toBe('true');
    expect(toggle(1).getAttribute('aria-expanded')).toBe('false');
  });

  it('批量已读和未读按操作切换，不会被旧段落标记重新勾选', async () => {
    await mount();
    await click(reviewed(0));
    await click(button('全部已读'));
    expect(latest.viewed).toHaveLength(payload.code.files.length);
    expect(toggle(0).getAttribute('aria-expanded')).toBe('false');
    await click(button('全部未读'));
    expect(latest.viewed).toEqual([]);
    expect(latest.reviewedHunks).toEqual([]);
    expect(reviewed(0).checked).toBe(false);
    expect(toggle(0).getAttribute('aria-expanded')).toBe('true');
  });

  it('刷新时只有正文改变的文件失去旧标记并重新展开', async () => {
    await mount();
    await click(reviewed(0));
    await click(reviewed(1));
    await act(async () => update({ ...payload, code: { ...payload.code,
      files: payload.code.files.map((file, index) => index ? { ...file } : { ...file, after: file.after + '\nnew change' }),
    } }));
    await settle();
    expect(reviewed(0).checked).toBe(false);
    expect(toggle(0).getAttribute('aria-expanded')).toBe('true');
    expect(reviewed(1).checked).toBe(true);
    expect(toggle(1).getAttribute('aria-expanded')).toBe('false');
  });
});

// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fileDigest } from '../lib/hash';
import type { CodeFile, DiffLayout } from '../types';
import { DiffStage } from './DiffStage';

const { useApp, source, dispatch } = vi.hoisted(() => ({
  useApp: vi.fn(), source: { fetchFile: vi.fn() }, dispatch: vi.fn(),
}));
vi.mock('../state/AppProvider', () => ({ useApp, useAppDispatch: () => dispatch, useWorkbenchSource: () => source }));
vi.mock('@intentflow/ui/file-icon', () => ({ FileIcon: () => null }));
vi.mock('./DiffHorizontalScroll', () => ({ DiffHorizontalScroll: () => null }));

let root: Root;
let container: HTMLDivElement;
let frames: Map<number, FrameRequestCallback>;
let frameId: number;
let state: ReturnType<typeof appState>;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function appState(files: CodeFile[], layout: DiffLayout = 'split') {
  return {
    payload: { code: { files, skipped: [] }, review: { comparison: {} } },
    comments: [], reviewedHunks: [], viewed: [] as string[], preview: false, pending: [],
    code: { layout, wrap: false, word: '', visible: [], mounted: [],
      reveal: null as { file: string; token: number } | null, revealToken: 0 },
  };
}

beforeEach(() => {
  frames = new Map();
  frameId = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++frameId, callback);
    return frameId;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
  HTMLElement.prototype.scrollTo = function (this: HTMLElement, options?: ScrollToOptions | number) {
    if (typeof options === 'object') this.scrollTop = options.top ?? this.scrollTop;
  };
  source.fetchFile.mockReset();
  dispatch.mockReset();
  useApp.mockImplementation(() => state);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function flushFrames() {
  for (let pass = 0; pass < 4 && frames.size; pass++) {
    await act(async () => {
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach((callback) => callback(0));
    });
  }
}

async function render(files?: CodeFile[], layout?: DiffLayout) {
  if (files) state = appState(files, layout);
  await act(async () => root.render(<DiffStage />));
  await flushFrames();
}

async function click(element: HTMLElement) {
  expect(element).toBeTruthy();
  await act(async () => element.click());
  await flushFrames();
}

function toggle(path: string) {
  return container.querySelector<HTMLButtonElement>(`[data-file="${path}"] [data-file-head] button[aria-expanded]`)!;
}

function gaps() {
  return [...container.querySelectorAll<HTMLButtonElement>('button[title^="展开 5 行"]')];
}

function line(n: number, side = 'after') {
  return container.querySelector(`[data-line="${n}"][data-side="${side}"] [data-source]`);
}

function partialFile() {
  const fullLines = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`);
  fullLines[19] = 'new one';
  fullLines[35] = 'new two';
  const after = fullLines.slice(0, 39).map((text, i) => (i >= 16 && i <= 22) || i >= 32 ? text : '');
  const before = [...after];
  before[19] = 'old one';
  before[35] = 'old two';
  const file: CodeFile = { path: 'partial.txt', status: 'modified', language: 'text',
    before: before.join('\n'), after: after.join('\n'), partial: true };
  return { file, text: fullLines.join('\n') };
}

describe.each(['split', 'unified'] as const)('折叠区内容 (%s)', (layout) => {
  it('加载完成后只展开 5 行真实源码，继续展开复用正文', async () => {
    const { file, text } = partialFile();
    let resolve!: (text: string) => void;
    source.fetchFile.mockReturnValue(new Promise<string>((done) => { resolve = done; }));
    await render([file], layout);
    expect(line(12)).toBeNull();
    await click(gaps()[0]);
    expect(source.fetchFile).toHaveBeenCalledExactlyOnceWith(file.path);
    expect(gaps()[0].getAttribute('aria-busy')).toBe('true');
    expect(line(12)).toBeNull();
    await act(async () => resolve(text));
    await flushFrames();
    for (let n = 12; n <= 16; n++) {
      expect(line(n)?.textContent).toBe(`line ${n}`);
      if (layout === 'split') expect(line(n, 'before')?.textContent).toBe(`line ${n}`);
    }
    expect(line(11)).toBeNull();
    expect(line(27)).toBeNull();
    expect(container.querySelector('button[title="读取 head 版本并显示整个文件"]')?.getAttribute('aria-pressed')).toBe('false');
    await click(gaps()[0]);
    expect(line(7)?.textContent).toBe('line 7');
    expect(line(6)).toBeNull();
    expect(source.fetchFile).toHaveBeenCalledTimes(1);
  });
});

describe('展开失败和缓存', () => {
  it.each(['up', 'down', 'all'] as const)('从 %s 入口首次展开后，另外两个入口复用完整源码', async (first) => {
    const { file, text } = partialFile();
    source.fetchFile.mockResolvedValue(text);
    await render([file]);
    const upward = () => container.querySelector<HTMLButtonElement>('button[aria-label="向上展开 5 行"]')!;
    const downward = () => container.querySelector<HTMLButtonElement>('button[aria-label="向下展开 5 行"]')!;
    const all = () => container.querySelector<HTMLButtonElement>('button[title="读取 head 版本并显示整个文件"]')!;
    await click(first === 'up' ? upward() : first === 'down' ? downward() : all());
    expect(source.fetchFile).toHaveBeenCalledTimes(1);
    if (first === 'all') await click(container.querySelector('button[title="收起，回到 diff 视图"]')!);
    await click(upward());
    expect(line(first === 'up' ? 7 : 12)?.textContent).toBe(first === 'up' ? 'line 7' : 'line 12');
    await click(downward());
    expect(line(24)?.textContent).toBe('line 24');
    await click(all());
    expect(gaps()).toHaveLength(0);
    expect(source.fetchFile).toHaveBeenCalledTimes(1);
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'code/reveal' }));
  });

  it('请求尚未完成时卸载再挂载，仍复用同一份完整源码请求', async () => {
    const { file, text } = partialFile();
    let resolve!: (text: string) => void;
    source.fetchFile.mockReturnValue(new Promise<string>((done) => { resolve = done; }));
    await render([file]);
    await click(gaps()[0]);
    await act(async () => root.render(null));
    await render([file]);
    await click(gaps()[0]);
    await act(async () => resolve(text));
    await flushFrames();
    expect(line(12)?.textContent).toBe('line 12');
    expect(source.fetchFile).toHaveBeenCalledTimes(1);
    await act(async () => root.render(null));
    await render([file]);
    await click(gaps()[0]);
    expect(line(12)?.textContent).toBe('line 12');
    expect(source.fetchFile).toHaveBeenCalledTimes(1);
  });

  it('首次加载期间双击仍可展开整段，只发起一次读取', async () => {
    const { file, text } = partialFile();
    let resolve!: (text: string) => void;
    source.fetchFile.mockReturnValue(new Promise<string>((done) => { resolve = done; }));
    await render([file]);
    await click(gaps()[0]);
    await click(gaps()[0]);
    await act(async () => gaps()[0].dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    await act(async () => resolve(text));
    await flushFrames();
    expect(source.fetchFile).toHaveBeenCalledTimes(1);
    expect(line(1)?.textContent).toBe('line 1');
    expect(line(16)?.textContent).toBe('line 16');
    expect(line(27)).toBeNull();
  });

  it('展开全部和收起复用已加载正文，不会再出现占位空行', async () => {
    const { file, text } = partialFile();
    source.fetchFile.mockResolvedValue(text);
    await render([file]);
    await click(gaps()[0]);
    await click(container.querySelector('button[title="读取 head 版本并显示整个文件"]')!);
    expect(gaps()).toHaveLength(0);
    expect(line(1)?.textContent).toBe('line 1');
    await click(container.querySelector('button[title="收起，回到 diff 视图"]')!);
    expect(line(1)).toBeNull();
    expect(line(12)?.textContent).toBe('line 12');
    expect(source.fetchFile).toHaveBeenCalledTimes(1);
  });

  it('失败时不展开空行，重试仍只展开原请求的 5 行', async () => {
    const { file, text } = partialFile();
    source.fetchFile.mockRejectedValueOnce(new Error('网络失败')).mockResolvedValue(text);
    await render([file]);
    await click(gaps()[0]);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('网络失败');
    expect(line(12)).toBeNull();
    expect(gaps()[0].textContent).toBe('已折叠 16 行');
    await click(container.querySelector('[role="alert"] button')!);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(line(12)?.textContent).toBe('line 12');
    expect(line(11)).toBeNull();
    expect(source.fetchFile).toHaveBeenCalledTimes(2);
  });

  it('本地完整快照直接展开，不请求远端文件', async () => {
    const { file, text } = partialFile();
    await render([{ ...file, partial: false, after: text, before: text.replace('new one', 'old one').replace('new two', 'old two') }]);
    await click(gaps()[0]);
    expect(line(12)?.textContent).toBe('line 12');
    expect(source.fetchFile).not.toHaveBeenCalled();
  });

  it('同路径同长度的不同版本不能复用旧正文', async () => {
    const { file, text } = partialFile();
    source.fetchFile.mockResolvedValueOnce(text).mockResolvedValueOnce(text.replaceAll('line', 'next').replace('new one', 'new ONE'));
    await render([file]);
    await click(gaps()[0]);
    expect(line(12)?.textContent).toBe('line 12');
    const next = { ...file, after: file.after.replace('new one', 'new ONE') };
    await render([next]);
    await click(gaps()[0]);
    expect(line(12)?.textContent).toBe('next 12');
    expect(source.fetchFile).toHaveBeenCalledTimes(2);
  });

  it('文件版本切换后，旧请求晚到也不能覆盖新正文或展开范围', async () => {
    const { file, text } = partialFile();
    let resolveOld!: (text: string) => void;
    source.fetchFile.mockReturnValueOnce(new Promise<string>((done) => { resolveOld = done; }))
      .mockResolvedValueOnce(text.replaceAll('line', 'next').replace('new one', 'new ONE'));
    await render([file]);
    await click(gaps()[0]);
    await render([{ ...file, after: file.after.replace('new one', 'new ONE') }]);
    await click(gaps()[0]);
    await act(async () => resolveOld(text));
    await flushFrames();
    expect(line(12)?.textContent).toBe('next 12');
    expect(line(11)).toBeNull();
    expect(source.fetchFile).toHaveBeenCalledTimes(2);
  });
});

function longFiles(): CodeFile[] {
  return Array.from({ length: 8 }, (_, i) => ({
    path: `file-${i}.txt`, status: 'added', language: 'text', before: '',
    after: Array.from({ length: 40 }, (_, n) => `file ${i} line ${n + 1}`).join('\n'),
  }));
}

async function scroll(top: number) {
  const scroller = container.querySelector<HTMLElement>('[data-review-scroll]')!;
  await act(async () => {
    scroller.scrollTop = top;
    scroller.dispatchEvent(new Event('scroll'));
  });
  await flushFrames();
}

describe('文件卡片折叠状态', () => {
  it('手动收起多个文件，滚出虚拟窗口再回来仍保持收起', async () => {
    const files = longFiles();
    await render(files);
    await click(toggle(files[0].path));
    await click(toggle(files[1].path));
    await scroll(4000);
    expect(toggle(files[0].path)).toBeNull();
    expect(toggle(files[1].path)).toBeNull();
    await scroll(0);
    expect(toggle(files[0].path).getAttribute('aria-expanded')).toBe('false');
    expect(toggle(files[1].path).getAttribute('aria-expanded')).toBe('false');
    expect(toggle(files[2].path).getAttribute('aria-expanded')).toBe('true');
    state = { ...state, code: { ...state.code, layout: 'unified', wrap: true } };
    await render();
    expect(toggle(files[0].path).getAttribute('aria-expanded')).toBe('false');
    expect(toggle(files[1].path).getAttribute('aria-expanded')).toBe('false');
  });

  it('后台刷新不打开收起的卡片，文件树新跳转只打开目标文件', async () => {
    const files = longFiles();
    await render(files);
    await click(toggle(files[0].path));
    await click(toggle(files[1].path));
    await render(files.map((file) => ({ ...file })));
    expect(toggle(files[0].path).getAttribute('aria-expanded')).toBe('false');
    state = { ...state, code: { ...state.code, reveal: { file: files[0].path, token: 1 }, revealToken: 1 } };
    await render();
    expect(toggle(files[0].path).getAttribute('aria-expanded')).toBe('true');
    expect(toggle(files[1].path).getAttribute('aria-expanded')).toBe('false');
    await click(toggle(files[0].path));
    // 目标文件的正文刷新不能重放旧导航 token。
    state = { ...state, payload: { ...state.payload, code: { files: files.map((file, i) => i ? file : { ...file, after: file.after + '\nnew' }), skipped: [] } } };
    await render();
    expect(toggle(files[0].path).getAttribute('aria-expanded')).toBe('false');
  });

  it('窗口外的已查看/未读切换仍按操作收起和打开文件', async () => {
    const files = longFiles();
    await render(files);
    await click(toggle(files[0].path));
    await scroll(4000);
    state = { ...state, viewed: [fileDigestEntry(files[0])] };
    await render();
    state = { ...state, viewed: [] };
    await render();
    await scroll(0);
    expect(toggle(files[0].path).getAttribute('aria-expanded')).toBe('true');
  });
});

function fileDigestEntry(file: CodeFile) {
  return `${file.path}#${fileDigest(file.path, file.before, file.after)}`;
}

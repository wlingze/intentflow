// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shutdownServer } from '../lib/api';
import { SubmitMenu } from './SubmitMenu';

const { submitReview, state, source } = vi.hoisted(() => ({
  submitReview: vi.fn(),
  state: { current: {} as Record<string, unknown> },
  source: { current: {} as Record<string, unknown> },
}));

vi.mock('../lib/api', () => ({ shutdownServer: vi.fn(), submitReview }));
vi.mock('../state/AppProvider', () => ({
  useApp: () => state.current,
  useAppDispatch: () => () => {},
  useWorkbenchSource: () => source.current,
  reviewDocument: (value: Record<string, any>) => ({
    version: 1,
    context: value.payload.session.context,
    comments: value.comments,
    viewed: value.viewed,
    reviewed_hunks: value.reviewedHunks,
    updated_at: '',
  }),
  saveCurrentReview: vi.fn(),
}));

let root: Root | null = null;
let container: HTMLDivElement | null = null;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  // jsdom 没有 EventSource；组件只把它当心跳，测试里关掉即可。
  vi.stubGlobal('EventSource', class { close() {} });
  submitReview.mockReset();
  state.current = {
    payload: {
      submission: { enabled: true },
      session: { context: { comparison_id: 'cmp-1', repository: 'wlingze/intentflow-review-e2e', branch: 'main', revision: 'head', base: 'a'.repeat(40), head: 'b'.repeat(40) } },
      review: {},
      capabilities: {},
    },
    comments: [],
    revisionLoading: null,
    publishLabel: '',
    viewed: [],
    reviewedHunks: [],
  };
  source.current = {};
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
  await act(async () => root!.render(<SubmitMenu />));
  return container;
}

async function openMenu() {
  if (!container) await mount();
  const trigger = [...container!.querySelectorAll('button')].find((button) => button.textContent?.includes('提交 Review'))!;
  await act(async () => trigger.click());
  return container!.querySelector<HTMLTextAreaElement>('textarea[aria-label="审阅总结"]')!;
}

function type(textarea: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  setter.call(textarea, value);
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
}

function press(textarea: HTMLTextAreaElement, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init });
  textarea.dispatchEvent(event);
  return event;
}

describe('提审总结的提交快捷键', () => {
  it('Ctrl+Enter 提交一次，输入框有可见提示', async () => {
    submitReview.mockResolvedValue({ status: 'ok' });
    const textarea = await openMenu();
    expect(container!.textContent).toContain('Enter 提交');
    await act(async () => {
      type(textarea, '整体没问题');
      press(textarea, { ctrlKey: true });
    });
    expect(submitReview).toHaveBeenCalledTimes(1);
    expect(submitReview.mock.calls[0][0]).toMatchObject({ action: 'submit', summary: '整体没问题' });
    await act(async () => { await Promise.resolve(); });
    expect(container!.textContent).toContain('审阅已提交');
  });

  it('Cmd+Enter 同样提交', async () => {
    submitReview.mockResolvedValue({ status: 'ok' });
    const textarea = await openMenu();
    await act(async () => {
      type(textarea, 'mac');
      press(textarea, { metaKey: true });
    });
    expect(submitReview).toHaveBeenCalledTimes(1);
  });

  it('同一帧连按两次只提交一次', async () => {
    let resolve!: (value: { status: string }) => void;
    submitReview.mockReturnValue(new Promise((done) => { resolve = done; }));
    const textarea = await openMenu();
    await act(async () => {
      type(textarea, 'dup');
      press(textarea, { ctrlKey: true });
      press(textarea, { metaKey: true });
    });
    expect(submitReview).toHaveBeenCalledTimes(1);
    await act(async () => resolve({ status: 'ok' }));
  });

  it('Enter 不提交', async () => {
    submitReview.mockResolvedValue({ status: 'ok' });
    const textarea = await openMenu();
    let event!: KeyboardEvent;
    await act(async () => {
      type(textarea, 'line');
      event = press(textarea);
    });
    expect(submitReview).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('提交失败保留输入内容并提示错误', async () => {
    submitReview.mockRejectedValue(new Error('网络中断'));
    const textarea = await openMenu();
    await act(async () => {
      type(textarea, '别丢');
      press(textarea, { ctrlKey: true });
    });
    await act(async () => { await Promise.resolve(); });
    const kept = container!.querySelector<HTMLTextAreaElement>('textarea[aria-label="审阅总结"]')!;
    expect(kept.value).toBe('别丢');
    expect(container!.textContent).toContain('网络中断');
    // 失败后可以重试。
    await act(async () => press(kept, { ctrlKey: true }));
    await act(async () => { await Promise.resolve(); });
    expect(submitReview).toHaveBeenCalledTimes(2);
  });
});

describe('没有 GitHub 目标时的复制动作', () => {
  const localState = () => ({
    payload: {
      submission: { enabled: false },
      capabilities: { shutdown: true, watch: true, build: 'build-1' },
      session: {
        version: 1,
        context: { comparison_id: 'cmp-local', repository: '/repo/local', branch: 'main', revision: 'worktree', base: 'a'.repeat(40), head: 'WORKTREE' },
        comments: [], viewed: [], reviewed_hunks: [], updated_at: '',
      },
      review: { before: 'HEAD', after: '工作区', notes: [] },
    },
    comments: [],
    revisionLoading: null,
    publishLabel: '',
    viewed: [],
    reviewedHunks: [],
  });

  it('底部换成复制 / 复制并关闭，复制复用 Markdown 导出', async () => {
    state.current = localState();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await openMenu();

    const buttons = [...container!.querySelectorAll('button')];
    const copy = buttons.find((button) => button.textContent === '复制')!;
    const close = buttons.find((button) => button.textContent === '复制并关闭')!;
    expect(copy).toBeTruthy();
    expect(close).toBeTruthy();
    expect(container!.textContent).not.toContain('提交并关闭');

    await act(async () => copy.click());
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0][0]).toContain('# Review: HEAD → 工作区');
  });

  it('复制并关闭先复制再关闭服务', async () => {
    state.current = localState();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const confirm = vi.fn().mockReturnValue(true);
    vi.stubGlobal('confirm', confirm);
    await openMenu();

    const close = [...container!.querySelectorAll('button')].find((button) => button.textContent === '复制并关闭')!;
    await act(async () => { close.click(); await Promise.resolve(); });
    expect(confirm).toHaveBeenCalled();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(shutdownServer).toHaveBeenCalledTimes(1);
    expect(container!.textContent).not.toContain('复制并关闭');
  });

  it('review --wait 仍提交并关闭，不给复制按钮', async () => {
    state.current = { ...localState(), payload: { ...localState().payload, submission: { enabled: true } } };
    await openMenu();
    const names = [...container!.querySelectorAll('button')].map((button) => button.textContent);
    expect(names).toContain('提交并关闭');
    expect(names).not.toContain('复制并关闭');
  });
});

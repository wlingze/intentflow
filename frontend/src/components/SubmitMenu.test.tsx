// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shutdownServer } from '../lib/api';
import { SubmitMenu } from './SubmitMenu';

const { submitReview, state, source, dispatch } = vi.hoisted(() => ({
  submitReview: vi.fn(),
  state: { current: {} as Record<string, unknown> },
  source: { current: {} as Record<string, unknown> },
  dispatch: vi.fn(),
}));

vi.mock('../lib/api', () => ({ shutdownServer: vi.fn(), submitReview }));
vi.mock('../state/AppProvider', () => ({
  useApp: () => state.current,
  useAppDispatch: () => dispatch,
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
  dispatch.mockReset();
  state.current = {
    payload: {
      submission: { enabled: true },
      session: { context: { comparison_id: 'cmp-1', repository: 'wlingze/intentflow-review-e2e', branch: 'main', revision: 'head', base: 'a'.repeat(40), head: 'b'.repeat(40) } },
      review: {},
      code: { files: [] },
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


describe('评审总结进入全局评论', () => {
  const summaryComment = (text: string) => ({
    id: 'review-summary', text, title: '', source: 'manual', signalId: '', createdAt: 10, resolved: false,
  });

  it('输入总结时写入全局评论（固定 id），而不是私有状态', async () => {
    const textarea = await openMenu();
    await act(async () => type(textarea, '新的评审总结'));
    expect(dispatch).toHaveBeenCalledWith({
      type: 'comment/add',
      comment: expect.objectContaining({ id: 'review-summary', text: '新的评审总结' }),
    });
  });

  it('修改已有总结时更新全局评论；总结不占待提交意见计数', async () => {
    state.current = {
      ...(state.current as Record<string, unknown>),
      comments: [
        summaryComment('旧总结'),
        { id: 'c-1', text: '行内意见', title: '', source: 'manual', signalId: '', createdAt: 20, resolved: false },
      ],
    };
    const textarea = await openMenu();
    expect(textarea.value).toBe('旧总结');
    expect([...container!.querySelectorAll('ul li')]).toHaveLength(1);
    await act(async () => type(textarea, '新总结'));
    expect(dispatch).toHaveBeenCalledWith({ type: 'comment/update', id: 'review-summary', text: '新总结' });
  });

  it('复制 Markdown 时包含全局评论里的评审总结', async () => {
    state.current = {
      ...(state.current as Record<string, unknown>),
      comments: [summaryComment('总结也会导出')],
    };
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await openMenu();
    const copy = [...container!.querySelectorAll('button')].find((button) => button.textContent === '复制')!;
    await act(async () => copy.click());
    const markdown = writeText.mock.calls[0][0] as string;
    expect(markdown.split('总结也会导出')).toHaveLength(2);
  });

  it('输入空白总结时不写入全局评论', async () => {
    const textarea = await openMenu();
    await act(async () => type(textarea, '  \n\t '));
    expect(dispatch.mock.calls.some(([action]) => action?.type === 'comment/add')).toBe(false);
    expect(textarea.value).toBe('  \n\t ');
  });

  it('只有总结时也能丢弃评审', async () => {
    state.current = {
      ...(state.current as Record<string, unknown>),
      publishLabel: 'GitHub',
      threads: { viewer: 'me', items: [], reviews: [], discussion: [], author: 'alice', filter: 'all', focused: '', loading: false, loaded: true, error: '', warning: '', source: 'page' },
      comments: [],
    };
    source.current = { publishReview: vi.fn() };
    const textarea = await openMenu();
    const discard = () => [...container!.querySelectorAll('button')].find((button) => button.textContent === '丢弃评审') as HTMLButtonElement;
    expect(discard().disabled).toBe(true);
    await act(async () => type(textarea, '只有总结'));
    expect(discard().disabled).toBe(false);
  });

  it('发布空的通过评审时仍加入一条空正文历史', async () => {
    state.current = {
      ...(state.current as Record<string, unknown>),
      publishLabel: 'GitHub',
      threads: { viewer: 'me', items: [], reviews: [], discussion: [], author: 'alice', filter: 'all', focused: '', loading: false, loaded: true, error: '', warning: '', source: 'page' },
      comments: [],
    };
    const publishReview = vi.fn().mockResolvedValue('已提交评审：通过');
    source.current = { publishReview };
    await openMenu();
    const approve = container!.querySelector<HTMLInputElement>('input[type="radio"][value="approve"]')!;
    await act(async () => { approve.click(); });
    const submit = [...container!.querySelectorAll('button')].find((button) => button.textContent === '提交评审')!;
    await act(async () => { submit.click(); await Promise.resolve(); await Promise.resolve(); });
    expect(publishReview).toHaveBeenCalledWith(expect.anything(), 'APPROVE', '');
    const action = dispatch.mock.calls.map(([value]) => value).find((value) => value?.type === 'threads/review');
    expect(action?.review).toMatchObject({ state: 'APPROVED', body: '', author: 'me' });
    expect(action?.review).not.toHaveProperty('threadCount');
  });

  it('发布总结和普通评论时线程数只统计行内评论并合并正文', async () => {
    state.current = {
      ...(state.current as Record<string, unknown>),
      publishLabel: 'GitHub',
      threads: { viewer: 'me', items: [], reviews: [], discussion: [], author: 'alice', filter: 'all', focused: '', loading: false, loaded: true, error: '', warning: '', source: 'page' },
      comments: [
        summaryComment('总结'),
        { id: 'g-1', text: '整体一', title: '', source: 'manual', signalId: '', createdAt: 20, resolved: false },
        { id: 'g-2', text: '整体二', title: '', source: 'manual', signalId: '', createdAt: 21, resolved: false },
        { id: 'i-1', text: '行内一', title: '', source: 'manual', signalId: '', createdAt: 22, resolved: false, quote: { file: 'a.go', side: 'after', start: 1, end: 1, snippet: '' } },
        { id: 'i-2', text: '行内二', title: '', source: 'manual', signalId: '', createdAt: 23, resolved: false, quote: { file: 'b.go', side: 'after', start: 2, end: 2, snippet: '' } },
      ],
    };
    const publishReview = vi.fn().mockResolvedValue('已提交 2 条行内评论');
    source.current = { publishReview };
    await openMenu();
    const submit = [...container!.querySelectorAll('button')].find((button) => button.textContent === '提交评审')!;
    await act(async () => { submit.click(); await Promise.resolve(); await Promise.resolve(); });
    const [document, event, body] = publishReview.mock.calls[0];
    expect(event).toBe('COMMENT');
    expect(body).toBe('总结');
    expect(document.comments.map((comment: { id: string }) => comment.id)).toEqual(['g-1', 'g-2', 'i-1', 'i-2']);
    const action = dispatch.mock.calls.map(([value]) => value).find((value) => value?.type === 'threads/review');
    expect(action?.review).toMatchObject({
      state: 'COMMENTED',
      body: '总结\n\n## 整体意见\n\n整体一\n\n整体二',
      threadCount: 2,
    });
  });

  it('发布成功只把总结作为 review 正文，不把它当普通评论重复发送', async () => {
    state.current = {
      ...(state.current as Record<string, unknown>),
      publishLabel: 'GitHub',
      threads: { viewer: 'me', items: [], reviews: [], discussion: [], author: 'alice', filter: 'all', focused: '', loading: false, loaded: true, error: '', warning: '', source: 'page' },
      comments: [
        summaryComment('发布总结'),
        { id: 'c-1', text: '一条行内评论', title: '', source: 'manual', signalId: '', createdAt: 20, resolved: false, quote: { file: 'a.go', side: 'after', start: 1, end: 1, snippet: '' } },
      ],
    };
    const publishReview = vi.fn().mockResolvedValue('已提交评审摘要');
    source.current = { publishReview };
    await openMenu();
    const submit = [...container!.querySelectorAll('button')].find((button) => button.textContent === '提交评审')!;
    await act(async () => { submit.click(); await Promise.resolve(); await Promise.resolve(); });
    expect(publishReview).toHaveBeenCalledTimes(1);
    const [document, event, body] = publishReview.mock.calls[0];
    expect(event).toBe('COMMENT');
    expect(body).toBe('发布总结');
    expect(document.comments.map((comment: { id: string }) => comment.id)).toEqual(['c-1']);
    const action = dispatch.mock.calls.map(([value]) => value).find((value) => value?.type === 'threads/review');
    expect(action?.review).toMatchObject({ body: '发布总结', state: 'COMMENTED', author: 'me', threadCount: 1 });
  });
});

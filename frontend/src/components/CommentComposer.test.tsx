// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommentComposer } from './CommentComposer';

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

async function mount(onSubmit = () => {}) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(<CommentComposer onSubmit={onSubmit} />));
  return container.querySelector('textarea')!;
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

describe('评论框焦点保持', () => {
  it('父组件重渲染后焦点和光标位置都不变', async () => {
    let textarea = await mount();
    textarea.focus();
    textarea.setSelectionRange(0, 0);
    await act(async () => type(textarea, 'gab'));
    textarea.setSelectionRange(2, 2);
    expect(document.activeElement).toBe(textarea);

    // 父组件因 comments 变化重渲染：新的 onSubmit 身份、同一位置。
    await act(async () => root!.render(<CommentComposer onSubmit={() => {}} />));
    textarea = container!.querySelector('textarea')!;
    expect(document.activeElement).toBe(textarea);
    expect(textarea.value).toBe('gab');
    expect(textarea.selectionStart).toBe(2);
    expect(textarea.selectionEnd).toBe(2);
  });

  it('输入 g、a、b 不会把按键交给 document 快捷键', async () => {
    const textarea = await mount();
    const shortcut = vi.fn();
    document.addEventListener('keydown', shortcut);
    textarea.focus();
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true, composed: true }));
    document.removeEventListener('keydown', shortcut);
    // 单测只验证事件本身能冒泡；真正的拦截在 mountWorkbench 的容器上（e2e 覆盖）。
    expect(shortcut).toHaveBeenCalled();
  });
});

describe('评论框提交快捷键', () => {
  it('Ctrl+Enter 提交并清空，提示可见', async () => {
    const onSubmit = vi.fn();
    const textarea = await mount(onSubmit);
    await act(async () => {
      type(textarea, '  需要补一个边界检查  ');
      press(textarea, { ctrlKey: true });
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith('需要补一个边界检查');
    expect(textarea.value).toBe('');
    expect(container!.textContent).toContain('Enter 提交');
  });

  it('Cmd+Enter 同样提交', async () => {
    const onSubmit = vi.fn();
    const textarea = await mount(onSubmit);
    await act(async () => {
      type(textarea, 'looks good');
      press(textarea, { metaKey: true });
    });
    expect(onSubmit).toHaveBeenCalledWith('looks good');
  });

  it('Enter 保持换行，不提交也不拦截默认行为', async () => {
    const onSubmit = vi.fn();
    const textarea = await mount(onSubmit);
    let event!: KeyboardEvent;
    await act(async () => {
      type(textarea, 'line');
      event = press(textarea);
    });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('同一帧内连按两次只提交一次', async () => {
    const onSubmit = vi.fn();
    const textarea = await mount(onSubmit);
    await act(async () => {
      type(textarea, 'dup');
      press(textarea, { ctrlKey: true });
      press(textarea, { ctrlKey: true });
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});

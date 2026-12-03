// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NoteComposer } from './NoteComposer';

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

async function mount(props: Partial<Parameters<typeof NoteComposer>[0]> = {}) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(<NoteComposer onSubmit={() => {}} {...props} />));
  return {
    textarea: container.querySelector('textarea')!,
    author: container.querySelector('input')!,
    submit: container.querySelector('button')!,
  };
}

function type(field: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')!.set!;
  setter.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('NoteComposer', () => {
  it('submits the trimmed body and clears the draft', async () => {
    const onSubmit = vi.fn(async () => {});
    const { textarea, submit } = await mount({ onSubmit });
    await act(async () => type(textarea, '  先看权限位  '));
    await act(async () => submit.click());
    expect(onSubmit).toHaveBeenCalledWith('先看权限位');
    expect(textarea.value).toBe('');
  });

  it('keeps the draft when the request is rejected', async () => {
    const onSubmit = vi.fn(async () => { throw new Error('offline'); });
    const { textarea, submit } = await mount({ onSubmit });
    await act(async () => type(textarea, '保留这段'));
    await act(async () => submit.click());
    expect(textarea.value).toBe('保留这段');
  });

  it('submits with Ctrl+Enter and reports the author', async () => {
    const onSubmit = vi.fn(async () => {});
    const onAuthorChange = vi.fn();
    const { textarea, author } = await mount({ onSubmit, onAuthorChange, author: 'local' });
    await act(async () => type(textarea, '键盘提交'));
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    });
    expect(onSubmit).toHaveBeenCalledWith('键盘提交');
    expect((author as HTMLInputElement).value).toBe('local');
    expect(onAuthorChange).not.toHaveBeenCalled();
  });
});

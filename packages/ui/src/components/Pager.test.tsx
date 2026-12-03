// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Pager } from './Pager';

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

async function mount(page: number, pageCount: number, onChange = vi.fn()) {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(<Pager page={page} pageCount={pageCount} onChange={onChange} pageSize={40} />));
  const [previous, next] = Array.from(container.querySelectorAll('button')) as HTMLButtonElement[];
  return { previous, next, onChange };
}

describe('Pager', () => {
  it('disables previous on the first page and next on the last', async () => {
    const first = await mount(1, 3);
    expect(first.previous.disabled).toBe(true);
    expect(first.next.disabled).toBe(false);
    await act(async () => first.next.click());
    expect(first.onChange).toHaveBeenCalledWith(2);
  });

  it('never renders an out-of-range page', async () => {
    const last = await mount(9, 3);
    expect(last.next.disabled).toBe(true);
    expect(last.previous.disabled).toBe(false);
    expect(container!.textContent).toContain('第 3 / 3 页');
  });
});

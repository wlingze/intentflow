import { describe, expect, it, vi } from 'vitest';
import { containTypingKeys } from './dom';

function fakeContainer() {
  const handlers: Array<(event: Event) => void> = [];
  const container = {
    addEventListener: (_type: string, handler: (event: Event) => void) => handlers.push(handler),
    removeEventListener: vi.fn(),
  } as unknown as Element;
  return { container, handlers };
}

function keydown(closest: (selector: string) => Element | null) {
  return { target: { closest }, stopPropagation: vi.fn() } as unknown as Event;
}

describe('输入控件快捷键拦截', () => {
  it('评论框里的 g / a / b 不出面板', () => {
    const { container, handlers } = fakeContainer();
    containTypingKeys(container);
    const event = keydown((selector) => (selector.includes('textarea') ? ({} as Element) : null));
    handlers[0](event);
    expect(event.stopPropagation).toHaveBeenCalled();
  });

  it('面板外的按钮不受影响', () => {
    const { container, handlers } = fakeContainer();
    containTypingKeys(container);
    const event = keydown(() => null);
    handlers[0](event);
    expect(event.stopPropagation).not.toHaveBeenCalled();
  });

  it('contenteditable 也按输入上下文处理', () => {
    const { container, handlers } = fakeContainer();
    containTypingKeys(container);
    const event = keydown((selector) => (selector.includes('contenteditable') ? ({} as Element) : null));
    handlers[0](event);
    expect(event.stopPropagation).toHaveBeenCalled();
  });
});

import { describe, expect, it, vi } from 'vitest';
import { onUserScroll } from './scrollGuard';

/** 只实现 add/remove/dispatch 的最小事件目标；vitest 跑在 Node，没有 DOM。 */
function fakeRoot() {
  const listeners = new Map<string, Set<() => void>>();
  const root = {
    addEventListener(name: string, handler: () => void) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name)!.add(handler);
    },
    removeEventListener(name: string, handler: () => void) {
      listeners.get(name)?.delete(handler);
    },
  };
  const fire = (name: string) => {
    for (const handler of [...(listeners.get(name) ?? [])]) handler();
  };
  return { root: root as unknown as HTMLElement, fire, listeners };
}

describe('onUserScroll', () => {
  it('stops an animation on the first scroll gesture', () => {
    const stop = vi.fn();
    const { root, fire } = fakeRoot();
    onUserScroll(root, stop);
    expect(stop).not.toHaveBeenCalled();
    fire('wheel');
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('covers touch, pointer and keyboard input', () => {
    for (const event of ['touchstart', 'pointerdown', 'keydown']) {
      const stop = vi.fn();
      const { root, fire } = fakeRoot();
      onUserScroll(root, stop);
      fire(event);
      expect(stop).toHaveBeenCalledTimes(1);
    }
  });

  it('removes every listener when released', () => {
    const { root, fire, listeners } = fakeRoot();
    const release = onUserScroll(root, vi.fn());
    expect(listeners.size).toBe(4);
    release();
    for (const handlers of listeners.values()) expect(handlers.size).toBe(0);
    fire('wheel');
    for (const handlers of listeners.values()) expect(handlers.size).toBe(0);
  });

  it('does nothing without a root', () => {
    expect(() => onUserScroll(null, vi.fn())()).not.toThrow();
  });
});

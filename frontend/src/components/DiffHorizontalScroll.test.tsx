// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Side } from '../types';
import { DiffHorizontalScroll } from './DiffHorizontalScroll';

let root: Root;
let container: HTMLDivElement;
let frames: Map<number, FrameRequestCallback>;
let maximum: Record<Side, number>;
let resize: () => void;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Harness({ syncScroll = false, count = 1, split = true }) {
  const card = useRef<HTMLElement>(null);
  return <section ref={card}>
    {Array.from({ length: count }, (_, i) => <div key={`${count}:${i}`} data-row>
      {split && <div data-scroll-side="before" />}
      <div data-scroll-side="after" />
    </div>)}
    <DiffHorizontalScroll root={card} split={split} syncScroll={syncScroll} refresh={String(count)} />
  </section>;
}

beforeEach(() => {
  maximum = { before: 600, after: 1000 };
  frames = new Map();
  let id = 0;
  const positions = new WeakMap<HTMLElement, number>();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++id, callback); return id; });
  vi.stubGlobal('cancelAnimationFrame', (key: number) => frames.delete(key));
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback; }
    observe() {} disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(200);
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return 200 + (maximum[this.dataset.scrollSide as Side] ?? 0);
  });
  vi.spyOn(HTMLElement.prototype, 'scrollLeft', 'get').mockImplementation(function (this: HTMLElement) { return positions.get(this) ?? 0; });
  vi.spyOn(HTMLElement.prototype, 'scrollLeft', 'set').mockImplementation(function (this: HTMLElement, value: number) {
    positions.set(this, Math.max(0, Math.min(value, this.scrollWidth - this.clientWidth)));
  });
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

async function render(props: Parameters<typeof Harness>[0] = {}) {
  await act(async () => root.render(<Harness {...props} />));
  await act(async () => { const pending = [...frames.values()]; frames.clear(); pending.forEach((callback) => callback(0)); });
}

function rail(side: Side) { return container.querySelector<HTMLElement>(`[data-diff-rail="${side}"]`)!; }
function cells(side: Side) { return [...container.querySelectorAll<HTMLElement>(`[data-row] [data-scroll-side="${side}"]`)]; }
async function scroll(element: HTMLElement, offset: number) {
  await act(async () => { element.scrollLeft = offset; element.dispatchEvent(new Event('scroll')); });
}

describe('分栏横向滚动', () => {
  it('默认两侧独立，拖回最左端也同步清零代码行', async () => {
    await render();
    await scroll(rail('after'), 240);
    expect(cells('after')[0].scrollLeft).toBe(240);
    expect(cells('before')[0].scrollLeft).toBe(0);
    await scroll(rail('after'), 0);
    expect(cells('after')[0].scrollLeft).toBe(0);
  });

  it('开启后从任意一侧的滚动条或代码区滚动，两栏都跟随', async () => {
    await render({ syncScroll: true });
    await scroll(rail('after'), 350);
    expect(rail('before').scrollLeft).toBe(350);
    expect(cells('before')[0].scrollLeft).toBe(350);
    await scroll(cells('before')[0], 180);
    expect(rail('after').scrollLeft).toBe(180);
    expect(cells('after')[0].scrollLeft).toBe(180);
    await scroll(rail('before'), 0);
    expect(cells('before')[0].scrollLeft).toBe(0);
    expect(cells('after')[0].scrollLeft).toBe(0);
  });

  it('短侧到达边界后产生的 scroll 事件不会把长侧拉回来', async () => {
    await render({ syncScroll: true });
    await scroll(rail('after'), 950);
    expect(rail('before').scrollLeft).toBe(600);
    await scroll(rail('before'), 600);
    await scroll(cells('before')[0], 600);
    expect(rail('after').scrollLeft).toBe(950);
    await scroll(rail('before'), 400);
    expect(rail('after').scrollLeft).toBe(400);
  });

  it('切换开关时对齐最近操作的一侧，关闭后恢复独立', async () => {
    await render();
    await scroll(rail('before'), 300);
    await render({ syncScroll: true });
    expect(rail('after').scrollLeft).toBe(300);
    await render();
    await scroll(rail('after'), 450);
    expect(rail('before').scrollLeft).toBe(300);
  });

  it('新挂载的代码行继承偏移，尺寸变化后两侧一起限制到有效范围', async () => {
    await render({ syncScroll: true });
    await scroll(rail('after'), 450);
    await render({ syncScroll: true, count: 3 });
    expect(cells('before').map((cell) => cell.scrollLeft)).toEqual([450, 450, 450]);
    expect(cells('after').map((cell) => cell.scrollLeft)).toEqual([450, 450, 450]);
    maximum.after = 100;
    await act(async () => resize());
    expect(rail('after').scrollLeft).toBe(100);
    expect(rail('before').scrollLeft).toBe(100);
  });

  it('一侧无需横向滚动时，另一侧仍能正常移动', async () => {
    maximum.before = 0;
    await render({ syncScroll: true });
    await scroll(rail('after'), 350);
    await scroll(rail('before'), 0);
    expect(rail('after').scrollLeft).toBe(350);
    expect(cells('before')[0].scrollLeft).toBe(0);
  });
});

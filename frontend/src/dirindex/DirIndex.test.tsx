// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DirIndex } from './DirIndex';

const branch = {
  id: 'aaaa1111',
  repo: 'intentflow',
  branch: 'feat/monitor',
  path: '/projects/feat-monitor',
  base: 'main',
  ahead: 2,
  behind: 0,
  changed: 3,
  dirty: 1,
  commit: '1a2b3c4',
  subject: 'feat(monitor): add notes',
  last_activity: '2026-12-04T09:00:00Z',
  detached: false,
  can_rebase: false,
  pr_number: 25,
  pr_state: 'OPEN',
  ci: 'success',
  remote: 'wlingze/intentflow',
  github_url: 'https://github.com/wlingze/intentflow/pull/25',
  merged: false,
  pinned: true,
  followers: ['bot-a'],
  notes_count: 1,
  attention: 2,
};

const page = {
  root: '/projects',
  title: 'intentflow · 项目监控',
  sort: 'activity',
  page: 1,
  page_size: 40,
  total: 1,
  total_pages: 1,
  counts: { total: 1, pinned: 1, pending: 1, merged: 0 },
  items: [branch],
  scanning: false,
  scanned_at: '2026-12-04T09:00:10Z',
};

const note = { id: 'n-1', author: 'bot-a', body: '先看权限位。', created_at: '2026-12-04T09:00:00Z' };

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onopen: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  listeners = new Map<string, Set<(event: Event) => void>>();
  constructor(public url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, listener: (event: Event) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }
  close() {}
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const fetchMock = vi.fn();

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockImplementation(async (target: string, init?: RequestInit) => {
    const url = String(target);
    if (url.startsWith('api/monitor/project/')) {
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify({ item: branch, notes: [note] }),
      };
    }
    if (url.startsWith('api/monitor/pin')) {
      expect(init?.method).toBe('POST');
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify({ item: { ...branch, pinned: false } }),
      };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify(page) };
  });
});

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

async function mount() {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(<DirIndex />));
  // 让首屏 fetch 与后续 effect 落盘。
  await act(async () => { await Promise.resolve(); });
  await act(async () => { await Promise.resolve(); });
  return container;
}

describe('项目监控主页', () => {
  it('renders pins, links, counts and the pending view', async () => {
    const view = await mount();
    const text = view.textContent ?? '';
    expect(text).toContain('intentflow');
    expect(text).toContain('feat/monitor');
    expect(text).toContain('★');
    expect(text).toContain('备注 1');
    expect(text).toContain('待 review 1');
    expect(text).toContain('全部 1');
    expect(view.querySelector('a[href="https://github.com/wlingze/intentflow/pull/25"]')).toBeTruthy();
    expect(view.querySelector('a[href="wt/aaaa1111/"]')).toBeTruthy();
    expect(fetchMock.mock.calls[0][0]).toContain('pending=1');
    expect(fetchMock.mock.calls[0][0]).toContain('page_size=40');
  });

  it('opens the notes drawer and posts a pin toggle', async () => {
    const view = await mount();
    const notesButton = view.querySelector('button[aria-label="备注（1）"]') as HTMLButtonElement;
    await act(async () => notesButton.click());
    await act(async () => { await Promise.resolve(); });
    expect(view.textContent).toContain('先看权限位。');
    expect(view.querySelector('[role="dialog"]')).toBeTruthy();

    const pinButton = view.querySelector('button[aria-label="取消置顶"]') as HTMLButtonElement;
    expect(pinButton).toBeTruthy();
    await act(async () => pinButton.click());
    await act(async () => { await Promise.resolve(); });
    const call = fetchMock.mock.calls.find(([target]) => String(target).startsWith('api/monitor/pin'));
    expect(call).toBeTruthy();
    expect(JSON.parse(String(call![1].body))).toEqual({ id: 'aaaa1111', pinned: false });
  });
});

// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SearchHit } from '@intentflow/ui/diff';
import { SearchHitList } from './SearchHitList';

vi.mock('@intentflow/ui/file-icon', () => ({ FileIcon: () => null }));

function hit(overrides: Partial<SearchHit> = {}): SearchHit {
  return { path: 'a.go', side: 'after', line: 3, text: 'func main() {', start: 0, end: 4, kind: 'equal', ...overrides };
}

function Harness({ results }: { results: SearchHit[] }) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  return <SearchHitList
    results={results}
    visibleCount={results.length}
    onSelect={() => {}}
    collapsibleGroups
    collapsedGroups={collapsed}
    onToggleGroup={(path) => setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    })}
  />;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

async function render(results: SearchHit[]) {
  await act(async () => root!.render(<Harness results={results} />));
  return container!;
}

function headers() {
  return [...container!.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')];
}

describe('符号命中按文件折叠', () => {
  it('默认全部展开，组头显示路径与命中数', async () => {
    await render([hit({ line: 3 }), hit({ line: 7 }), hit({ path: 'b.go', line: 2 })]);
    expect(headers().map((head) => head.textContent)).toEqual(['a.go2', 'b.go1']);
    expect(headers().every((head) => head.getAttribute('aria-expanded') === 'true')).toBe(true);
    expect(container!.querySelectorAll('[data-kind]')).toHaveLength(3);
  });

  it('点击组头折叠该文件的全部命中，再点展开', async () => {
    await render([hit({ line: 3 }), hit({ line: 7 }), hit({ path: 'b.go', line: 2 })]);
    const head = headers()[0];
    const body = document.getElementById(head.getAttribute('aria-controls')!)!;

    await act(async () => head.click());
    expect(head.getAttribute('aria-expanded')).toBe('false');
    expect(body.dataset.collapsed).toBe('true');
    expect(body.getAttribute('aria-hidden')).toBe('true');
    expect(body.hasAttribute('inert')).toBe(true);

    await act(async () => head.click());
    expect(head.getAttribute('aria-expanded')).toBe('true');
    expect(body.dataset.collapsed).toBe('false');
    expect(body.hasAttribute('aria-hidden')).toBe(false);
    expect(body.hasAttribute('inert')).toBe(false);
  });

  it('过滤后组头计数更新，没有命中的文件不再成组', async () => {
    await render([hit({ line: 3 }), hit({ line: 7 }), hit({ path: 'b.go', line: 2 })]);
    await act(async () => headers()[0].click());

    await render([hit({ line: 7 }), hit({ path: 'b.go', line: 2 })]);
    expect(headers().map((head) => head.textContent)).toEqual(['a.go1', 'b.go1']);

    await render([hit({ line: 7 })]);
    expect(headers().map((head) => head.textContent)).toEqual(['a.go1']);
    expect(headers()[0].getAttribute('aria-expanded')).toBe('false');
    expect(container!.textContent).not.toContain('b.go');
  });
});

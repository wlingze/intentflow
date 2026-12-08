import { describe, expect, it } from 'vitest';
import { groupHits, groupTotals, kindLabel, snippet } from './searchHits';
import type { SearchHit } from '@intentflow/ui/diff';

function hit(overrides: Partial<SearchHit> = {}): SearchHit {
  return { path: 'a.go', side: 'after', line: 3, text: 'func main() {', start: 0, end: 4, kind: 'equal', ...overrides };
}

describe('search hit display', () => {
  it('labels the three diff kinds', () => {
    expect(kindLabel('equal')).toBe('上下文');
    expect(kindLabel('add')).toBe('新增');
    expect(kindLabel('del')).toBe('删除');
  });

  it('windows long lines around the match', () => {
    const result = snippet(hit({ text: `${'x'.repeat(80)}needle${'y'.repeat(200)}`, start: 80, end: 86 }));
    expect(result.before.length).toBeLessThanOrEqual(37);
    expect(result.before.startsWith('…')).toBe(true);
    expect(result.match).toBe('needle');
    expect(result.after.endsWith('…')).toBe(true);
  });

  it('counts hits per file', () => {
    const totals = groupTotals([hit(), hit({ line: 4 }), hit({ path: 'b.go' })]);
    expect(totals.get('a.go')).toBe(2);
    expect(totals.get('b.go')).toBe(1);
  });

  it('groups by file in diff order and keeps line order inside a group', () => {
    const groups = groupHits([
      hit({ line: 3 }), hit({ line: 7 }), hit({ path: 'b.go', line: 2 }), hit({ path: 'a.go', line: 9 }),
    ]);
    expect(groups.map((group) => [group.path, group.count])).toEqual([['a.go', 2], ['b.go', 1], ['a.go', 1]]);
    expect(groups[0].hits.map((entry) => entry.line)).toEqual([3, 7]);
  });

  it('recounts groups after a filter removes hits and files', () => {
    const all = [hit({ line: 3 }), hit({ line: 4 }), hit({ path: 'b.go' })];
    const filtered = all.filter((entry) => entry.path === 'a.go' && entry.line === 4);
    const groups = groupHits(filtered);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ path: 'a.go', count: 1 });
    expect(groupTotals(filtered).get('a.go')).toBe(1);
    expect(groupTotals(filtered).get('b.go')).toBeUndefined();
  });
});

import { describe, expect, it } from 'vitest';
import { planRefresh } from './refresh';
import type { Payload, RevisionList } from '../types';

const revision = (id: string, sha?: string) => ({ id, kind: 'range', label: id, sha } as RevisionList['revisions'][number]);

const list = (revisions: RevisionList['revisions'], current = revisions[0]?.id ?? ''): RevisionList => ({
  base: 'main', head: 'HEAD', current, dirty: revisions.some((item) => item.id === 'worktree'), revisions,
});

const payload = (head: string): Payload => ({
  code: { files: [], root: '', skipped: [], truncated: false },
  review: {} as Payload['review'],
  session: { context: { revision: 'range', head } } as Payload['session'],
  submission: { enabled: false },
});

const all = list([revision('range', 'aaa'), revision('commit:aaa', 'aaa')]);

describe('自动刷新范围选择', () => {
  it('停在「全部改动」且 HEAD 没变时切到未提交改动', () => {
    const dirty = list([revision('worktree'), revision('range', 'aaa'), revision('commit:aaa', 'aaa')], 'range');
    expect(planRefresh('range', payload('aaa'), dirty)).toEqual({ kind: 'payload', id: 'worktree', switched: true });
  });

  it('HEAD 变了就留在「全部改动」看新提交', () => {
    const moved = list([revision('worktree'), revision('range', 'bbb'), revision('commit:bbb', 'bbb')], 'range');
    expect(planRefresh('range', payload('aaa'), moved)).toEqual({ kind: 'payload', id: 'range', switched: false });
  });

  it('没有未提交改动时刷新当前范围', () => {
    expect(planRefresh('range', payload('aaa'), all)).toEqual({ kind: 'payload', id: 'range', switched: false });
  });

  it('未提交改动被撤销后回落到服务端范围', () => {
    const gone = list([revision('range', 'aaa')], 'range');
    expect(planRefresh('worktree', payload('aaa'), gone)).toEqual({ kind: 'payload', id: 'range', switched: false });
  });

  it('未提交改动存在时继续刷新 worktree', () => {
    const dirty = list([revision('worktree'), revision('range', 'aaa')], 'worktree');
    expect(planRefresh('worktree', payload('WORKTREE'), dirty)).toEqual({ kind: 'payload', id: 'worktree', switched: false });
  });

  it('读单个提交时只更新范围列表', () => {
    expect(planRefresh('commit:aaa', payload('aaa'), all)).toEqual({ kind: 'revisions' });
  });
});

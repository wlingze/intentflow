import { describe, expect, it } from 'vitest';
import { planRefresh, rangeOptionsFromRevisions } from './refresh';
import type { Payload, RevisionList } from '../types';

const revision = (id: string, sha?: string, files = 0) => ({ id, kind: 'range', label: id, sha, files } as RevisionList['revisions'][number]);

const list = (revisions: RevisionList['revisions'], current = revisions[0]?.id ?? ''): RevisionList => ({
  base: 'main', head: 'HEAD', current, dirty: revisions.some((item) => item.id === 'worktree'),
  revisions,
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
    const dirty = list([revision('worktree', 'WORKTREE', 2), revision('range', 'aaa'), revision('commit:aaa', 'aaa')], 'range');
    expect(planRefresh('range', payload('aaa'), dirty)).toEqual({ kind: 'payload', id: 'worktree', switched: true });
  });

  it('worktree 条目存在但没有改动时不切过去', () => {
    const empty = list([revision('worktree', 'WORKTREE', 0), revision('range', 'aaa')], 'range');
    expect(planRefresh('range', payload('aaa'), empty)).toEqual({ kind: 'payload', id: 'range', switched: false });
  });

  it('HEAD 变了就留在「全部改动」看新提交', () => {
    const moved = list([revision('worktree', 'WORKTREE', 1), revision('range', 'bbb'), revision('commit:bbb', 'bbb')], 'range');
    expect(planRefresh('range', payload('aaa'), moved)).toEqual({ kind: 'payload', id: 'range', switched: false });
  });

  it('没有未提交改动时刷新当前范围', () => {
    expect(planRefresh('range', payload('aaa'), all)).toEqual({ kind: 'payload', id: 'range', switched: false });
  });

  it('未提交改动被撤销后回落到全部改动', () => {
    const gone = list([revision('range', 'aaa')], 'range');
    expect(planRefresh('worktree', payload('aaa'), gone)).toEqual({ kind: 'payload', id: 'range', switched: false });
  });

  it('worktree 清空后不再回到空范围', () => {
    const clean = list([revision('worktree', 'WORKTREE', 0), revision('range', 'aaa')], 'worktree');
    expect(planRefresh('worktree', payload('WORKTREE'), clean)).toEqual({ kind: 'payload', id: 'range', switched: false });
  });

  it('未提交改动存在时继续刷新 worktree', () => {
    const dirty = list([revision('worktree', 'WORKTREE', 1), revision('range', 'aaa')], 'worktree');
    expect(planRefresh('worktree', payload('WORKTREE'), dirty)).toEqual({ kind: 'payload', id: 'worktree', switched: false });
  });

  it('读单个提交时只更新范围列表', () => {
    expect(planRefresh('commit:aaa', payload('aaa'), all)).toEqual({ kind: 'revisions' });
  });
});

describe('独立页面的范围文案', () => {
  it('把服务端 revision 映射成选择器选项', () => {
    const options = rangeOptionsFromRevisions({
      base: 'main', head: 'HEAD', current: 'range', dirty: false,
      revisions: [
        { id: 'range', kind: 'range', label: '全部改动', sha: 'bbb', short: 'bbb', subject: 'aaa → bbb', author: 'w', date: '2026-01-01', files: 0 },
        { id: 'commit:bbb', kind: 'commit', label: 'bbb fix', sha: 'bbb', short: 'bbb', subject: 'fix', author: 'w', date: '2026-01-01', files: 0 },
      ] as RevisionList['revisions'],
    });
    expect(options.map((option) => [option.id, option.label, option.detail, option.kind])).toEqual([
      ['range', '全部改动', 'aaa → bbb', 'all'],
      ['commit:bbb', 'bbb fix', 'bbb', 'commit'],
    ]);
  });

  it('工作区有改动时加一项未提交的改动', () => {
    const options = rangeOptionsFromRevisions({
      base: 'main', head: 'HEAD', current: 'worktree', dirty: true,
      revisions: [
        { id: 'worktree', kind: 'worktree', label: '未提交的改动', sha: '', short: 'WORKTREE', subject: '', author: '', date: '', files: 3 },
        { id: 'range', kind: 'range', label: '全部改动', sha: 'bbb', short: 'bbb', subject: 'aaa → bbb', author: 'w', date: '2026-01-01', files: 0 },
      ] as RevisionList['revisions'],
    });
    expect(options[0]).toMatchObject({ id: 'worktree', label: '未提交的改动', kind: 'all' });
  });
});

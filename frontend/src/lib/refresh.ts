import type { Payload, RangeOption, RevisionList } from '../types';
import { pickRevision } from './revisions';

/**
 * 收到 repo-changed 后要执行的动作。
 *
 * - `payload`：重新读取 id 对应的 diff。`switched` 表示页面原本停在
 *   「全部改动」，因为出现了未提交改动而切到「未提交的改动」。
 * - `revisions`：只更新范围列表和 dirty 圆点，不动正文（读取单个提交）。
 */
export type RefreshPlan =
  | { kind: 'revisions' }
  | { kind: 'payload'; id: string; switched: boolean };

export function planRefresh(currentId: string, payload: Payload | null, list: RevisionList): RefreshPlan {
  const worktree = list.revisions.find((revision) => revision.id === 'worktree');
  // 服务端在工作区干净时不再提供 worktree；仍然提供时按 files 判断，
  // 不能只凭条目存在就切过去，否则页面会落在空的「HEAD → 工作区」。
  const dirty = Boolean(worktree?.files);

  if (currentId === 'worktree') {
    // 工作区改动被撤销、提交，或根本没有改动：回到服务端范围。
    if (!dirty) return { kind: 'payload', id: pickRevision('range', list), switched: false };
    return { kind: 'payload', id: 'worktree', switched: false };
  }
  if (currentId === 'range') {
    const range = list.revisions.find((revision) => revision.id === 'range');
    // 「全部改动」是 base..HEAD，不含未提交内容。HEAD 自己变了说明
    // range 有新内容，留在原范围；否则新编辑只存在于 worktree。
    const moved = Boolean(range?.sha && payload?.session.context.head !== range.sha);
    if (dirty && !moved) {
      return { kind: 'payload', id: 'worktree', switched: true };
    }
    return { kind: 'payload', id: pickRevision(currentId, list), switched: false };
  }
  // 读单个提交时不打断：只刷新范围列表。
  return { kind: 'revisions' };
}

/**
 * 独立页面没有 range 数据源：用服务端 revision 列表构造选择器选项，
 * 让「全部改动」的文案和实际比较的 revision 一致。
 */
export function rangeOptionsFromRevisions(list: RevisionList): RangeOption[] {
  return list.revisions.map((revision) => ({
    id: revision.id,
    label: revision.id === 'range' ? '全部改动' : revision.id === 'worktree' ? '未提交的改动' : revision.label,
    kind: revision.kind === 'commit' ? 'commit' : 'all',
    detail: revision.id === 'range' ? revision.subject : revision.short,
    sha: revision.sha,
  }));
}

import type { Payload, RevisionList } from '../types';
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
  const ids = new Set(list.revisions.map((revision) => revision.id));
  const hasWorktree = ids.has('worktree');

  if (currentId === 'worktree') {
    // 工作区改动被撤销或提交后条目消失，回落到服务端的当前范围。
    return { kind: 'payload', id: pickRevision(currentId, list), switched: false };
  }
  if (currentId === 'range') {
    const range = list.revisions.find((revision) => revision.id === 'range');
    // 「全部改动」是 base..HEAD，不含未提交内容。HEAD 自己变了说明
    // range 有新内容，留在原范围；否则新编辑只存在于 worktree。
    const moved = Boolean(range?.sha && payload?.session.context.head !== range.sha);
    if (hasWorktree && !moved) {
      return { kind: 'payload', id: 'worktree', switched: true };
    }
    return { kind: 'payload', id: pickRevision(currentId, list), switched: false };
  }
  // 读单个提交时不打断：只刷新范围列表。
  return { kind: 'revisions' };
}

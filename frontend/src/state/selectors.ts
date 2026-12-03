import { useEffect, useMemo, useState } from 'react';
import { fileDiff } from '@intentflow/ui/diff';
import { fileDigestAsync } from '../lib/hash';
import { buildTree, flattenTree } from '@intentflow/ui/tree';
import { useApp } from './AppProvider';

export function useReviewData() {
  const { payload } = useApp();
  const { files, stats, truncated, skipped } = useMemo(() => {
    const changed = payload?.code.files.filter((file) => file.status !== 'unchanged') ?? [];
    // Sidebar and diff cards must share one order. The sidebar's tree order wins.
    const rank = new Map(flattenTree(buildTree(changed, true)).map((path, index) => [path, index]));
    const list = [...changed].sort((left, right) => (rank.get(left.path) ?? 0) - (rank.get(right.path) ?? 0));
    const map = new Map(list.map((file) => [file.path, fileDiff(file).stats]));
    return { files: list, stats: map, truncated: payload?.code.truncated ?? false, skipped: payload?.code.skipped.length ?? 0 };
  }, [payload?.code]);
  // 首屏先出文件和 diff；digest 用原生异步 SHA-256 后台算，避免长任务。
  const [digests, setDigests] = useState<Map<string, string>>(() => new Map());
  useEffect(() => {
    let cancelled = false;
    setDigests(new Map());
    Promise.all(files.map(async (file) => [file.path, await fileDigestAsync(file.path, file.before, file.after)] as const))
      .then((entries) => { if (!cancelled) setDigests(new Map(entries)); })
      .catch(() => { /* 无 Web Crypto 时保留空 digest，只影响已读标记。 */ });
    return () => { cancelled = true; };
  }, [files]);
  return { files, stats, digests, truncated, skipped };
}

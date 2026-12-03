import { useMemo } from 'react';
import { fileDiff } from '@intentflow/ui/diff';
import { fileDigest } from '../lib/hash';
import { buildTree, flattenTree } from '@intentflow/ui/tree';
import { useApp } from './AppProvider';
import type { CodeFile } from '../types';

// 内容不变的 CodeFile 在刷新后是同一个对象；digest 也就不用重算。
const digestCache = new WeakMap<CodeFile, string>();
function digestOf(file: CodeFile): string {
  let digest = digestCache.get(file);
  if (digest === undefined) {
    digest = fileDigest(file.path, file.before ?? '', file.after ?? '');
    digestCache.set(file, digest);
  }
  return digest;
}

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
  // cyrb53 是同步的 64 位哈希：SHA-256 的 TextEncoder 在长文件上会把
  // 主线程占住几十毫秒，算完还要再渲染一次列表。这里一次 memo 算完。
  const digests = useMemo(() => new Map(files.map((file) => [file.path, digestOf(file)])), [files]);
  return { files, stats, digests, truncated, skipped };
}

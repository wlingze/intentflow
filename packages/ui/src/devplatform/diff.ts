export interface DiffRow { kind: 'ctx' | 'add' | 'del'; text: string }

export function diffRows(before: string, after: string): { rows: DiffRow[]; truncated: boolean } {
  const a = String(before ?? '').split('\n');
  const b = String(after ?? '').split('\n');
  if (a.length > 1200 || b.length > 1200) {
    return {
      rows: [...a.map((text) => ({ kind: 'del' as const, text })), ...b.map((text) => ({ kind: 'add' as const, text }))],
      truncated: true,
    };
  }
  const dp = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const rows: DiffRow[] = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) rows.push({ kind: 'ctx', text: a[i++] }), j++;
    else if (dp[i + 1][j] >= dp[i][j + 1]) rows.push({ kind: 'del', text: a[i++] });
    else rows.push({ kind: 'add', text: b[j++] });
  }
  while (i < a.length) rows.push({ kind: 'del', text: a[i++] });
  while (j < b.length) rows.push({ kind: 'add', text: b[j++] });
  return { rows, truncated: false };
}

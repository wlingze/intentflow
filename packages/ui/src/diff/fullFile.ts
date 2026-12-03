import type { DiffRow } from './diff';

/**
 * 「展开全部」的行表：patch 只重建到最后一个 hunk，且未改行是空占位。
 * 用 head 版本的完整文本补齐占位行，并接上文件尾部没出现在 patch 里的行；
 * 增删行与行号都不动，只替换 equal 行的文本。
 */
export function fillFullRows(rows: DiffRow[], lines: string[] | null): DiffRow[] {
  if (!lines) return rows;
  const next = rows.map((row) => {
    if (row.type !== 'equal') return row;
    const text = lines[row.b.n - 1];
    if (text === undefined || text === row.b.text) return row;
    return { ...row, a: { ...row.a, text }, b: { ...row.b, text } };
  });
  let delta = 0;
  let lastHead = 0;
  for (const row of rows) {
    if (row.type === 'add') delta += 1;
    else if (row.type === 'del') delta -= 1;
    if (row.type !== 'del') lastHead = Math.max(lastHead, row.b.n);
  }
  for (let n = lastHead + 1; n <= lines.length; n++) {
    const text = lines[n - 1];
    next.push({ type: 'equal', a: { n: n - delta, text }, b: { n, text } });
  }
  return next;
}

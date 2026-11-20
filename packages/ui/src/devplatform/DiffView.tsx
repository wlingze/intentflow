import { useMemo } from 'react';
import { diffRows } from './diff';
import type { DiffFile } from './types';

export function DiffView({ file, className }: { file: DiffFile | null; className?: string }) {
  const diff = useMemo(() => file ? diffRows(file.before || '', file.after || '') : { rows: [], truncated: false }, [file]);
  if (!file) return <p className="if-empty">选择左侧文件查看 diff。</p>;
  const label = file.old_path && file.old_path !== file.path ? `${file.old_path} → ${file.path}` : file.path;
  return <div className={`if-diff ${className || ''}`}>
    <div className="if-diff-head">
      <strong>{label}</strong>
      <span className="if-diff-meta">{file.status || 'modified'}{diff.truncated ? ' · 大文件，按整段显示' : ''}</span>
    </div>
    <pre className="if-diff-pre">{diff.rows.map((row, index) => <span key={index} className={`if-diff-line ${row.kind}`}>{row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ' '} {row.text || ' '}{'\n'}</span>)}</pre>
  </div>;
}

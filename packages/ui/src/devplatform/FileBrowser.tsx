import { useState } from 'react';
import { FileTree } from './FileTree';
import { Markdown } from './Markdown';
import { ResizableSplit } from './ResizableSplit';
import { SvgPreview } from './SvgPreview';
import type { FileContent, FileEntry } from './types';

export interface FileBrowserProps {
  loadDir: (path: string) => Promise<FileEntry[]>;
  loadFile: (path: string) => Promise<FileContent>;
  rootLabel?: string;
  className?: string;
  onTaskClick?: (id: string) => void;
}

function ext(path: string): string {
  const index = path.lastIndexOf('.');
  return index < 0 ? '' : path.slice(index).toLowerCase();
}

function bytes(size?: number): string {
  if (!size) return '';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

export function FileBrowser({ loadDir, loadFile, rootLabel = '文件', className, onTaskClick }: FileBrowserProps) {
  const [current, setCurrent] = useState<FileContent | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const open = async (entry: FileEntry) => {
    setLoading(true);
    setError('');
    try {
      setCurrent(await loadFile(entry.path));
    } catch (err) {
      setError(err instanceof Error ? err.message : '文件读取失败。');
      setCurrent(null);
    } finally {
      setLoading(false);
    }
  };
  const content = current?.content || '';
  const extension = current ? ext(current.path) : '';
  return <ResizableSplit className={`if-file-browser ${className || ''}`} initial={280} min={180} max={520} storageKey="if.file-tree-width" label="调整文件树宽度"
    left={<div className="if-file-pane"><div className="if-pane-head"><span>{rootLabel}</span><span className="if-pane-meta">{current ? bytes(current.size) : ''}</span></div>
      <FileTree loadDir={loadDir} onOpenFile={(entry) => void open(entry)} currentPath={current?.path} rootLabel={rootLabel} />
    </div>}
    right={<div className="if-file-view">
      <div className="if-pane-head"><span className="if-file-path">{current?.path || '选择一个文件'}</span>{loading ? <span className="if-pane-meta">读取中…</span> : null}</div>
      {error ? <p className="if-error">{error}</p> : null}
      {!error && !current ? <p className="if-empty">从左侧选择文件。</p> : null}
      {!error && current ? <div className="if-file-body">
        {current.kind === 'image' && content ? <img className="if-file-image" src={content.startsWith('data:') ? content : `data:${current.mime || 'image/png'};base64,${content}`} alt={current.name || current.path} /> : null}
        {extension === '.svg' && current.kind !== 'image' ? <SvgPreview source={content} /> : null}
        {extension === '.md' || extension === '.markdown' ? <Markdown source={content} onTaskClick={onTaskClick} /> : null}
        {extension !== '.md' && extension !== '.markdown' && extension !== '.svg' && current.kind !== 'image' ? <pre className="if-file-text">{content || '（空文件）'}</pre> : null}
      </div> : null}
    </div>}
  />;
}

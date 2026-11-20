import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { FileEntry } from './types';

export interface FileTreeProps {
  loadDir: (path: string) => Promise<FileEntry[]>;
  onOpenFile: (entry: FileEntry) => void;
  currentPath?: string | null;
  rootLabel?: string;
  refreshKey?: number;
  className?: string;
}

interface TreeState {
  cache: Map<string, FileEntry[]>;
  expanded: Set<string>;
  loading: Set<string>;
  errors: Map<string, string>;
}

export function FileTree({ loadDir, onOpenFile, currentPath, rootLabel = '根目录', refreshKey = 0, className }: FileTreeProps) {
  const [state, setState] = useState<TreeState>(() => ({ cache: new Map(), expanded: new Set(), loading: new Set(), errors: new Map() }));
  const load = useCallback(async (path: string) => {
    setState((prev) => ({ ...prev, loading: new Set(prev.loading).add(path) }));
    try {
      const entries = await loadDir(path);
      setState((prev) => {
        const cache = new Map(prev.cache).set(path, entries);
        const loading = new Set(prev.loading); loading.delete(path);
        const errors = new Map(prev.errors); errors.delete(path);
        return { ...prev, cache, loading, errors };
      });
    } catch (error) {
      setState((prev) => {
        const loading = new Set(prev.loading); loading.delete(path);
        const errors = new Map(prev.errors).set(path, error instanceof Error ? error.message : '目录读取失败。');
        return { ...prev, loading, errors };
      });
    }
  }, [loadDir]);
  useEffect(() => {
    setState({ cache: new Map(), expanded: new Set(), loading: new Set(), errors: new Map() });
    void load('');
  }, [load, refreshKey]);
  const toggle = (path: string) => {
    setState((prev) => {
      const expanded = new Set(prev.expanded);
      if (expanded.has(path)) expanded.delete(path); else expanded.add(path);
      return { ...prev, expanded };
    });
    if (!state.cache.has(path) && !state.loading.has(path)) void load(path);
  };
  const renderLevel = (path: string, depth: number): ReactNode => {
    const entries = state.cache.get(path);
    if (state.errors.has(path)) {
      return <li key={`err:${path}`} className="if-tree-error" style={{ paddingLeft: depth * 14 + 8 }}><span>{state.errors.get(path)}</span><button type="button" onClick={() => void load(path)}>重试</button></li>;
    }
    if (!entries) {
      return <li key={`load:${path}`} className="if-tree-loading" style={{ paddingLeft: depth * 14 + 8 }}>{state.loading.has(path) ? '读取中…' : ''}</li>;
    }
    if (entries.length === 0) return <li key={`empty:${path}`} className="if-tree-empty" style={{ paddingLeft: depth * 14 + 8 }}>空目录</li>;
    return entries.map((entry) => {
      const dir = entry.kind === 'dir' || entry.kind === 'directory';
      const open = state.expanded.has(entry.path);
      return <li key={entry.path} role="treeitem" aria-expanded={dir ? open : undefined} aria-selected={entry.path === currentPath}>
        <button type="button" className={`if-tree-node ${dir ? 'is-dir' : 'is-file'} ${entry.path === currentPath ? 'active' : ''}`}
          style={{ paddingLeft: depth * 14 + 6 }}
          onClick={() => dir ? toggle(entry.path) : onOpenFile(entry)}>
          <span className="if-tree-caret">{dir ? (open ? '▾' : '▸') : ''}</span>
          <span className="if-tree-icon">{dir ? '▣' : '·'}</span>
          <span className="if-tree-name">{entry.name}</span>
        </button>
        {dir && open ? <ul role="group">{renderLevel(entry.path, depth + 1)}</ul> : null}
      </li>;
    });
  };
  return <div className={`if-tree-scroll ${className || ''}`} role="tree" aria-label={rootLabel}>
    {state.cache.get('') === undefined && !state.errors.has('') ? <p className="if-tree-loading">读取中…</p> : null}
    {state.cache.get('')?.length === 0 ? <p className="if-tree-empty">目录为空。</p> : null}
    {state.cache.has('') ? <ul className="if-tree">{renderLevel('', 0)}</ul> : null}
  </div>;
}

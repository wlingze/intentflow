import { memo, useEffect, useMemo, useState } from 'react';
import { cx } from '../lib/format';
import styles from './FileTypeIcon.module.css';

type IconsModule = typeof import('material-file-icons');

// material-file-icons 把全部图标以字符串塞进一个 chunk（约 486 KB /
// gzip 177 KB）。它是纯展示资源，同步进主包会让首屏多解析半兆。
// 动态 import 把它放到主包之后下载；图标槽位尺寸固定，加载前后布局不变。
let icons: IconsModule | null = null;
const listeners = new Set<() => void>();
const loading = import('material-file-icons').then((module) => {
  icons = module;
  for (const listener of listeners) listener();
  listeners.clear();
}).catch(() => undefined);

// 加载完成前的占位：通用文档轮廓，尺寸与真图标一致。
const FALLBACK = '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M6 2h8l4 4v16H6z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M9 12h6M9 15h6M9 18h4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';

function useIcons(): IconsModule | null {
  const [module, setModule] = useState(icons);
  useEffect(() => {
    if (module) return;
    let alive = true;
    const notify = () => { if (alive) setModule(icons); };
    listeners.add(notify);
    void loading;
    return () => { alive = false; listeners.delete(notify); };
  }, [module]);
  return module;
}

// One material icon per file type. The icon set ships the SVG markup as a
// string, so it is injected as-is; filenames come from git, never user input.
function FileTypeIcon({ name, size = 14, className }: { name: string; size?: number; className?: string }) {
  const module = useIcons();
  const svg = useMemo(() => (module ? module.getIcon(name).svg : FALLBACK), [module, name]);
  return <span className={cx(styles.icon, className)} style={{ width: size, height: size }} aria-hidden dangerouslySetInnerHTML={{ __html: svg }} />;
}

export const FileIcon = memo(FileTypeIcon);

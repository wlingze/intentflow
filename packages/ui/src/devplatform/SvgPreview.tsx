import { useMemo } from 'react';

export function SvgPreview({ source, alt = 'SVG preview', className }: { source: string; alt?: string; className?: string }) {
  const src = useMemo(() => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`, [source]);
  if (!source.trim()) return <p className="if-empty">没有 SVG 内容。</p>;
  return <div className={`if-svg-preview ${className || ''}`}><img src={src} alt={alt} /></div>;
}

import type { CSSProperties } from 'react';

export interface EmbeddedToolProps {
  src: string;
  title: string;
  className?: string;
  style?: CSSProperties;
}

/** Same-origin frame for the embedded intentflow/fileview workbenches. */
export function EmbeddedTool({ src, title, className, style }: EmbeddedToolProps) {
  return <iframe
    className={`if-embedded-tool ${className || ''}`}
    style={{ width: '100%', height: '100%', border: 0, display: 'block', ...style }}
    src={src}
    title={title}
    loading="eager"
    referrerPolicy="same-origin"
  />;
}

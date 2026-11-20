import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ResizeHandle } from './ResizeHandle';

export interface ResizableSplitProps {
  left: ReactNode;
  right: ReactNode;
  initial?: number;
  min?: number;
  max?: number;
  side?: 'left' | 'right';
  storageKey?: string;
  className?: string;
  label?: string;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function ResizableSplit({
  left, right, initial = 300, min = 180, max = 560, side = 'left', storageKey, className, label = '调整分栏宽度',
}: ResizableSplitProps) {
  const shell = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(() => {
    if (!storageKey) return initial;
    try { return clamp(Number(localStorage.getItem(storageKey)) || initial, min, max); } catch { return initial; }
  });
  const resize = useCallback((clientX: number) => {
    const rect = shell.current?.getBoundingClientRect();
    if (!rect) return;
    const next = clamp(side === 'left' ? clientX - rect.left : rect.right - clientX, min, max);
    setWidth(next);
  }, [max, min, side]);
  useEffect(() => {
    if (!storageKey) return;
    try { localStorage.setItem(storageKey, String(Math.round(width))); } catch { /* optional */ }
  }, [storageKey, width]);
  const columns = side === 'left'
    ? `${width}px 6px minmax(0, 1fr)`
    : `minmax(0, 1fr) 6px ${width}px`;
  return <div ref={shell} className={`if-split ${className || ''}`} style={{ gridTemplateColumns: columns }}>
    {side === 'left' ? <>{left}<ResizeHandle label={label} current={width} min={min} max={max} onResize={resize} onReset={() => setWidth(initial)} />{right}</> : <>{left}<ResizeHandle label={label} current={width} min={min} max={max} onResize={resize} onReset={() => setWidth(initial)} />{right}</>}
  </div>;
}

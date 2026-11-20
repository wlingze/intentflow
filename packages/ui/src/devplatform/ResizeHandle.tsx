import { useCallback, useRef, type KeyboardEvent, type PointerEvent } from 'react';

export interface ResizeHandleProps {
  label: string;
  current?: number;
  min?: number;
  max?: number;
  onResize: (clientX: number) => void;
  onReset?: () => void;
  className?: string;
  controls?: string;
}

let dragCount = 0;

export function ResizeHandle({ label, current, min, max, onResize, onReset, className, controls }: ResizeHandleProps) {
  const dragging = useRef(false);
  const active = useRef<HTMLDivElement>(null);
  const move = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    event.preventDefault();
    onResize(event.clientX);
  }, [onResize]);
  const stop = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    dragging.current = false;
    dragCount = Math.max(0, dragCount - 1);
    document.body.classList.toggle('if-resizing', dragCount > 0);
    if (active.current?.hasPointerCapture(event.pointerId)) active.current.releasePointerCapture(event.pointerId);
  };
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Home' || event.key === 'End') {
      onResize(event.key === 'Home' ? (min ?? 0) : (max ?? window.innerWidth));
      return;
    }
    const delta = event.key === 'ArrowRight' ? 24 : -24;
    onResize((current ?? 0) + delta);
  };
  return <div
    ref={active}
    className={`if-resize ${className || ''}`}
    role="separator"
    tabIndex={0}
    aria-label={label}
    aria-orientation="vertical"
    aria-controls={controls}
    aria-valuemin={min}
    aria-valuemax={max}
    aria-valuenow={current === undefined ? undefined : Math.round(current)}
    onDoubleClick={onReset}
    onKeyDown={key}
    onPointerDown={(event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      dragging.current = true;
      dragCount++;
      document.body.classList.add('if-resizing');
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={move}
    onPointerUp={stop}
    onPointerCancel={stop}
  />;
}

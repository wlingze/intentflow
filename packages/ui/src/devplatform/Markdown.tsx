import { useMemo, type MouseEvent } from 'react';
import { renderMarkdown, type MarkdownOptions } from './renderMarkdown';

export interface MarkdownProps extends MarkdownOptions {
  source: string;
  className?: string;
  onTaskClick?: (id: string) => void;
}

export function Markdown({ source, className, onTaskClick, resolveTask, emptyText }: MarkdownProps) {
  const html = useMemo(() => renderMarkdown(source, { resolveTask, emptyText }), [source, resolveTask, emptyText]);
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-task-ref]');
    if (!target || !onTaskClick) return;
    event.preventDefault();
    onTaskClick(target.dataset.taskRef || '');
  };
  return <div className={`if-md ${className || ''}`} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />;
}

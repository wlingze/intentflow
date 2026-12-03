import { CommentBody } from './CommentBody';

export interface NoteItem {
  id: string;
  author: string;
  body: string;
  created_at: string;
}

export interface NoteListProps {
  notes: NoteItem[];
  empty?: string;
  className?: string;
}

function noteTime(value: string): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return value || '—';
  return new Date(timestamp).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Comment-style list for monitor notes. Order is the caller's order. */
export function NoteList({ notes, empty = '还没有备注。', className }: NoteListProps) {
  if (!notes.length) return <div className={['ui-note-empty', className].filter(Boolean).join(' ')}>{empty}</div>;
  return (
    <ol className={['ui-note-list', className].filter(Boolean).join(' ')}>
      {notes.map((note) => (
        <li key={note.id} className="ui-note" data-note-id={note.id}>
          <div className="ui-note-head">
            <strong>{note.author || '匿名'}</strong>
            <time dateTime={note.created_at}>{noteTime(note.created_at)}</time>
          </div>
          <CommentBody text={note.body} />
        </li>
      ))}
    </ol>
  );
}

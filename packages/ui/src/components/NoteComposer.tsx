import { useState, type KeyboardEvent } from 'react';

export interface NoteComposerProps {
  author?: string;
  onAuthorChange?: (value: string) => void;
  onSubmit: (body: string) => void | Promise<void>;
  pending?: boolean;
  placeholder?: string;
  submitLabel?: string;
  disabled?: boolean;
}

/**
 * Comment composer used by the monitor drawer. It owns the draft only; the
 * caller owns the request. A rejected submit keeps the draft.
 */
export function NoteComposer({
  author,
  onAuthorChange,
  onSubmit,
  pending = false,
  placeholder = '写下一条备注。支持换行与图片链接。',
  submitLabel = '发布备注',
  disabled = false,
}: NoteComposerProps) {
  const [draft, setDraft] = useState('');
  const body = draft.trim();
  const blocked = disabled || pending || !body;

  const submit = async () => {
    if (blocked) return;
    try {
      await onSubmit(body);
      setDraft('');
    } catch {
      // Keep the draft so a retry keeps the text.
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void submit();
    }
  };

  return (
    <div className="ui-note-composer">
      <div className="ui-note-composer-row">
        <input
          className="input"
          value={author ?? ''}
          placeholder="署名"
          aria-label="署名"
          maxLength={64}
          readOnly={!onAuthorChange}
          onChange={(event) => onAuthorChange?.(event.target.value)}
        />
      </div>
      <textarea
        className="input"
        value={draft}
        placeholder={placeholder}
        aria-label="备注内容"
        maxLength={4000}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="ui-note-composer-row">
        <span className="ui-note-hint">Ctrl / ⌘ + Enter 发布</span>
        <button type="button" className="btn btnPrimary" disabled={blocked} onClick={() => void submit()}>
          {pending ? '发布中…' : submitLabel}
        </button>
      </div>
    </div>
  );
}

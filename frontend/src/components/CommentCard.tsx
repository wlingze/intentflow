import { useRef, useState } from 'react';
import { useAppDispatch } from '../state/AppProvider';
import { useImagePaste } from '../hooks/useImagePaste';
import { cx, timeLabel } from '../lib/format';
import { isCancelShortcut, isSubmitShortcut, submitShortcutLabel } from '../lib/keys';
import type { Comment } from '../types';
import { CommentBody } from './CommentBody';
import { IconPencil, IconTrash } from './Icons';
import styles from './CommentCard.module.css';

export function CommentCard({ comment, compact = false }: { comment: Comment; compact?: boolean }) {
  const dispatch = useAppDispatch();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [draft, setDraft] = useState(comment.text);
  const saveLock = useRef(false);
  const paste = useImagePaste(draft, setDraft);
  const canSave = !!draft.trim() && !paste.uploading;
  const save = () => {
    if (!canSave || saveLock.current) return;
    saveLock.current = true;
    dispatch({ type: 'comment/update', id: comment.id, text: draft.trim() });
    setEditing(false);
    queueMicrotask(() => { saveLock.current = false; });
  };
  const cancel = () => { setEditing(false); setDraft(comment.text); };

  return <article className={cx(styles.comment, compact && styles.compact, comment.resolved && styles.resolved)}>
    {!compact && <div className={styles.head}>
      <span className={styles.avatar} aria-hidden>{comment.source === 'ai' ? 'AI' : comment.source === 'signal' ? 'S' : 'if'}</span>
      {comment.quote && <button type="button" className={styles.where} title={comment.quote.file} onClick={() => dispatch({ type: 'code/reveal', file: comment.quote!.file, line: comment.quote!.start, side: comment.quote!.side })}>
        {comment.quote.file}:{comment.quote.start}{comment.quote.end > comment.quote.start ? `–${comment.quote.end}` : ''}
      </button>}
      <time>{timeLabel(comment.createdAt)}</time>
    </div>}
    {editing ? <div className={styles.edit}>
      <textarea
        className="input"
        aria-label="修改评论"
        rows={3}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onPaste={(event) => void paste.onPaste(event)}
        onKeyDown={(event) => {
          if (isSubmitShortcut(event)) { event.preventDefault(); save(); return; }
          // 只关闭编辑框：Esc 不能顺带清掉整页的代码行选择。
          if (isCancelShortcut(event)) { event.stopPropagation(); cancel(); }
        }}
      />
      {paste.error && <p className={styles.error}>{paste.error}</p>}
      <div className={styles.actions}>
        <span className={styles.shortcut}>{submitShortcutLabel('保存')}</span>
        <button className="btn btnSmall" type="button" onClick={cancel}>取消</button>
        <button
          className="btn btnSmall btnPrimary"
          type="button"
          disabled={!canSave}
          onClick={save}
        >保存</button>
      </div>
    </div> : <CommentBody text={comment.text} />}
    {!editing && <div className={styles.actions}>
      {deleting ? <>
        <span className={styles.confirm}>删除？</span>
        <button className="btn btnGhost btnSmall" type="button" onClick={() => setDeleting(false)}>取消</button>
        <button className="btn btnGhost btnSmall" type="button" onClick={() => dispatch({ type: 'comment/delete', id: comment.id })}>删除</button>
      </> : <>
        <button className="btn btnGhost btnSmall" type="button" onClick={() => dispatch({ type: 'comment/resolve', id: comment.id, resolved: !comment.resolved })}>{comment.resolved ? '重新打开' : '解决'}</button>
        <button className="btn btnGhost btnSmall" type="button" aria-label="修改评论" onClick={() => { setDraft(comment.text); setEditing(true); }}><IconPencil width={11} height={11} /></button>
        <button className="btn btnGhost btnSmall" type="button" aria-label="删除评论" onClick={() => setDeleting(true)}><IconTrash width={11} height={11} /></button>
      </>}
    </div>}
  </article>;
}

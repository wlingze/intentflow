import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@intentflow/ui';
import { relativeTime } from '../lib/format';
import { threadAnchor } from '../lib/threads';
import { useApp, useAppDispatch, useWorkbenchSource } from '../state/AppProvider';
import type { Comment, Thread, ThreadComment } from '../types';
import { CommentBody } from './CommentBody';
import { CommentComposer } from './CommentComposer';
import { IconChevronDown, IconComment, IconRefresh } from './Icons';
import styles from './RightPanel.module.css';

const PAGE_SIZE = 30;

export function RightPanel() {
  const state = useApp();
  const dispatch = useAppDispatch();
  const close = () => {
    if (state.drawer === 'right') dispatch({ type: 'drawer/set', drawer: null });
    else dispatch({ type: 'panel/toggle', panel: 'right' });
  };

  return <div className={styles.panel}>
    <div className={styles.head}>
      <span className={styles.title}>
        <IconComment width={13} height={13} />
        Comments
        {state.threads.items.length > 0 && <span className={styles.count}>{state.threads.items.length}</span>}
      </span>
      <button className={styles.close} type="button" aria-label="关闭评论面板" title="关闭评论面板" onClick={close}>×</button>
    </div>
    <ThreadsTab />
  </div>;
}

function ThreadsTab() {
  const state = useApp();
  const dispatch = useAppDispatch();
  const source = useWorkbenchSource();
  const threads = state.threads;
  const [replyTo, setReplyTo] = useState('');
  const [replyText, setReplyText] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const refs = useRef(new Map<string, HTMLElement>());
  const pendingCount = state.comments.filter((comment) => !comment.resolved && !comment.id.startsWith('gh-')).length;
  const files = state.payload?.code.files ?? [];
  // 只保留有正文的 review 或带决策的 review；纯 COMMENTED 空壳由线程卡片表达。
  const reviews = threads.reviews.filter((review) => review.body.trim() || review.state !== 'COMMENTED');

  const counts = useMemo(() => ({
    all: threads.items.length,
    unresolved: threads.items.filter((thread) => !thread.resolved).length,
    mine: threads.viewer ? threads.items.filter((thread) => thread.comments.some((comment) => comment.author === threads.viewer)).length : 0,
  }), [threads.items, threads.viewer]);

  const filtered = useMemo(() => {
    const items = threads.items.filter((thread) => {
      if (threads.filter === 'unresolved') return !thread.resolved;
      if (threads.filter === 'mine') return Boolean(threads.viewer) && thread.comments.some((comment) => comment.author === threads.viewer);
      return true;
    });
    // 最新线程在前；已 Resolve 的排在后面，便于继续看未解决项。
    return items.slice().sort((a, b) => Number(a.resolved) - Number(b.resolved)
      || (b.comments.at(-1)?.createdAt ?? 0) - (a.comments.at(-1)?.createdAt ?? 0));
  }, [threads.items, threads.filter, threads.viewer]);

  useEffect(() => { setVisible(PAGE_SIZE); }, [threads.filter, threads.items.length]);
  // 行内气泡点进来：展开并把目标 thread 滚到中间。
  useEffect(() => {
    if (!threads.focused) return;
    setCollapsed((current) => ({ ...current, [threads.focused]: false }));
    const element = refs.current.get(threads.focused);
    if (element) element.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [threads.focused, filtered.length]);

  const anchorOf = (thread: Thread) => threadAnchor(thread, files);

  const reveal = (thread: Thread) => {
    const anchor = anchorOf(thread);
    if (!anchor.path || anchor.outOfRange) return;
    dispatch({ type: 'code/reveal', file: anchor.path, line: anchor.line, side: anchor.side });
  };

  const reply = async (thread: Thread) => {
    const text = replyText.trim();
    if (!text || !source.threads?.reply || !source.threads.reply || busy) return;
    setBusy(thread.id);
    setError('');
    try {
      const created = await source.threads.reply(thread, text);
      const comment: ThreadComment = created ?? {
        id: `local-${Date.now()}`, author: threads.viewer || '你', body: text, createdAt: Date.now(), pending: false,
      };
      dispatch({ type: 'threads/update', thread: { ...thread, comments: [...thread.comments, comment] } });
      setReplyTo('');
      setReplyText('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy('');
    }
  };

  const toggleResolved = async (thread: Thread) => {
    if (!source.threads?.resolve || busy) return;
    const next = !thread.resolved;
    dispatch({ type: 'threads/update', thread: { ...thread, resolved: next } });
    setBusy(thread.id);
    setError('');
    try {
      await source.threads.resolve(thread, next);
    } catch (cause) {
      dispatch({ type: 'threads/update', thread });
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy('');
    }
  };

  const addGeneral = (text: string) => {
    const comment: Comment = {
      id: `c-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      text, title: '', source: 'manual', signalId: '', createdAt: Date.now(), resolved: false,
    };
    dispatch({ type: 'comment/add', comment });
  };

  return <>
    <div className={styles.toolbar}>
      <div className={styles.filters} role="tablist" aria-label="评论筛选">
        {([['all', 'All', counts.all], ['unresolved', 'Unresolved', counts.unresolved], ['mine', 'Mine', counts.mine]] as const).map(([value, label, count]) =>
          <button key={value} type="button" role="tab" aria-selected={threads.filter === value}
            className={threads.filter === value ? styles.filterOn : ''} onClick={() => dispatch({ type: 'threads/filter', filter: value })}>
            {label}<span>{count}</span>
          </button>)}
      </div>
      <button type="button" className={styles.refresh} aria-label="刷新评论" title="刷新评论"
        disabled={threads.loading} onClick={() => dispatch({ type: 'threads/reload' })}>
        <IconRefresh width={12} height={12} />
      </button>
    </div>

    <div className={styles.body} id="tab-review" role="tabpanel">
      <details className={styles.general}>
        <summary>写一条整体意见</summary>
        <CommentComposer compact rows={2} placeholder="写一条整体意见，或粘贴图片…" onSubmit={addGeneral} />
      </details>

      {reviews.length > 0 && <section className={styles.reviews} aria-label="已有 Review">
        <header className={styles.reviewsHead}><b>Reviews</b><span>{reviews.length}</span></header>
        {reviews.map((review) => <article key={review.id} className={styles.review}>
          <div className={styles.reviewHead}>
            <Avatar author={review.author} src={review.avatar} />
            <b>{review.author || '未知作者'}</b>
            <span className={`${styles.reviewState} ${review.state === 'APPROVED' ? styles.approved : review.state === 'CHANGES_REQUESTED' ? styles.changes : styles.commented}`}>
              {reviewStateLabel(review.state)}
            </span>
            {review.submittedAt ? <time>{relativeTime(review.submittedAt)}</time> : null}
          </div>
          {review.body && <CommentBody text={review.body} />}
        </article>)}
      </section>}

      {threads.warning && <div className={styles.warning} role="status">{threads.warning}</div>}
      {error && <div className={styles.error} role="alert">{error}</div>}
      {threads.error && <div className={styles.error} role="alert">
        <span>{threads.error}</span>
        <button type="button" onClick={() => dispatch({ type: 'threads/reload' })}>重试</button>
      </div>}

      {threads.loading && !threads.items.length && <div className={styles.skeleton} aria-label="正在读取评论">
        {[0, 1, 2].map((row) => <div key={row}><span /><span /><span /></div>)}
      </div>}

      {!threads.loading && !threads.error && !filtered.length && <div className={styles.empty}>
        <span className={styles.emptyIcon}><IconComment width={22} height={22} /></span>
        <b>{threads.filter === 'mine' ? '没有你的评论' : threads.filter === 'unresolved' ? '没有未解决的评论' : '还没有评论'}</b>
        <span>{threads.filter === 'all' ? '提交 Review 后，已有评论会出现在这里' : '切换筛选看看全部评论'}</span>
      </div>}

      <div className={styles.threads}>
        {filtered.slice(0, visible).map((thread) => {
          const anchor = anchorOf(thread);
          const open = !collapsed[thread.id];
          const focused = threads.focused === thread.id;
          return <article key={thread.id} ref={(element) => { if (element) refs.current.set(thread.id, element); else refs.current.delete(thread.id); }}
            className={`${styles.thread} ${focused ? styles.threadFocus : ''} ${thread.resolved ? styles.threadResolved : ''}`}>
            <header className={styles.threadHead}>
              <button type="button" className={styles.threadToggle} aria-expanded={open} aria-label={open ? '折叠评论' : '展开评论'}
                onClick={() => setCollapsed((current) => ({ ...current, [thread.id]: open }))}>
                <IconChevronDown width={13} height={13} className={open ? styles.chevronOpen : styles.chevron} />
              </button>
              {anchor.path ? <button type="button" className={styles.where} title={anchor.path}
                disabled={anchor.outOfRange} onClick={() => reveal(thread)}>
                <span>{anchor.path}</span>
                {anchor.line ? <em>Line {anchor.start && anchor.start !== anchor.line ? `${anchor.start}–${anchor.line}` : anchor.line}</em> : null}
              </button> : <span className={styles.whereStatic}>整体评论</span>}
              <span className={styles.badges}>
                {thread.pending && <span className={styles.pendingBadge}>Pending</span>}
                {thread.resolved && <span className={styles.resolvedBadge}>Resolved</span>}
              </span>
            </header>

            {open && <>
              {anchor.outOfRange && <div className={styles.outOfRange}>这条评论不在当前比较范围里</div>}
              {anchor.snippet && <pre className={styles.snippet} aria-label="代码片段">{anchor.snippet}</pre>}
              <div className={styles.commentList}>
                {thread.comments.map((comment) => <div key={comment.id} className={styles.comment}>
                  <div className={styles.commentHead}>
                    <Avatar author={comment.author} src={comment.avatar} />
                    <b>{comment.author || '未知作者'}</b>
                    <time>{relativeTime(comment.createdAt)}</time>
                    {comment.pending && <span className={styles.pendingBadge}>Pending</span>}
                  </div>
                  <CommentBody text={comment.body} />
                </div>)}
              </div>
              <footer className={styles.threadFoot}>
                {source.threads?.resolve && <button type="button" className={styles.resolveBtn} disabled={busy === thread.id}
                  onClick={() => void toggleResolved(thread)}>{thread.resolved ? '重新打开' : 'Resolve'}</button>}
                {source.threads?.reply && thread.path && <button type="button" className={styles.replyBtn}
                  aria-expanded={replyTo === thread.id} onClick={() => { setReplyTo(replyTo === thread.id ? '' : thread.id); setReplyText(''); }}>
                  Write a reply
                </button>}
              </footer>
              {replyTo === thread.id && <div className={styles.replyForm}>
                <textarea className={styles.replyInput} aria-label="回复评论" placeholder="Write a reply" rows={2} value={replyText}
                  onChange={(event) => setReplyText(event.target.value)}
                  onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) { event.preventDefault(); void reply(thread); } }} />
                <div className={styles.replyActions}>
                  <button type="button" className="btn btnSmall" onClick={() => { setReplyTo(''); setReplyText(''); }}>取消</button>
                  <button type="button" className="btn btnSmall btnPrimary" disabled={!replyText.trim() || busy === thread.id}
                    onClick={() => void reply(thread)}>{busy === thread.id ? '回复中…' : '回复'}</button>
                </div>
              </div>}
            </>}
          </article>;
        })}
      </div>
      {visible < filtered.length && <button type="button" className={styles.more} onClick={() => setVisible((value) => value + PAGE_SIZE)}>
        显示更多（还有 {filtered.length - visible} 条）
      </button>}
    </div>

    <div className={styles.foot}>
      <span className={styles.footCount}>{pendingCount ? `${pendingCount} 条待提交` : '没有待提交意见'}</span>
      <Button size="small" variant="primary" type="button" onClick={() => window.dispatchEvent(new Event('intentflow:submit'))}>提交 Review</Button>
    </div>
  </>;
}

function reviewStateLabel(state: string) {
  if (state === 'APPROVED') return '通过';
  if (state === 'CHANGES_REQUESTED') return '要求修改';
  if (state === 'DISMISSED') return '已忽略';
  if (state === 'PENDING') return '待提交';
  return '评论';
}

function Avatar({ author, src }: { author: string; src?: string }) {
  const [failed, setFailed] = useState(false);
  if (src && !failed) return <img className={styles.avatar} src={src} alt="" loading="lazy" onError={() => setFailed(true)} />;
  return <span className={styles.avatarFallback} aria-hidden>{(author || '?').slice(0, 1).toUpperCase()}</span>;
}

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { shutdownServer, submitReview } from '../lib/api';
import type { ReviewEvent } from '../lib/api';
import { githubReviewOpen, subscribeGitHubReview } from '../lib/githubReview';
import { copyText, downloadText } from '../lib/files';
import { buildReviewMarkdown } from '@intentflow/ui/markdown';
import { isSubmitShortcut, submitShortcutLabel } from '../lib/keys';
import { saveLocalReview } from '../lib/localReview';
import { buildCancel, buildSubmission } from '../lib/submission';
import { REVIEW_SUMMARY_ID, isReviewSummary, reviewSummaryOf } from '../lib/reviewSummary';
import { CommentBody, relativeTime } from '@intentflow/ui';
import { commentAnchor } from '../lib/threads';
import { reviewDocument, saveCurrentReview, useApp, useAppDispatch, useWorkbenchSource } from '../state/AppProvider';
import type { Comment, ReviewSubmissionVerdict } from '../types';
import { IconChevronDown, IconTrash } from './Icons';
import styles from './SubmitMenu.module.css';

type Phase = 'idle' | 'sending' | 'done' | 'cancelled';
type Decision = 'comment' | 'approve' | 'request-changes';

interface DecisionOption {
  value: Decision;
  label: string;
  title: string;
  event: ReviewEvent;
  verdict: ReviewSubmissionVerdict;
}

// 顺序与 GitHub 的 Finish your review 一致：评论 / 通过 / 要求修改。
const DECISIONS: DecisionOption[] = [
  { value: 'comment', label: '评论', title: '只发表意见，不表态', event: 'COMMENT', verdict: 'comment' },
  { value: 'approve', label: '通过', title: '同意合并', event: 'APPROVE', verdict: 'approve' },
  { value: 'request-changes', label: '要求修改', title: '请求修改后再合并', event: 'REQUEST_CHANGES', verdict: 'request-changes' },
];

const pendingOf = (comments: Comment[]) => comments.filter((comment) => !comment.resolved && !comment.id.startsWith('gh-') && !isReviewSummary(comment));

function useOverlayHost(anchorRef: RefObject<HTMLDivElement | null>) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    // 面板在 TopBar 里；TopBar 的 stacking context 压不过右侧栏。
    // 以组件自己的根节点定位 shadow root，避免页面上存在多个油猴根时
    // document.querySelector 抓到旧根，把遮罩挂到已经脱离文档的节点里。
    const anchor = anchorRef.current;
    if (!anchor) return;
    const scope = anchor.getRootNode();
    // 取当前组件所在根里的最外层容器（油猴是 shadow 内的 #root，独立页是
    // document 的顶层容器），既避开 TopBar 的 stacking context，也不会像
    // document.querySelector('#intentflow-userscript-root') 那样抓到旧根。
    let target: HTMLElement = anchor;
    while (target.parentElement && target.parentElement !== document.body && target.parentElement !== scope) {
      target = target.parentElement;
    }
    const div = document.createElement('div');
    div.dataset.intentflowOverlay = '';
    target.append(div);
    setHost(div);
    return () => div.remove();
  }, [anchorRef]);
  return host;
}

export function SubmitMenu() {
  const rootRef = useRef<HTMLDivElement>(null);
  const overlayHost = useOverlayHost(rootRef);
  const state = useApp();
  const dispatch = useAppDispatch();
  const source = useWorkbenchSource();
  const [open, setOpen] = useState(false);
  const [decision, setDecision] = useState<Decision>('comment');
  const [summary, setSummary] = useState('');
  const [showPending, setShowPending] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [closing, setClosing] = useState(false);
  const [error, setError] = useState('');
  const [phase, setPhase] = useState<Phase>('idle');
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // 提交过程中 state 要等下一次渲染；同步锁拦住同一帧的重复快捷键。
  const sending = useRef(false);
  // GitHub 原生评审弹窗打开时，本面板让位：自动关闭，且不再打开。
  const githubReview = useSyncExternalStore(subscribeGitHubReview, githubReviewOpen, githubReviewOpen);

  const submissionEnabled = Boolean(state.payload?.submission?.enabled);
  const busy = submitting || phase === 'sending';
  const settled = phase === 'done' || phase === 'cancelled';
  const pending = useMemo(() => pendingOf(state.comments), [state.comments]);
  const pendingCount = pending.length;
  const summaryComment = reviewSummaryOf(state.comments);
  const savedSummary = summaryComment?.text ?? '';
  useEffect(() => {
    setSummary((current) => current.trim() === savedSummary.trim() ? current : savedSummary);
  }, [savedSummary]);
  const hasSummary = Boolean(summary.trim());
  const setSummaryText = (text: string) => {
    setSummary(text);
    if (!text.trim()) {
      if (summaryComment) dispatch({ type: 'comment/delete', id: REVIEW_SUMMARY_ID });
      return;
    }
    if (summaryComment) {
      dispatch({ type: 'comment/update', id: REVIEW_SUMMARY_ID, text });
      return;
    }
    dispatch({
      type: 'comment/add',
      comment: {
        id: REVIEW_SUMMARY_ID, text, title: '', source: 'manual', signalId: '',
        createdAt: Date.now(), resolved: false,
      },
    });
  };
  const canPublish = Boolean(state.publishLabel && source.publishReview);
  const canShutdown = Boolean(state.payload?.capabilities?.shutdown);
  // 本地工作台没有 GitHub 目标，也没有 `review --wait` 的接收端：底部
  // 动作换成复制 Markdown；能关服务时再给一个「复制并关闭」。
  const copyOnly = !canPublish && !submissionEnabled;
  const allowedEvents = source.allowedEvents;
  const option = DECISIONS.find((item) => item.value === decision) ?? DECISIONS[0];
  // 与 GitHub 原生一致：作者不能通过或要求修改自己的 PR。
  const selfAuthored = Boolean(source.allowedEvents && !source.allowedEvents.includes('APPROVE') && !source.allowedEvents.includes('REQUEST_CHANGES'))
    || Boolean(state.threads?.viewer && state.threads?.author && state.threads.viewer === state.threads.author);
  const canSubmit = canPublish
    ? !busy && (pendingCount > 0 || hasSummary || decision !== 'comment')
    : !busy;

  const toast = (message: string, kind: 'info' | 'success' | 'error' = 'success') => dispatch({ type: 'toast/show', message, kind });

  useEffect(() => {
    const openMenu = () => {
      if (githubReviewOpen()) {
        toast('GitHub 的评审面板已打开，请在那里完成提交', 'info');
        return;
      }
      setOpen(true);
    };
    window.addEventListener('intentflow:submit', openMenu);
    return () => window.removeEventListener('intentflow:submit', openMenu);
  }, [toast]);
  useEffect(() => {
    if (githubReview) setOpen(false);
  }, [githubReview]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); setOpen(false); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);
  useEffect(() => { if (!open) { setError(''); setConfirmDiscard(false); } }, [open]);
  useEffect(() => { if (selfAuthored && decision !== 'comment') setDecision('comment'); }, [selfAuthored, decision]);

  if (!state.payload) return null;

  if (settled) {
    const submitted = phase === 'done';
    return <div className={styles.goodbye} role="status" aria-live="polite">
      <span className={styles.goodbyeMark}>if</span>
      <h1>{submitted ? '审阅已提交' : '审阅已取消'}</h1>
      <p>{submitted ? 'agent 已收到结果，可以关闭此页面。' : 'agent 已收到取消结果，可以关闭此页面。'}</p>
    </div>;
  }

  const context = state.payload.session.context;
  const markdown = () => buildReviewMarkdown(state.payload!.review, reviewDocument(state));
  const json = () => JSON.stringify(reviewDocument(state), null, 2) + '\n';
  const copy = async (text: string, label: string) => {
    const ok = await copyText(text);
    toast(ok ? `${label} 已复制` : '复制失败', ok ? 'success' : 'error');
  };
  const save = (text: string, extension: 'md' | 'json', label: string, type: string) => {
    downloadText(`intentflow-review-${Date.now()}.${extension}`, text, type);
    toast(`${label} 已保存`, 'success');
  };

  // 发布成功后清掉待提交草稿：刷新时只显示 GitHub 上的评论，不重复提交。
  const clearDraft = () => {
    dispatch({ type: 'comments/clear' });
    try {
      saveLocalReview({ ...reviewDocument(state), comments: [], updated_at: new Date().toISOString() });
    } catch { /* 存储不可用时，本次会话仍保持清空 */ }
  };

  const copyMarkdown = async () => {
    const ok = await copyText(markdown());
    toast(ok ? 'Markdown 已复制' : '复制失败', ok ? 'success' : 'error');
    return ok;
  };

  // 先复制再关服务：复制失败时保留页面，别把还没导出的意见关掉。
  const copyAndShutdown = async () => {
    if (closing) return;
    if (!window.confirm('复制并关闭服务？页面会停止刷新。')) return;
    const ok = await copyText(markdown());
    if (!ok) {
      toast('复制失败，服务没有关闭', 'error');
      return;
    }
    setClosing(true);
    try {
      await shutdownServer();
      setOpen(false);
      dispatch({ type: 'service/closed' });
    } catch (cause) {
      setClosing(false);
      toast(`关闭失败：${cause instanceof Error ? cause.message : String(cause)}`, 'error');
    }
  };

  const publish = async () => {
    if (!source.publishReview || busy || !canSubmit || sending.current) return;
    sending.current = true;
    setSubmitting(true);
    setError('');
    const current = option;
    try {
      // 先落草稿：网络失败或超时都不丢意见。
      await saveCurrentReview(state, dispatch);
      const document = reviewDocument(state);
      const publishDocument = { ...document, comments: document.comments.filter((comment) => !isReviewSummary(comment)) };
      const message = await source.publishReview(publishDocument, current.event, summary);
      const submittedSummary = summary.trim();
      const inlineCount = pending.filter((comment) => Boolean(comment.quote)).length;
      const generalTexts = pending
        .filter((comment) => !comment.quote)
        .map((comment) => comment.text.trim())
        .filter(Boolean);
      const optimisticBody = [
        submittedSummary,
        generalTexts.length ? `## 整体意见\n\n${generalTexts.join('\n\n')}` : '',
      ].filter(Boolean).join('\n\n');
      clearDraft();
      const reviewState = current.event === 'APPROVE' ? 'APPROVED' : current.event === 'REQUEST_CHANGES' ? 'CHANGES_REQUESTED' : 'COMMENTED';
      const head = context.head || '';
      dispatch({
        type: 'threads/review',
        review: {
          id: `local-review-${Date.now()}`, author: state.threads.viewer || '你', state: reviewState,
          body: optimisticBody, submittedAt: Date.now(),
          ...(inlineCount ? { threadCount: inlineCount } : {}),
          ...(/^[a-f0-9]{40}$/i.test(head) ? { commitId: head } : {}),
        },
      });
      setOpen(false);
      toast(message, 'success');
      if (source.exit) window.setTimeout(() => source.exit?.(), 650);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setError(message);
      toast(message, 'error');
    } finally {
      sending.current = false;
      setSubmitting(false);
    }
  };

  const send = async () => {
    if (busy || settled || sending.current) return;
    sending.current = true;
    setPhase('sending');
    setError('');
    try {
      await submitReview(buildSubmission(context, state.comments, option.verdict, summary));
      setOpen(false);
      setPhase('done');
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setPhase('idle');
      setError(message);
      dispatch({ type: 'toast/show', message: `提交失败：${message}`, kind: 'error' });
    } finally {
      sending.current = false;
    }
  };

  const cancel = async () => {
    if (busy || settled || sending.current) return;
    if (!window.confirm('取消本次审阅？agent 会收到取消结果。')) return;
    sending.current = true;
    setPhase('sending');
    setError('');
    try {
      await submitReview(buildCancel(context));
      setOpen(false);
      setPhase('cancelled');
    } catch (cause) {
      setPhase('idle');
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      sending.current = false;
    }
  };

  const discard = () => {
    if (!confirmDiscard) { setConfirmDiscard(true); return; }
    dispatch({ type: 'comments/clear' });
    setConfirmDiscard(false);
    setOpen(false);
    toast('已丢弃待提交意见', 'info');
  };

  const shutdown = async () => {
    if (closing) return;
    if (!window.confirm('关闭服务？页面会停止刷新，可以之后重新启动 intentflow。')) return;
    setClosing(true);
    try {
      await shutdownServer();
      setOpen(false);
      dispatch({ type: 'service/closed' });
    } catch (cause) {
      setClosing(false);
      toast(`关闭失败：${cause instanceof Error ? cause.message : String(cause)}`, 'error');
    }
  };

  const primary = canPublish
    ? (submitting ? '提交中…' : '提交评审')
    : copyOnly ? '复制' : (busy ? '提交中…' : '提交并关闭');

  return <div className={styles.root} ref={rootRef}>
    <button
      type="button"
      className={`btn btnPrimary ${styles.trigger}`}
      onClick={() => {
        if (githubReview) { toast('GitHub 的评审面板已打开，请在那里完成提交', 'info'); return; }
        setOpen((value) => !value);
      }}
      aria-haspopup="dialog"
      aria-expanded={open}
      disabled={Boolean(state.revisionLoading)}
      title="提交 Review（输入框内 ⌘↵ / Ctrl+↵ 提交）"
    >
      提交 Review
      {pendingCount > 0 && <span className={styles.triggerCount}>{pendingCount}</span>}
      <IconChevronDown width={13} height={13} />
    </button>
    {open && overlayHost && createPortal(<div className={styles.overlay} role="presentation"
      onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
      <section className={styles.panel} role="dialog" aria-modal="true" aria-label="完成评审">
        <header className={styles.head}>
          <div>
            <b>完成评审</b>
            <span>{canPublish ? '提交后会出现在 GitHub 的 Review 里'
              : copyOnly ? (canShutdown ? '复制 Markdown，或复制并关闭服务' : '复制 Markdown 到剪贴板')
              : '整理意见后提交给 agent'}</span>
          </div>
          <button type="button" className={styles.close} aria-label="关闭评审面板" onClick={() => setOpen(false)}>×</button>
        </header>

        <div className={styles.body}>
          <label className={styles.summaryLabel}>
            <span>评审总结</span>
            <textarea className={styles.summary} aria-label="审阅总结" rows={3} placeholder="写一段总结，可留空" value={summary}
              onChange={(event) => setSummaryText(event.target.value)}
              onKeyDown={(event) => {
                if (!isSubmitShortcut(event)) return;
                if (busy || !canSubmit || sending.current) return;
                event.preventDefault();
                void (canPublish ? publish() : copyOnly ? copyMarkdown() : send());
              }} />
            <span className={styles.summaryHint}>{submitShortcutLabel(copyOnly ? '复制' : '提交评审')}</span>
          </label>

          <fieldset className={styles.decisions}>
            <legend>结论</legend>
            {DECISIONS.map((item) => {
              const locked = allowedEvents ? !allowedEvents.includes(item.event) : selfAuthored && item.value !== 'comment';
              return <label key={item.value} className={`${styles.decision} ${decision === item.value ? styles.decisionOn : ''} ${locked ? styles.decisionOff : ''}`}
                aria-disabled={locked} title={locked ? '你是这个 PR 的作者，GitHub 不允许通过或要求修改' : undefined}>
                <span className={styles.dot} aria-hidden />
                <input type="radio" name="review-decision" value={item.value} checked={decision === item.value} disabled={locked}
                  onChange={() => setDecision(item.value)} />
                <span><b>{item.label}</b><em>{locked ? '不能对自己的 PR 操作' : item.title}</em></span>
              </label>;
            })}
          </fieldset>
          {selfAuthored && <p className={styles.selfNote}><b>你是这个 PR 的作者。</b>GitHub 只允许发表评论，不能通过或要求修改。</p>}

          <section className={styles.pending} aria-label="待提交意见">
            <button type="button" className={styles.pendingHead} aria-expanded={showPending} onClick={() => setShowPending((value) => !value)}>
              <span>待提交意见</span>
              <span className={styles.pendingCount}>{pendingCount}</span>
              <em>{canPublish ? '提交前逐条确认' : copyOnly ? '会写进复制的 Markdown' : '会写进提交文档'}</em>
              <IconChevronDown className={showPending ? styles.chevronOpen : styles.chevron} width={13} height={13} />
            </button>
            {showPending && (pending.length ? <ul className={styles.pendingList}>
              {pending.map((comment) => <PendingRow key={comment.id} comment={comment} files={state.payload!.code.files} disabled={busy}
                onDelete={() => dispatch({ type: 'comment/delete', id: comment.id })} />)}
            </ul> : <p className={styles.pendingEmpty}>还没有待提交意见。先在 diff 里点行号写一条。</p>)}
          </section>

          <details className={styles.export}>
            <summary>导出副本（Markdown / JSON）</summary>
            <div className={styles.exportRow}>
              <b>Markdown</b><span>人类可读的评审</span>
              <button type="button" className={styles.small} onClick={() => void copy(markdown(), 'Markdown')}>复制</button>
              <button type="button" className={styles.small} onClick={() => save(markdown(), 'md', 'Markdown', 'text/markdown')}>保存文件</button>
            </div>
            <div className={styles.exportRow}>
              <b>JSON</b><span>完整评审数据</span>
              <button type="button" className={styles.small} onClick={() => void copy(json(), 'JSON')}>复制</button>
              <button type="button" className={styles.small} onClick={() => save(json(), 'json', 'JSON', 'application/json')}>保存文件</button>
            </div>
          </details>

          {error && <div className={styles.error} role="alert">
            <b>提交失败</b><span>{error}</span>
            <em>草稿已保存在本地；可以重试或先导出副本。</em>
          </div>}
        </div>

        <footer className={styles.foot}>
          <div className={styles.footLeft}>
            {canPublish
              ? <button type="button" className={`${styles.discard} ${confirmDiscard ? styles.discardConfirm : ''}`}
                disabled={busy || (!pendingCount && !hasSummary)} onClick={discard}>{confirmDiscard ? '确认丢弃' : '丢弃评审'}</button>
              : copyOnly ? null : <><button type="button" className={styles.link} onClick={() => void shutdown()}>关闭服务</button>
                {submissionEnabled && <button type="button" className={styles.link} onClick={() => void cancel()}>取消评审</button>}</>}
            <span className={styles.hint}>{canPublish ? 'GitHub · 15 秒超时 · 连点只发一次'
              : copyOnly ? (canShutdown ? '复制 Markdown；关闭后页面停止刷新' : '复制 Markdown 交给 agent 或文档')
              : '只保存到本地'}</span>
          </div>
          <div className={styles.footRight}>
            {copyOnly ? <>
              {!canShutdown && <button type="button" className="btn btnSmall" disabled={busy} onClick={() => setOpen(false)}>取消</button>}
              <button type="button" className={`btn btnSmall btnPrimary ${styles.primary}`} disabled={busy}
                onClick={() => void copyMarkdown()}>复制</button>
              {canShutdown && <button type="button" className="btn btnSmall" disabled={busy || closing}
                onClick={() => void copyAndShutdown()}>{closing ? '关闭中…' : '复制并关闭'}</button>}
            </> : <>
              <button type="button" className="btn btnSmall" disabled={busy} onClick={() => setOpen(false)}>取消</button>
              <button type="button" className={`btn btnSmall btnPrimary ${styles.primary}`} disabled={!canSubmit} aria-busy={busy}
                onClick={() => void (canPublish ? publish() : send())}>
                {busy && <span className={styles.spinner} aria-hidden />}
                {primary}
              </button>
            </>}
          </div>
        </footer>
      </section>
    </div>, overlayHost)}
  </div>;
}

function PendingRow({ comment, files, disabled, onDelete }: { comment: Comment; files: import('../types').CodeFile[]; disabled: boolean; onDelete: () => void }) {
  const anchor = commentAnchor(comment, files);
  return <li className={styles.pendingRow}>
    <div className={styles.pendingMeta}>
      <span className={styles.pendingWhere}>
        {comment.quote ? `${comment.quote.file}:${comment.quote.start}${comment.quote.end > comment.quote.start ? `–${comment.quote.end}` : ''}` : '整体意见'}
      </span>
      {anchor.outOfRange && <span className={styles.outOfRange} title="这一行不在当前 diff 范围里；提交时会写进 Review 摘要">不在当前范围</span>}
      <span className={styles.pendingTime}>{relativeTime(comment.createdAt)}</span>
      <button type="button" className={styles.delete} aria-label="删除这条意见" title="删除这条意见" disabled={disabled} onClick={onDelete}>
        <IconTrash width={12} height={12} />
      </button>
    </div>
    {anchor.snippet && <pre className={styles.snippet} aria-label="代码片段">{anchor.snippet}</pre>}
    <CommentBody text={comment.text} />
  </li>;
}

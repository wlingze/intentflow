import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { shutdownServer, submitReview } from '../lib/api';
import type { ReviewEvent } from '../lib/api';
import { appQuery } from '../lib/dom';
import { githubReviewOpen, subscribeGitHubReview } from '../lib/githubReview';
import { copyText, downloadText } from '../lib/files';
import { buildReviewMarkdown } from '../lib/markdown';
import { isSubmitShortcut, submitShortcutLabel } from '../lib/keys';
import { buildCancel, buildSubmission } from '../lib/submission';
import { reviewDocument, saveCurrentReview, useApp, useAppDispatch, useWorkbenchSource } from '../state/AppProvider';
import type { ReviewSubmissionVerdict } from '../types';
import { IconChevronDown } from './Icons';
import styles from './SubmitMenu.module.css';

const VERDICTS: Array<{ value: ReviewSubmissionVerdict; label: string; title: string }> = [
  { value: 'approve', label: '通过', title: '可以合并' },
  { value: 'request-changes', label: '要求修改', title: 'agent 应按评论修改' },
  { value: 'comment', label: '仅评论', title: '只给意见，不表态' },
];

type Phase = 'idle' | 'sending' | 'done' | 'cancelled';

// GitHub 的三种审阅结论。和本地「提交并关闭」的 verdict 分开，避免语义混用。
const PUBLISH_EVENTS: Array<{ value: ReviewEvent; label: string; title: string }> = [
  { value: 'APPROVE', label: '通过', title: '同意合并' },
  { value: 'REQUEST_CHANGES', label: '拒绝', title: '请求修改' },
  { value: 'COMMENT', label: '评论', title: '只评论，不表态' },
];

export function SubmitMenu() {
  const state = useApp();
  const dispatch = useAppDispatch();
  const [open, setOpen] = useState(false);
  const [event, setEvent] = useState<ReviewEvent>('COMMENT');
  const [publishing, setPublishing] = useState(false);
  const [closing, setClosing] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const source = useWorkbenchSource();
  const [verdict, setVerdict] = useState<ReviewSubmissionVerdict>('comment');
  const [summary, setSummary] = useState('');
  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState('');
  // 提交过程中 phase 要等下一次渲染才更新；同步锁拦住同一帧的重复快捷键。
  const sending = useRef(false);
  // GitHub 原生评审弹窗打开时，本面板让位：自动关闭，且不再打开。
  const githubReview = useSyncExternalStore(subscribeGitHubReview, githubReviewOpen, githubReviewOpen);

  const submissionEnabled = Boolean(state.payload?.submission?.enabled);
  const busy = phase === 'sending';
  const settled = phase === 'done' || phase === 'cancelled';
  const unresolved = state.comments.filter((comment) => !comment.resolved).length;

  const toast = (message: string, kind: 'info' | 'success' | 'error' = 'success') => dispatch({ type: 'toast/show', message, kind });
  const markdown = () => buildReviewMarkdown(state.payload!.review, reviewDocument(state));
  const copyMarkdown = async () => {
    if (!state.payload) return;
    const ok = await copyText(markdown());
    toast(ok ? 'Review Markdown 已复制' : '复制失败', ok ? 'success' : 'error');
  };

  useEffect(() => {
    if (githubReview) setOpen(false);
  }, [githubReview]);

  // 右侧 Review 面板底部的「提交 Review」打开同一个菜单。
  useEffect(() => {
    const open = () => {
      if (githubReviewOpen()) {
        toast('GitHub 的评审面板已打开，请在那里完成提交', 'info');
        return;
      }
      setOpen(true);
    };
    window.addEventListener('intentflow:submit', open);
    return () => window.removeEventListener('intentflow:submit', open);
  }, [toast]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current || !event.composedPath().includes(rootRef.current)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  // The EventSource is the page presence heartbeat. It stays connected while
  // the menu is closed, so a page that is still open never cancels the wait.
  useEffect(() => {
    if (!submissionEnabled || settled) return;
    const source = new EventSource('/api/events');
    return () => source.close();
  }, [submissionEnabled, settled]);

  // Browsers only allow a script to close a tab it opened. Try anyway; when
  // the call is blocked the goodbye screen stays and asks the human to close.
  useEffect(() => {
    if (!settled) return;
    const timer = window.setTimeout(() => window.close(), 150);
    return () => window.clearTimeout(timer);
  }, [settled]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.key !== 'Enter' || event.isComposing) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable="true"]')) return;
      if (appQuery('[role="dialog"]')) return;
      event.preventDefault();
      void copyMarkdown();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [state.payload, state.comments, state.viewed, state.reviewedHunks]);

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
  const json = () => JSON.stringify(reviewDocument(state), null, 2) + '\n';
  const close = () => setOpen(false);
  const copy = async (text: string, label: string) => {
    const ok = await copyText(text);
    toast(ok ? `${label} 已复制` : '复制失败', ok ? 'success' : 'error');
    close();
  };
  const save = (text: string, extension: 'md' | 'json', label: string, type: string) => {
    downloadText(`intentflow-review-${Date.now()}.${extension}`, text, type);
    toast(`${label} 已保存`, 'success');
    close();
  };
  // 先落本地草稿再提交：网络失败时不丢评审内容。
  const publish = async () => {
    if (!source.publishReview || publishing) return;
    setPublishing(true);
    try {
      await saveCurrentReview(state, dispatch);
      const message = await source.publishReview(reviewDocument(state), event);
      toast(message, 'success');
      close();
      // 发布成功即结束本次工作台：让提示停留一瞬，再回到 PR 顶部。
      if (source.exit) window.setTimeout(() => source.exit?.(), 650);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setPublishing(false);
    }
  };
  const send = async () => {
    if (sending.current || settled) return;
    sending.current = true;
    setPhase('sending');
    setError('');
    try {
      await submitReview(buildSubmission(context, state.comments, verdict, summary));
      setOpen(false);
      setPhase('done');
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setPhase('idle');
      sending.current = false;
      setError(message);
      dispatch({ type: 'toast/show', message: `提交失败：${message}`, kind: 'error' });
    }
  };
  const cancel = async () => {
    if (busy || sending.current || settled) return;
    if (!window.confirm('取消本次审阅？agent 会收到取消结果。')) return;
    setPhase('sending');
    setError('');
    try {
      await submitReview(buildCancel(context));
      setOpen(false);
      setPhase('cancelled');
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setPhase('idle');
      setError(message);
    }
  };
  // 服务端先回 200 再停监听；失败时留在页面并提示原因。
  const shutdown = async () => {
    if (closing) return;
    if (!window.confirm('关闭服务？页面会停止刷新，可以之后重新启动 intentflow。')) return;
    setClosing(true);
    try {
      await shutdownServer();
      close();
      dispatch({ type: 'service/closed' });
    } catch (error) {
      setClosing(false);
      toast(`关闭失败：${error instanceof Error ? error.message : String(error)}`, 'error');
    }
  };

  return (
    <div className={styles.root} ref={rootRef}>
      <button
        type="button"
        className={`btn btnPrimary ${styles.trigger}`}
        onClick={() => {
          if (githubReview) {
            toast('GitHub 的评审面板已打开，请在那里完成提交', 'info');
            return;
          }
          setOpen((value) => !value);
        }}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={!!state.revisionLoading}
        title="提交 Review（输入框内 ⌘↵ / Ctrl+↵ 提交）"
      >
        提交 Review
        <IconChevronDown width={13} height={13} />
      </button>
      {open && (
        <div className={styles.menu} role="dialog" aria-label="提交评审">
          {submissionEnabled && <>
            <div className={styles.submitBlock}>
              <div className={styles.submitHead}>
                <b>提交并关闭</b>
                <span>{unresolved} 条意见</span>
              </div>
              <div className={styles.verdict} role="group" aria-label="审阅结论">
                {VERDICTS.map((item) => <button key={item.value} type="button" aria-pressed={verdict === item.value}
                  title={item.title} disabled={busy} onClick={() => setVerdict(item.value)}>{item.label}</button>)}
              </div>
              <textarea className={styles.summary} aria-label="审阅总结" placeholder="总结（可选）" rows={2} maxLength={65536}
                disabled={busy} value={summary} onChange={(event) => setSummary(event.target.value)}
                onKeyDown={(event) => {
                  if (!isSubmitShortcut(event)) return;
                  event.preventDefault();
                  void send();
                }} />
              <span className={styles.summaryHint}>{submitShortcutLabel()}</span>
              {error && <div className={styles.error} role="alert">{error}</div>}
              <div className={styles.submitActions}>
                <button type="button" className={styles.cancel} disabled={busy} onClick={() => void cancel()}>取消审阅</button>
                <button type="button" className={`btn btnPrimary ${styles.submit}`} disabled={busy} onClick={() => void send()}>
                  {busy ? '提交中…' : '提交并关闭'}
                </button>
              </div>
            </div>
            <div className={styles.sectionLabel}>导出副本</div>
          </>}
          <div className={styles.row}>
            <div className={styles.label}>
              <b>Markdown</b>
              <em>人类可读的评审</em>
            </div>
            <button type="button" className={styles.action} aria-label="复制 Markdown" onClick={() => void copy(markdown(), 'Markdown')}>复制</button>
            <button type="button" className={styles.action} aria-label="保存 Markdown 文件" onClick={() => save(markdown(), 'md', 'Markdown', 'text/markdown;charset=utf-8')}>保存文件</button>
          </div>
          <div className={styles.row}>
            <div className={styles.label}>
              <b>JSON</b>
              <em>完整评审数据</em>
            </div>
            <button type="button" className={styles.action} aria-label="复制 JSON" onClick={() => void copy(json(), 'JSON')}>复制</button>
            <button type="button" className={styles.action} aria-label="保存 JSON 文件" onClick={() => save(json(), 'json', 'JSON', 'application/json;charset=utf-8')}>保存文件</button>
          </div>
          {state.publishLabel && source.publishReview && (
            <div className={`${styles.row} ${styles.publishRow}`}>
              <div className={styles.label}>
                <b>{state.publishLabel}</b>
                <em>用当前登录会话提交到 PR</em>
              </div>
              <div className={styles.publishControls}>
                <div className={styles.decision} role="group" aria-label="提交方式">
                  {PUBLISH_EVENTS.map((item) => (
                    <button key={item.value} type="button" title={item.title} disabled={publishing}
                      aria-pressed={event === item.value} onClick={() => setEvent(item.value)}>{item.label}</button>
                  ))}
                </div>
                <button type="button" className={`btn btnSmall btnPrimary ${styles.publish}`}
                  aria-label="发布到 GitHub" aria-busy={publishing} onClick={() => void publish()} disabled={publishing}>
                  {publishing ? <><span className={styles.spinner} aria-hidden="true" />发布中</> : '发布'}
                </button>
              </div>
            </div>
          )}
          {state.payload.capabilities?.shutdown && (
            <div className={`${styles.row} ${styles.footer}`}>
              <div className={styles.label}>
                <b>服务</b>
                <em>关闭本地工作台</em>
              </div>
              <button type="button" className={`${styles.action} ${styles.danger}`} aria-label="关闭服务" onClick={() => void shutdown()} disabled={closing}>
                {closing ? '关闭中…' : '关闭服务'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

import { useMemo, useState } from 'react';
import { DiffView } from './DiffView';
import { Markdown } from './Markdown';
import { ResizableSplit } from './ResizableSplit';
import type { DiffFile, DiffPayload } from './types';

export interface ReviewProps {
  payload: DiffPayload | null;
  onSendNote?: (note: string) => Promise<void> | void;
  sending?: boolean;
  className?: string;
  emptyText?: string;
}

export function Review({ payload, onSendNote, sending, className, emptyText = '没有评审内容。' }: ReviewProps) {
  const files = payload?.code?.files || [];
  const [selected, setSelected] = useState<string>('');
  const active = files.find((file) => file.path === selected) || files[0] || null;
  const summary = useMemo(() => {
    const ai = payload?.review?.ai || {};
    const comments = payload?.session?.comments || [];
    let text = '';
    if (ai.summary) text += `### 评审摘要\n${ai.summary}\n\n`;
    if (ai.risks?.length) text += `### 风险\n${ai.risks.map((risk) => `- **${risk.title}**：${risk.detail}`).join('\n')}\n\n`;
    if (ai.modules?.length) text += `### 变更模块\n${ai.modules.map((mod) => `- **${mod.name}**：${mod.change}`).join('\n')}\n\n`;
    if (comments.length) text += `### 已有评论\n${comments.map((comment) => `- ${comment.text || ''}`).join('\n')}`;
    return text.trim();
  }, [payload]);
  const [note, setNote] = useState('');
  const send = async () => {
    const text = note.trim();
    if (!text || !onSendNote) return;
    await onSendNote(text);
    setNote('');
  };
  if (!payload) return <p className="if-empty">{emptyText}</p>;
  return <div className={`if-review ${className || ''}`}>
    <section className="if-review-summary">
      <div className="if-pane-head"><span>评审摘要</span><span className="if-pane-meta">{files.length} 个文件</span></div>
      {summary ? <Markdown source={summary} /> : <p className="if-empty">没有 AI 摘要。可以写评审意见发回 agent。</p>}
    </section>
    <ResizableSplit className="if-review-main" initial={280} min={180} max={520} storageKey="if.review-files-width" label="调整变更文件列表宽度"
      left={<div className="if-review-files"><div className="if-pane-head"><span>变更文件</span></div>
        {files.length === 0 ? <p className="if-empty">没有变更文件。</p> : files.map((file) => <button type="button" key={file.path} className={`if-review-file ${file.path === active?.path ? 'active' : ''}`} onClick={() => setSelected(file.path)}>
          <span className={`if-file-status ${file.status || ''}`}>{file.status || ''}</span><span className="if-review-file-name">{file.path}</span>
        </button>)}
      </div>}
      right={<div className="if-review-diff"><DiffView file={active as DiffFile | null} /></div>}
    />
    <form className="if-review-note" onSubmit={(event) => { event.preventDefault(); void send(); }}>
      <textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="写评审意见，发送给 agent 后它会进入任务的下一轮消息。" rows={3} />
      <button type="submit" className="if-button primary" disabled={!note.trim() || sending}>{sending ? '发送中…' : '发给 agent'}</button>
    </form>
  </div>;
}

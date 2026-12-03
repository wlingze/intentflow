import { useEffect, useMemo, useRef, useState } from 'react';
import { appQuery } from '../lib/dom';
import { useApp, useAppDispatch, useWorkbenchSource } from '../state/AppProvider';
import { IconChevronDown, IconRefresh } from './Icons';
import styles from './RangePicker.module.css';

/**
 * 比较范围选择器：全部改动 / 单个提交 / 上次 review 之后。
 * 选择动作只 dispatch range/loading，真正取 diff 在 AppProvider 里统一做。
 */
export function RangePicker() {
  const state = useApp();
  const dispatch = useAppDispatch();
  const source = useWorkbenchSource();
  const range = state.range ?? { options: [], current: 'all', loading: '', error: '', token: 0 };
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const applied = useRef('');
  const current = range.options.find((option) => option.id === range.current) ?? range.options[0];
  const loading = Boolean(range.loading);

  // 地址栏带着范围进来：选项到位后自动切过去一次。
  useEffect(() => {
    if (!source.range || !range.options.length || range.current === 'all' || range.loading) return;
    if (applied.current === range.current) return;
    applied.current = range.current;
    dispatch({ type: 'range/loading', id: range.current });
  }, [source, range.options.length, range.current, range.loading, dispatch]);

  // [ / ] 在范围之间循环；输入框和对话框里不抢键。
  useEffect(() => {
    if (!source.range) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== '[' && event.key !== ']') return;
      const target = event.target;
      if (target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (appQuery('[role="dialog"]') || open || loading) return;
      const ids = range.options.map((option) => option.id);
      if (ids.length < 2) return;
      const index = Math.max(0, ids.indexOf(range.current));
      const next = ids[(index + (event.key === ']' ? 1 : -1) + ids.length) % ids.length];
      event.preventDefault();
      dispatch({ type: 'range/loading', id: next });
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [source, range.options, range.current, open, loading, dispatch]);

  // 点击外部关闭。
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      // 油猴宿主在 shadow root 里：事件到 window 时 target 被重定向成宿主，
      // 必须看 composedPath，否则菜单会在 mousedown 时先被关掉。
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      if (root.current && path.includes(root.current)) return;
      setOpen(false);
    };
    window.addEventListener('click', onDown);
    return () => window.removeEventListener('click', onDown);
  }, [open]);

  // 打开菜单时把当前项放到活动位置。
  useEffect(() => {
    if (!open) return;
    const index = range.options.findIndex((option) => option.id === range.current);
    setActive(index < 0 ? 0 : index);
  }, [open, range.current, range.options.length]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); setOpen(false); return; }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Enter') return;
      if (!range.options.length) return;
      event.preventDefault();
      if (event.key === 'Enter') {
        const option = range.options[Math.min(active, range.options.length - 1)];
        if (option) choose(option.id);
        return;
      }
      setActive((value) => (value + (event.key === 'ArrowDown' ? 1 : -1) + range.options.length) % range.options.length);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, active, range.options, range.loading, range.current]);

  const retry = () => {
    if (!source.range) return;
    source.range.load().then((payload) => dispatch({ type: 'range/options', options: payload.options, current: payload.current, error: payload.error }))
      .catch((error: unknown) => dispatch({ type: 'range/options', options: [], current: 'all', error: error instanceof Error ? error.message : String(error) }));
  };

  const choose = (id: string) => {
    if (loading) return;
    if (id === range.current && !range.error) { setOpen(false); return; }
    applied.current = id;
    setOpen(false);
    dispatch({ type: 'range/loading', id });
  };

  const label = current?.label ?? '全部改动';
  const shorten = useMemo(() => (label.length > 22 ? `${label.slice(0, 21)}…` : label), [label]);

  return <div className={styles.range} ref={root}>
    <button type="button" className={styles.trigger} aria-haspopup="listbox" aria-expanded={open}
      aria-label={`比较范围：${label}`} title={`比较范围：${label}`} disabled={loading}
      onClick={() => setOpen((value) => !value)}>
      <span className={styles.kicker}>范围</span>
      <span className={styles.value}>{loading ? '读取中…' : shorten}</span>
      {loading ? <span className={styles.spinner} aria-hidden /> : <IconChevronDown width={12} height={12} />}
    </button>
    {open && <div className={styles.menu} role="listbox" aria-label="比较范围">
      {range.options.map((option, index) => <button key={option.id} type="button" role="option"
        aria-selected={option.id === range.current} className={`${styles.option} ${index === active ? styles.optionActive : ''}`}
        onMouseEnter={() => setActive(index)} onClick={() => choose(option.id)}>
        <span className={styles.optionMain}>
          <b>{option.label}</b>
          {option.detail && <small>{option.detail}</small>}
        </span>
        {option.kind === 'last-review' && <span className={styles.tag}>Review 后</span>}
        {option.kind === 'commit' && option.sha && <code title={option.sha}>{option.sha.slice(0, 7)}</code>}
      </button>)}
      {range.error && <div className={styles.error} role="alert">
        <span>{range.error}</span>
        <button type="button" className={styles.retry} onClick={retry}><IconRefresh width={11} height={11} />重试</button>
      </div>}
      <div className={styles.footer}>
        <span>按 <kbd>[</kbd> <kbd>]</kbd> 切换</span>
        <span>{range.options.length} 个范围</span>
      </div>
    </div>}
  </div>;
}

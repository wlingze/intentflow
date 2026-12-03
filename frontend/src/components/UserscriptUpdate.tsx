import { useCallback, useEffect, useRef, useState } from 'react';
import { useWorkbenchSource } from '../state/AppProvider';
import { initialUpdate, updateReducer } from '../lib/userscriptUpdate';
import styles from './UserscriptUpdate.module.css';

/**
 * 油猴脚本版本与更新入口。独立页没有 `source.version`，不渲染任何东西。
 * 自动检查静默；只有用户手动点「检查更新」失败时才给提示。
 */
export function UserscriptUpdate() {
  const source = useWorkbenchSource();
  const current = source.version ?? '';
  const check = source.checkUpdate;
  const [state, setState] = useState(() => initialUpdate(current));
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  const run = useCallback(async (manual: boolean) => {
    if (!check) return;
    setState((previous) => updateReducer(previous, { type: 'check', manual }));
    try {
      const info = await check();
      setState((previous) => updateReducer(previous, { type: 'success', latest: info?.latest ?? null, url: info?.url }));
    } catch {
      setState((previous) => updateReducer(previous, { type: 'failure' }));
    }
  }, [check]);

  useEffect(() => { void run(false); }, [run]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current || !event.composedPath().includes(root.current)) setOpen(false);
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

  if (!current) return null;
  const available = state.status === 'available';
  const busy = state.status === 'checking';
  return <div className={styles.root} ref={root}>
    <button
      type="button"
      className={styles.chip}
      data-update={available || undefined}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-label={`油猴脚本版本 ${current}${available ? `，有新版本 ${state.latest}` : ''}`}
      title={available ? `发现新版本 ${state.latest}` : `油猴脚本 v${current}`}
      onClick={() => setOpen((value) => !value)}
    >
      <span className={styles.dot} data-new={available || undefined} aria-hidden />
      v{current}
    </button>
    {open && <div className={styles.menu} role="menu" aria-label="脚本更新">
      <div className={styles.row}><span>当前版本</span><b>{current}</b></div>
      <div className={styles.row}><span>最新版本</span><b>{state.latest ?? (busy ? '检查中…' : '未确认')}</b></div>
      {state.status === 'available' && state.url && <a className={styles.action} href={state.url} target="_blank" rel="noreferrer" role="menuitem">立即更新</a>}
      {state.status === 'current' && <p className={styles.hint}>已是最新版本。</p>}
      {state.status === 'failed' && <p className={styles.hint} data-error>检查失败，请稍后再试。</p>}
      {state.status === 'idle' && <p className={styles.hint}>离线时不会打扰你。</p>}
      <button type="button" className={styles.check} onClick={() => void run(true)} disabled={busy} role="menuitem">重新检查</button>
    </div>}
  </div>;
}

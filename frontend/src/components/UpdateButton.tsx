import { useEffect, useState } from 'react';
import styles from './UpdateButton.module.css';

interface Status {
  current?: string;
  latest?: string;
  available?: boolean;
  notes?: string;
  url?: string;
  error?: string;
  can_install?: boolean;
}

export function UpdateButton() {
  const [visible, setVisible] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [checking, setChecking] = useState(false);
  const [open, setOpen] = useState(false);
  const [applying, setApplying] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    fetch('/api/v1/versions', { headers: { accept: 'application/json' } })
      .then((response) => response.ok ? response.json() : null)
      .then((data) => { if (data) setVisible(true); })
      .catch(() => {});
  }, []);

  if (!visible) return null;

  const check = async () => {
    setChecking(true);
    setMessage('');
    try {
      const response = await fetch('/api/v1/update/check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || '检查失败');
      setStatus(data);
      setOpen(true);
    } catch (error) {
      setStatus({ error: error instanceof Error ? error.message : '检查失败' });
      setOpen(true);
    } finally {
      setChecking(false);
    }
  };

  const apply = async () => {
    if (!window.confirm('下载并替换 devplatform 可执行文件？当前进程需要重启后生效。')) return;
    setApplying(true);
    setMessage('');
    try {
      const response = await fetch('/api/v1/update/apply', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || '更新失败');
      setStatus(data);
      setMessage('已下载并替换，重启 devplatform 后生效。');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '更新失败');
    } finally {
      setApplying(false);
    }
  };

  return <>
    <button type="button" className={styles.trigger} onClick={check} disabled={checking} title="检查 devplatform 更新">
      {checking ? '检查中' : '检查更新'}
    </button>
    {open && <div className={styles.overlay} onClick={() => setOpen(false)}>
      <div className={styles.card} role="dialog" aria-modal="true" onClick={(event) => event.stopPropagation()}>
        <div className={styles.head}><strong>devplatform 更新</strong><button type="button" onClick={() => setOpen(false)} aria-label="关闭">×</button></div>
        <div className={styles.body}>
          <p>当前版本 <code>{status?.current || '—'}</code></p>
          {status?.latest && <p>最新版本 <code>{status.latest}</code></p>}
          {status?.error && <p className={styles.error}>{status.error}</p>}
          {status?.available ? <p className={styles.ok}>有新版本可用。</p> : status?.latest ? <p>已是最新版本。</p> : null}
          {status?.notes && <pre className={styles.notes}>{status.notes}</pre>}
          {message && <p className={styles.ok}>{message}</p>}
        </div>
        <div className={styles.actions}>
          {status?.url && <a href={status.url} target="_blank" rel="noreferrer">打开 Release</a>}
          <button type="button" onClick={() => setOpen(false)}>关闭</button>
          <button type="button" className={styles.primary} disabled={!status?.available || applying || applying} onClick={apply}>{applying ? '更新中…' : '立即更新'}</button>
        </div>
      </div>
    </div>}
  </>;
}

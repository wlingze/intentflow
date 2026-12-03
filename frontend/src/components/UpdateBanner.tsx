import { useEffect, useState } from 'react';
import { fetchUpdateStatus } from '../lib/api';
import { useWorkbenchSource } from '../state/AppProvider';
import type { UpdateStatus } from '../types';
import styles from './UpdateBanner.module.css';

const DISMISS_KEY = 'intentflow.update.dismissed';

function dismissed(latest: string): boolean {
  try {
    return window.localStorage.getItem(DISMISS_KEY) === latest;
  } catch {
    return false;
  }
}

/**
 * 顶部更新提示。后台检查可能晚于首屏，未完成时短暂重试；
 * 没有更新、接口不存在或检查失败都不渲染任何东西。
 */
export function UpdateBanner() {
  const source = useWorkbenchSource();
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    // 油猴跑在 github.com 上，api/update.json 不存在；请求会 404 且拖 5 秒。
    if (source?.updateCheck === false) return;
    let cancelled = false;
    let timer: number | undefined;
    let tries = 0;
    const load = async () => {
      try {
        const next = await fetchUpdateStatus();
        if (cancelled) return;
        setStatus(next);
        if (!next.checked_at && tries < 4) {
          tries += 1;
          timer = window.setTimeout(load, 600);
        }
      } catch {
        // 静态导出或服务端没有该接口：保持静默。
      }
    };
    void load();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [source]);

  if (!status?.available || !status.latest || hidden || dismissed(status.latest)) return null;
  return (
    <div className={styles.bar} role="status">
      <span className={styles.text}>新版本 <strong>{status.latest}</strong> 可用</span>
      {status.url && <a className={styles.link} href={status.url} target="_blank" rel="noreferrer">查看更新说明</a>}
      <button
        type="button"
        className={styles.close}
        aria-label="关闭更新提示"
        onClick={() => {
          try {
            window.localStorage.setItem(DISMISS_KEY, status.latest!);
          } catch {
            // 隐私模式下写不进去，本次仍然关闭。
          }
          setHidden(true);
        }}
      >×</button>
    </div>
  );
}

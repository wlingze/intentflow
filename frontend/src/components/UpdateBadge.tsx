import { useEffect, useRef, useState } from 'react';
import { fetchReleaseNotes, fetchUpdateStatus } from '../lib/api';
import { isNewer } from '../lib/version';
import { useWorkbenchSource } from '../state/AppProvider';
import type { UpdateStatus } from '../types';
import styles from './UpdateBadge.module.css';

// 同一版只提示一次；版本号变了会重新出现。
const DISMISS_KEY = 'intentflow.update.dismissed';
const RELEASES = 'https://github.com/wlingze/intentflow/releases';
const NOTE_LINES = 4;

type Available = {
  current: string;
  latest: string;
  /** 完整更新说明。 */
  releaseUrl: string;
  /** 「立即更新」打开的地址：油猴是 @updateURL，工作台是 release 页面。 */
  updateUrl: string;
};

function dismissed(latest: string): boolean {
  try {
    return window.localStorage.getItem(DISMISS_KEY) === latest;
  } catch {
    return false;
  }
}

function releaseTag(version: string): string {
  return /^v/i.test(version) ? version : `v${version}`;
}

/** 更新说明只留前几行可读文本：去掉 Markdown 记号，空行不算。 */
export function summaryLines(body: string | null | undefined, limit = NOTE_LINES): string[] {
  if (!body) return [];
  return body
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\s>*#-]+/, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').trim())
    .filter(Boolean)
    .slice(0, limit)
    .map((line) => (line.length > 90 ? `${line.slice(0, 88)}…` : line));
}

/**
 * 顶栏标题旁的更新标记。服务端 update.json 与油猴脚本自更新共用一套 UI：
 * 有新版本才出现；点击展开版本对比、说明摘要和更新入口。
 */
export function UpdateBadge() {
  const source = useWorkbenchSource();
  const scriptVersion = source?.version ?? '';
  const checkUpdate = source?.checkUpdate;
  const [server, setServer] = useState<UpdateStatus | null>(null);
  const [script, setScript] = useState<{ latest?: string; url?: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);
  const root = useRef<HTMLDivElement>(null);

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
        setServer(next);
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
  }, [source?.updateCheck]);

  useEffect(() => {
    if (!checkUpdate) return;
    let cancelled = false;
    void checkUpdate().then((info) => {
      if (!cancelled) setScript(info);
    }).catch(() => {
      // 离线或地址不可用：不打扰。
    });
    return () => { cancelled = true; };
  }, [checkUpdate]);

  const available: Available | null = (() => {
    if (server?.available && server.latest) {
      return {
        current: server.current,
        latest: server.latest,
        releaseUrl: server.url || `${RELEASES}/tag/${releaseTag(server.latest)}`,
        updateUrl: server.url || `${RELEASES}/tag/${releaseTag(server.latest)}`,
      };
    }
    if (script?.latest && scriptVersion && isNewer(script.latest, scriptVersion)) {
      return {
        current: scriptVersion,
        latest: script.latest,
        releaseUrl: `${RELEASES}/tag/${releaseTag(script.latest)}`,
        // 油猴的稳定地址就是 @updateURL；打开后 Tampermonkey 会接手续订更新。
        updateUrl: script.url || `${RELEASES}/latest/download/intentflow.user.js`,
      };
    }
    return null;
  })();

  useEffect(() => {
    if (!open || !available) return;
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
  }, [open, available?.latest]);

  useEffect(() => {
    if (!open || !available) return;
    let cancelled = false;
    setNotes([]);
    const tag = available.releaseUrl.match(/\/tag\/([^/?#]+)/)?.[1] ?? releaseTag(available.latest);
    const load = source?.releaseNotes ?? fetchReleaseNotes;
    void load(tag).then((body) => {
      if (!cancelled) setNotes(summaryLines(body));
    }).catch(() => {
      // 没有说明就只显示版本与链接。
    });
    return () => { cancelled = true; };
  }, [open, available?.latest, available?.releaseUrl, source?.releaseNotes]);

  if (!available || hidden || dismissed(available.latest)) return null;
  const close = () => setOpen(false);
  const dismiss = () => {
    try {
      window.localStorage.setItem(DISMISS_KEY, available.latest);
    } catch {
      // 隐私模式下写不进去，本次仍然隐藏。
    }
    setHidden(true);
    close();
  };

  return <div className={styles.root} ref={root}>
    <button
      type="button"
      className={styles.badge}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={`有新版本 ${available.latest}`}
      title={`有新版本 ${available.latest}`}
      onClick={() => setOpen((value) => !value)}
    >
      <span className={styles.dot} aria-hidden />{available.latest}
    </button>
    {open && <div className={styles.panel} role="dialog" aria-label="版本更新">
      <div className={styles.versions}>
        <span>{available.current}</span>
        <span className={styles.arrow} aria-hidden>→</span>
        <b>{available.latest}</b>
      </div>
      {notes.length > 0 && <ul className={styles.notes}>
        {notes.map((line, index) => <li key={index}>{line}</li>)}
      </ul>}
      <a className={styles.notesLink} href={available.releaseUrl} target="_blank" rel="noreferrer">查看完整更新说明</a>
      <div className={styles.actions}>
        <button type="button" className={styles.dismiss} onClick={dismiss}>不再提示这个版本</button>
        <a className={`btn btnSmall btnPrimary ${styles.update}`} href={available.updateUrl} target="_blank" rel="noreferrer">立即更新</a>
      </div>
    </div>}
  </div>;
}

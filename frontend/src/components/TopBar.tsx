import { useApp, useAppDispatch } from '../state/AppProvider';
import { RevisionPicker } from './RevisionPicker';
import { useReviewData } from '../state/selectors';
import { useWorkbenchSource } from '../state/AppProvider';
import { useEffect, useState } from 'react';
import { SubmitMenu } from './SubmitMenu';
import { ThemeMenu } from './ThemeMenu';
import { UserscriptUpdate } from './UserscriptUpdate';
import { IconBranch, IconChevronUp, IconFiles, IconPanel, IconSearch } from './Icons';
import { baseSummary } from '../lib/baseStatus';
import { appQuery } from '../lib/dom';
import styles from './TopBar.module.css';

export function TopBar({ onSearch }: { onSearch: () => void }) {
  const source = useWorkbenchSource();
  const [canTop, setCanTop] = useState(false);
  useEffect(() => {
    const el = appQuery<HTMLElement>('[data-review-scroll]');
    if (!el) return;
    // 滚动回调里不读 clientHeight：滚动每帧都会让布局失效，在这里读
    // 数值等于每帧强制同步布局一次。高度交给 ResizeObserver 更新。
    let viewportHeight = el.clientHeight;
    let shown = false;
    let frame = 0;
    const apply = () => {
      frame = 0;
      const next = el.scrollTop > viewportHeight + 1;
      if (next === shown) return;
      shown = next;
      setCanTop(next);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(apply); };
    const resize = new ResizeObserver(() => { viewportHeight = el.clientHeight; schedule(); });
    resize.observe(el);
    window.addEventListener('scroll', schedule, true);
    schedule();
    return () => {
      window.removeEventListener('scroll', schedule, true);
      resize.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  const toTop = () => appQuery<HTMLElement>('[data-review-scroll]')?.scrollTo({ top: 0, behavior: 'smooth' });
  const { payload, drawer, panels, viewed, publishLabel } = useApp();
  const dispatch = useAppDispatch();
  const { files, stats } = useReviewData();
  const ctx = payload?.session.context;
  const review = payload?.review;
  const baseHint = review && review.comparison.mode === 'git' && review.baseLabel ? baseSummary(review) : '';
  // 能不能发布由数据源决定，不看仓库名：静态导出的 GitHub PR 也保留为只读。
  const remote = !!publishLabel;
  const kind = ctx?.revision === 'patch' ? '补丁' : (ctx?.revision?.startsWith('pr:') || remote) ? 'GitHub PR' : '本地 PR';
  const adds = [...stats.values()].reduce((sum, stat) => sum + stat.adds, 0);
  const dels = [...stats.values()].reduce((sum, stat) => sum + stat.dels, 0);
  return <header className={styles.top}>
    <span className={styles.mark} title="intentflow">if</span>
    <div className={styles.identity}>
      <div className={styles.repo} title={ctx?.repository}>{ctx?.repository.split('/').filter(Boolean).slice(-2).join('/') || 'intentflow'}</div>
      <div className={styles.branchRow}><IconBranch width={13} height={13} /><span className={styles.branch} title={ctx?.branch}>{ctx?.branch}</span><span className={styles.local}>{kind}</span></div>
    </div>
    <RevisionPicker />
    {baseHint && <div className={styles.base} data-warn={review?.needsRebase || undefined} title={baseHint}>{baseHint}</div>}
    <div className={styles.stats}><span>{viewed.length}/{files.length} 已查看</span><b className={styles.plus}>+{adds}</b><b className={styles.minus}>−{dels}</b></div>
    <div className={styles.actions}>
      {source.back && <button type="button" className={styles.back} title="返回 GitHub 原页面" onClick={source.back}>返回 GitHub</button>}
      <UserscriptUpdate />
      <button type="button" className={styles.toTop} aria-label="回到顶部" title="回到顶部 (Home)" disabled={!canTop} onClick={toTop}><IconChevronUp width={15} height={15} /></button>
      <div className={styles.searchWrap}>
        <button type="button" aria-label="搜索全部 diff" title="搜索全部 diff (Ctrl+F)" onClick={onSearch}><IconSearch width={16} height={16} /></button>
      </div>
      <div className={styles.wideOnly} role="group" aria-label="面板开关">
        <button type="button" aria-label="评审信息" aria-pressed={panels.right} title="评审信息" onClick={() => dispatch({ type: 'panel/toggle', panel: 'right' })}><IconPanel width={16} height={16} /></button>
      </div>
      <div className={styles.narrowOnly} role="group" aria-label="窄屏面板">
        <button type="button" aria-label="文件导航" aria-pressed={drawer === 'left'} onClick={() => dispatch({ type: 'drawer/set', drawer: drawer === 'left' ? null : 'left' })}><IconFiles width={16} height={16} /></button>
        <button type="button" aria-label="评审信息" aria-pressed={drawer === 'right'} onClick={() => dispatch({ type: 'drawer/set', drawer: drawer === 'right' ? null : 'right' })}><IconPanel width={16} height={16} /></button>
      </div>
      <div className={styles.themeWrap}><ThemeMenu /></div>
      <SubmitMenu />
    </div>
  </header>;
}

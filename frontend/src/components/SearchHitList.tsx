import { Fragment, type Ref } from 'react';
import type { SearchHit } from '@intentflow/ui/diff';
import { groupHits, groupTotals, kindLabel, snippet } from '../lib/searchHits';
import { cx } from '@intentflow/ui';
import { FileIcon } from '@intentflow/ui/file-icon';
import { IconChevronRight } from './Icons';
import styles from './SearchHitList.module.css';

interface Props {
  results: SearchHit[];
  visibleCount: number;
  activeIndex?: number;
  activeRef?: Ref<HTMLButtonElement>;
  onSelect: (index: number) => void;
  onMore?: () => void;
  variant?: 'popup' | 'panel';
  /** File headers become buttons that fold the hits of one file. */
  collapsibleGroups?: boolean;
  collapsedGroups?: ReadonlySet<string>;
  onToggleGroup?: (path: string) => void;
}

function kindClass(kind: SearchHit['kind']) {
  return kind === 'add' ? styles.kindAdd : kind === 'del' ? styles.kindDel : styles.kindContext;
}

function rowClass(kind: SearchHit['kind']) {
  return kind === 'add' ? styles.hitAdd : kind === 'del' ? styles.hitDel : undefined;
}

export function SearchHitList({
  results,
  visibleCount,
  activeIndex = -1,
  activeRef,
  onSelect,
  onMore,
  variant = 'popup',
  collapsibleGroups = false,
  collapsedGroups,
  onToggleGroup,
}: Props) {
  const totals = groupTotals(results);
  const groups = groupHits(results.slice(0, visibleCount));
  let start = 0;
  return <div className={cx(styles.results, variant === 'panel' && styles.panel)}>
    {groups.map((group) => {
      const first = start;
      start += group.count;
      const collapsed = collapsibleGroups && !!collapsedGroups?.has(group.path);
      const bodyId = `search-group-${encodeURIComponent(group.path)}-${first}`;
      const head = <>
        {collapsibleGroups && <IconChevronRight width={11} height={11} className={cx(styles.groupChevron, !collapsed && styles.groupChevronOpen)} />}
        <FileIcon name={group.path} size={12} />
        <span title={group.path}>{group.path}</span>
        <b>{totals.get(group.path)}</b>
      </>;
      const rows = group.hits.map((hit, offset) => {
        const index = first + offset;
        const parts = snippet(hit);
        return <button
          key={`${hit.path}:${hit.side}:${hit.line}`}
          ref={index === activeIndex ? activeRef : undefined}
          type="button"
          data-kind={hit.kind}
          className={cx(styles.hit, rowClass(hit.kind), index === activeIndex && styles.active)}
          aria-current={index === activeIndex ? 'true' : undefined}
          title={hit.text.trim()}
          onClick={() => onSelect(index)}
        >
          <span className={styles.line}>{hit.line}</span>
          <span className={cx(styles.kind, kindClass(hit.kind))}>{kindLabel(hit.kind)}</span>
          <span className={styles.code}>{parts.before}<mark>{parts.match}</mark>{parts.after}</span>
        </button>;
      });
      return <Fragment key={`${group.path}:${first}`}>
        {collapsibleGroups
          ? <button
            type="button"
            className={cx(styles.group, styles.groupToggle)}
            aria-expanded={!collapsed}
            aria-controls={bodyId}
            title={`${collapsed ? '展开' : '折叠'} ${group.path}`}
            onClick={() => onToggleGroup?.(group.path)}
          >
            {head}
          </button>
          : <div className={styles.group}>{head}</div>}
        {collapsibleGroups
          ? <div
            id={bodyId}
            className={styles.groupBody}
            data-collapsed={collapsed ? 'true' : 'false'}
            aria-hidden={collapsed || undefined}
            inert={collapsed || undefined}
          >
            <div className={styles.groupBodyInner}>{rows}</div>
          </div>
          : rows}
      </Fragment>;
    })}
    {results.length > visibleCount && onMore && <button type="button" className={styles.more} onClick={onMore}>
      显示更多（还有 {results.length - visibleCount} 行）
    </button>}
  </div>;
}

export interface PagerProps {
  page: number;
  pageCount: number;
  pageSize?: number;
  onChange: (page: number) => void;
  busy?: boolean;
  label?: string;
}

/** Bounded page controls. The page never renders more than pageSize rows. */
export function Pager({ page, pageCount, pageSize, onChange, busy = false, label }: PagerProps) {
  const safeCount = Math.max(1, pageCount);
  const safePage = Math.min(Math.max(1, page), safeCount);
  return (
    <div className="ui-pager" role="navigation" aria-label="分页">
      <button type="button" className="btn btnSmall" disabled={busy || safePage <= 1} onClick={() => onChange(safePage - 1)}>
        上一页
      </button>
      <span>
        {label ? `${label} · ` : ''}第 {safePage} / {safeCount} 页
        {pageSize ? ` · 每页 ${pageSize} 行` : ''}
      </span>
      <button type="button" className="btn btnSmall" disabled={busy || safePage >= safeCount} onClick={() => onChange(safePage + 1)}>
        下一页
      </button>
    </div>
  );
}

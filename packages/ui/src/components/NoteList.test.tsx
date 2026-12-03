import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { NoteList } from './NoteList';

describe('NoteList', () => {
  it('renders authors, times and multiline bodies', () => {
    const html = renderToStaticMarkup(<NoteList notes={[
      { id: 'n-1', author: 'bot-a', body: '先看权限位。\n再跑冒烟。', created_at: '2026-12-04T09:00:00Z' },
      { id: 'n-2', author: 'bot-b', body: '已合并，准备剔除。', created_at: '2026-12-04T10:00:00Z' },
    ]} />);
    expect(html).toContain('bot-a');
    expect(html).toContain('bot-b');
    expect(html).toContain('先看权限位。\n再跑冒烟。');
    expect(html).toContain('data-note-id="n-1"');
  });

  it('shows the empty message instead of an empty list', () => {
    const html = renderToStaticMarkup(<NoteList notes={[]} empty="还没有备注。" />);
    expect(html).toContain('还没有备注。');
    expect(html).not.toContain('ui-note-list');
  });
});

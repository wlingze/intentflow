import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CodeFile, DiffLayout } from '../types';
import { DiffStage } from './DiffStage';

const { useApp } = vi.hoisted(() => ({ useApp: vi.fn() }));
vi.mock('../state/AppProvider', () => ({ useApp, useAppDispatch: () => () => {} }));

const files: CodeFile[] = ['first', 'second'].map((name) => ({
  path: `${name}.txt`, status: 'added', language: 'text', before: '',
  after: Array.from({ length: 80 }, (_, i) => `${name} line ${i + 1}`).join('\n'),
}));

// Node 只渲染首帧：没有布局、滚动事件、观察器回调或额外点击。
function renderStage(layout: DiffLayout, target?: string) {
  useApp.mockReturnValue({
    payload: { code: { files, skipped: [] }, review: { comparison: {} } },
    comments: [], reviewedHunks: [], viewed: [],
    code: { layout, wrap: false, word: '', visible: [], mounted: [],
      reveal: target ? { file: target, token: 1 } : null, revealToken: target ? 1 : 0 },
  });
  return renderToStaticMarkup(<DiffStage />);
}

describe.each(['split', 'unified'] as const)('diff 首帧 (%s)', (layout) => {
  it('不等可见性回调就显示首文件的行，仍按窗口渲染', () => {
    const html = renderStage(layout);
    expect(html.includes('>first line 1<')).toBe(true);
    expect(html.includes('data-line="1"')).toBe(true);
    expect(html.includes('>first line 80<')).toBe(false);
    expect(html.includes('>second line 1<')).toBe(false);
  });

  it('从文件树定位第 2 个文件时立即显示目标行，保留文件列表', () => {
    const html = renderStage(layout, files[1].path);
    expect(html.includes('>second line 1<')).toBe(true);
    expect(html.includes('data-file="first.txt"')).toBe(true);
    expect(html.includes('>second line 80<')).toBe(false);
  });

  it('保留改动块标题，每个文件只在卡头显示已查看勾选', () => {
    const html = renderStage(layout);
    expect(html.includes('data-hunk-head')).toBe(true);
    const headers = html.match(/<header\b[^>]*>[\s\S]*?<\/header>/g) ?? [];
    expect(headers.filter((head) => head.includes('type="checkbox"') && head.includes('已查看'))).toHaveLength(files.length);
    expect(html.match(/type="checkbox"/g)).toHaveLength(files.length);
  });
});

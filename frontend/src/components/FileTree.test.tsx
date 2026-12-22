import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CodeFile } from '../types';
import { FileTree } from './FileTree';

const { useApp, useReviewData } = vi.hoisted(() => ({ useApp: vi.fn(), useReviewData: vi.fn() }));
vi.mock('../state/AppProvider', () => ({ useApp, useAppDispatch: () => () => {} }));
vi.mock('../state/selectors', () => ({ useReviewData }));
vi.mock('@intentflow/ui/file-icon', () => ({ FileIcon: () => null }));

const path = 'src/目录/éclair-🚦.yak';
const file: CodeFile = { path, status: 'modified', language: 'yak', before: 'old\n', after: 'new\n' };

describe('文件树路径展示', () => {
  it('在文件行、标题和目录层级中保留 UTF-8 文件名', () => {
    useApp.mockReturnValue({
      viewed: [], comments: [], code: { visible: [], reveal: null }, treeFocus: null,
      payload: { session: { context: { comparison_id: 'fixture' } } }, preview: false,
    });
    useReviewData.mockReturnValue({ files: [file], stats: new Map(), digests: new Map([[path, 'digest']]) });

    const html = renderToStaticMarkup(<FileTree />);

    expect(html).toContain(`data-tree-path="${path}"`);
    expect(html).toContain(`title="${path}"`);
    expect(html).toContain('>éclair-🚦.yak</span>');
    expect(html).toContain('>src/目录</span>');
  });
});

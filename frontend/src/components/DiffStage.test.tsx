import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CodeFile, DiffLayout } from '../types';
import { DiffStage } from './DiffStage';

const { useApp, useSource } = vi.hoisted(() => ({ useApp: vi.fn(), useSource: vi.fn(() => ({})) }));
vi.mock('../state/AppProvider', () => ({ useApp, useAppDispatch: () => () => {}, useWorkbenchSource: () => useSource() }));

const files: CodeFile[] = ['first', 'second'].map((name) => ({
  path: `${name}.txt`, status: 'added', language: 'text', before: '',
  after: Array.from({ length: 80 }, (_, i) => `${name} line ${i + 1}`).join('\n'),
}));

// Node 只渲染首帧：没有布局、滚动事件、观察器回调或额外点击。
function renderStage(layout: DiffLayout, target?: string, overrides: Record<string, unknown> = {}, fileList: CodeFile[] = files) {
  useApp.mockReturnValue({
    payload: { code: { files: fileList, skipped: [] }, review: { comparison: {} } },
    comments: [], reviewedHunks: [], viewed: [], preview: false, pending: [], ...overrides,
    code: { layout, wrap: false, word: '', visible: [], mounted: [],
      reveal: target ? { file: target, token: 1 } : null, revealToken: target ? 1 : 0 },
  });
  return renderToStaticMarkup(<DiffStage />);
}

describe('预览骨架', () => {
  beforeEach(() => useSource.mockReturnValue({}));
  it('文件名单已知但正文未到时，每张卡画骨架而不是「没有改动」', () => {
    const html = renderStage('unified', undefined, { preview: true, pending: files.map((file) => file.path) });
    expect(html.includes('data-skeleton="file"')).toBe(true);
    expect(html.includes('没有可显示的文本改动')).toBe(false);
    expect(html.includes('data-file="first.txt"')).toBe(true);
  });

  it('文件名单也未到时，diff 区画占位卡', () => {
    useApp.mockReturnValue({
      payload: { code: { files: [], skipped: [] }, review: { comparison: {} } },
      comments: [], reviewedHunks: [], viewed: [], preview: true, pending: [],
      code: { layout: 'unified', wrap: false, word: '', visible: [], mounted: [], reveal: null, revealToken: 0 },
    });
    const html = renderToStaticMarkup(<DiffStage />);
    expect(html.includes('data-skeleton="diff"')).toBe(true);
    expect(html.includes('没有文件改动')).toBe(false);
  });
});

describe.each(['split', 'unified'] as const)('diff 首帧 (%s)', (layout) => {
  it('不等可见性回调就显示首文件的行，仍按窗口渲染', () => {
    const html = renderStage(layout);
    expect(html.includes('>first line 1<')).toBe(true);
    expect(html.includes('data-line="1"')).toBe(true);
    expect(html.includes('>first line 80<')).toBe(false);
    // 第二张卡也在文件窗口内，但正文同样只画自己的行窗口。
    expect(html.includes('>second line 80<')).toBe(false);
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

describe('图片与 SVG 预览', () => {
  const fileURL = (path: string, side: string) => `api/file?path=${encodeURIComponent(path)}&side=${side}`;
  const png: CodeFile = { path: 'assets/media/sample.png', status: 'added', language: 'binary', before: '', after: '' };
  const svg: CodeFile = {
    path: 'assets/media/sample.svg', status: 'added', language: 'svg', before: '',
    after: '<svg xmlns="http://www.w3.org/2000/svg">\n<circle cx="8" cy="8" r="8" />\n</svg>\n',
  };
  const markdown: CodeFile = {
    path: 'MEDIA-PREVIEW.md', status: 'added', language: 'markdown', before: '',
    after: '![png](assets/media/sample.png)\n![jpg](assets/media/sample.jpg)\n![svg](assets/media/sample.svg)\n',
  };

  beforeEach(() => useSource.mockReturnValue({ fileURL }));

  it('二进制图片画预览，不再显示「没有可显示的文本改动」', () => {
    const html = renderStage('unified', undefined, {}, [png]);
    expect(html).toContain('data-media-preview="image"');
    expect(html).toContain('api/file?path=assets%2Fmedia%2Fsample.png&amp;side=after');
    expect(html).not.toContain('没有可显示的文本改动');
  });

  it('SVG 默认渲染预览，并给出渲染 / 源码切换', () => {
    const html = renderStage('unified', undefined, {}, [svg]);
    expect(html).toContain('data-media-preview="svg"');
    expect(html).toContain('api/file?path=assets%2Fmedia%2Fsample.svg&amp;side=after');
    expect(html).toContain('aria-pressed="true">渲染');
    expect(html).toContain('aria-pressed="false">源码');
  });

  it('Markdown 图片引用按相对路径渲染', () => {
    const html = renderStage('unified', undefined, {}, [markdown]);
    expect(html.match(/data-markdown-image=/g)).toHaveLength(3);
    expect(html).toContain('api/file?path=assets%2Fmedia%2Fsample.png&amp;side=after');
    expect(html).toContain('api/file?path=assets%2Fmedia%2Fsample.jpg&amp;side=after');
    expect(html).toContain('api/file?path=assets%2Fmedia%2Fsample.svg&amp;side=after');
  });
});

describe('路径展示', () => {
  it('原样渲染隐藏目录、dist 与 vendor 中的改动文件', () => {
    const paths = [
      '.github/workflows/ssa2llvm-test.yml',
      '.hidden/config.yml',
      '.intentflow/review.json',
      'dist/app.js',
      'vendor/lib/util.go',
      'node_modules/pkg/index.js',
      'src/目录/éclair-🚦.yak',
    ];
    const fileList: CodeFile[] = paths.map((path, index) => ({
      path,
      status: 'modified',
      language: languageOfPath(path),
      before: `old ${index}\n`,
      after: `new ${index}\n`,
    }));
    const html = renderStage('unified', undefined, {}, fileList);
    for (const path of paths) {
      expect(html).toContain(`data-file="${path}"`);
    }
    const text = html.replace(/<[^>]*>/g, '');
    expect(text).toContain('new 0');
    expect(text).toContain('new 5');
  });
});

function languageOfPath(path: string): string {
  if (path.endsWith('.yml')) return 'yaml';
  if (path.endsWith('.json')) return 'json';
  if (path.endsWith('.go')) return 'go';
  if (path.endsWith('.js')) return 'javascript';
  return 'text';
}

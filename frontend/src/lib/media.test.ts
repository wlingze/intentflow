import { describe, expect, it } from 'vitest';
import { imageURL, isMarkdownPath, markdownImages, mediaKind, resolveImageRef } from './media';

describe('mediaKind', () => {
  it('识别位图与 SVG，大小写不敏感', () => {
    expect(mediaKind('a/b/sample.png')).toBe('image');
    expect(mediaKind('sample.JPG')).toBe('image');
    expect(mediaKind('sample.webp')).toBe('image');
    expect(mediaKind('sample.svg')).toBe('svg');
    expect(mediaKind('sample.txt')).toBe(null);
    expect(mediaKind('Makefile')).toBe(null);
    expect(mediaKind('a.png.txt')).toBe(null);
  });
});

describe('isMarkdownPath', () => {
  it('只认 .md 与 .markdown', () => {
    expect(isMarkdownPath('README.md')).toBe(true);
    expect(isMarkdownPath('docs/a.MARKDOWN')).toBe(true);
    expect(isMarkdownPath('a.mdx')).toBe(false);
  });
});

describe('resolveImageRef', () => {
  it('相对路径按 Markdown 所在目录解析', () => {
    expect(resolveImageRef('MEDIA-PREVIEW.md', 'assets/sample.png')).toBe('assets/sample.png');
    expect(resolveImageRef('docs/a.md', '../assets/sample.png')).toBe('assets/sample.png');
    expect(resolveImageRef('docs/a.md', '/assets/sample.png')).toBe('assets/sample.png');
    expect(resolveImageRef('docs/a.md', './img/./x.png?v=1#frag')).toBe('docs/img/x.png');
    expect(resolveImageRef('docs/a.md', 'img/sample%20one.png')).toBe('docs/img/sample one.png');
  });

  it('绝对 URL 原样返回，逃出仓库根返回 null', () => {
    expect(resolveImageRef('a.md', 'https://example.com/x.png')).toBe('https://example.com/x.png');
    expect(resolveImageRef('a.md', 'data:image/png;base64,AA')).toBe('data:image/png;base64,AA');
    expect(resolveImageRef('a.md', '../x.png')).toBe(null);
    expect(resolveImageRef('a.md', '#anchor')).toBe(null);
  });
});

describe('markdownImages', () => {
  it('识别同一行的多个引用并去掉 title', () => {
    const refs = markdownImages('![a](a.png "t") and ![b](<b c.jpg>)');
    expect(refs).toEqual([{ alt: 'a', src: 'a.png' }, { alt: 'b', src: 'b c.jpg' }]);
  });

  it('忽略非图片链接与普通文本', () => {
    expect(markdownImages('[a](a.png)')).toEqual([]);
    expect(markdownImages('plain text')).toEqual([]);
  });
});

describe('imageURL', () => {
  const source = { fileURL: (path: string, side: 'before' | 'after') => `/api/file?path=${path}&side=${side}` };

  it('相对引用交给数据源生成地址', () => {
    expect(imageURL(source, 'docs/a.md', '../img/x.png', 'after')).toBe('/api/file?path=img/x.png&side=after');
  });

  it('绝对 URL 不经过数据源，缺数据源时返回 null', () => {
    expect(imageURL(source, 'a.md', 'https://example.com/x.png', 'before')).toBe('https://example.com/x.png');
    expect(imageURL({}, 'a.md', 'x.png', 'after')).toBe(null);
  });
});

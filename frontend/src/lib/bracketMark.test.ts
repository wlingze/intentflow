import { describe, expect, it } from 'vitest';
import { markChar } from './bracketMark';

const CLS = 'bracket';
const OPEN = `<span class="${CLS}" data-bracket="1">`;

describe('markChar', () => {
  it('给普通字符包一层高亮', () => {
    expect(markChar('foo(bar)', 3, CLS)).toBe(`foo${OPEN}(</span>bar)`);
  });

  it('保留已有的着色 span，不跨元素边界', () => {
    const html = '<span class="tok-keyword">if</span> (x)';
    expect(markChar(html, 3, CLS)).toBe(`<span class="tok-keyword">if</span> ${OPEN}(</span>x)`);
  });

  it('HTML 实体算一个字符', () => {
    const html = '&lt;div&gt; (a)';
    // textContent 是 `<div> (a)`，`(` 在第 6 个字符。
    expect(markChar(html, 6, CLS)).toBe(`&lt;div&gt; ${OPEN}(</span>a)`);
  });

  it('目标字符本身是实体时整段包裹', () => {
    expect(markChar('&amp;x', 0, CLS)).toBe(`${OPEN}&amp;</span>x`);
  });

  it('目标在 mark 内层', () => {
    const html = 'a<mark>b(c)</mark>';
    expect(markChar(html, 2, CLS)).toBe(`a<mark>b${OPEN}(</span>c)</mark>`);
  });

  it('同一行连续标两个字符', () => {
    let html = markChar('{(x)}', 0, CLS);
    html = markChar(html, 4, CLS);
    expect(html).toBe(`${OPEN}{</span>(x)${OPEN}}</span>`);
  });

  it('附加属性写在高亮节点上', () => {
    expect(markChar('f(a)', 1, CLS, ' data-bracket-weak="1" title="内部已折叠/截断"')).toBe(
      `f${OPEN.slice(0, -1)} data-bracket-weak="1" title="内部已折叠/截断">(</span>a)`,
    );
  });

  it('越界或空内容不改动', () => {
    expect(markChar('ab', 2, CLS)).toBe('ab');
    expect(markChar('ab', -1, CLS)).toBe('ab');
    expect(markChar('', 0, CLS)).toBe('');
  });
});

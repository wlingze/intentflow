import { describe, expect, it } from 'vitest';
import { bracketIndex } from './brackets';

/** needle 第 occurrence 次出现处的下标；找不到直接让测试失败。 */
function at(text: string, needle: string, occurrence = 1): number {
  let index = -1;
  for (let count = 0; count < occurrence; count++) {
    index = text.indexOf(needle, index + 1);
    if (index < 0) throw new Error(`missing ${needle}`);
  }
  return index;
}

describe('bracketIndex: 同一行', () => {
  const text = 'call(foo[bar])';

  it('光标在括号字符上：高亮该括号及配对', () => {
    const index = bracketIndex(text);
    const paren = index.matchAt(at(text, '('));
    expect(paren).toEqual({ open: at(text, '('), close: at(text, ')') });
    const square = index.matchAt(at(text, '['));
    expect(square).toEqual({ open: at(text, '['), close: at(text, ']') });
  });

  it('括号内的光标取最内层一对', () => {
    const index = bracketIndex(text);
    const pair = index.caretPair(at(text, 'bar') + 1);
    expect(pair).toEqual({ open: at(text, '['), close: at(text, ']') });
  });

  it('紧贴开括号之后算在括号内，紧贴闭括号之后算在外面', () => {
    const index = bracketIndex('f(a)');
    expect(index.caretPair(at('f(a)', '(') + 1)).toEqual({ open: 1, close: 3 });
    expect(index.caretPair(at('f(a)', ')') + 1)).toBeNull();
    expect(index.caretPair(0)).toBeNull();
  });
});

describe('bracketIndex: 跨行嵌套', () => {
  const text = [
    'func run(x int) {',
    '    items := []int{',
    '        one(x),',
    '        two(x),',
    '    }',
    '    return len(items)',
    '}',
  ].join('\n');

  it('跨行花括号配对', () => {
    const index = bracketIndex(text);
    const inner = { open: at(text, '{', 2), close: at(text, '}', 1) };
    expect(index.caretPair(at(text, 'one'))).toEqual(inner);
    expect(index.matchAt(index.caretPair(at(text, 'one'))!.close)).toEqual(inner);
  });

  it('外层花括号跨过内层结构', () => {
    const index = bracketIndex(text);
    const outer = { open: at(text, '{', 1), close: text.lastIndexOf('}') };
    expect(index.caretPair(at(text, 'return'))).toEqual(outer);
  });

  it('跨行函数调用只取最近一层', () => {
    const index = bracketIndex(text);
    expect(index.caretPair(at(text, 'two(x)') + 4)).toEqual({ open: at(text, 'two(') + 3, close: at(text, 'two(') + 5 });
  });

  it('行尾折行后仍然落在内层', () => {
    const text = 'wrap(a,\n  b)';
    const index = bracketIndex(text);
    expect(index.caretPair(at(text, 'b'))).toEqual({ open: at(text, '('), close: text.length - 1 });
    expect(index.caretPair(0)).toBeNull();
  });
});

describe('bracketIndex: 无配对', () => {
  it('未闭合的开括号没有配对', () => {
    const index = bracketIndex('const x = (1 + 2;');
    expect(index.matchAt(10)).toBeNull();
    expect(index.caretPair(15)).toBeNull();
  });

  it('多余的闭括号不抢更外层的开括号', () => {
    const index = bracketIndex('foo(a)]');
    expect(index.matchAt(at('foo(a)]', ']'))).toBeNull();
    expect(index.matchAt(at('foo(a)]', '('))).toEqual({ open: 3, close: 5 });
  });

  it('类型不匹配时保持嵌套，不交叉配对', () => {
    const index = bracketIndex('([)]');
    expect(index.matchAt(0)).toBeNull();
    expect(index.matchAt(2)).toBeNull();
    expect(index.matchAt(1)).toEqual({ open: 1, close: 3 });
  });

  it('空文本与越界偏移', () => {
    const index = bracketIndex('');
    expect(index.caretPair(0)).toBeNull();
    expect(index.caretPair(-1)).toBeNull();
    expect(index.caretPair(1)).toBeNull();
    expect(index.matchAt(0)).toBeNull();
  });
});

describe('bracketIndex: 字符串与注释按字符配对', () => {
  it('字符串里的括号参与配对，不做语法解析', () => {
    const text = 's = "("; f(x)';
    const index = bracketIndex(text);
    // 字符串里的开括号没人配，后面的调用括号自成一对。
    expect(index.caretPair(at(text, 'x'))).toEqual({ open: at(text, 'f(') + 1, close: text.length - 1 });
    const quoted = 's = "("; )';
    // 直接写一个字符串里开括号、行尾闭括号的例子：按字符配对，能配上。
    expect(bracketIndex(quoted).matchAt(at(quoted, '('))).toEqual({ open: at(quoted, '('), close: quoted.length - 1 });
  });

  it('注释里的括号同样计数', () => {
    const text = '// 未闭合的开括号 (\nconst marker = { ok: true };';
    const index = bracketIndex(text);
    // 注释里的 ( 让 { 成为更内层，光标在 true 里应命中花括号。
    expect(index.caretPair(at(text, 'true'))).toEqual({ open: at(text, '{'), close: at(text, '}') });
  });

  it('跨行字符串内的括号按字符位置配对', () => {
    const text = 'const sql = `\n  select (id)\n`;\nconst row = pick(1)';
    const index = bracketIndex(text);
    // 模板字符串里的 ( 与 ) 跨行配对。
    expect(index.matchAt(at(text, '('))).toEqual({ open: at(text, '('), close: at(text, ')') });
    // 后面的调用括号不受影响。
    expect(index.matchAt(at(text, 'pick(') + 4)).toEqual({ open: at(text, 'pick(') + 4, close: text.length - 1 });
  });
});

describe('bracketIndex: 可信区间边界', () => {
  it('跨截断不配对：开括号和闭括号分属两个区间', () => {
    const text = 'f(\nCUT\n)\ng(h)';
    const cut = text.indexOf('CUT');
    const close = text.indexOf(')', cut);
    const ranges = [
      { start: 0, end: cut },
      { start: close, end: close + 1 },
      { start: text.indexOf('g'), end: text.length },
    ];
    const index = bracketIndex(text, ranges);
    const open = text.indexOf('(');
    expect(index.matchAt(open)).toBeNull();
    expect(index.caretTarget(open)).toEqual({ kind: 'unmatched', offset: open });
    expect(index.caretTarget(close)).toEqual({ kind: 'unmatched', offset: close });
    // 同一区间内的 h(g) 不受影响。
    expect(index.caretTarget(text.indexOf('g') + 1)).toEqual({
      kind: 'pair',
      open: text.indexOf('g') + 1,
      close: text.indexOf('h') + 1,
    });
  });

  it('多个区间各自配对，互不影响', () => {
    const text = 'f(a)\nCUT\ng(b)\nCUT\nh(c)';
    const ranges = [
      { start: 0, end: text.indexOf('\n') },
      { start: text.indexOf('g'), end: text.indexOf('g') + 4 },
      { start: text.indexOf('h'), end: text.length },
    ];
    const index = bracketIndex(text, ranges);
    for (const [open, close] of [[1, 3], [text.indexOf('g') + 1, text.indexOf('g') + 3], [text.indexOf('h') + 1, text.length - 1]]) {
      expect(index.caretTarget(open)).toEqual({ kind: 'pair', open, close });
    }
  });

  it('截断后再加载内容：同一位置从 unmatched 恢复为 pair', () => {
    const text = 'run(\nearlier\n)\nnext()';
    const close = text.indexOf(')', text.indexOf('run('));
    const open = text.indexOf('run(') + 3;
    const split = bracketIndex(text, [
      { start: 0, end: text.indexOf('\n') },
      { start: close, end: close + 1 },
    ]);
    expect(split.caretTarget(open)).toEqual({ kind: 'unmatched', offset: open });
    const loaded = bracketIndex(text, [{ start: 0, end: text.length }]);
    expect(loaded.caretTarget(open)).toEqual({ kind: 'pair', open, close });
  });

  it('区间之外的字符不参与配对，也不返回 unmatched', () => {
    const text = 'a(b\nCUT)c(d)';
    const cut = text.indexOf('CUT');
    const index = bracketIndex(text, [
      { start: 0, end: cut },
      { start: cut + 5, end: text.length },
    ]);
    // 区间之间的字符即使长得像括号也忽略。
    const outside = text.indexOf(')', cut);
    expect(outside).toBe(cut + 3);
    expect(index.caretTarget(outside)).toBeNull();
    expect(index.matchAt(-1)).toBeNull();
    expect(index.matchAt(text.length)).toBeNull();
    expect(index.caretTarget(text.length + 1)).toBeNull();
  });
});

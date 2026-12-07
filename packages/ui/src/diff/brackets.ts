/**
 * 括号配对：只按字符扫描，不做语言级解析。字符串、注释里的括号同样参与
 * 配对，和 vim 的 % 一致。
 *
 * 偏移量是 JS 字符串下标（UTF-16 code unit），与 DOM 选区、diff 行文本
 * 的下标一致，调用方可以直接相加减。
 */

export type BracketChar = '(' | ')' | '[' | ']' | '{' | '}';

export interface BracketPair {
  /** 开括号的下标。 */
  open: number;
  /** 闭括号的下标。 */
  close: number;
}

const OPENERS: Record<string, string | undefined> = { '(': ')', '[': ']', '{': '}' };
const CLOSERS: Record<string, string | undefined> = { ')': '(', ']': '[', '}': '{' };

export interface BracketIndex {
  /** 括号字符的下标 → 与它配对的一对；不是括号或没有配对时返回 null。 */
  matchAt(offset: number): BracketPair | null;
  /**
   * 光标位置所在的最内层括号对。offset 是**字符之间**的位置：
   * `f(|a)` 的 offset 在 `(` 之后，`(a|)` 也在括号内。
   */
  enclosing(offset: number): BracketPair | null;
  /**
   * 光标落在 offset 时该高亮的一对：点在括号字符上取该括号的配对，
   * 否则取最内层包裹它的一对。
   */
  caretPair(offset: number): BracketPair | null;
}

interface Span {
  /** 这个区间从哪个光标位置开始生效。 */
  start: number;
  /** 当时最内层的开括号下标；-1 表示不在任何括号内。 */
  open: number;
}

/**
 * 一次扫描建立配对表和「最内层开括号」分段表。
 *
 * 只用栈：闭括号只在栈顶是同类开括号时配对。类型不匹配的闭括号视为
 * 未配对，不会把更外层的开括号抢走，配对结果因此保持嵌套（不交叉），
 * 任意光标位置都能二分找到最内层的一对。
 */
export function bracketIndex(text: string): BracketIndex {
  const pairs = new Map<number, BracketPair>();
  const stack: { char: string; offset: number }[] = [];
  // 分段表：光标位置 → 当时最内层开括号。同一层内只记一次。
  const spans: Span[] = [];
  let last = -2;
  const topOpen = () => (stack.length ? stack[stack.length - 1].offset : -1);

  for (let offset = 0; offset <= text.length; offset++) {
    const open = topOpen();
    if (open !== last) {
      spans.push({ start: offset, open });
      last = open;
    }
    if (offset === text.length) break;
    const char = text[offset];
    const closer = CLOSERS[char];
    if (closer) {
      const top = stack[stack.length - 1];
      if (top && top.char === closer) {
        stack.pop();
        const pair = { open: top.offset, close: offset };
        pairs.set(top.offset, pair);
        pairs.set(offset, pair);
      }
      continue;
    }
    if (OPENERS[char]) stack.push({ char, offset });
  }

  const pairOfOpen = new Map<number, BracketPair>();
  for (const pair of pairs.values()) pairOfOpen.set(pair.open, pair);

  const enclosing = (offset: number): BracketPair | null => {
    if (offset < 0 || offset > text.length) return null;
    // 分段表按 start 递增，找最后一个 start <= offset。
    let low = 0;
    let high = spans.length - 1;
    let found = -1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (spans[middle].start <= offset) {
        found = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    const span = found >= 0 ? spans[found] : null;
    if (!span || span.open < 0) return null;
    // 文件末尾未闭合的开括号：没有可高亮的配对。
    return pairOfOpen.get(span.open) ?? null;
  };

  return {
    matchAt(offset: number): BracketPair | null {
      if (offset < 0 || offset >= text.length) return null;
      return pairs.get(offset) ?? null;
    },
    enclosing,
    caretPair(offset: number): BracketPair | null {
      if (offset < 0 || offset > text.length) return null;
      const char = offset < text.length ? text[offset] : '';
      if (OPENERS[char] || CLOSERS[char]) return pairs.get(offset) ?? null;
      return enclosing(offset);
    },
  };
}

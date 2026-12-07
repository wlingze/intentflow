/**
 * 括号配对：只按字符扫描，不做语言级解析。字符串、注释里的括号同样参与
 * 配对，和 vim 的 % 一致。
 *
 * 偏移量是 JS 字符串下标（UTF-16 code unit），与 DOM 选区、diff 行文本
 * 的下标一致，调用方可以直接相加减。
 *
 * 可以传入选区间的字符范围：扫描在每个区间重新开始，区间之间不会配对。
 * diff 用这些区间把折叠/截断的位置变成硬边界。
 */

export type BracketChar = '(' | ')' | '[' | ']' | '{' | '}';

export interface BracketPair {
  /** 开括号的下标。 */
  open: number;
  /** 闭括号的下标。 */
  close: number;
}

/** 参与配对的字符范围，[start, end)，允许首尾相接。 */
export interface BracketRange {
  start: number;
  end: number;
}

/** 光标位置对应的括号：完整配对，或一个找不到配对的括号。 */
export type BracketTarget =
  | { kind: 'pair'; open: number; close: number }
  | { kind: 'unmatched'; offset: number };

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
   * 否则取最内层包裹它的一对。没有配对时返回 unmatched。
   */
  caretTarget(offset: number): BracketTarget | null;
  /** 只看完整配对的旧接口；没有配对时返回 null。 */
  caretPair(offset: number): BracketPair | null;
}

interface Span {
  /** 这个区间从哪个光标位置开始生效。 */
  start: number;
  /** 当时最内层的开括号下标；-1 表示不在任何括号内。 */
  open: number;
  /** 所在可信区间的排他结束位置。 */
  end: number;
}

function mergeRanges(text: string, ranges: readonly BracketRange[] | undefined): BracketRange[] {
  if (!ranges) return [{ start: 0, end: text.length }];
  const sorted = [...ranges]
    .map((range) => ({
      start: Math.max(0, Math.min(text.length, range.start)),
      end: Math.max(0, Math.min(text.length, range.end)),
    }))
    .filter((range) => range.start < range.end)
    .sort((a, b) => a.start - b.start);
  const merged: BracketRange[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  return merged;
}

/**
 * 一次扫描建立配对表和「最内层开括号」分段表。
 *
 * 只用栈：闭括号只在栈顶是同类开括号时配对。类型不匹配的闭括号视为
 * 未配对，不会把更外层的开括号抢走，配对结果因此保持嵌套（不交叉），
 * 任意光标位置都能二分找到最内层的一对。
 */
export function bracketIndex(text: string, ranges?: readonly BracketRange[]): BracketIndex {
  const allowed = mergeRanges(text, ranges);
  const pairs = new Map<number, BracketPair>();
  // 分段表：光标位置 → 当时最内层开括号。同一层内只记一次。
  const spans: Span[] = [];

  for (const range of allowed) {
    const stack: { char: string; offset: number }[] = [];
    let last = -2;
    for (let offset = range.start; offset <= range.end; offset++) {
      const open = stack.length ? stack[stack.length - 1].offset : -1;
      if (open !== last) {
        spans.push({ start: offset, open, end: range.end });
        last = open;
      }
      if (offset === range.end) break;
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
  }

  const pairOfOpen = new Map<number, BracketPair>();
  for (const pair of pairs.values()) pairOfOpen.set(pair.open, pair);

  const allowedAt = (offset: number): boolean => {
    let low = 0;
    let high = allowed.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const range = allowed[middle];
      if (offset < range.start) high = middle - 1;
      else if (offset >= range.end) low = middle + 1;
      else return true;
    }
    return false;
  };

  // 光标位置所在的最内层开括号，即使它没有配对也返回。
  const enclosingOpen = (offset: number): number | null => {
    if (offset < 0 || offset > text.length) return null;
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
    // 落在两个可信区间之间时，最近的分段表项已经过期。
    if (!span || offset > span.end || span.open < 0) return null;
    return span.open;
  };

  const caretTarget = (offset: number): BracketTarget | null => {
    if (offset < 0 || offset > text.length) return null;
    if (offset < text.length) {
      if (!allowedAt(offset)) return null;
      const char = text[offset];
      if (OPENERS[char] || CLOSERS[char]) {
        const pair = pairs.get(offset);
        return pair
          ? { kind: 'pair', open: pair.open, close: pair.close }
          : { kind: 'unmatched', offset };
      }
    }
    const open = enclosingOpen(offset);
    if (open === null) return null;
    const pair = pairOfOpen.get(open);
    return pair
      ? { kind: 'pair', open: pair.open, close: pair.close }
      : { kind: 'unmatched', offset: open };
  };

  return {
    matchAt(offset: number): BracketPair | null {
      if (offset < 0 || offset >= text.length || !allowedAt(offset)) return null;
      return pairs.get(offset) ?? null;
    },
    enclosing(offset: number): BracketPair | null {
      const open = enclosingOpen(offset);
      return open === null ? null : (pairOfOpen.get(open) ?? null);
    },
    caretTarget,
    caretPair(offset: number): BracketPair | null {
      const target = caretTarget(offset);
      return target?.kind === 'pair' ? { open: target.open, close: target.close } : null;
    },
  };
}

/**
 * 在 highlight.js 着色后的行 HTML 里，给第 index 个可见字符包一层高亮 span。
 *
 * 只接受 highlight()/linePainter() 产出的子集：`<span>`、`<mark>` 标签和
 * HTML 实体。字符下标按 textContent 计算，与 diff 行文本、括号偏移一致；
 * 实体（`&lt;` 等）算一个字符，切分时整段保留。
 */

// 与 packages/ui/src/highlight.ts 的 escapeHtml 保持一致。
const ENTITY = /&(?:amp|lt|gt|quot|#x27|#39);/y;

export function markChar(html: string, index: number, className: string, attributes = ''): string {
  if (index < 0 || !html) return html;
  const open = `<span class="${className}" data-bracket="1"${attributes}>`;
  let text = 0;
  let cursor = 0;
  while (cursor < html.length) {
    if (html.charCodeAt(cursor) === 60 /* < */) {
      const end = html.indexOf('>', cursor);
      if (end < 0) return html;
      cursor = end + 1;
      continue;
    }
    let length = 1;
    if (html.charCodeAt(cursor) === 38 /* & */) {
      ENTITY.lastIndex = cursor;
      const entity = ENTITY.exec(html);
      if (entity) length = entity[0].length;
    }
    if (text === index) {
      return `${html.slice(0, cursor)}${open}${html.slice(cursor, cursor + length)}</span>${html.slice(cursor + length)}`;
    }
    text++;
    cursor += length;
  }
  return html;
}

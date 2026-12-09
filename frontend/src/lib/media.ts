/** 图片预览的类型判断与 Markdown 图片引用解析。纯函数，方便单测。 */

export type MediaKind = 'image' | 'svg';

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp']);
const ABSOLUTE = /^(?:https?:|data:)/i;

/** 返回图片卡片需要的预览类型；普通文本返回 null。 */
export function mediaKind(path: string): MediaKind | null {
  const dot = path.lastIndexOf('.');
  if (dot < 0 || dot === path.length - 1) return null;
  const ext = path.slice(dot + 1).toLowerCase();
  if (ext === 'svg') return 'svg';
  return IMAGE_EXTENSIONS.has(ext) ? 'image' : null;
}

export function isMarkdownPath(path: string): boolean {
  return /\.(?:md|markdown)$/i.test(path);
}

export interface MarkdownImage {
  alt: string;
  src: string;
}

// 只识别行内引用 ![alt](path "title")；参考式引用和 HTML <img> 不在范围。
const IMAGE_REF = /!\[([^\]]*)\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+["'][^"']*["'])?\s*\)/g;

export function markdownImages(text: string): MarkdownImage[] {
  const out: MarkdownImage[] = [];
  for (const match of text.matchAll(IMAGE_REF)) {
    const src = match[2].replace(/^<|>$/g, '').trim();
    if (!src) continue;
    out.push({ alt: match[1].trim(), src });
  }
  return out;
}

/** 把 Markdown 里的相对图片路径解析成仓库路径；绝对 URL 原样返回。
 * 越过仓库根的 .. 返回 null，避免把预览引到仓库外。
 */
export function resolveImageRef(markdownPath: string, ref: string): string | null {
  const value = ref.trim().replace(/^<|>$/g, '');
  if (!value) return null;
  if (ABSOLUTE.test(value)) return value;
  if (value.startsWith('#')) return null;
  const pathPart = value.split(/[?#]/)[0];
  if (!pathPart) return null;
  const slash = markdownPath.lastIndexOf('/');
  const dir = slash >= 0 ? markdownPath.slice(0, slash) : '';
  const joined = pathPart.startsWith('/') ? pathPart.slice(1) : (dir ? `${dir}/${pathPart}` : pathPart);
  const segments: string[] = [];
  for (const raw of joined.split('/')) {
    const part = decodePart(raw);
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!segments.length) return null;
      segments.pop();
      continue;
    }
    segments.push(part);
  }
  return segments.length ? segments.join('/') : null;
}

// Markdown 常用 %20 表示空格；解码后交给数据源统一编码，避免 % 被二次编码。
function decodePart(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** Markdown 图片引用最终要加载的地址；没有数据源时返回 null。 */
export function imageURL(
  source: { fileURL?: (path: string, side: 'before' | 'after') => string | null },
  markdownPath: string,
  ref: string,
  side: 'before' | 'after',
): string | null {
  const target = resolveImageRef(markdownPath, ref);
  if (!target) return null;
  if (ABSOLUTE.test(target)) return target;
  return source.fileURL?.(target, side) ?? null;
}

export interface TaskRefInfo {
  title?: string;
  status?: string;
  bucket?: string;
}

export interface MarkdownOptions {
  resolveTask?: (id: string) => TaskRefInfo | undefined | null;
  emptyText?: string;
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch] as string));
}

function inline(raw: string, options: MarkdownOptions): string {
  const codes: string[] = [];
  const tasks: string[] = [];
  let out = String(raw ?? '').replace(/`([^`]+)`/g, (_, code: string) => {
    codes.push(code);
    return `\u0000${codes.length - 1}\u0000`;
  });
  out = out.replace(/\[\[task:([A-Za-z0-9_.:/-]+)\]\]/g, (_, id: string) => {
    tasks.push(id);
    return `\u0001${tasks.length - 1}\u0001`;
  });
  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt: string, src: string) => {
    if (!/^(https?:\/\/|data:image\/|\/|\.{0,2}\/)/i.test(src)) return escapeHtml(alt);
    return `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" loading="lazy">`;
  });
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label: string, href: string) =>
    `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`);
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[\s（(])\*([^*\n]+)\*(?=$|[\s，。；;,)）])/g, '$1<em>$2</em>');
  out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  out = out.replace(/\u0000(\d+)\u0000/g, (_, idx: string) => `<code>${codes[Number(idx)]}</code>`);
  out = out.replace(/\u0001(\d+)\u0001/g, (_, idx: string) => {
    const id = tasks[Number(idx)];
    const info = options.resolveTask?.(id);
    const label = info?.title || id;
    const status = info?.status ? ` data-status="${escapeHtml(info.status)}"` : '';
    return `<button type="button" class="if-task-ref" data-task-ref="${escapeHtml(id)}"${status} title="打开任务 ${escapeHtml(id)}"><span class="if-task-ref-mark">任务</span><span class="if-task-ref-label">${escapeHtml(label)}</span></button>`;
  });
  return out;
}

function isBlockStart(line: string): boolean {
  return /^\s*(```|~~~|#{1,6}\s|[-*+]\s+|\d+\.\s+|>\s?|---+\s*$|\|)/.test(line);
}

function svgDataUri(source: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`;
}

export function renderMarkdown(raw: string, options: MarkdownOptions = {}): string {
  const text = String(raw ?? '').replace(/\r\n?/g, '\n').trim();
  if (!text) return `<p class="if-md-empty">${escapeHtml(options.emptyText || '没有内容。')}</p>`;
  const lines = text.split('\n');
  const html: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = line.match(/^(```|~~~)(\w*)\s*$/);
    if (fence) {
      const mark = fence[1];
      const lang = fence[2].toLowerCase();
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(mark)) body.push(lines[i++]);
      if (i < lines.length) i++;
      const code = body.join('\n');
      if (lang === 'svg') {
        html.push(`<div class="if-md-svg"><img src="${escapeHtml(svgDataUri(code))}" alt="SVG"></div>`);
      } else {
        html.push(`<pre class="if-md-code"${lang ? ` data-lang="${escapeHtml(lang)}"` : ''}><code>${escapeHtml(code)}</code></pre>`);
      }
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      html.push(`<h${level}>${inline(escapeHtml(heading[2]), options)}</h${level}>`);
      i++;
      continue;
    }
    if (/^\s*---+\s*$/.test(line)) { html.push('<hr>'); i++; continue; }
    if (/^\s*>\s?/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
      html.push(`<blockquote>${renderMarkdown(body.join('\n'), options)}</blockquote>`);
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(`<li>${inline(escapeHtml(lines[i++].replace(/^\s*[-*+]\s+/, '')), options)}</li>`);
      }
      html.push(`<ul>${items.join('')}</ul>`);
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${inline(escapeHtml(lines[i++].replace(/^\s*\d+\.\s+/, '')), options)}</li>`);
      }
      html.push(`<ol>${items.join('')}</ol>`);
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|/.test(lines[i + 1])) {
      const cells = (row: string) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      html.push(`<div class="if-md-table-wrap"><table class="if-md-table"><thead><tr>${head.map((cell) => `<th>${inline(escapeHtml(cell), options)}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${inline(escapeHtml(cell), options)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && (para.length === 0 || !isBlockStart(lines[i]))) {
      para.push(inline(escapeHtml(lines[i++].trim()), options));
    }
    html.push(`<p>${para.join('<br>')}</p>`);
  }
  return html.join('');
}

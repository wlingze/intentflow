const IMAGE = /!\[[^\]]*\]\(([^)\s]+)\)/g;

/**
 * Renders plain text with inline image markdown. Newlines are preserved, so a
 * note or review comment keeps the author's layout without an HTML renderer.
 */
export function CommentBody({ text }: { text: string }) {
  const nodes: Array<string | { src: string }> = [];
  let cursor = 0;
  for (const match of text.matchAll(IMAGE)) {
    const index = match.index ?? 0;
    if (index > cursor) nodes.push(text.slice(cursor, index));
    const src = match[1];
    nodes.push({ src });
    cursor = index + match[0].length;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return <div className="ui-comment-body">
    {nodes.map((node, index) => typeof node === 'string'
      ? <span key={index} className="ui-comment-body-text">{node}</span>
      : <a key={index} href={node.src} target="_blank" rel="noreferrer" className="ui-comment-body-image"><img src={node.src} alt="" /></a>)}
  </div>;
}

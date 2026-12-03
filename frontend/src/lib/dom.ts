/**
 * The workbench normally owns the document. The userscript mounts it inside a
 * shadow root, so global queries must look there first and fall back to the
 * document for the standalone app.
 */
const HOST_ID = 'intentflow-userscript-root';

export function appRoot(): ParentNode {
  const host = document.getElementById(HOST_ID);
  return host?.shadowRoot ?? document;
}

export function appQuery<T extends Element>(selector: string): T | null {
  return appRoot().querySelector<T>(selector);
}

export function appActiveElement(): Element | null {
  const host = document.getElementById(HOST_ID);
  return host?.shadowRoot?.activeElement ?? document.activeElement;
}


const TYPING = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

/**
 * 输入控件里的按键不能出工作台。油猴宿主在 Shadow DOM 里，浏览器会把事件
 * 的 target 重定位成宿主 div；GitHub 只看 target 就会把评论框里的字符
 * 当成全局快捷键（g a / g b 会整页导航）。在面板容器上截住 keydown，
 * 不阻止默认输入，也不会影响面板外的页面行为。
 */
export function containTypingKeys(container: Element): () => void {
  const onKeyDown = (event: Event) => {
    const target = event.target as Element | null;
    if (target?.closest?.(TYPING)) event.stopPropagation();
  };
  container.addEventListener('keydown', onKeyDown);
  return () => container.removeEventListener('keydown', onKeyDown);
}

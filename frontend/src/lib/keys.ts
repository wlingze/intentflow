import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

type KeyEvent = KeyboardEvent | ReactKeyboardEvent<HTMLElement>;

function composing(event: KeyEvent): boolean {
  const native = (event as ReactKeyboardEvent).nativeEvent as KeyboardEvent | undefined;
  return Boolean((native ?? (event as KeyboardEvent)).isComposing);
}

/**
 * 评论框的提交快捷键：Ctrl+Enter（Windows/Linux）或 Cmd+Enter（macOS）。
 * 输入法组合中、带 Shift/Alt 时都不算，保证 Enter 仍能正常换行。
 */
export function isSubmitShortcut(event: KeyEvent): boolean {
  if (event.key !== 'Enter' || event.shiftKey || event.altKey) return false;
  if (!event.metaKey && !event.ctrlKey) return false;
  return !composing(event);
}

/** Esc 关闭当前编辑框。只挂输入框自己的 keydown，不做整页监听。 */
export function isCancelShortcut(event: KeyEvent): boolean {
  return event.key === 'Escape';
}

/** 输入框右下角的提示文字。platform 只在测试里传，浏览器里读 navigator.platform。 */
export function submitShortcutLabel(action = '提交', platform?: string): string {
  const target = platform ?? (typeof navigator === 'undefined' ? '' : navigator.platform);
  return /mac|iphone|ipad|ipod/i.test(target) ? `⌘ + Enter ${action}` : `Ctrl + Enter ${action}`;
}

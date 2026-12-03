/**
 * 用户一碰滚动就停掉自动对齐。
 * 跳转动画只属于发起跳转的那一下；如果继续校正，滚轮输入会被不断拉回目标。
 * 返回的函数只移除监听，调用方可自行取消动画帧。
 */
export function onUserScroll(root: HTMLElement | null, stop: () => void): () => void {
  if (!root) return () => {};
  const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
  for (const name of events) root.addEventListener(name, stop, { passive: true, once: true });
  return () => {
    for (const name of events) root.removeEventListener(name, stop);
  };
}

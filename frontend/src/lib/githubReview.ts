// GitHub 原生「Finish your review」弹窗的共享状态。
// 油猴宿主（chrome/src/main.js）在页面上发现弹窗时写入；工作台据此让位：
// 提交菜单自动关闭，点「提交 Review」只给提示，不再同时出现两个提交框。
type Listener = () => void;

let open = false;
const listeners = new Set<Listener>();

export function setGitHubReviewOpen(value: boolean): void {
  if (open === value) return;
  open = value;
  for (const listener of listeners) listener();
}

export function githubReviewOpen(): boolean {
  return open;
}

export function subscribeGitHubReview(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

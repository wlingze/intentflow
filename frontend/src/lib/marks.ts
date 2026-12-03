// 首屏阶段打点：点击、骨架、文件列表、首个可读文件、评论完成。
// 油猴脚本在真实页面里跑，这些时间点会写进 performance timeline，
// 离线回放和浏览器验收都读同一组名字。没有 Performance API 时全部静默。

export const STAGE = {
  click: 'if:tab-click',
  skeleton: 'if:skeleton',
  previewList: 'if:preview-list',
  fileList: 'if:file-list',
  firstFile: 'if:first-file',
  diffDone: 'if:diff-done',
  comments: 'if:comments-done',
  commentsFailed: 'if:comments-failed',
  loadStart: 'if:load-start',
  parseDone: 'if:parse-done',
  firstRender: 'if:first-render',
} as const;

/** 同名阶段只记第一次；重开工作台时由挂载入口清空旧标记。 */
export function markOnce(name: string): void {
  try {
    const perf = globalThis.performance;
    if (!perf?.mark || perf.getEntriesByName(name, 'mark').length) return;
    perf.mark(name);
  } catch { /* 没有 Performance API */ }
}

export function mark(name: string): void {
  try { globalThis.performance?.mark(name); } catch { /* 没有 Performance API */ }
}

const NAMES = Object.values(STAGE);

/** 重开工作台时清掉上一轮标记；点击时刻由入口在本次点击时重记。 */
export function clearStageMarks(): void {
  try {
    const perf = globalThis.performance;
    if (!perf?.clearMarks) return;
    for (const name of NAMES) perf.clearMarks(name);
  } catch { /* 没有 Performance API */ }
}

export function stageMarks(): Array<{ name: string; startTime: number }> {
  try {
    const perf = globalThis.performance;
    if (!perf?.getEntriesByType) return [];
    return perf.getEntriesByType('mark')
      .filter((entry) => NAMES.includes(entry.name as (typeof NAMES)[number]))
      .map((entry) => ({ name: entry.name, startTime: entry.startTime }));
  } catch { return []; }
}

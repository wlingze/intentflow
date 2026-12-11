import { fileDiff, fillFullRows, type DiffRow } from '@intentflow/ui/diff';
import type { CodeFile } from '../types';
import type { WorkbenchSource } from './api';

export interface FullFileContent {
  text: string;
  lines: string[];
  rows: DiffRow[];
}

interface Entry {
  content?: FullFileContent;
  pending?: Promise<FullFileContent>;
}

// 缓存跟随数据源与文件快照：卡片卸载不丢失，新版本不会复用旧源码。
const sources = new WeakMap<WorkbenchSource, WeakMap<CodeFile, Entry>>();

function entryFor(source: WorkbenchSource, file: CodeFile): Entry {
  let files = sources.get(source);
  if (!files) { files = new WeakMap(); sources.set(source, files); }
  let entry = files.get(file);
  if (!entry) { entry = {}; files.set(file, entry); }
  return entry;
}

export function cachedFullFile(source: WorkbenchSource, file: CodeFile): FullFileContent | null {
  return sources.get(source)?.get(file)?.content ?? null;
}

/** 三种展开入口共享请求、完整源码及补齐后的行表；失败允许下次重试。 */
export function loadFullFile(source: WorkbenchSource, file: CodeFile): Promise<FullFileContent> {
  const entry = entryFor(source, file);
  if (entry.content) return Promise.resolve(entry.content);
  if (entry.pending) return entry.pending;
  entry.pending = Promise.resolve().then(async () => {
    if (file.partial && !source.fetchFile) throw new Error('当前数据源不能读取完整文件内容');
    const text = file.partial && source.fetchFile ? await source.fetchFile(file.path) : (file.after || file.before);
    if (!text) throw new Error(file.after === '' && file.before === '' ? '文件正文被服务端截断' : '没有完整文件内容');
    const lines = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
    const content = { text, lines, rows: fillFullRows(fileDiff(file).rows, lines) };
    entry.content = content;
    return content;
  }).finally(() => { entry.pending = undefined; });
  return entry.pending;
}

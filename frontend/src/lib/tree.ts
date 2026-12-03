import type { CodeFile } from '../types';

export interface TreeFile {
  type: 'file';
  name: string;
  path: string;
  file: CodeFile;
}

export interface TreeDir {
  type: 'dir';
  name: string;
  path: string;
  children: TreeNode[];
}

export type TreeNode = TreeDir | TreeFile;

export function buildTree(files: CodeFile[], onlyChanged: boolean): TreeNode[] {
  const root: TreeDir = { type: 'dir', name: '', path: '', children: [] };

  for (const file of files) {
    if (onlyChanged && file.status === 'unchanged') continue;
    const parts = file.path.split('/').filter(Boolean);
    let cursor = root;
    for (let index = 0; index < parts.length - 1; index++) {
      const name = parts[index];
      const path = parts.slice(0, index + 1).join('/');
      let child = cursor.children.find(
        (node): node is TreeDir => node.type === 'dir' && node.name === name,
      );
      if (!child) {
        child = { type: 'dir', name, path, children: [] };
        cursor.children.push(child);
      }
      cursor = child;
    }
    cursor.children.push({
      type: 'file',
      name: parts[parts.length - 1] ?? file.path,
      path: file.path,
      file,
    });
  }

  const sortNodes = (nodes: TreeNode[]): TreeNode[] => {
    for (const node of nodes) {
      if (node.type === 'dir') node.children = sortNodes(node.children);
    }
    return nodes.sort((left, right) => {
      if (left.type !== right.type) return left.type === 'dir' ? -1 : 1;
      return left.name.localeCompare(right.name);
    });
  };

  return compactTree(sortNodes(root.children));
}

/**
 * 单链目录压缩：一个目录只有一个子目录、且没有文件时，把这条链并成一行。
 * 合并后的 `name` 是相对父级的完整路径（顶层就是完整路径），`path` 是最深
 * 一层的路径，展开状态、跳转与过滤都按最深路径走，所以不会出现重复或缺段。
 * 遇到分叉（多个子项）或文件就停下来，保持普通节点的层级语义。
 */
export function compactTree(nodes: TreeNode[]): TreeNode[] {
  for (const node of nodes) {
    if (node.type !== 'dir') continue;
    node.children = compactTree(node.children);
    let child = node.children[0];
    while (node.children.length === 1 && child.type === 'dir') {
      node.name = `${node.name}/${child.name}`;
      node.path = child.path;
      node.children = child.children;
      child = node.children[0];
    }
  }
  return nodes;
}

// Ancestor directories of a file path, shallowest first.
export function dirAncestors(path: string): string[] {
  const parts = path.split('/');
  const dirs: string[] = [];
  for (let index = 1; index < parts.length; index++) dirs.push(parts.slice(0, index).join('/'));
  return dirs;
}

/**
 * Directories open on first load: follow a single-directory chain down to the
 * first level that holds changed files. The directory with files opens, its
 * branches stay closed. A branch point without files is ambiguous, so it stays
 * closed too.
 */
export function autoExpanded(nodes: TreeNode[]): Set<string> {
  const open = new Set<string>();
  // 压缩行默认展开下一层：合并链的意义就是少一次点击。
  const compacted = (list: TreeNode[]) => {
    for (const node of list) {
      if (node.type !== 'dir') continue;
      if (node.name.includes('/')) open.add(node.path);
      compacted(node.children);
    }
  };
  compacted(nodes);
  // 顶层单链沿链打开到第一个有文件的目录；手动状态优先于这条默认规则。
  let level = nodes;
  while (level.length === 1 && level[0].type === 'dir') {
    const dir = level[0];
    const hasFiles = dir.children.some((child) => child.type === 'file');
    const dirs = dir.children.filter((child): child is TreeDir => child.type === 'dir');
    if (!hasFiles && dirs.length !== 1) break;
    open.add(dir.path);
    if (hasFiles) break;
    level = dirs;
  }
  return open;
}

// Every directory path in the tree; used by expand/collapse-all.
export function allDirs(nodes: TreeNode[]): Set<string> {
  const dirs = new Set<string>();
  const walk = (list: TreeNode[]) => {
    for (const node of list) {
      if (node.type !== 'dir') continue;
      dirs.add(node.path);
      walk(node.children);
    }
  };
  walk(nodes);
  return dirs;
}

export function countFiles(node: TreeNode): number {
  if (node.type === 'file') return 1;
  return node.children.reduce((total, child) => total + countFiles(child), 0);
}

// countViewed reports how many files under the node are already reviewed.
export function countViewed(node: TreeNode, done: (path: string) => boolean): number {
  if (node.type === 'file') return done(node.path) ? 1 : 0;
  return node.children.reduce((total, child) => total + countViewed(child, done), 0);
}

export function countChanged(node: TreeNode): number {
  if (node.type === 'file') return node.file.status === 'unchanged' ? 0 : 1;
  return node.children.reduce((total, child) => total + countChanged(child), 0);
}

// flattenTree returns file paths in the exact order the sidebar renders them.
export function flattenTree(nodes: TreeNode[]): string[] {
  const out: string[] = [];
  const walk = (list: TreeNode[]) => {
    for (const node of list) {
      if (node.type === 'dir') walk(node.children);
      else out.push(node.path);
    }
  };
  walk(nodes);
  return out;
}

/**
 * Row tone for one file in the tree.
 * `active` wins over `onScreen`: the file the user just opened is blue, the
 * other files currently rendered in the diff pane are grey.
 */
export type FileRowTone = 'active' | 'onScreen' | '';

export function fileRowTone(path: string, active: string, onScreen: Iterable<string>): FileRowTone {
  if (path === active) return 'active';
  for (const entry of onScreen) if (entry === path) return 'onScreen';
  return '';
}

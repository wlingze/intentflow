import { describe, expect, it } from 'vitest';
import { allDirs, autoExpanded, buildTree, countFiles, countViewed, dirAncestors, flattenTree } from './tree';
import type { CodeFile, CodeStatus } from '../types';

function file(path: string, status: CodeStatus = 'modified'): CodeFile {
  return { path, status, language: 'go', before: '', after: '' };
}

describe('default expansion', () => {
  const treeOf = (paths: string[]) => buildTree(paths.map((path) => file(path)), true);

  it('opens a single-directory chain down to the first level with files', () => {
    const tree = treeOf([
      'common/yak/reify/README.md',
      'common/yak/reify/reify.go',
      'common/yak/reify/cmd/reify/main.go',
      'common/yak/reify/core/engine.go',
    ]);
    expect([...autoExpanded(tree)]).toEqual(['common/yak/reify', 'common/yak/reify/cmd/reify']);
  });

  it('leaves several top-level directories closed', () => {
    expect([...autoExpanded(treeOf(['cmd/main.go', 'docs/a.md', 'README.md']))]).toEqual([]);
  });

  it('opens a directory with direct files and leaves its branches closed', () => {
    expect([...autoExpanded(treeOf(['src/main.go', 'src/lib/a.go']))]).toEqual(['src']);
  });

  it('stays closed at a branch point without files', () => {
    expect([...autoExpanded(treeOf(['src/a/one.go', 'src/b/two.go']))]).toEqual([]);
  });

  it('expands nothing when there are no files', () => {
    expect(autoExpanded([])).toEqual(new Set<string>());
  });

  it('opens compacted rows even when the tree branches at the top', () => {
    expect([...autoExpanded(treeOf(['a/b/c/one.go', 'z/two.go']))]).toEqual(['a/b/c']);
  });
});

describe('compact folders', () => {
  const treeOf = (paths: string[]) => buildTree(paths.map((path) => file(path)), true);

  it('merges a single-directory chain into one row with the full path', () => {
    const tree = treeOf(['common/yak/ssa/foo.go', 'common/yak/ssa/bar.go']);
    expect(tree).toHaveLength(1);
    const dir = tree[0];
    expect(dir.type).toBe('dir');
    if (dir.type !== 'dir') return;
    expect(dir.name).toBe('common/yak/ssa');
    expect(dir.path).toBe('common/yak/ssa');
    expect(dir.children.map((node) => node.path)).toEqual(['common/yak/ssa/bar.go', 'common/yak/ssa/foo.go']);
  });

  it('stops at a branch and keeps each level as its own row', () => {
    const tree = treeOf(['common/yak/ssa/a/one.go', 'common/yak/ssa/b/two.go']);
    expect(tree).toHaveLength(1);
    const dir = tree[0];
    if (dir.type !== 'dir') throw new Error('expected dir');
    expect(dir.name).toBe('common/yak/ssa');
    expect(dir.children.map((node) => (node.type === 'dir' ? node.name : node.path))).toEqual(['a', 'b']);
  });

  it('stops at a file at the end of the chain', () => {
    const tree = treeOf(['a/b/c.go']);
    const dir = tree[0];
    if (dir.type !== 'dir') throw new Error('expected dir');
    expect(dir.name).toBe('a/b');
    expect(dir.children.map((node) => node.name)).toEqual(['c.go']);
  });

  it('keeps a root with only one level as a normal row', () => {
    const tree = treeOf(['src/main.go']);
    const dir = tree[0];
    if (dir.type !== 'dir') throw new Error('expected dir');
    expect(dir.name).toBe('src');
    expect(dir.path).toBe('src');
    expect(dir.children).toHaveLength(1);
  });

  it('keeps the joined name relative to the branching parent', () => {
    const tree = treeOf(['src/pkg/a/b/x.go', 'src/other.go']);
    const src = tree.find((node) => node.type === 'dir' && node.path === 'src');
    if (src?.type !== 'dir') throw new Error('expected src');
    const pkg = src.children.find((node) => node.type === 'dir');
    if (pkg?.type !== 'dir') throw new Error('expected pkg');
    expect(pkg.name).toBe('pkg/a/b');
    expect(`${src.path}/${pkg.name}`).toBe('src/pkg/a/b');
    expect(pkg.path).toBe('src/pkg/a/b');
  });

  it('joins hidden directories like any other segment', () => {
    const tree = treeOf(['.github/workflows/ci.yml']);
    const dir = tree[0];
    if (dir.type !== 'dir') throw new Error('expected dir');
    expect(dir.name).toBe('.github/workflows');
    expect(dir.path).toBe('.github/workflows');
    expect(dir.children.map((node) => node.name)).toEqual(['ci.yml']);
  });

  it('flattens files in the same order after compaction', () => {
    expect(flattenTree(treeOf([
      'common/yak/ssa/foo.go',
      'common/yak/ssa/api/bar.go',
      'common/other/baz.go',
      'README.md',
    ]))).toEqual([
      'common/other/baz.go',
      'common/yak/ssa/api/bar.go',
      'common/yak/ssa/foo.go',
      'README.md',
    ]);
  });

  it('lists every compacted path for expand-all and reveal', () => {
    const tree = treeOf(['common/yak/ssa/foo.go', 'common/yak/ssa/api/bar.go', 'util.go']);
    expect([...allDirs(tree)].sort()).toEqual(['common/yak/ssa', 'common/yak/ssa/api']);
    // 跳转与搜索都用 dirAncestors 打开路径，压缩后的最深一层必须在里面。
    expect(dirAncestors('common/yak/ssa/api/bar.go')).toContain('common/yak/ssa');
  });

  it('keeps a filtered match visible under its compacted chain', () => {
    const files = [file('common/yak/ssa/loop_default/instruction.txt'), file('docs/other.md')];
    const tree = buildTree(files.filter((entry) => entry.path.includes('loop_default')), true);
    expect(flattenTree(tree)).toEqual(['common/yak/ssa/loop_default/instruction.txt']);
    const dir = tree[0];
    if (dir.type !== 'dir') throw new Error('expected dir');
    expect(dir.name).toBe('common/yak/ssa/loop_default');
    expect(dir.children.map((node) => node.name)).toEqual(['instruction.txt']);
  });
});

describe('sidebar order', () => {
  it('flattens to directories first, then names, at each level', () => {
    const files = [
      file('README.md'),
      file('cmd/main.go'),
      file('docs/a.md'),
      file('docs/sub/b.md'),
      file('cmd/x.go'),
    ];
    expect(flattenTree(buildTree(files, true))).toEqual([
      'cmd/main.go',
      'cmd/x.go',
      'docs/sub/b.md',
      'docs/a.md',
      'README.md',
    ]);
  });

  it('counts files and viewed files under a directory', () => {
    const tree = buildTree([file('docs/a.md'), file('docs/sub/b.md'), file('cmd/main.go')], true);
    const docs = tree.find((node) => node.path === 'docs');
    expect(docs && countFiles(docs)).toBe(2);
    expect(docs && countViewed(docs, (path) => path === 'docs/a.md')).toBe(1);
    expect(docs && countViewed(docs, () => true)).toBe(2);
  });

  it('ignores unchanged files when onlyChanged is set', () => {
    const files = [file('a.go'), file('b.go', 'unchanged')];
    expect(flattenTree(buildTree(files, true))).toEqual(['a.go']);
  });

  it('lists ancestor directories shallowest first', () => {
    expect(dirAncestors('a/b/c.go')).toEqual(['a', 'a/b']);
    expect(dirAncestors('main.go')).toEqual([]);
  });
  it('collects every directory for expand-all', () => {
    const tree = buildTree([
      { path: 'a/b/one.go', status: 'added', language: 'go', before: '', after: 'x' },
      { path: 'a/two.go', status: 'modified', language: 'go', before: 'x', after: 'y' },
      { path: 'c.go', status: 'added', language: 'go', before: '', after: 'z' },
    ], true);
    expect([...allDirs(tree)].sort()).toEqual(['a', 'a/b']);
  });
});

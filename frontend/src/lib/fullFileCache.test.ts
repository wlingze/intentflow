import { describe, expect, it, vi } from 'vitest';
import type { CodeFile } from '../types';
import type { WorkbenchSource } from './api';
import { cachedFullFile, loadFullFile } from './fullFileCache';

const file = (): CodeFile => ({ path: 'cache.txt', language: 'text', status: 'modified', partial: true,
  before: '\n\nold\ncontext', after: '\n\nnew\ncontext' });
const source = (fetchFile = vi.fn(async () => 'first\nsecond\nnew\ncontext\ntail')) => ({ fetchFile } as unknown as WorkbenchSource);

describe('完整源码缓存', () => {
  it('不同卡片实例复用正在加载的请求和补齐后的行表', async () => {
    const snapshot = file();
    let resolve!: (text: string) => void;
    const fetch = vi.fn(() => new Promise<string>((done) => { resolve = done; }));
    const reader = source(fetch);
    const first = loadFullFile(reader, snapshot);
    const second = loadFullFile(reader, snapshot);
    expect(first).toBe(second);
    await Promise.resolve();
    resolve('first\nsecond\nnew\ncontext\ntail');
    const content = await first;
    expect(fetch).toHaveBeenCalledExactlyOnceWith(snapshot.path);
    expect(await second).toBe(content);
    expect(await loadFullFile(reader, snapshot)).toBe(content);
    expect(cachedFullFile(reader, snapshot)?.rows).toBe(content.rows);
    expect(content.rows[0]).toMatchObject({ type: 'equal', a: { text: 'first' }, b: { text: 'first' } });
    expect(content.rows.at(-1)).toMatchObject({ type: 'equal', b: { n: 5, text: 'tail' } });
  });

  it('失败不污染缓存，后续操作可以重试', async () => {
    const snapshot = file();
    const fetch = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue('first\nsecond\nnew\ncontext');
    const reader = source(fetch);
    await expect(loadFullFile(reader, snapshot)).rejects.toThrow('offline');
    expect(cachedFullFile(reader, snapshot)).toBeNull();
    await expect(loadFullFile(reader, snapshot)).resolves.toMatchObject({ text: 'first\nsecond\nnew\ncontext' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('不同快照和数据源各自读取，不会共用同路径旧正文', async () => {
    const snapshot = file();
    const fetch = vi.fn(async () => 'first\nsecond\nnew\ncontext');
    const reader = source(fetch);
    const other = source(vi.fn(async () => 'other\nsecond\nnew\ncontext'));
    const first = await loadFullFile(reader, snapshot);
    expect(await loadFullFile(reader, { ...snapshot, after: snapshot.after.replace('new', 'NEW') })).not.toBe(first);
    expect((await loadFullFile(other, snapshot)).text).toContain('other');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

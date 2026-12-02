import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiPath, fetchUpdateStatus, shutdownServer } from './api';

describe('apiPath', () => {
  it('stays relative so static and PR-prefixed pages share one client', () => {
    expect(apiPath('payload.json')).toBe('api/payload.json');
    expect(apiPath('revisions.json')).toBe('api/revisions.json');
  });
});

describe('shutdownServer', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('posts to api/shutdown relative to the page', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: 'closing' }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    await shutdownServer();
    expect(fetchMock).toHaveBeenCalledWith('api/shutdown', expect.objectContaining({ method: 'POST', cache: 'no-store' }));
  });

  it('surfaces the server error message', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: '只允许同源页面或本机请求关闭服务' }), {
      status: 403, headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(shutdownServer()).rejects.toThrow('只允许同源页面或本机请求关闭服务');
  });
});

describe('fetchUpdateStatus', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads the relative update endpoint without caching', async () => {
    const body = {current: 'v0.2.0', latest: 'v0.3.0', available: true, url: 'https://example.test', checked_at: '2026-12-01T12:00:00Z'};
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), {
      status: 200, headers: {'Content-Type': 'application/json'},
    }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchUpdateStatus()).resolves.toEqual(body);
    expect(fetchMock).toHaveBeenCalledWith('api/update.json', {cache: 'no-store'});
  });
});

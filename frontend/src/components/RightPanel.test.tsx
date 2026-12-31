import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppState } from '../state/AppProvider';
import { RightPanel } from './RightPanel';

const { state, source } = vi.hoisted(() => ({
  state: { current: {} as Record<string, unknown> },
  source: { current: {} as Record<string, unknown> },
}));
vi.mock('../state/AppProvider', () => ({
  useApp: () => state.current,
  useAppDispatch: () => () => undefined,
  useWorkbenchSource: () => source.current,
}));

beforeEach(() => { source.current = {}; });

function panelState(overrides: Record<string, unknown> = {}): AppState {
  return {
    payload: { code: { files: [] } },
    comments: [],
    threads: {
      items: [], loading: false, loaded: true, error: '', warning: '', source: 'page',
      viewer: 'me', author: 'alice', reviews: [], discussion: [], filter: 'all', focused: '',
    },
    ...overrides,
  } as unknown as AppState;
}

describe('右侧评论历史', () => {
  it('显示全部 Review，包括无正文的 COMMENTED，并带作者、时间、SHA 和状态', () => {
    const sha = '1234567890abcdef1234567890abcdef12345678';
    const at = Date.UTC(2026, 10, 2, 8, 30);
    state.current = panelState({
      threads: {
        ...panelState().threads,
        reviews: [
          { id: '1', author: 'alice', state: 'APPROVED', body: 'LGTM', submittedAt: at, commitId: sha, threadCount: 2 },
          { id: '2', author: 'bob', state: 'COMMENTED', body: '', submittedAt: at + 1000, commitId: 'a'.repeat(40) },
        ],
      },
    }) as unknown as Record<string, unknown>;
    const html = renderToStaticMarkup(<RightPanel />);
    expect(html.match(/data-history-kind="review"/g)).toHaveLength(2);
    expect(html).toContain('data-review-id="1"');
    expect(html).toContain('data-review-id="2"');
    expect(html).toContain('alice');
    expect(html).toContain('bob');
    expect(html).toContain('LGTM');
    expect(html).toContain('仅行内评论，没有总结正文');
    expect(html).toContain('1234567');
    expect(html).toContain(`title="${sha}"`);
    expect(html).toContain('通过');
    expect(html).toContain('2 条行内评论');
    expect(html).toContain('dateTime="2026-11-02T08:30:00.000Z"');
  });

  it('把整体讨论、本地待提交意见和评审总结放进全局评论历史，并排除导入副本', () => {
    state.current = panelState({
      comments: [
        { id: 'review-summary', text: '提交时的总结', title: '', source: 'manual', signalId: '', createdAt: 3000, resolved: false },
        { id: 'c-1', text: '我写的整体意见', title: '', source: 'manual', signalId: '', createdAt: 4000, resolved: false },
        { id: 'c-2', text: '行内待提交', title: '', source: 'manual', signalId: '', createdAt: 5000, resolved: false,
          quote: { file: 'a.go', side: 'after', start: 2, end: 3, snippet: '' } },
        { id: 'gh-99', text: '导入副本不应重复显示', title: '', source: 'manual', signalId: '', createdAt: 5000, resolved: false },
      ],
      threads: {
        ...panelState().threads,
        discussion: [{ id: 'issue-1', author: 'carol', body: 'GitHub 整体讨论', createdAt: 2000 }],
      },
    }) as unknown as Record<string, unknown>;
    const html = renderToStaticMarkup(<RightPanel />);
    expect(html).toContain('评论历史');
    expect(html.match(/data-history-kind="issue"/g)).toHaveLength(1);
    expect(html).toContain('GitHub 整体讨论');
    expect(html).toContain('carol');
    expect(html).toContain('我写的整体意见');
    expect(html).toContain('提交时的总结');
    expect(html).toContain('评审总结');
    expect(html).toContain('行内待提交');
    expect(html).toContain('a.go:2–3');
    expect(html).toContain('待提交');
    expect(html).not.toContain('导入副本不应重复显示');
    expect(html).not.toContain('>还没有评论<');
    expect(html.match(/data-history-kind="local"/g)).toHaveLength(3);
  });

  it('有历史记录但无行内线程时显示没有行内评论', () => {
    state.current = panelState({
      threads: {
        ...panelState().threads,
        reviews: [{ id: '1', author: 'alice', state: 'APPROVED', body: '通过', submittedAt: 1000, commitId: 'c'.repeat(40) }],
      },
    }) as unknown as Record<string, unknown>;
    const html = renderToStaticMarkup(<RightPanel />);
    expect(html).toContain('没有行内评论');
    expect(html).not.toContain('还没有评论');
  });

  it('只有评审总结时页脚显示已写评审总结（待提交）', () => {
    state.current = panelState({
      comments: [{ id: 'review-summary', text: '只写了总结', title: '', source: 'manual', signalId: '', createdAt: 3000, resolved: false }],
    }) as unknown as Record<string, unknown>;
    const html = renderToStaticMarkup(<RightPanel />);
    expect(html).toContain('已写评审总结（待提交）');
    expect(html).not.toContain('没有待提交意见');
  });

  it('本地行内评论渲染可跳转的 file:line 按钮且不显示没有行内评论', () => {
    state.current = panelState({
      comments: [{
        id: 'c-local', text: '本地行内意见', title: '', source: 'manual', signalId: '', createdAt: 3000, resolved: false,
        quote: { file: 'src/app.ts', side: 'after', start: 7, end: 7, snippet: '' },
      }],
    }) as unknown as Record<string, unknown>;
    const html = renderToStaticMarkup(<RightPanel />);
    expect(html).toContain('data-history-kind="local"');
    expect(html).toMatch(/<button[^>]*>src\/app\.ts:7<\/button>/);
    expect(html).not.toContain('没有行内评论');
  });

  it('本地模式隐藏 All / Unresolved / Mine 工具栏', () => {
    state.current = panelState() as unknown as Record<string, unknown>;
    const html = renderToStaticMarkup(<RightPanel />);
    expect(html).not.toContain('aria-label="评论筛选"');
    expect(html).not.toContain('Unresolved');
    expect(html).not.toContain('Mine');
    expect(html).not.toContain('aria-label="刷新评论"');
  });
});

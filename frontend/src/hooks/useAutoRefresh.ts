import { useEffect, useLayoutEffect, useRef } from 'react';
import { apiPath } from '../lib/api';
import { planRefresh } from '../lib/refresh';
import { useApp, useAppDispatch, useWorkbenchSource } from '../state/AppProvider';

// 后端已做 400ms 去抖；页面只合并同一轮写入产生的多个事件。
const DEBOUNCE_MS = 100;

function buildIdFrom(event: Event): string {
  try {
    const data = JSON.parse((event as MessageEvent<string>).data) as { id?: unknown };
    return typeof data.id === 'string' ? data.id : '';
  } catch {
    return '';
  }
}

/**
 * Watches /api/events and refreshes the diff after a settled local edit.
 *
 * 当前范围是「未提交的改动」时重新读取这份 diff。停在「全部改动」时，
 * 新出现的未提交内容不在该范围里，自动切到 worktree，否则页面看不到这次
 * 编辑。读取旧提交只更新 dirty 圆点，不打断阅读。
 *
 * 服务端换了二进制后会发 server-updated；重连时带的 build id 与页面加载
 * 时不同，就重新加载页面，拿到新的前端产物。评审状态（评论、已查看、
 * 草稿）存在 reducer / localStorage，刷新时保留。
 */
export function useAutoRefresh() {
  const state = useApp();
  const dispatch = useAppDispatch();
  const source = useWorkbenchSource();
  const latest = useRef(state);
  const build = useRef('');
  useLayoutEffect(() => {
    latest.current = state;
    const id = state.payload?.capabilities?.build;
    if (id) build.current = id;
  }, [state]);
  const watch = Boolean(state.payload?.capabilities?.watch);
  const closed = state.closed;

  useEffect(() => {
    if (!watch || closed || typeof EventSource === 'undefined') return;
    let disposed = false;
    let timer: number | undefined;
    let running = false;
    let queued = false;

    const schedule = () => {
      if (disposed) return;
      if (running) {
        queued = true;
        return;
      }
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        void refresh();
      }, DEBOUNCE_MS);
    };

    const refresh = async () => {
      if (disposed) return;
      const start = latest.current;
      if (!start.payload) return;
      // 切换 revision 或自动保存中：先让当前请求结束，避免互相覆盖。
      if (start.revisionLoading || start.saveStatus === 'saving') {
        schedule();
        return;
      }
      const startId = start.revisionId || start.payload.session.context.revision;
      running = true;
      try {
        const revisions = await source.fetchRevisions();
        const plan = planRefresh(startId, start.payload, revisions);
        if (plan.kind === 'revisions') {
          if (!disposed) dispatch({ type: 'revisions/loaded', revisions });
          return;
        }
        // 内容没变时服务端回 304，refreshPayload 返回 null：只更新 revision
        // 列表，不重建 diff，也不触发整页重渲染。revision 换掉了（例如工作区
        // 改动已提交、worktree 条目消失）必须走完整读取：304 会保留旧页面的
        // revisionId，与新的列表对不上。
        const payload = source.refreshPayload && plan.id === startId
          ? await source.refreshPayload(plan.id)
          : await source.fetchPayload(plan.id);
        if (disposed) return;
        if (!payload) {
          dispatch({ type: 'revisions/loaded', revisions });
          return;
        }
        const live = latest.current;
        if (live.revisionLoading || (live.revisionId || live.payload?.session.context.revision) !== startId) return;
        dispatch({ type: 'payload/refresh', id: payload.session.context.revision, payload });
        dispatch({ type: 'revisions/loaded', revisions });
        dispatch({
          type: 'toast/show',
          message: plan.switched ? '检测到本地修改，已切到「未提交的改动」' : '检测到本地修改，已刷新',
          kind: 'info',
        });
      } catch (error) {
        if (disposed) return;
        const message = error instanceof Error ? error.message : String(error);
        dispatch({ type: 'toast/show', message: `自动刷新失败：${message}`, kind: 'error' });
      } finally {
        running = false;
        if (queued) {
          queued = false;
          schedule();
        }
      }
    };

    const events = new EventSource(apiPath('events'));
    events.addEventListener('repo-changed', schedule);
    // 服务端在每次连接建立时先报 build id。与页面加载时不同，说明服务
    // 已经重启成新的二进制；旧页面的 JS/CSS 不会再变，只能整页重载。
    events.addEventListener('build', (event) => {
      const id = buildIdFrom(event);
      if (!id) return;
      if (build.current && build.current !== id) {
        window.location.reload();
        return;
      }
      build.current = id;
    });
    events.addEventListener('server-updated', () => {
      dispatch({
        type: 'toast/show',
        message: '检测到新构建；服务重启后本页会自动刷新',
        kind: 'info',
      });
    });
    return () => {
      disposed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      events.close();
    };
  }, [watch, closed, source, dispatch]);
}

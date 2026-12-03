import { isNewer } from './version';

export type UpdateStatus = 'idle' | 'checking' | 'current' | 'available' | 'failed';

export interface UpdateState {
  status: UpdateStatus;
  current: string;
  /** 最新版本；检查成功前为空。 */
  latest?: string;
  /** 立即更新打开的地址（稳定下载地址）。 */
  url?: string;
  /** 用户手动点过检查：失败时给出提示，自动检查失败保持静默。 */
  manual: boolean;
}

export type UpdateEvent =
  | { type: 'check'; manual: boolean }
  | { type: 'success'; latest: string | null; url?: string }
  | { type: 'failure' };

export function initialUpdate(current: string): UpdateState {
  return { status: 'idle', current, manual: false };
}

/**
 * 更新检查的状态机。自动检查失败不打扰用户（回到 idle），
 * 手动检查失败给出一次可见提示；版本相同或更旧都算已是最新。
 */
export function updateReducer(state: UpdateState, event: UpdateEvent): UpdateState {
  switch (event.type) {
    case 'check':
      return { ...state, status: 'checking', manual: event.manual || state.manual };
    case 'success': {
      const latest = event.latest?.trim() ?? '';
      if (!latest) {
        return state.manual ? { ...state, status: 'failed' } : { ...state, status: 'idle' };
      }
      return {
        ...state,
        status: isNewer(latest, state.current) ? 'available' : 'current',
        latest,
        url: event.url,
      };
    }
    case 'failure':
      return state.manual ? { ...state, status: 'failed' } : { ...state, status: 'idle' };
    default:
      return state;
  }
}

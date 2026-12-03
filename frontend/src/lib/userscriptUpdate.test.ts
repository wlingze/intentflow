import { describe, expect, it } from 'vitest';
import { initialUpdate, updateReducer, type UpdateState } from './userscriptUpdate';

function run(state: UpdateState, ...events: Parameters<typeof updateReducer>[1][]): UpdateState {
  return events.reduce((current, event) => updateReducer(current, event), state);
}

const URL = 'https://github.com/wlingze/intentflow/releases/download/userscript/intentflow.user.js';

describe('update state machine', () => {
  it('starts idle at the current version', () => {
    expect(initialUpdate('0.4.36')).toEqual({ status: 'idle', current: '0.4.36', manual: false });
  });

  it('moves to checking when a check starts', () => {
    expect(run(initialUpdate('0.4.36'), { type: 'check', manual: false }).status).toBe('checking');
  });

  it('shows an update when the latest version is newer', () => {
    const state = run(initialUpdate('0.4.9'), { type: 'check', manual: false }, { type: 'success', latest: '0.4.10', url: URL });
    expect(state).toMatchObject({ status: 'available', latest: '0.4.10', url: URL });
  });

  it('stays quiet when the latest version is the same', () => {
    const state = run(initialUpdate('0.4.36'), { type: 'check', manual: false }, { type: 'success', latest: '0.4.36' });
    expect(state.status).toBe('current');
    expect(state.latest).toBe('0.4.36');
  });

  it('silences an automatic check failure', () => {
    const state = run(initialUpdate('0.4.36'), { type: 'check', manual: false }, { type: 'failure' });
    expect(state.status).toBe('idle');
  });

  it('reports a manual check failure once', () => {
    const state = run(initialUpdate('0.4.36'), { type: 'check', manual: true }, { type: 'failure' });
    expect(state.status).toBe('failed');
    expect(state.manual).toBe(true);
  });

  it('treats an empty latest version as a failure', () => {
    expect(run(initialUpdate('0.4.36'), { type: 'check', manual: false }, { type: 'success', latest: null }).status).toBe('idle');
    expect(run(initialUpdate('0.4.36'), { type: 'check', manual: true }, { type: 'success', latest: '  ' }).status).toBe('failed');
  });

  it('keeps the update after a failed re-check', () => {
    const state = run(
      initialUpdate('0.4.9'),
      { type: 'check', manual: false },
      { type: 'success', latest: '0.4.10', url: URL },
      { type: 'check', manual: true },
      { type: 'failure' },
    );
    expect(state).toMatchObject({ status: 'failed', latest: '0.4.10', url: URL });
  });
});

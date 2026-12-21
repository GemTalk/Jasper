import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import * as vscode from 'vscode';
import type { ActiveSession } from '../activeSession';
import { handleGemAutoAborts } from '../gemAutoAbortHandling';
import { RETRY_AFTER_FREE_MS } from '../retryWhenFree';
import type { SessionManager } from '../sessionManager';
import { fakeActiveSession } from './fakeActiveSession';

describe('answering the gem aborting a session by itself', () => {
  let aborted: vscode.EventEmitter<number>;
  let freed: vscode.EventEmitter<number>;
  let session: ActiveSession;
  let busy: boolean;
  let refreshAfterViewReplaced: Mock<(session: ActiveSession) => Promise<void>>;
  let sessions: Pick<
    SessionManager,
    'onDidGemAutoAbort' | 'onDidFreeSession' | 'getSession' | 'refreshTransactionState'
  >;
  let handling: vscode.Disposable;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    aborted = new vscode.EventEmitter<number>();
    freed = new vscode.EventEmitter<number>();
    busy = false;
    session = fakeActiveSession({ id: 2, handle: {} });
    vi.spyOn(session, 'isBusy').mockImplementation(() => busy);
    refreshAfterViewReplaced = vi.fn((_session: ActiveSession) => Promise.resolve());
    sessions = {
      onDidGemAutoAbort: aborted.event,
      onDidFreeSession: freed.event,
      getSession: (id: number) => (id === session.id ? session : undefined),
      refreshTransactionState: vi.fn(),
    };
    handling = handleGemAutoAborts(sessions, refreshAfterViewReplaced, (s) => `Session ${s.id}`);
  });

  afterEach(() => {
    handling.dispose();
    vi.useRealTimers();
  });

  it('warns once, naming the session and saying uncommitted changes were discarded', () => {
    aborted.fire(session.id);

    expect(vscode.window.showWarningMessage).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^Session 2: .*not committed was discarded/),
    );
  });

  it('refreshes the session as after an Abort, its transaction state included', () => {
    aborted.fire(session.id);

    expect(sessions.refreshTransactionState).toHaveBeenCalledWith(session.id);
    expect(refreshAfterViewReplaced).toHaveBeenCalledWith(session);
  });

  it('does not refresh while a run holds the session', () => {
    busy = true;

    aborted.fire(session.id);

    expect(refreshAfterViewReplaced).not.toHaveBeenCalled();
  });

  it('refreshes once the run holding the session has finished', () => {
    busy = true;
    aborted.fire(session.id);

    busy = false;
    freed.fire(session.id);
    vi.advanceTimersByTime(RETRY_AFTER_FREE_MS);

    expect(refreshAfterViewReplaced).toHaveBeenCalledWith(session);
  });

  it('does nothing for a session that has logged out', () => {
    aborted.fire(99);

    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(refreshAfterViewReplaced).not.toHaveBeenCalled();
  });
});

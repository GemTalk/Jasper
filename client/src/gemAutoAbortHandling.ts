import * as vscode from 'vscode';
import type { ActiveSession } from './activeSession';
import { gemAutoAbortNotice } from './gciLibraryError';
import { RetryWhenFree } from './retryWhenFree';
import type { SessionManager } from './sessionManager';

type Sessions = Pick<
  SessionManager,
  'onDidGemAutoAbort' | 'onDidFreeSession' | 'getSession' | 'refreshTransactionState'
>;

/**
 * Answer the gem aborting a session by itself (`SessionManager.onDidGemAutoAbort`):
 * say so once, whichever call heard of it (it may well have dropped the error),
 * and refresh as after an Abort, since the view moved just the same. A run still
 * holding the session finishes first.
 */
export function handleGemAutoAborts(
  sessions: Sessions,
  refreshAfterViewReplaced: (session: ActiveSession) => Promise<void>,
  describeSession: (session: ActiveSession) => string,
): vscode.Disposable {
  const refresh = async (id: number): Promise<void> => {
    const session = sessions.getSession(id);
    if (!session || session.isLoggedOut()) return;
    if (session.isBusy()) {
      waitingForFree.refused(id);
      return;
    }
    sessions.refreshTransactionState(id);
    await refreshAfterViewReplaced(session);
  };
  const waitingForFree = new RetryWhenFree(sessions, { retry: (id) => void refresh(id) });
  return vscode.Disposable.from(
    waitingForFree,
    sessions.onDidGemAutoAbort((id) => {
      const session = sessions.getSession(id);
      if (!session) return;
      void vscode.window.showWarningMessage(gemAutoAbortNotice(describeSession(session)));
      void refresh(id);
    }),
  );
}

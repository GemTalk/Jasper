// Ending a session's transaction, and bringing Jasper back in line with the view that follows.
// The Commit and Abort buttons (sessionCommitAbort.ts) and an agent's MCP `commit` and `abort`
// share this; the buttons add their prompts and toast around it.
import { ActiveSession } from './sessionManager';
import type { ReportedGciError } from './gciLibraryError';
import { logError } from './gciLog';
import { messageOf } from './messageOf';
import { autoCommitTransactionSettled } from './autoCommit/autoCommitRunner';
import { announceMethodsChanged } from './methodsChanged';

export interface TransactionResult {
  success: boolean;
  err: ReportedGciError;
}

export interface SessionTransactions {
  /** `onLanded` runs between a successful abort or commit and the refresh after it. */
  abort(session: ActiveSession, onLanded?: () => void): Promise<TransactionResult>;
  commit(session: ActiveSession, onLanded?: () => void): Promise<TransactionResult>;
}

export interface SessionTransactionDeps {
  sessionManager: {
    abort(id: number): TransactionResult;
    commit(id: number): TransactionResult;
  };
  refreshAfterAbort(session: ActiveSession): Promise<void>;
  refreshAfterCommit(session: ActiveSession): Promise<void>;
}

export function createSessionTransactions(deps: SessionTransactionDeps): SessionTransactions {
  const end = async (
    session: ActiveSession,
    action: 'abort' | 'commit',
    onLanded: (() => void) | undefined,
  ): Promise<TransactionResult> => {
    const result = deps.sessionManager[action](session.id);
    if (!result.success) return result;
    // Either one settles whatever conflict a failed auto-commit was stuck on.
    autoCommitTransactionSettled(session.id);
    // The session now sees others' committed methods, so the senders and implementors
    // counts are stale.
    announceMethodsChanged();
    // The transaction has moved and cannot be moved back, so nothing that fails after this may
    // turn it into a failure for the caller, nor stop the refresh.
    const survive = async (what: string, step: () => unknown) => {
      try {
        await step();
      } catch (e: unknown) {
        logError(session.id, `Could not ${what} after the ${action}: ${messageOf(e)}`);
      }
    };
    await survive('report it', () => onLanded?.());
    await survive('refresh', () =>
      (action === 'abort' ? deps.refreshAfterAbort : deps.refreshAfterCommit)(session),
    );
    return result;
  };
  return {
    abort: (session, onLanded) => end(session, 'abort', onLanded),
    commit: (session, onLanded) => end(session, 'commit', onLanded),
  };
}

/**
 * Rewrite a session's export folder for its new view. A failure is logged, never thrown: the
 * steps after it must still run. With `wait`
 * false the caller goes on at once; an agent's commit or abort does, since the resync can take
 * seconds on a large repository and nothing the agent does next reads the folder.
 */
export async function resyncExportFolder(
  exportManager: { refreshSession(session: ActiveSession): Promise<void> },
  session: ActiveSession,
  wait: boolean,
): Promise<void> {
  const resynced = exportManager
    .refreshSession(session)
    .catch((e: unknown) =>
      logError(session.id, `Could not refresh the export folder: ${messageOf(e)}`),
    );
  if (wait) await resynced;
}

/**
 * Bring a session's views back in line after its view of the repository moved. `fromStone` (the
 * undo list, the open editors, the panels) runs first, because the export folder's resync holds
 * the session while it reads, and a read made meanwhile is refused. `fromMirror`, for what is
 * built from the export folder, runs once the folder is rewritten, or at once when `wait` is
 * false; a failure there is logged, since the transaction ending it follows has already landed.
 */
export async function refreshAroundExport(
  exportManager: { refreshSession(session: ActiveSession): Promise<void> },
  session: ActiveSession,
  wait: boolean,
  fromStone: () => Promise<void>,
  fromMirror: () => void,
): Promise<void> {
  await fromStone();
  await resyncExportFolder(exportManager, session, wait);
  try {
    fromMirror();
  } catch (e: unknown) {
    logError(
      session.id,
      `Could not refresh the views built from the export folder: ${messageOf(e)}`,
    );
  }
}

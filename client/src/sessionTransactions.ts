// Ending a session's transaction, and bringing Jasper back in line with the view that follows.
// The Commit and Abort buttons (sessionCommitAbort.ts) and an agent's MCP `commit` and `abort`
// share this; the buttons add their prompts and toast around it.
import { ActiveSession } from './sessionManager';
import type { ReportedGciError } from './gciLibraryError';
import { logError } from './gciLog';
import { messageOf } from './messageOf';
import { autoCommitTransactionSettled } from './autoCommit/autoCommitRunner';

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

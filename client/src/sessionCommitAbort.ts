// The Commit and Abort a person asks for: an icon on a session row, the Databases & Versions
// panel, the Explorer's toolbar, the Command Palette, and auto-commit's prompts. Each asks first
// when there is something to lose or the session was not named, ends the transaction through the
// shared commit or abort an agent uses too (sessionTransactions.ts), and says how it went.
//
// Out of `activate()` so it can be tested with plain fakes; `sessionTransactionCommand.ts` picks
// which session these act on.

import * as vscode from 'vscode';

import * as queries from './browserQueries';
import { CommitFailure, commitFailureMessage, isCommitConflict } from './commitFailure';
import { InspectConflict, conflictInspectAction } from './conflictInspect';
import { explainGciError } from './gciLibraryError';
import { loginLabel } from './loginTypes';
import { ActiveSession, SessionManager } from './sessionManager';
import type { SessionTransactions, TransactionResult } from './sessionTransactions';
import type { TransactionConflicts } from './queries/transactionConflicts';
import { messageOf } from './messageOf';
import { unsavedEditsOn, unsavedEditsSummary } from './unsavedSessionEdits';

/** What the toast after a Commit, Abort or Begin says happened. */
export type SessionActionResult =
  | { success: true }
  | {
      success: false;
      reason: string;
      verb?: 'refused' | 'failed';
      details?: string;
      /**
       * Opens an object the refusal named; offered as a button when present. Handed this
       * toast's Show Conflicts, which clicking Inspect closes.
       */
      inspect?: InspectConflict;
    };

/**
 * Which session a message is about: its number, and the login behind it. The number alone is a
 * slot in this window's list and says nothing about which stone the work landed in.
 */
export function sessionDescription(session: ActiveSession): string {
  return `Session ${session.id} — ${loginLabel(session.login)}`;
}

/** Labels of `session`'s unsaved `gemstone:` tabs. A Commit leaves them out; an Abort or Begin leaves
 *  them as they are. */
export function unsavedTabsOn(
  session: ActiveSession,
  documents: readonly vscode.TextDocument[] = vscode.workspace.textDocuments,
): string[] {
  return unsavedEditsOn(session.id, documents).map((e) => e.label);
}

/** What the confirmation before a Commit says about unsaved tabs, or `null` when there are none. */
export function commitUnsavedWarning(tabs: readonly string[]): string | null {
  return tabs.length ? `${unsavedEditsSummary(tabs)} won’t be committed.` : null;
}

/**
 * The confirmation message to show before aborting, or `null` when the abort
 * loses nothing: a clean transaction. Covers the transaction's uncommitted
 * changes (`sessionNeedsCommit`, tri-state, where `undefined` = couldn't tell
 * is treated as pending). Unsaved method tabs alone ask nothing, since the
 * abort leaves them as they are; alongside a loss, the message says they keep
 * their text.
 */
export function abortConfirmMessage(
  needsCommit: boolean | undefined,
  tabs: readonly string[],
): string | null {
  if (needsCommit === false) return null;
  const parts = [
    needsCommit
      ? 'This discards this session’s uncommitted changes.'
      : 'This may discard uncommitted changes (the commit state could not be checked).',
  ];
  if (tabs.length > 0) {
    const keep = tabs.length === 1 ? 'stays in its tab' : 'stay in their tabs';
    parts.push(`${unsavedEditsSummary(tabs)} ${keep}.`);
  }
  return parts.join('\n');
}

/**
 * The modal a Commit or Abort should put up first, or `null` for "just do it".
 *
 * Two things can call for one. A `warning` from {@link abortConfirmMessage} or
 * {@link commitUnsavedWarning} says what the action does to the session's work.
 * `ask` says the caller did not name a session: the Command Palette invokes
 * these commands with no argument and acts in the current session, which is not
 * something the palette shows you — so it says which one, by number and by
 * login, before it acts. A session row, the Databases & Versions panel and the
 * Explorer's Actions & Navigation toolbar all name their session by where the
 * click landed, and pass `ask` false.
 */
export function sessionActionConfirmation(options: {
  action: 'Commit' | 'Abort';
  sessionId: number;
  sessionLabel: string;
  warning: string | null;
  ask: boolean;
}): { message: string; detail: string; confirmLabel: string } | null {
  const { action, sessionId, sessionLabel, warning, ask } = options;
  if (!warning && !ask) return null;
  return {
    message: `${action} session ${sessionId}?`,
    // The login under the question, and what the action does to its work under that.
    detail: warning ? `${sessionLabel}\n\n${warning}` : sessionLabel,
    // "Anyway" is the answer to a warning; with nothing to warn about it is the
    // answer to no question at all.
    confirmLabel: warning ? `${action} Anyway` : action,
  };
}

/** The modal before a Commit of `session`, or `null` to commit at once. See {@link sessionActionConfirmation}. */
export function commitConfirmation(
  session: ActiveSession,
  tabs: readonly string[],
  ask: boolean,
): ReturnType<typeof sessionActionConfirmation> {
  return sessionActionConfirmation({
    action: 'Commit',
    sessionId: session.id,
    sessionLabel: loginLabel(session.login),
    warning: commitUnsavedWarning(tabs),
    ask,
  });
}

/**
 * How a commit or abort that did not land is described, in the buttons' toast and to an agent
 * alike. Only a refused commit has a conflict set to read, so an errored one costs no extra
 * round trip; read it before anything else touches the transaction (the
 * transactionConflicts.ts header says why).
 */
export function transactionFailure(
  action: 'Commit' | 'Abort',
  session: ActiveSession,
  err: TransactionResult['err'],
): CommitFailure & { conflicts?: TransactionConflicts } {
  if (action === 'Abort')
    return { verb: 'failed', reason: explainGciError(err) || `error ${err.number}` };
  const conflicts = isCommitConflict(err) ? queries.transactionConflicts(session) : undefined;
  return { ...commitFailureMessage(err, conflicts), conflicts };
}

export interface SessionCommitAbortDeps {
  sessionManager: Pick<SessionManager, 'getSession'>;
  transactions: SessionTransactions;
  announce(action: 'Commit' | 'Abort', description: string, result: SessionActionResult): void;
  unsavedTabs(session: ActiveSession): readonly string[];
}

export interface SessionCommitAbort {
  /** Answers whether the commit landed, for auto-commit's "Commit Now, Then Turn On". */
  commit(session: ActiveSession, options?: { ask?: boolean }): Promise<boolean>;
  /** Only auto-commit's failure prompt passes `uncommittedAlreadyConfirmed`: its Abort button
   *  already confirmed discarding uncommitted work, so the abort asks nothing more. */
  abort(
    session: ActiveSession,
    options?: { ask?: boolean; uncommittedAlreadyConfirmed?: boolean },
  ): Promise<void>;
}

export function createSessionCommitAbort(deps: SessionCommitAbortDeps): SessionCommitAbort {
  const { transactions, announce } = deps;

  const confirmed = async (
    confirmation: ReturnType<typeof sessionActionConfirmation>,
  ): Promise<boolean> => {
    if (!confirmation) return true;
    const choice = await vscode.window.showWarningMessage(
      confirmation.message,
      { modal: true, detail: confirmation.detail },
      confirmation.confirmLabel,
    );
    return choice === confirmation.confirmLabel;
  };

  // Named, like every failure here: the shared commit or abort throws "Session not found" for a
  // session that has gone, and that sentence on its own does not say which one.
  const announceThrown = (action: 'Commit' | 'Abort', session: ActiveSession, e: unknown) =>
    announce(action, sessionDescription(session), {
      success: false,
      reason: messageOf(e),
    });

  return {
    async commit(session, options) {
      const ask = options?.ask ?? false;
      if (!(await confirmed(commitConfirmation(session, deps.unsavedTabs(session), ask)))) {
        return false;
      }
      try {
        const { success, err } = await transactions.commit(session, () =>
          announce('Commit', sessionDescription(session), { success: true }),
        );
        if (success) return true;
        const { verb, reason, details, conflicts } = transactionFailure('Commit', session, err);
        announce('Commit', sessionDescription(session), {
          success: false,
          verb,
          reason,
          details,
          inspect: conflictInspectAction(deps.sessionManager, session, conflicts),
        });
      } catch (e: unknown) {
        announceThrown('Commit', session, e);
      }
      return false;
    },

    async abort(session, options) {
      const confirmation = sessionActionConfirmation({
        action: 'Abort',
        sessionId: session.id,
        sessionLabel: loginLabel(session.login),
        warning: abortConfirmMessage(
          options?.uncommittedAlreadyConfirmed ? false : queries.sessionNeedsCommit(session),
          deps.unsavedTabs(session),
        ),
        ask: options?.ask ?? false,
      });
      if (!(await confirmed(confirmation))) return;
      try {
        const { success, err } = await transactions.abort(session, () =>
          announce('Abort', sessionDescription(session), { success: true }),
        );
        if (!success) {
          const { reason } = transactionFailure('Abort', session, err);
          announce('Abort', sessionDescription(session), { success: false, reason });
        }
      } catch (e: unknown) {
        announceThrown('Abort', session, e);
      }
    },
  };
}

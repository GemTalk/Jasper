import * as vscode from 'vscode';
import { SessionManager, ActiveSession } from './sessionManager';
import { onWriteLanded } from './autoCommit/autoCommitRunner';
import {
  canBegin,
  canCommit,
  modeDescription,
  transactionModeHeading,
  transactionStateLabel,
} from './queries/transactionMode';
import { SYMBOLS } from './symbolGuide/symbolGuide';

// The always-on answer to "what will Commit do right now?".
//
// A session's transaction mode changes what Commit, Abort and Begin mean, and
// until now nothing in Jasper said which mode a session was in — the answer was
// "autoBegin, because that is what Jasper assumed". A status-bar item is the
// right home for it: it is visible without being asked for, it costs no pane and
// no row, and it is one click from switching. It follows the *selected* session,
// which is the one Display It, Inspect It and the Explorer all act in, and hides
// itself entirely when nothing is logged in.

/**
 * The glyph for a session's state, chosen so the shape alone carries the part
 * that matters: a filled circle means "inside a transaction — a commit can
 * land", a hollow one means "outside one — it cannot". Transactionless gets the
 * eye it earns: a mode for looking, not writing.
 *
 * Colour is deliberately not doing this work; a status bar is a place readers
 * scan rather than study, and the two circles differ in shape as well as fill.
 */
export function transactionStatusIcon(session: ActiveSession): string {
  if (session.transactionMode === 'transactionless' && session.inTransaction === false) {
    return SYMBOLS.transactionless.icon;
  }
  if (session.inTransaction === true) return SYMBOLS.inTransaction.icon;
  if (session.inTransaction === false) return SYMBOLS.notInTransaction.icon;
  return SYMBOLS.transactionUnknown.icon;
}

/**
 * What the status-bar item reads when `session` is the selected one. A trailing
 * `*`, as on an unsaved file, marks uncommitted changes; it is kept that small
 * because the mode is what the item is for, and the hover says the rest.
 */
export function transactionStatusText(session: ActiveSession): string {
  const label = transactionStateLabel(session.transactionMode, session.inTransaction);
  return `$(${transactionStatusIcon(session)}) ${label}${session.needsCommit ? ` ${SYMBOLS.uncommittedChanges.glyph}` : ''}`;
}

function uncommittedChanges(needsCommit: boolean | undefined): string {
  if (needsCommit === true) return 'yes — Commit keeps them, Abort discards them';
  if (needsCommit === false) return 'none';
  return 'not known — they could not be checked';
}

/**
 * Why Begin is or is not offered, for the tooltip. Each reason is a different
 * claim: "not needed in this mode" is about the mode — true only of Auto-Begin —
 * so it is not made when the mode, or the transaction state Begin also depends
 * on, could not be read; elsewhere Begin is withheld because the session is
 * already in a transaction, or, under Transactionless, on purpose (see
 * `canBegin`), where the way to write is a mode switch.
 */
function beginAvailability(session: ActiveSession): string {
  const { transactionMode: mode, inTransaction } = session;
  if (canBegin(mode, inTransaction)) return 'available';
  if (mode === undefined || inTransaction === undefined) {
    return 'unavailable — this session’s transaction state could not be read';
  }
  if (mode === 'autoBegin') return 'not needed in this mode';
  if (inTransaction) return 'not needed — already in a transaction';
  return 'not offered in Transactionless — switch to Manual to write';
}

/**
 * The hover: what the mode means, what it lets the session do right now, and
 * that clicking changes it. Spelled out rather than left to the mode's name,
 * because the names are GemStone's and not self-explaining.
 */
export function transactionStatusTooltip(session: ActiveSession): vscode.MarkdownString {
  const md = new vscode.MarkdownString();
  md.appendMarkdown(
    `**Session ${session.id} — ${transactionModeHeading(session.transactionMode, session.inTransaction)}**\n\n`,
  );
  md.appendMarkdown(`${modeDescription(session.transactionMode)}\n\n`);
  md.appendMarkdown(`- Uncommitted changes: ${uncommittedChanges(session.needsCommit)}\n`);
  md.appendMarkdown(
    canCommit(session.inTransaction)
      ? '- Commit: available\n'
      : '- Commit: unavailable — the session is not in a transaction\n',
  );
  md.appendMarkdown(`- Begin Transaction: ${beginAvailability(session)}\n`);
  md.appendMarkdown('- Abort: always available\n\n');
  md.appendMarkdown('_Click to change the transaction mode._');
  return md;
}

const RECHECK_DELAY_MS = 100;

/**
 * Show the selected session's transaction state in the status bar, and make it
 * the shortest route to changing it.
 *
 * Redraws on three signals rather than polling: the selection moving, a session
 * arriving or leaving, and the transaction state itself changing (which
 * SessionManager fires after every commit, abort, begin and switch).
 *
 * A write (a save, an Inspector or Debugger edit, an Explorer change) can leave
 * uncommitted changes without moving the transaction state, so each one re-reads
 * it, as do the method changes Jasper announces. A busy session is skipped by the
 * re-read.
 */
export function registerTransactionStatusBar(
  context: vscode.ExtensionContext,
  sessionManager: SessionManager,
): void {
  // Priority 1 so it sits to the left of the open-editors tally, which is about
  // editors rather than the session and is the less consequential of the two.
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1);
  item.command = 'gemstone.setTransactionMode';

  const refresh = () => {
    const session = sessionManager.getSelectedSession();
    if (!session) {
      item.hide();
      return;
    }
    item.text = transactionStatusText(session);
    item.tooltip = transactionStatusTooltip(session);
    item.show();
  };
  refresh();

  // File In and multi-op undo land many writes, so they are gathered into one
  // read per session.
  const pendingRecheck = new Map<number, ActiveSession>();
  // A busy session can't be read (refreshTransactionState would skip it and
  // leave a stale "none"), so it is asked again once freed.
  const waitingForFree = new Map<number, () => void>();
  let recheckTimer: ReturnType<typeof setTimeout> | undefined;
  const recheckWhenFree = (session: ActiveSession) => {
    if (waitingForFree.has(session.id)) return;
    const stop = session.onFreed(() => {
      stop();
      waitingForFree.delete(session.id);
      recheck(session); // only restarts the timer: onFreed listeners must not call GemStone
    });
    waitingForFree.set(session.id, stop);
  };
  const recheck = (session: ActiveSession) => {
    pendingRecheck.set(session.id, session);
    recheckTimer ??= setTimeout(() => {
      recheckTimer = undefined;
      for (const s of pendingRecheck.values()) {
        try {
          if (s.isBusy()) recheckWhenFree(s);
          else sessionManager.refreshTransactionState(s.id);
        } catch {
          // Logged out since the write: there is nothing left to show.
        }
      }
      pendingRecheck.clear();
    }, RECHECK_DELAY_MS);
  };

  context.subscriptions.push(
    item,
    sessionManager.onDidChangeSelection(refresh),
    sessionManager.onDidAddSession(refresh),
    sessionManager.onDidRemoveSession(refresh),
    sessionManager.onDidChangeTransactionState(refresh),
    {
      dispose: () => {
        clearTimeout(recheckTimer);
        for (const stop of waitingForFree.values()) stop();
        waitingForFree.clear();
      },
    },
    { dispose: onWriteLanded(recheck) },
  );
}

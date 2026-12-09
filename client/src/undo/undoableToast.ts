/**
 * The notice that follows an undoable action, with Undo on it (issue #434) -- whether the
 * action succeeded (`notifyUndoable`), succeeded with something the user must know about
 * (`notifyUndoableWarning`), or went wrong part-way and still left something to undo
 * (`notifyUndoableFailure`).
 *
 * This is the affordance that actually gets used, and the only one with no discovery cost:
 * it appears where the user is already looking, at the moment they would want it. Every
 * other way in — the Actions & Navigation pane's button, the palette entry, the
 * keybinding — exists for the case where this one was missed or dismissed.
 *
 * Refactorings had this from the start (`refactoring/refactoringAppliedToast.ts`, which
 * additionally has to ask the stone whether anything was recorded). Every other recorder —
 * method edits, class edits, class comments, class variables, method categories, symbol-list
 * dictionaries — knows the answer already: `commit` hands back the entry, or nothing, so they
 * all come here.
 *
 * The button runs the ordinary Undo, which reverses whatever is on TOP of the stack. If
 * the user has done something else in the meantime, that is what gets undone — the same
 * rule the toast on a refactoring follows, and the same rule any "Undo" affordance in a
 * stack-based editor follows. The toast is transient; the stack is the record. Which is why
 * pressing it does not reverse anything on its own: the dispatcher names the change and asks
 * first, so a toast that has been sitting there while the user did something else cannot
 * quietly undo the something else instead.
 *
 * Fire-and-forget: `showInformationMessage` resolves only when the user answers or
 * dismisses it, and the edit that triggered it must not stay "running" until then.
 */
import * as vscode from 'vscode';
import { UNDO_COMMAND, undoVerb } from './undoUi';
import { UndoEntry } from './undoTypes';
import { peekUndoEntry } from './undoStack';

/**
 * Announce a completed action, offering Undo when one was recorded for it.
 *
 * `entry` is what `commit` answered: `undefined` means the action recorded nothing (the
 * snapshot failed, or it changed nothing), and the notice is shown plain rather than with
 * a button that would undo something else. Returns immediately.
 */
export function notifyUndoable(message: string, entry: UndoEntry | undefined): void {
  offerUndo(vscode.window.showInformationMessage, message, entry);
}

/**
 * The same offer on an ERROR notice, for an action that went wrong part-way and still left
 * something to undo — a multi-method removal where some of them could not be removed, say.
 *
 * That case needs the button MORE than the happy one, not less: the happy path's notice is
 * the only thing standing between the user and a removal they did not have to confirm, and
 * when it is replaced by an error the offer went with it. The user was told what failed and
 * left with no way back from what didn't.
 */
export function notifyUndoableFailure(message: string, entry: UndoEntry | undefined): void {
  offerUndo(vscode.window.showErrorMessage, message, entry);
}

/** How many runs are holding these notices back (see `withUndoNoticesHeld`). */
let held = 0;

/**
 * Run `action` with these notices held back, for an action made of many saves that reports
 * once, with its own Undo: the Jasper Assistant's Apply. VS Code shows three notices at a time,
 * so one per save buries the summary, and the Undo that matters, under the bell. The entries
 * are still recorded; only the notices go.
 */
export async function withUndoNoticesHeld<T>(action: () => Promise<T>): Promise<T> {
  held++;
  try {
    return await action();
  } finally {
    held--;
  }
}

/** A second button on a notice. Pressing it runs `run`, then the notice comes back, so the
 *  Undo button is still there for a decision `run` was meant to inform. */
export interface NoticeAction {
  label: string;
  run: () => Thenable<unknown> | void;
}

/**
 * The same offer on a WARNING notice, for an action that went through but left something
 * behind -- a class redefinition whose old methods would not all compile on the new version.
 */
export function notifyUndoableWarning(
  message: string,
  entry: UndoEntry | undefined,
  extra?: NoticeAction,
): void {
  offerUndo(vscode.window.showWarningMessage, message, entry, extra);
}

function offerUndo(
  show: (message: string, ...items: string[]) => Thenable<string | undefined>,
  message: string,
  entry: UndoEntry | undefined,
  extra?: NoticeAction,
): void {
  if (held > 0) return;
  // The button says what pressing it does: "Revert" for a class edit, which binds an
  // earlier version rather than rolling anything back, and "Undo" for everything else.
  const action = entry ? undoVerb(entry) : undefined;
  // The undo command reverses whatever is on top, so a notice that comes back after its own
  // change has been undone some other way must not offer it again.
  const stillOnTop = (): boolean =>
    entry !== undefined && peekUndoEntry(entry.sessionId)?.id === entry.id;
  void (async () => {
    let first = true;
    for (;;) {
      const offer = action !== undefined && (first || stillOnTop()) ? action : undefined;
      first = false;
      const items = [extra?.label, offer].filter((item): item is string => item !== undefined);
      const choice = await show(message, ...items);
      if (extra && choice === extra.label) {
        await extra.run();
        continue;
      }
      if (offer && choice === offer) await vscode.commands.executeCommand(UNDO_COMMAND);
      return;
    }
  })();
}

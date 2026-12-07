/**
 * Reverting a class edit (issue #434).
 *
 * Called a REVERT, not an undo, wherever the user can see it — and the distinction is real
 * rather than pedantic. Reversing a method edit recompiles source and leaves nothing behind.
 * Reversing a class edit binds an EARLIER VERSION of the class again: the class history
 * grows rather than shrinks, and anything written on the newer version since the edit stays
 * on that version, out of reach under the restored one. That is the same trade the
 * refactoring engine's class-reshape undo makes, and it is stated the same way — name what
 * goes, up front, rather than let the user find out afterwards.
 *
 * So this asks first in two cases, not one:
 *
 *  - DISCARD: the revert would leave methods behind. Modal, naming them.
 *  - DRIFT: someone has rebound the class since. Modal, as for a method edit.
 *
 * Both are warnings, never refusals, and both come AFTER the plan panel every undo now opens:
 * the panel says which classes will be rebound, and these name what it costs -- the methods
 * that would be left behind, or the fact that someone else has moved the class since. They
 * stay separate because the panel is built purely from the recorded entry, while these read
 * the stone as it is now.
 */
import * as vscode from 'vscode';
import { runRawWritesWithAutoCommit } from '../autoCommit/autoCommitRunner';
import { commitStateNote, heldBackNote } from '../autoCommit/autoCommitState';
import { dictionaryNameFor } from '../refactoring/dictionaryLabel';
import { ActiveSession } from '../sessionManager';
import { defaultQueryExecutorUsing } from '../browserQueries';
import { logInfo } from '../gciLog';
import { applyClassSlotOps, captureClassSlots } from './queries/classSlotQueries';
import {
  describeClassOps,
  discardedByReversal,
  driftedClassSlots,
  planClassReversal,
} from './classSlotPlan';
import { ClassEditUndoEntry, classSlotLabel } from './undoTypes';
import { refreshExplorer, refreshSearch, reloadGemstoneEditors } from './afterUndo';

/**
 * Whether the entry is finished with.
 *
 * True when the revert landed, 'partial' when only part of it did (spent all the same), and
 * true when the class was found already back the way it was. False when the user backed out at a prompt, when the current state
 * could not be read, and when the reversal was refused outright — nothing was written, so
 * the entry still describes the stone and stays on offer rather than being spent on a
 * failure that may have been transient. That matters more here than for a method edit: the
 * stashed earlier version is the only route back to that class version, where a method
 * edit's source is on the stack either way. See the note at the failure return below for
 * where the line between "partial" and "nothing landed" is drawn.
 */
export async function reverseClassEdit(
  session: ActiveSession,
  entry: ClassEditUndoEntry,
  { quiet = false }: { quiet?: boolean } = {},
): Promise<boolean | 'partial'> {
  const execute = defaultQueryExecutorUsing(session);

  let now;
  try {
    now = captureClassSlots(execute, entry.slots);
  } catch (e: unknown) {
    void vscode.window.showErrorMessage(
      `Revert failed: could not read the current state of ${entry.label} ` +
        `(${e instanceof Error ? e.message : String(e)}).`,
    );
    return false;
  }

  // Plan BEFORE asking anything, so a class already back the way it was costs no modal.
  const ops = planClassReversal(entry.slots, entry.before, now, entry.stashKeys);
  if (ops.length === 0) {
    void vscode.window.setStatusBarMessage(
      `Nothing to revert for ${entry.label} — it is already as it was.`,
      4000,
    );
    return true;
  }

  const drifted = driftedClassSlots(entry.slots, entry.after, now);
  if (drifted.length > 0 && !(await confirmDrift(entry, drifted.map(classSlotLabel)))) {
    logInfo(`[undo] #${entry.id} declined at the class drift prompt`);
    return false;
  }

  const discarded = discardedByReversal(ops);
  if (discarded.length > 0 && !(await confirmDiscard(entry, discarded))) {
    logInfo(`[undo] #${entry.id} declined at the discard prompt`);
    return false;
  }

  let results;
  try {
    results = runRawWritesWithAutoCommit(
      session,
      'undo',
      () => applyClassSlotOps(execute, ops),
      (rs) => rs.every((r) => r.error === null),
    );
  } catch (e: unknown) {
    void vscode.window.showErrorMessage(
      `Revert failed: ${e instanceof Error ? e.message : String(e)}`,
    );
    return false;
  }

  const failures = results.filter((r) => r.error !== null);
  const succeeded = results.filter((r) => r.error === null).map((r) => r.op);

  await refreshExplorer();
  await refreshSearch(session.id);
  const landOn = succeeded.find((op) => op.kind === 'rebind');
  if (landOn) {
    try {
      // Scoped to the slot's own dictionary -- a class slot always carries one, precisely
      // because the same name can be bound in two (#396).
      await vscode.commands.executeCommand(
        'gemstone.explorer.findClass',
        landOn.slot.className,
        undefined,
        dictionaryNameFor(session, landOn.slot.dict),
      );
    } catch {
      /* the Explorer may not be active */
    }
  }
  await reloadGemstoneEditors();

  if (failures.length > 0) {
    const first = failures[0];
    void vscode.window.showErrorMessage(
      failures.length === results.length
        ? `Revert of ${entry.label} failed: ${first.error}`
        : `Revert of ${entry.label} was partial — ${first.op.slot.className}: ${first.error}.` +
            heldBackNote(session.id),
    );
    // Spent only when something landed. A partial revert leaves the recorded state describing
    // nothing the stone holds, so re-offering it would revert from a state it does not know;
    // a total failure wrote nothing at all, and an entry that still describes the stone must
    // stay on offer rather than have the button move on to the change before it.
    return succeeded.length > 0 ? 'partial' : false;
  }

  // A group says it once for all its parts.
  if (quiet) return true;
  void vscode.window.showInformationMessage(
    `Reverted ${entry.label} — ${describeClassOps(succeeded)}. The class keeps its history. ` +
      commitStateNote(session.id, 'Compiled but NOT committed — commit when ready.'),
  );
  return true;
}

async function confirmDrift(entry: ClassEditUndoEntry, names: string[]): Promise<boolean> {
  const list = names.length === 1 ? names[0] : `${names.length} classes (${names.join(', ')})`;
  const choice = await vscode.window.showWarningMessage(
    `${list} changed again since ${entry.label}. Reverting binds the version from before ` +
      'that edit and leaves the later one behind.',
    { modal: true },
    'Revert Anyway',
  );
  return choice === 'Revert Anyway';
}

async function confirmDiscard(entry: ClassEditUndoEntry, discarded: string[]): Promise<boolean> {
  const shown = discarded.slice(0, 10).join('\n');
  const more = discarded.length > 10 ? `\n…and ${discarded.length - 10} more` : '';
  const choice = await vscode.window.showWarningMessage(
    `Reverting ${entry.label} restores the class as it was before, which leaves ` +
      `${discarded.length} method${discarded.length === 1 ? '' : 's'} behind.`,
    {
      modal: true,
      detail:
        `${shown}${more}\n\nThese were written after the edit and belong to the newer ` +
        'version. GemStone has no transaction savepoints: the earlier version is bound ' +
        'again, and the newer one stays in the class history.',
    },
    'Revert Anyway',
  );
  return choice === 'Revert Anyway';
}

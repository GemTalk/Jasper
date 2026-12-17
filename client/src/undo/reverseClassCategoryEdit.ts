/**
 * Undoing a class-category change (issue #434).
 *
 * Each class is put back under the label it carried, one `Class>>category:` per class, rather
 * than renaming a category back. That is what makes it exact: a rename that MERGED into an
 * existing category cannot be undone by renaming, because the classes that were already there
 * would come along; a rename that moved a dash-segmented subtree spans several labels; and a
 * rename that skipped a class it could not write moved fewer classes than it named.
 *
 * Nothing is recompiled and nothing commits — `category:` is a label on the class.
 *
 * Drift is a warning, as everywhere else: a class refiled since the change keeps whatever the
 * user put it under only if they decline.
 */
import * as vscode from 'vscode';
import { runWithAutoCommitDeferredSync } from '../autoCommit/autoCommitRunner';
import { commitStateNote, heldBackNote } from '../autoCommit/autoCommitState';
import { ActiveSession } from '../sessionManager';
import { getClassesWithCategory, recategorizeClass } from '../browserQueries';
import { logInfo } from '../gciLog';
import { ClassCategoryChange, ClassCategoryUndoEntry } from './undoTypes';
import {
  refreshClassCategories,
  refreshExplorer,
  refreshSearch,
  reloadGemstoneEditors,
} from './afterUndo';

/** Whether the entry is finished with — true when it was undone (or found already undone),
 *  false when the user backed out or it could not run at all. */
export async function reverseClassCategoryEdit(
  session: ActiveSession,
  entry: ClassCategoryUndoEntry,
  { quiet = false }: { quiet?: boolean } = {},
): Promise<boolean> {
  let now: Map<string, string>;
  try {
    now = new Map(
      getClassesWithCategory(session, entry.dict).map((e) => [e.className, e.category]),
    );
  } catch (e: unknown) {
    void vscode.window.showErrorMessage(
      `Undo failed: could not read the class categories ` +
        `(${e instanceof Error ? e.message : String(e)}).`,
    );
    return false;
  }

  // Plan against the LIVE state: a class already back where it was needs no work, and one that
  // has gone away cannot be refiled.
  const todo = entry.changes.filter((c) => {
    const current = now.get(c.className);
    return current !== undefined && current !== c.before;
  });
  if (todo.length === 0) {
    void vscode.window.setStatusBarMessage(
      `Nothing to undo for ${entry.label} — those classes are already filed as they were.`,
      4000,
    );
    return true;
  }

  const drifted = todo.filter((c) => now.get(c.className) !== c.after);
  if (drifted.length > 0 && !(await confirmDrift(entry, drifted))) {
    logInfo(`[undo] #${entry.id} declined at the class-category drift prompt`);
    return false;
  }

  const failures: string[] = [];
  runWithAutoCommitDeferredSync(
    session,
    'undo',
    () => {
      for (const c of todo) {
        try {
          const answer = recategorizeClass(session, c.className, c.before, entry.dict);
          // recategorizeClass reports a class it cannot resolve or write by RETURNING a status
          // string rather than raising, so a bare call would read as success over a class
          // nothing refiled.
          if (!answer.startsWith('Recategorized:')) failures.push(`${c.className}: ${answer}`);
        } catch (e: unknown) {
          failures.push(`${c.className}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    },
    () => failures.length === 0,
  );

  await refreshExplorer();
  // Follow the class when exactly one moved -- the forward action SELECTED the category it went
  // to, so the pane is still filtered there and the class would come back invisible. With many
  // classes there is no one class to follow, so this just drops a filter that no longer holds.
  await refreshClassCategories(todo.length === 1 ? todo[0].className : undefined);
  await refreshSearch(session.id);
  await reloadGemstoneEditors();

  const moved = todo.length - failures.length;
  if (failures.length > 0) {
    void vscode.window.showErrorMessage(
      moved === 0
        ? `Undo of ${entry.label} failed: ${failures[0]}`
        : `Undo of ${entry.label} was partial — ${failures[0]}.${heldBackNote(session.id)}`,
    );
    // Spent only when a class actually moved: a partial refile leaves the recorded state
    // describing nothing the dictionary holds, while a refile where every class failed moved
    // nothing at all — the entry still describes the dictionary, so it stays on offer rather
    // than have the button move on to the change before it (review of #507).
    return moved > 0;
  }
  logInfo(`[undo] #${entry.id} refiled ${moved} class(es)`);

  // A group says it once for all its parts.
  if (quiet) return true;
  void vscode.window.showInformationMessage(
    `Undid ${entry.label} — ${moved} class${moved === 1 ? '' : 'es'} filed as before. ` +
      commitStateNote(session.id, 'Changed but NOT committed — commit when ready.'),
  );
  return true;
}

async function confirmDrift(
  entry: ClassCategoryUndoEntry,
  drifted: ClassCategoryChange[],
): Promise<boolean> {
  const names = drifted.map((c) => c.className);
  const shown = names.slice(0, 10).join(', ');
  const more = names.length > 10 ? `, and ${names.length - 10} more` : '';
  const choice = await vscode.window.showWarningMessage(
    `${names.length} class${names.length === 1 ? ' has' : 'es have'} been refiled since ` +
      `${entry.label}. Undoing puts ${names.length === 1 ? 'it' : 'them'} back under the ` +
      'earlier category and discards that change.',
    { modal: true, detail: `${shown}${more}` },
    'Undo Anyway',
  );
  return choice === 'Undo Anyway';
}

import * as vscode from 'vscode';
import type { ActiveSession } from '../sessionManager';
import * as queries from '../browserQueries';
import {
  buildClassDefinitionUri,
  buildNewClassUri,
  buildNewMethodUri,
} from '../gemstoneFileSystemProvider';
import { beginMethodDeletion } from '../undo/recordMethodEdit';
import { beginClassDeletion, beginClassEdit } from '../undo/recordClassEdit';
import { beginClassCategoryEdit } from '../undo/recordClassCategoryEdit';
import { beginClassCommentEdit } from '../undo/recordClassComment';
import { closeEditorsForRemovedClasses, closeEditorsForRemovedMethods } from '../undo/afterUndo';
import { UndoCollector, claimSave, collectInto } from '../undo/undoStack';
import { SESSION_BUSY_MESSAGE } from '../gciLibraryError';
import { logInfo } from '../gciLog';
import { RETRY_AFTER_FREE_MS } from '../retryWhenFree';
import { ApplyDeps, Proposal, changeName, isClassChange } from './proposedChanges';
import {
  classOop,
  currentSourceOf,
  leftOnEarlierVersion,
  rereadProposal,
} from './queries/proposalSources';

/** A class definition's document without the class name its tab shows after it. VS Code's
 *  writeFile makes sure the parent folder exists first, and with the name the parent is
 *  `…/definition`, which the provider lists as a file: the save then fails before reaching it. */
function definitionFileUri(sessionId: number, dictName: string, className: string): vscode.Uri {
  return vscode.Uri.joinPath(buildClassDefinitionUri(sessionId, dictName, className), '..');
}

/** How long Apply waits for a busy session before it gives up on a change. */
export const BUSY_WAIT_MS = 30_000;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Wait until `session` is free: at once when it is, else until it has stayed free a moment,
 *  since reads made one after another free it only between them. False when it is still busy at
 *  `deadline`. */
async function whenFree(session: ActiveSession, deadline: number): Promise<boolean> {
  if (!session.isBusy()) return true;
  for (;;) {
    if (!session.isBusy()) {
      await pause(RETRY_AFTER_FREE_MS);
      if (!session.isBusy()) return true;
    }
    const left = deadline - Date.now();
    if (left <= 0) return false;
    await new Promise<void>((resolve) => {
      const stop = session.onFreed(() => {
        stop();
        clearTimeout(timer);
        resolve();
      });
      const timer = setTimeout(() => {
        stop();
        resolve();
      }, left);
    });
  }
}

/**
 * Run `step` once the session is free, and again whenever it was refused because the session
 * was busy: a refused step changed nothing. Saving a class definition sets the Explorer reading
 * the class again, so the change after it can arrive while those reads hold the session.
 */
export async function whileFree<T>(
  session: ActiveSession,
  step: () => PromiseLike<T> | T,
): Promise<T> {
  const deadline = Date.now() + BUSY_WAIT_MS;
  let guesses = 0;
  for (;;) {
    if (session.isBusy()) logInfo(`[Apply] waiting for session ${session.id} to be free`);
    await whenFree(session, deadline);
    try {
      return await step();
    } catch (e: unknown) {
      // A save goes through VS Code, which may reword the provider's error, so a session still
      // busy after the failure counts as the reason too -- but only twice: a compile error made
      // while the Explorer reads behind a class definition is not worth the whole wait.
      const named = e instanceof Error && e.message.includes(SESSION_BUSY_MESSAGE);
      const guessed = !named && session.isBusy() && guesses++ < 2;
      if (!(named || guessed) || Date.now() >= deadline) throw e;
      logInfo(`[Apply] session ${session.id} was busy; trying again`);
      // GemStone can refuse a call the session does not know it is busy with.
      await pause(RETRY_AFTER_FREE_MS);
    }
  }
}

/** `p` read again from `session` once it is free. Apply, an undo and an abort each set the
 *  Explorer reading what they changed, so a read sent at once is often turned away. */
export function rereadWhenFree(session: ActiveSession, p: Proposal): Promise<Proposal> {
  const execute = queries.defaultQueryExecutorUsing(session);
  return whileFree(session, () => rereadProposal(execute, p));
}

/**
 * Apply a proposed change the way the user's own edit would land: a method or class definition
 * is saved through its `gemstone:` document, so it compiles exactly as a save in Jasper does
 * (errors marked on the line, an undo entry, auto-commit as for any save), and a method is
 * deleted with the Explorer's undo recording. The entries go to `collector`, for the Apply's
 * one Undo. Works on any stone, with or without the server plugin.
 */
export function proposalApplyDeps(
  session: ActiveSession,
  collector: UndoCollector,
  proposal?: Proposal,
): ApplyDeps {
  const execute = queries.defaultQueryExecutorUsing(session);
  // Methods a reshaped class could not take to its new version: they use what the new shape
  // dropped. The proposal's own fixes for them are read against the version they stayed on.
  const leftBehind = new Set<string>();
  const replaced = new Set(
    (proposal?.changes ?? []).filter((c) => !isClassChange(c)).map(changeName),
  );
  // Each save is claimed, so its undo entry joins the Apply's and its notice waits for the
  // Apply's: a save the user makes meanwhile keeps its own.
  const save = async (uri: vscode.Uri, text: string) => {
    const release = claimSave(uri.toString(), text, collector);
    try {
      await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(text));
    } finally {
      release();
    }
  };
  // Each GemStone step waits and retries on its own: retrying a definition after its save landed
  // would read the new version as the earlier one, and find nothing left behind.
  const free = <T>(step: () => PromiseLike<T> | T) => whileFree(session, step);
  // Each change's steps go to the GemStone GCI log, beside the saves' own lines, so an Apply
  // that never finishes shows the step it stopped in.
  const logged = async <T>(what: string, step: () => Promise<T>): Promise<T> => {
    logInfo(`[Apply] ${what}`);
    try {
      const answer = await step();
      logInfo(`[Apply] ${what} -> done`);
      return answer;
    } catch (e: unknown) {
      logInfo(`[Apply] ${what} -> failed: ${e instanceof Error ? e.message : String(e)}`);
      throw e;
    }
  };
  return {
    currentSource: (c) =>
      !isClassChange(c) && leftBehind.has(changeName(c))
        ? Promise.resolve(c.oldSource)
        : logged(`reading ${changeName(c)}`, () => free(() => currentSourceOf(execute, c))),
    apply: (c, text) => logged(`applying ${changeName(c)}`, () => applyOne(c, text)),
  };
  async function applyOne(c: Proposal['changes'][number], text: string) {
    // Not on the new version to delete: the old version keeps it, as it keeps everything.
    if (c.kind === 'deleteMethod' && leftBehind.has(changeName(c))) return;
    if (c.kind === 'method') {
      await free(() =>
        save(buildNewMethodUri(session.id, c.dictName, c.className, c.isMeta, c.category, 0), text),
      );
      return;
    }
    if (c.kind === 'deleteMethod') {
      const answer = await free(() =>
        collectInto(collector, () => {
          const recording = beginMethodDeletion(session, {
            dict: c.dictName,
            className: c.className,
            isMeta: c.isMeta,
            selector: c.selector,
            environmentId: 0,
          });
          const deleted = queries.deleteMethod(
            session,
            c.className,
            c.isMeta,
            c.selector,
            c.dictName,
          );
          if (deleted.startsWith('Deleted:')) recording?.commit();
          return deleted;
        }),
      );
      if (!answer.startsWith('Deleted:')) throw new Error(answer);
      // Saving a gone method's tab would compile it straight back.
      await closeEditorsForRemovedMethods(session.id, [
        {
          dict: c.dictName,
          className: c.className,
          isMeta: c.isMeta,
          selector: c.selector,
          environmentId: 0,
        },
      ]);
      return;
    }
    if (c.kind === 'deleteClass') {
      const answer = await free(() =>
        collectInto(collector, () => {
          // Recorded as the Explorer's removal is: the version stays held, so Undo binds the
          // very same class again.
          const recording = beginClassDeletion(session, [
            { dict: c.dictName, className: c.className },
          ]);
          const deleted = queries.deleteClass(session, c.dictName, c.className);
          if (deleted.startsWith('Deleted class:')) recording?.commit();
          return deleted;
        }),
      );
      if (!answer.startsWith('Deleted class:')) throw new Error(answer);
      await closeEditorsForRemovedClasses(session.id, [
        { className: c.className, dict: c.dictName },
      ]);
      return;
    }
    if (c.kind === 'classComment') {
      const answer = await free(() =>
        collectInto(collector, () => {
          const recording = beginClassCommentEdit(session, {
            dict: c.dictName,
            className: c.className,
          });
          const set = queries.setClassComment(session, c.className, text, c.dictName);
          if (set.startsWith('Comment set:')) recording?.commit(text);
          return set;
        }),
      );
      if (!answer.startsWith('Comment set:')) throw new Error(answer);
      return;
    }
    if (c.kind === 'moveClass') {
      // Two steps, each retried on its own: a retried category must not move the class again.
      const { toDictName, toCategory } = c;
      const dict = toDictName
        ? await free(() => collectInto(collector, () => moveToDictionary(session, c, toDictName)))
        : c.dictName;
      if (toCategory === undefined) return;
      const filed = await free(() =>
        collectInto(collector, () => moveToCategory(session, c.className, toCategory, dict)),
      );
      if (filed.startsWith('Recategorized:')) return;
      if (!toDictName) throw new Error(filed);
      return `Moved ${c.className} to ${toDictName}, but could not file it under '${toCategory}': ${filed}`;
    }
    const before = c.oldSource ? await free(() => classOop(execute, c.className, c.dictName)) : '';
    await free(() =>
      save(
        c.oldSource
          ? definitionFileUri(session.id, c.dictName, c.className)
          : buildNewClassUri(session.id, c.dictName),
        text,
      ),
    );
    if (!before) return;
    // The save copies the methods to a reshaped class's new version, and gives its subclasses
    // new versions. Apply reports what it could not do, in place of the save's own notice and
    // details page.
    const left = await free(() => leftOnEarlierVersion(execute, c.className, c.dictName, before));
    left.methods.forEach((name) => leftBehind.add(name));
    const stranded = left.methods.filter((name) => !replaced.has(name));
    const notes: string[] = [];
    if (stranded.length) {
      notes.push(
        `These methods do not compile against the new shape of ${c.className} and stay on ` +
          `its old version: ${stranded.join(', ')}.`,
      );
    }
    if (left.subclasses.length) {
      notes.push(
        `${left.subclasses.join(', ')} could not be given a new version, so ` +
          `${left.subclasses.length === 1 ? 'it still inherits' : 'they still inherit'} ` +
          `from the old version of ${c.className}.`,
      );
    }
    return notes.join(' ') || undefined;
  }
}

/** Move a class to another dictionary as the Explorer's Move to Dictionary does, recorded for
 *  Undo the way its move is. Answers the index of the dictionary it is now in. */
function moveToDictionary(
  session: ActiveSession,
  c: { className: string; dictName: string },
  toDictName: string,
): number {
  const names = queries.getDictionaryNames(session);
  const from = names.indexOf(c.dictName) + 1;
  const to = names.indexOf(toDictName) + 1;
  if (!from || !to) throw new Error(`${from ? toDictName : c.dictName} is not on the symbol list.`);
  const recording = beginClassEdit(session, [
    { dict: from, className: c.className },
    { dict: to, className: c.className },
  ]);
  const moved = abandonIfThrown(recording, () => queries.moveClass(session, from, to, c.className));
  if (!moved.startsWith('Moved class:')) {
    recording?.abandon();
    throw new Error(moved);
  }
  recording?.commit(`Move class ${c.className} to ${toDictName}`);
  return to;
}

/** File a class under another category as the Explorer's Move to Category does, recorded for
 *  Undo the way its move is. Answers GemStone's reply. */
function moveToCategory(
  session: ActiveSession,
  className: string,
  category: string,
  dict: number | string,
): string {
  const recording = beginClassCategoryEdit(session, dict);
  const filed = queries.recategorizeClass(session, className, category, dict);
  if (filed.startsWith('Recategorized:')) {
    recording?.commit(`Move class ${className} to category ${category}`);
  }
  return filed;
}

/** `step`'s answer; if it throws, `recording` is abandoned first, letting go of the stash keys
 *  it pinned. */
function abandonIfThrown<T>(recording: { abandon(): void } | undefined, step: () => T): T {
  try {
    return step();
  } catch (e: unknown) {
    recording?.abandon();
    throw e;
  }
}

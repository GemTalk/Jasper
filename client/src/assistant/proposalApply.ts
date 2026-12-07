import * as vscode from 'vscode';
import type { ActiveSession } from '../sessionManager';
import * as queries from '../browserQueries';
import {
  buildClassDefinitionUri,
  buildNewClassUri,
  buildNewMethodUri,
} from '../gemstoneFileSystemProvider';
import { beginMethodDeletion } from '../undo/recordMethodEdit';
import { notifyUndoable } from '../undo/undoableToast';
import { SESSION_BUSY_MESSAGE } from '../gciLibraryError';
import { RETRY_AFTER_FREE_MS } from '../retryWhenFree';
import { ApplyDeps, changeName } from './proposedChanges';
import { classOop, copyMethodsForward, currentSourceOf } from './queries/proposalSources';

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
async function whileFree<T>(session: ActiveSession, step: () => PromiseLike<T> | T): Promise<T> {
  const deadline = Date.now() + BUSY_WAIT_MS;
  for (;;) {
    await whenFree(session, deadline);
    try {
      return await step();
    } catch (e: unknown) {
      // A save goes through VS Code, which may reword the provider's error, so a session still
      // busy after the failure counts as the reason too.
      const busy =
        (e instanceof Error && e.message.includes(SESSION_BUSY_MESSAGE)) || session.isBusy();
      if (!busy || Date.now() >= deadline) throw e;
      // GemStone can refuse a call the session does not know it is busy with.
      await pause(RETRY_AFTER_FREE_MS);
    }
  }
}

/**
 * Apply a proposed change the way the user's own edit would land: a method or class definition
 * is saved through its `gemstone:` document, so it compiles exactly as a save in Jasper does
 * (errors marked on the line, the Undo toast, auto-commit as for any save), and a method is
 * deleted with the Explorer's undo recording. Works on any stone, with or without the server
 * plugin.
 */
export function proposalApplyDeps(session: ActiveSession): ApplyDeps {
  const execute = queries.defaultQueryExecutorUsing(session);
  const save = (uri: vscode.Uri, text: string) =>
    vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(text));
  // Each GemStone step waits and retries on its own: retrying a definition after its save landed
  // would read the new version as the one to copy methods from, and copy none.
  const free = <T>(step: () => PromiseLike<T> | T) => whileFree(session, step);
  return {
    currentSource: (c) => free(() => currentSourceOf(execute, c)),
    apply: async (c, text) => {
      if (c.kind === 'method') {
        await free(() =>
          save(
            buildNewMethodUri(session.id, c.dictName, c.className, c.isMeta, c.category, 0),
            text,
          ),
        );
        return;
      }
      if (c.kind === 'deleteMethod') {
        const result = await free(() => {
          const recording = beginMethodDeletion(session, {
            dict: c.dictName,
            className: c.className,
            isMeta: c.isMeta,
            selector: c.selector,
            environmentId: 0,
          });
          const answer = queries.deleteMethod(
            session,
            c.className,
            c.isMeta,
            c.selector,
            c.dictName,
          );
          return { answer, recording };
        });
        if (!result.answer.startsWith('Deleted:')) throw new Error(result.answer);
        notifyUndoable(`Removed ${changeName(c)}`, result.recording?.commit());
        return;
      }
      const before = c.oldSource
        ? await free(() => classOop(execute, c.className, c.dictName))
        : '';
      await free(() =>
        save(
          c.oldSource
            ? definitionFileUri(session.id, c.dictName, c.className)
            : buildNewClassUri(session.id, c.dictName),
          text,
        ),
      );
      if (!before) return;
      // A definition that reshapes the class makes a new version with no methods: carry them
      // over, as a refactoring does, and say what could not come.
      const moved = await free(() => copyMethodsForward(execute, c.className, c.dictName, before));
      const notes: string[] = [];
      if (moved.failed.length) {
        notes.push(
          `These methods do not compile against the new shape of ${c.className} and stay on ` +
            `its old version: ${moved.failed.join(', ')}.`,
        );
      }
      if (moved.subclasses.length) {
        notes.push(
          `${moved.subclasses.join(', ')} still ${moved.subclasses.length === 1 ? 'descends' : 'descend'} ` +
            `from the old version of ${c.className}.`,
        );
      }
      return notes.join(' ') || undefined;
    },
  };
}

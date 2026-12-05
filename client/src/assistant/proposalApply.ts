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
import { ApplyDeps, changeName } from './proposedChanges';
import { classOop, copyMethodsForward, currentSourceOf } from './queries/proposalSources';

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
  return {
    currentSource: async (c) => currentSourceOf(execute, c),
    apply: async (c, text) => {
      if (c.kind === 'method') {
        await save(
          buildNewMethodUri(session.id, c.dictName, c.className, c.isMeta, c.category, 0),
          text,
        );
        return;
      }
      if (c.kind === 'deleteMethod') {
        const recording = beginMethodDeletion(session, {
          dict: c.dictName,
          className: c.className,
          isMeta: c.isMeta,
          selector: c.selector,
          environmentId: 0,
        });
        const result = queries.deleteMethod(session, c.className, c.isMeta, c.selector, c.dictName);
        if (!result.startsWith('Deleted:')) throw new Error(result);
        notifyUndoable(`Removed ${changeName(c)}`, recording?.commit());
        return;
      }
      const before = c.oldSource ? classOop(execute, c.className, c.dictName) : '';
      await save(
        c.oldSource
          ? buildClassDefinitionUri(session.id, c.dictName, c.className)
          : buildNewClassUri(session.id, c.dictName),
        text,
      );
      if (!before) return;
      // A definition that reshapes the class makes a new version with no methods: carry them
      // over, as a refactoring does, and say what could not come.
      const moved = copyMethodsForward(execute, c.className, c.dictName, before);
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

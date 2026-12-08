// Opening an object a refused commit collided on, from the refusal itself.
//
// Read the conflict set before any abort — an abort clears it. The objects themselves
// outlive the abort: their oops still open, showing the other session's committed state.
import * as vscode from 'vscode';
import { ActiveSession } from './sessionManager';
import { routeInspect } from './inspectRouter';
import {
  ConflictingObjectSummary,
  TransactionConflicts,
  conflictingObjects,
} from './queries/transactionConflicts';

/** The refusal toast's button, shared by the manual commit and auto-commit. */
export const INSPECT_CONFLICT = 'Inspect…';

type OpenInspector = (oop: bigint, label: string) => void;

function inspectorLabel(object: ConflictingObjectSummary): string {
  return `${object.className} (oop ${object.oop})`;
}

/**
 * Open one of `objects` in the Inspector: the only one straight away, otherwise the one the
 * user picks. The pick shows each object by its print first, because that is what tells
 * two objects of the same class apart.
 */
export async function inspectConflictingObject(
  objects: ConflictingObjectSummary[],
  open: OpenInspector,
): Promise<void> {
  if (objects.length === 0) {
    void vscode.window.showInformationMessage('The stone named no conflicting objects to inspect.');
    return;
  }
  let chosen: ConflictingObjectSummary | undefined = objects[0];
  if (objects.length > 1) {
    const items = objects.map((object) => ({
      label: object.printString ?? object.className,
      description: `${object.className} · oop ${object.oop}`,
      detail: `Collided in ${object.kinds.join(', ')}`,
      object,
    }));
    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: 'Which conflicting object do you want to inspect?',
      matchOnDescription: true,
    });
    chosen = picked?.object;
  }
  if (chosen) open(BigInt(chosen.oop), inspectorLabel(chosen));
}

/** Open an object the conflict set names, in the session whose commit was refused. */
export function inspectConflictIn(
  session: ActiveSession,
  objects: ConflictingObjectSummary[],
): Promise<void> {
  return inspectConflictingObject(objects, (oop, label) => routeInspect(session, oop, label));
}

/**
 * The refusal toast's Inspect action, or undefined — and so no button — when the conflict
 * set could not be read or named no objects.
 */
export function conflictInspectAction(
  session: ActiveSession,
  conflicts: TransactionConflicts | undefined,
): (() => Promise<void>) | undefined {
  const objects = conflicts ? conflictingObjects(conflicts) : [];
  return objects.length > 0 ? () => inspectConflictIn(session, objects) : undefined;
}

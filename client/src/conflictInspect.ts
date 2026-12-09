// Opening an object a refused commit collided on, from the refusal itself.
//
// Read the conflict set before any abort — an abort clears it. The objects themselves
// outlive the abort: their oops still open, showing the other session's committed state.
import * as vscode from 'vscode';
import { ActiveSession, SessionManager } from './sessionManager';
import { routeInspect } from './inspectRouter';
import {
  ConflictingObjectSummary,
  TransactionConflicts,
  conflictingObjects,
} from './queries/transactionConflicts';

/** The refusal toast's buttons, shared by the manual commit and auto-commit. */
export const INSPECT_CONFLICT = 'Inspect…';
export const SHOW_CONFLICTS = 'Show Conflicts';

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

type SessionLookup = Pick<SessionManager, 'getSession'>;

/** Open an object the conflict set names, in the session whose commit was refused. */
function inspectConflictIn(
  sessions: SessionLookup,
  session: ActiveSession,
  objects: ConflictingObjectSummary[],
  showConflicts: (() => void) | undefined,
): Promise<void> {
  // The refusal outlives its session in the notification centre, and an Inspector opened on
  // an ended session stays blank and is never closed. Checked again on opening, because the
  // session can end while the pick is up. Ids are never reused, so this is a lookup by id.
  // Clicking Inspect closed the refusal and its Show Conflicts, so the warning carries it:
  // the report was read before the logout and needs no session.
  const ended = (): boolean => {
    if (sessions.getSession(session.id) === session) return false;
    void Promise.resolve(
      vscode.window.showWarningMessage(
        `Session ${session.id} has ended, so the objects its commit collided on can no longer be inspected.`,
        ...(showConflicts ? [SHOW_CONFLICTS] : []),
      ),
    ).then((choice) => {
      if (choice === SHOW_CONFLICTS) showConflicts?.();
    });
    return true;
  };
  if (ended()) return Promise.resolve();
  return inspectConflictingObject(objects, (oop, label) => {
    if (!ended()) routeInspect(session, oop, label);
  });
}

/**
 * A refusal's Inspect. Takes the refusal's own Show Conflicts, offered again if the session
 * has ended by the time Inspect is clicked.
 */
export type InspectConflict = (showConflicts?: () => void) => Promise<void>;

/**
 * The refusal's Inspect action, or undefined — and so no button — when the conflict set
 * could not be read or named no objects.
 */
export function conflictInspectAction(
  sessions: SessionLookup,
  session: ActiveSession,
  conflicts: TransactionConflicts | undefined,
): InspectConflict | undefined {
  const objects = conflicts ? conflictingObjects(conflicts) : [];
  return objects.length > 0
    ? (showConflicts) => inspectConflictIn(sessions, session, objects, showConflicts)
    : undefined;
}

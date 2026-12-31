import type { ActiveSession } from '../sessionManager';
import { moveClass } from '../browserQueries';
import { beginClassEdit } from './recordClassEdit';
import type { UndoEntry } from './undoTypes';

export type ClassMoveOutcome =
  { moved: true; entry: UndoEntry | undefined } | { moved: false; refusal: string };

/**
 * Move a class to another dictionary, recorded for Undo as one class edit over the name it
 * leaves and the name it arrives under. A move GemStone refuses, or one that throws, records
 * nothing and lets go of what the capture held in the stone.
 */
export function moveClassUndoably(
  session: ActiveSession,
  fromDict: number,
  toDict: number,
  className: string,
  toDictName: string,
): ClassMoveOutcome {
  const recording = beginClassEdit(session, [
    { dict: fromDict, className },
    { dict: toDict, className },
  ]);
  let answer: string;
  try {
    answer = moveClass(session, fromDict, toDict, className);
  } catch (e: unknown) {
    recording?.abandon();
    throw e;
  }
  // moveClass reports a class it cannot find, or a name the target already has, by RETURNING
  // a status string rather than raising.
  if (!answer.startsWith('Moved class:')) {
    recording?.abandon();
    return { moved: false, refusal: answer };
  }
  return { moved: true, entry: recording?.commit(`Move class ${className} to ${toDictName}`) };
}

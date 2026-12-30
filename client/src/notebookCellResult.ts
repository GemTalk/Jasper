import type { ActiveSession } from './activeSession';
import type { GciError } from './gciLibrary';
import { clearInBackground, processToClear } from './nbRunner';
import { GciLibraryError } from './gciLibraryError';
import { RESULT_PRINT_MAX_CHARS } from './queries/resultPrint';

/**
 * The most bytes of a cell's printed result that are fetched, for every kind of
 * cell: room for a print cut at RESULT_PRINT_MAX_CHARS, and its note, at UTF-8's
 * four bytes a character.
 */
export const MAX_CELL_RESULT = (RESULT_PRINT_MAX_CHARS + 64) * 4;

/**
 * Throw for a cell whose call ended in an error, clearing its process first. A
 * cell's code reports Smalltalk errors itself, and a halt or breakpoint goes to
 * the debugger, so this is a stop nothing else will own.
 */
export async function failCell(session: ActiveSession, err: GciError): Promise<never> {
  await clearInBackground(session, processToClear(session, err.context));
  // With its number, so Run All can tell a session that can't run the next cell.
  throw GciLibraryError.fromGciError({
    number: err.number,
    message: err.message || `GCI error ${err.number}`,
  });
}

/** Fetch a cell's printed result, which the cell's code has already made a String. */
export function fetchCellResult(session: ActiveSession, resultOop: bigint): string {
  const { data, err } = session.GciTsFetchUtf8(resultOop, MAX_CELL_RESULT);
  if (err.number !== 0) {
    throw GciLibraryError.fromGciError({
      number: err.number,
      message: err.message || `GCI error ${err.number}`,
    });
  }
  return data;
}

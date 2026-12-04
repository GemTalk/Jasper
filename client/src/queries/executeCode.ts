// Wrap arbitrary user code (Smalltalk expression or statement sequence) so a
// runaway block doesn't take the gem down.
//
// Two guard layers:
//   - `on: AlmostOutOfStack` runs first (innermost) because GemStone signals
//     it *before* the stack hard-fails — gives us a chance to unwind cleanly
//     with very little stack room remaining. Handler must be minimal (no
//     stream construction, no concatenation): just return a fixed literal.
//   - `on: AbstractException` is the outer net for everything else
//     (DNU, ZeroDivide, runtime errors) — these have stack room to build a
//     proper error string.
//
// Both handlers return a String, matching the result's print (cut at
// RESULT_PRINT_MAX_CHARS, see resultPrint.ts) that the caller expects, so the
// wrapper is shape-stable across success/error. The one
// exception is a notebook cell's halt, which wrapCellCode passes on.

import { resultPrintExpr } from './resultPrint';

const ERROR_TEXT = `'Error: ', e class name asString, ' - ', e messageText asString`;

function wrap(code: string, onException: string): string {
  return `[[${resultPrintExpr(`([${code}] value)`)}]
  on: AlmostOutOfStack do: [:e | 'Error: AlmostOutOfStack - user code exhausted the call stack']]
  on: AbstractException do: [:e | ${onException}]`;
}

export function wrapExecuteCode(code: string): string {
  return wrap(code, ERROR_TEXT);
}

/**
 * A notebook cell's wrapper. Cells run with debugging on, so a halt is passed on
 * to the debugger; resumed, it carries on to the cell's printed result. Only
 * `Halt` is singled out: narrowing the net to `Error` would also stop reporting
 * Warnings, Notifications and TestFailures inline.
 */
export function wrapCellCode(code: string): string {
  return wrap(code, `(e isKindOf: Halt) ifTrue: [e pass] ifFalse: [${ERROR_TEXT}]`);
}

/** Whether an answer from {@link wrapExecuteCode} or {@link wrapCellCode} is one of its handlers' error strings. A
 *  heuristic: a successful answer whose print happens to start with `Error: ` (a domain
 *  object's `printOn:` can write that) reads as raised too, and so is not auto-committed. */
export function executeCodeRaised(answer: string): boolean {
  return answer.startsWith('Error: ');
}

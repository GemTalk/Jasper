/** The most characters of a result that Display It, a notebook cell, MCP `execute_code` and Python evaluate show. */
export const RESULT_PRINT_MAX_CHARS = 1_000_000;

/**
 * A Smalltalk expression answering the print of `objExpr`'s value, stopped once it
 * passes `maxChars` and then ending in a note of where it was cut. The stream is one
 * character over the cap so a print of exactly `maxChars` is whole, as in
 * `fullPrintStringCode` (debugger/debugQueries.ts), which explains how GemStone's
 * `PrintStream` stops a print. Its names are block-local and prefixed so as not to
 * shadow a temp of the doit it drops into.
 */
export function resultPrintExpr(objExpr: string, maxChars = RESULT_PRINT_MAX_CHARS): string {
  return `([:jasperResult | | jasperCapped |
  jasperCapped := PrintStream printingOn: String new maxSize: ${maxChars + 1}.
  jasperResult printOn: jasperCapped.
  jasperCapped isFull
    ifTrue: [(jasperCapped _collection copyFrom: 1 to: ${maxChars}) , '... (cut at ${maxChars.toLocaleString('en-US')} characters)']
    ifFalse: [jasperCapped _collection]] value: ${objExpr})`;
}

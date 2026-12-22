/** The most characters of a result that Display It, a notebook cell, MCP `execute_code` and Python evaluate show, and of a non-String the Transcript is given. */
export const RESULT_PRINT_MAX_CHARS = 100_000;

/**
 * A Smalltalk expression answering `objExpr`'s print, longer than `maxChars` only
 * when it runs past them, so a caller cuts it by its size.
 *
 * When the object's `printString` is Object's, which just runs `printOn:`, the
 * print goes into a `PrintStream` one character over the cap, which stops it there
 * rather than building it whole. `PrintStream` reports `isFull` once it holds
 * `maxSize` characters, and a full stream may overshoot a little and end in its
 * own ellipsis. Any other `printString` is sent as is: an application class that
 * overrides it shows what it chose, not `printOn:`'s `aFoo`, and the kernel's
 * overrides (String's, Collection's, Number's…) stop on their own, at about
 * 100,000 characters for a String and 700 for a collection on 3.7.4.1 and later.
 *
 * Its names are block-local and prefixed so as not to shadow a temp of the doit
 * it drops into.
 */
export function cappedPrintExpr(objExpr: string, maxChars: number): string {
  return `([:jasperObj | | jasperCapped jasperText |
  (jasperObj class whichClassIncludesSelector: #printString) == Object
    ifTrue: [
      jasperCapped := PrintStream printingOn: String new maxSize: ${maxChars + 1}.
      jasperObj printOn: jasperCapped.
      jasperCapped _collection]
    ifFalse: [
      jasperText := jasperObj printString.
      jasperText size > ${maxChars}
        ifTrue: [jasperText copyFrom: 1 to: ${maxChars + 1}]
        ifFalse: [jasperText]]] value: ${objExpr})`;
}

/**
 * A Smalltalk expression answering `objExpr`'s print, as {@link cappedPrintExpr}
 * makes it, ending in a note of where it was cut when it runs past `maxChars`.
 */
export function resultPrintExpr(objExpr: string, maxChars = RESULT_PRINT_MAX_CHARS): string {
  return `([:jasperResult | | jasperPrint |
  jasperPrint := ${cappedPrintExpr('jasperResult', maxChars)}.
  jasperPrint size > ${maxChars}
    ifTrue: [(jasperPrint copyFrom: 1 to: ${maxChars}) , '... (cut at ${maxChars.toLocaleString('en-US')} characters)']
    ifFalse: [jasperPrint]] value: ${objExpr})`;
}

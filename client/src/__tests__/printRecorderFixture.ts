/**
 * A test class whose print is 300,000 `x`s, and which records the most of it any
 * one print let land in its stream. A print built whole and cut afterwards lands
 * all of it (or 100,000 where `printString` stops on its own); one into a capped
 * `PrintStream` lands a few characters past the cap. That difference is what a
 * test reads to tell the two apart.
 *
 * The class goes in UserGlobals inside the harness transaction, so the per-test
 * abort removes it. The count is kept in SessionTemps, not UserGlobals, so a
 * print made while a query walks UserGlobals doesn't add a key under it.
 */
export const PRINT_RECORDER_CLASS = 'JasperPrintRecorder';

export function definePrintRecorder(execute: (code: string) => string): void {
  execute(`| cls |
SessionTemps current at: #JasperPrintLanded put: 0.
cls := Object subclass: '${PRINT_RECORDER_CLASS}'
  instVarNames: #() classVars: #() classInstVars: #() poolDictionaries: #()
  inDictionary: UserGlobals.
cls compileMethod: 'printOn: aStream
  1 to: 300 do: [:i | aStream nextPutAll: ((String new: 1000) atAllPut: $x; yourself)].
  SessionTemps current at: #JasperPrintLanded put:
    ((SessionTemps current at: #JasperPrintLanded) max: aStream contents size)'
  dictionaries: System myUserProfile symbolList category: 'jasper-test'.
'ok'`);
}

/** The most characters any one print of a recorder has landed since it was defined. */
export function largestPrintLanded(execute: (code: string) => string): number {
  return Number(execute('(SessionTemps current at: #JasperPrintLanded) printString'));
}

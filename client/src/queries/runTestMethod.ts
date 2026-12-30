import { QueryExecutor } from './types';
import { classLookupOrRaiseExpr, escapeString } from './util';
import { SOFT_BREAK_ERROR } from '../gciConstants';

export interface TestRunResult {
  className: string;
  selector: string;
  status: 'passed' | 'failed' | 'error';
  message: string;
  durationMs: number;
  /** The test method's line the failure passed through (1 = the selector line),
   *  when the stone could find it. */
  line?: number;
}

/**
 * Smalltalk block answering the line of `testMethod` that the exception being
 * handled passed through, or 0. For an error raised in a callee that is the
 * line that made the call; for a failure inside a block of the test, the line
 * in the block, since the innermost frame whose home method is the test wins.
 *
 * It reads the live stack, so it must run inside the handler, before the stack
 * unwinds. The frames come from the class-side `GsProcess _frameContentsAt:`:
 * the running process's own `localStackDepth` is 0.
 */
export const FAILING_LINE_BLOCK = `[:testMethod | | line i arr fm |
  line := 0. i := 1.
  [[line = 0 and: [i <= 1000 and: [(arr := GsProcess _frameContentsAt: i) notNil]]] whileTrue: [
    fm := arr at: 1.
    (fm notNil and: [fm homeMethod == testMethod])
      ifTrue: [line := fm _lineNumberForIp: (arr at: 2)].
    i := i + 1]] on: Error do: [:x | line := 0].
  line]`;

/**
 * Smalltalk block `[:tc :whileRaised | …]` that runs one test the way SUnit's `runCase`
 * does, but answers the exception it raised (nil when it passed) instead of swallowing it.
 * `tearDown` always runs, even when `setUp` or the test raised, so a failing test never leaves
 * its fixture behind; the test body is skipped when `setUp` raised. A `tearDown` exception is
 * answered only when nothing earlier raised.
 *
 * A stop arrives as a Break with the soft break's number, SOFT_BREAK_ERROR. One caught in
 * `setUp` or the test, or resumed in `tearDown` (any Break there is resumed, so the cleanup isn't
 * cut short), is signalled again once `tearDown` has finished: the stop still ends the whole run,
 * rather than becoming one test's error while a class carries on re-running the rest.
 * Re-signalling the caught instance keeps that number, which is how the runner tells a stop from
 * code that failed. A Break the test raises itself keeps its verdict.
 *
 * `whileRaised` gets the test body's exception inside the handler, before the stack unwinds,
 * which is where FAILING_LINE_BLOCK has to run.
 */
export const RUN_TEST_CASE_BLOCK = `[:tc :whileRaised | | captured tdEx stop isStop |
  captured := nil.
  [tc setUp] on: AbstractException do: [:e | captured := e].
  captured isNil ifTrue: [
    [tc perform: tc selector] on: AbstractException do: [:e |
      captured := e.
      whileRaised value: e]].
  isStop := [:e | (e isKindOf: Break) and: [e number = ${SOFT_BREAK_ERROR}]].
  stop := (isStop value: captured) ifTrue: [captured] ifFalse: [nil].
  tdEx := nil.
  [[tc tearDown] on: Break do: [:e |
    (stop isNil and: [isStop value: e]) ifTrue: [stop := e].
    e resume]]
    on: AbstractException do: [:e | tdEx := e].
  stop isNil ifFalse: [stop signal].
  captured isNil ifTrue: [tdEx] ifFalse: [captured]]`;

/** Smalltalk expression for the compiled method `selectorExpr` runs on an
 *  instance of `classExpr`, inherited or not; nil when there is none. */
export function testMethodExpr(classExpr: string, selectorExpr: string): string {
  return `([(${classExpr} whichClassIncludesSelector: ${selectorExpr}) compiledMethodAt: ${selectorExpr}] on: Error do: [:x | nil])`;
}

/** Smalltalk block turning text into one line: the answer is framed by tabs and
 *  newlines, so a message carrying either would shift every field after it. */
export const ONE_LINE_BLOCK = `[:s | s collect: [:ch |
  (ch = Character lf or: [ch = Character cr or: [ch = Character tab]])
    ifTrue: [$ ] ifFalse: [ch]]]`;

/**
 * The message as the user should read it. A GemStone error's messageText
 * repeats its own class and number ahead of the useful part, and pads with
 * double spaces (`MessageNotUnderstood: a MessageNotUnderstood occurred (error
 * 2010), a SmallInteger does not understand  #'foo'`), which pushes that part
 * out of the one line VS Code shows. Any other message, such as an
 * `assert:description:` the user wrote, is left exactly as written.
 */
export function readableTestMessage(message: string): string {
  const gemstoneError = /^(\w+): an? \1 occurred \(error \d+\), /;
  if (!gemstoneError.test(message)) return message;
  return message.replace(gemstoneError, '$1: ').replace(/ {2,}/g, ' ');
}

/** A reported line, or undefined when the stone found none (0, empty, junk). */
export function parseFailingLine(field: string | undefined): number | undefined {
  const line = parseInt(field ?? '', 10);
  return line > 0 ? line : undefined;
}

/** See runTestClassCode: code and parse are split so one test can also be run
 *  non-blocking, and therefore interrupted. */
export function runTestMethodCode(className: string, selector: string, dictName?: string): string {
  const sel = escapeString(selector);
  // Resolve dictionary-scoped (see runTestClass for the rationale): a bare
  // name can resolve to the wrong same-named class in another dictionary.
  //
  // Capture the live exception's class + messageText instead of the SUnit framework's
  // post-run TestCase printString (which is just the debug recipe): run through
  // RUN_TEST_CASE_BLOCK, not `testCase run`. The TestFailure-vs-other-Exception kind
  // discriminates failed/error.
  //
  // Output is built through a String-class WriteStream (which widens
  // transparently for non-ASCII codepoints) and converted to Utf8 once at
  // the boundary. See python.ts for the encoding-model rationale.
  const code = `| cls testCase testMethod captured line ws status startMs endMs failingLine oneLine |
${classLookupOrRaiseExpr(className, dictName)}
testCase := cls selector: #'${sel}'.
testMethod := ${testMethodExpr('cls', `#'${sel}'`)}.
failingLine := ${FAILING_LINE_BLOCK}.
oneLine := ${ONE_LINE_BLOCK}.
startMs := Time millisecondClockValue.
line := 0.
captured := ${RUN_TEST_CASE_BLOCK}
  value: testCase
  value: [:e | line := failingLine value: testMethod].
endMs := Time millisecondClockValue.

ws := WriteStream on: Unicode7 new.
captured isNil
  ifTrue: [ws nextPutAll: 'passed'; tab; tab]
  ifFalse: [
    status := (captured isKindOf: TestFailure) ifTrue: ['failed'] ifFalse: ['error'].
    ws nextPutAll: status; tab.
    ws nextPutAll: captured class name asString.
    ws nextPutAll: ': '.
    ws nextPutAll: (oneLine value: captured messageText asString).
    ws tab].
ws nextPutAll: (endMs - startMs) printString.
ws tab.
line > 0 ifTrue: [ws nextPutAll: line printString].
ws contents encodeAsUTF8`;
  return code;
}

export function parseTestMethodResult(
  data: string,
  className: string,
  selector: string,
): TestRunResult {
  const parts = data.split('\t');
  return {
    className,
    selector,
    status: (parts[0] || 'error') as TestRunResult['status'],
    message: readableTestMessage(parts[1] || ''),
    durationMs: parseInt(parts[2] || '0', 10) || 0,
    line: parseFailingLine(parts[3]),
  };
}

export function runTestMethod(
  execute: QueryExecutor,
  className: string,
  selector: string,
  dictName?: string,
): TestRunResult {
  return parseTestMethodResult(
    execute(runTestMethodCode(className, selector, dictName)),
    className,
    selector,
  );
}

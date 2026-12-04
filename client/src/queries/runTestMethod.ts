import { QueryExecutor } from './types';
import { classLookupOrRaiseExpr, escapeString } from './util';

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
  // post-run TestCase printString (which is just the debug recipe). We
  // bypass `testCase run` and replicate setUp / perform / tearDown with our
  // own AbstractException handler — same pattern as describe_test_failure.
  // The TestFailure-vs-other-Exception kind discriminates failed/error.
  //
  // tearDown resumes any Break, so a stop never cuts the test's cleanup short.
  //
  // Output is built through a String-class WriteStream (which widens
  // transparently for non-ASCII codepoints) and converted to Utf8 once at
  // the boundary. See python.ts for the encoding-model rationale.
  const code = `| cls testCase testMethod captured line tdEx ws status startMs endMs failingLine oneLine |
${classLookupOrRaiseExpr(className, dictName)}
testCase := cls selector: #'${sel}'.
testMethod := ${testMethodExpr('cls', `#'${sel}'`)}.
failingLine := ${FAILING_LINE_BLOCK}.
oneLine := ${ONE_LINE_BLOCK}.
startMs := Time millisecondClockValue.
captured := nil.
line := 0.
[testCase setUp] on: AbstractException do: [:e | captured := e].
captured isNil ifTrue: [
  [testCase perform: #'${sel}'] on: AbstractException do: [:e |
    captured := e.
    line := failingLine value: testMethod].
  tdEx := nil.
  [[testCase tearDown] on: Break do: [:e | e resume]]
    on: AbstractException do: [:e | tdEx := e].
  (captured isNil and: [tdEx notNil]) ifTrue: [captured := tdEx]].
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

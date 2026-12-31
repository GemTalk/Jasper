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
 * Smalltalk block `[:tc :whileRaised | …]` that runs one test as SUnit's `runCase` does, and
 * answers what it raised (nil when it passed) instead of only counting it. The test's resources
 * are checked first, as `runCase` does, and when one is unavailable nothing else runs. Otherwise
 * `tearDown` always runs, from an `ensure:` as in `runCase`, so a failing test never leaves its
 * fixture behind, even when the run ends inside the test; the test is skipped when `setUp`
 * raised. A `tearDown` exception is answered only when nothing earlier raised. The resources are
 * left for the caller to reset: RUN_SUITE_BLOCK at the end of the suite, RUN_ONE_TEST_BLOCK
 * after the test.
 *
 * An Error or a test failure is the test's result, as under SUnit, and so are a Halt, a Break
 * and any exception whose default handling is AbstractException's, which reports it to the
 * client: under SUnit those would end the whole run, but here they are that test's error and the
 * run goes on. An exception with default handling of its own (a Notification, a Warning, an
 * event of the user's that resumes) is passed on, as under SUnit, so a test that signals one
 * and carries on still passes. The handler is on AbstractException, not Exception, which a user
 * environment can shadow.
 *
 * A stop arrives as a Break with the soft break's number, SOFT_BREAK_ERROR. One caught in
 * `setUp` or the test, or resumed in `tearDown` (any Break there is resumed, so the cleanup isn't
 * cut short), is signalled again once `tearDown` has finished: the stop ends the whole run rather
 * than becoming one test's error while a class carries on. Re-signalling the caught instance
 * keeps that number, which is how the runner tells a stop from code that failed.
 *
 * A resumable failure (`assert:description:resumable: true`) is resumed, as SUnit does, so the
 * rest of the test runs; the first exception a test raises is its result.
 *
 * A test class that overrides `runCase` (to wrap each test in an abort or a lock, say) is run
 * through its own `runCase`, as SUnit would, so the wrapper isn't skipped. Its `tearDown` then
 * runs from that `runCase`, and a Break there is not resumed.
 *
 * `whileRaised` gets the test's exception inside the handler, before the stack unwinds, which is
 * where FAILING_LINE_BLOCK has to run.
 */
export const RUN_TEST_CASE_BLOCK = `[:tc :whileRaised | | captured tdEx stop isStop isResult attempt tornDown |
  isStop := [:e | (e isKindOf: Break) and: [e number = ${SOFT_BREAK_ERROR}]].
  isResult := [:e | (e isKindOf: Error) or: [(e isKindOf: TestFailure)
    or: [(e isKindOf: ControlInterrupt)
    or: [(e class whichClassIncludesSelector: #defaultAction) == AbstractException]]]].
  captured := nil.
  tdEx := nil.
  attempt := [:action :onRaised |
    action on: AbstractException do: [:e |
      (isResult value: e) ifFalse: [e pass].
      captured isNil ifTrue: [
        captured := e.
        onRaised value: e].
      (e isKindOf: ResumableTestFailure) ifTrue: [e resume: false]]].
  (tc class whichClassIncludesSelector: #runCase) == TestCase
    ifFalse: [attempt value: [tc runCase] value: whileRaised]
    ifTrue: [
      attempt value: [tc resources do: [:r | r availableFor: tc]] value: [:e | ].
      captured isNil ifTrue: [
        tornDown := false.
        [attempt value: [tc setUp] value: [:e | ].
         captured isNil ifTrue: [attempt value: [tc performTest] value: whileRaised]]
          ensure: [tornDown ifFalse: [
            tornDown := true.
            [[tc tearDown] on: Break do: [:e |
              (stop isNil and: [isStop value: e]) ifTrue: [stop := e].
              e resume]]
              on: AbstractException do: [:e |
                (isResult value: e) ifFalse: [e pass].
                tdEx := e]]]]].
  (stop isNil and: [isStop value: captured]) ifTrue: [stop := captured].
  stop isNil ifFalse: [stop signal].
  captured isNil ifTrue: [tdEx] ifFalse: [captured]]`;

/**
 * RUN_TEST_CASE_BLOCK for a test run on its own: it resets the test's resources afterwards, as
 * SUnit's `TestCase>>run` does, so a resource's setUp doesn't stay in the session.
 */
export const RUN_ONE_TEST_BLOCK = `[:tc :whileRaised |
  [${RUN_TEST_CASE_BLOCK} value: tc value: whileRaised]
    ensure: [TestResource resetResources: tc resources]]`;

/**
 * Smalltalk block `[:suite :report | …]` that runs every test of `suite` once, through
 * RUN_TEST_CASE_BLOCK, in place of SUnit's `suite run`, so each test's exception is in hand
 * without running it again. It walks nested suites (an abstract test class's suite holds its
 * subclasses' suites), and resets the suite's resources at the end, as `TestSuite>>run` does.
 * `report` gets each test, what it raised (nil when it passed), and the test method's line the
 * exception passed through (0 when none).
 */
export const RUN_SUITE_BLOCK = `[:topSuite :report | | runCase failingLine walk |
  runCase := ${RUN_TEST_CASE_BLOCK}.
  failingLine := ${FAILING_LINE_BLOCK}.
  walk := nil.
  walk := [:aSuite | aSuite tests do: [:t |
    (t isKindOf: TestSuite)
      ifTrue: [walk value: t]
      ifFalse: [| line captured |
        line := 0.
        captured := runCase value: t value: [:e |
          line := failingLine value: ${testMethodExpr('t class', 't selector')}].
        report value: t value: captured value: line]]].
  [walk value: topSuite] ensure: [TestResource resetResources: topSuite resources]]`;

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
  // RUN_ONE_TEST_BLOCK, not `testCase run`. The TestFailure-vs-other-Exception kind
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
captured := ${RUN_ONE_TEST_BLOCK}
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

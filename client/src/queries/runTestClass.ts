import { QueryExecutor } from './types';
import { classLookupOrRaiseExpr, splitLines } from './util';
import {
  ONE_LINE_BLOCK,
  RUN_SUITE_BLOCK,
  TestRunResult,
  parseFailingLine,
  readableTestMessage,
} from './runTestMethod';

/**
 * The Smalltalk for running a whole test class, and the parse of what it
 * answers, are exported separately from the blocking `runTestClass` below so a
 * caller can run the same code non-blocking (see sunitQueries.runTestClassNb).
 * A test can run for minutes, and the synchronous GCI call freezes the whole
 * extension host for the duration — which is also why nothing could interrupt it.
 */
export function runTestClassCode(className: string, dictName?: string): string {
  // Resolve the class dictionary-scoped (when dictName is given) rather than
  // by bare name. Two distinct TestCase subclasses can share a name across
  // dictionaries; bare-name `objectNamed:` would silently run only the
  // symbol-list winner and hide the other suite. nil -> raise so the caller
  // surfaces it as an execution error instead of running the wrong class.
  //
  // Each test runs once, through RUN_SUITE_BLOCK rather than SUnit's `suite run`, so the
  // message column carries the live exception's class and messageText rather than SUnit's
  // debug recipe (`MyTest debug: #testFoo`), with no second run to get it.
  //
  // Output is built through a String-class WriteStream (widens for
  // non-ASCII codepoints) and converted to Utf8 once at the boundary.
  // See python.ts for the encoding-model rationale.
  const code = `| cls ws oneLine |
${classLookupOrRaiseExpr(className, dictName)}
ws := WriteStream on: Unicode7 new.
oneLine := ${ONE_LINE_BLOCK}.
${RUN_SUITE_BLOCK} value: cls suite value: [:t :captured :line |
  ws nextPutAll: t class name; tab; nextPutAll: t selector; tab.
  captured isNil
    ifTrue: [ws nextPutAll: 'passed'; tab]
    ifFalse: [
      ws nextPutAll: ((captured isKindOf: TestFailure) ifTrue: ['failed'] ifFalse: ['error']); tab.
      ws nextPutAll: captured class name asString.
      ws nextPutAll: ': '.
      ws nextPutAll: (oneLine value: captured messageText asString)].
  ws tab.
  line > 0 ifTrue: [ws nextPutAll: line printString].
  ws lf].
ws contents encodeAsUTF8`;
  return code;
}

export function parseTestClassResults(data: string, className: string): TestRunResult[] {
  return splitLines(data).map((line) => {
    const parts = line.split('\t');
    return {
      className: parts[0] || className,
      selector: parts[1] || '',
      status: (parts[2] || 'error') as TestRunResult['status'],
      message: readableTestMessage(parts[3] || ''),
      durationMs: 0,
      line: parseFailingLine(parts[4]),
    };
  });
}

export function runTestClass(
  execute: QueryExecutor,
  className: string,
  dictName?: string,
): TestRunResult[] {
  return parseTestClassResults(execute(runTestClassCode(className, dictName)), className);
}

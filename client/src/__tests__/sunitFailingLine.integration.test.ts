import { describe, it, expect, beforeEach, vi } from 'vitest';

// Real GCI, but stub the `vscode` module the query layer pulls in via gciLog.
vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import { useIntegrationTest } from './useIntegrationTest';
import { GciLibrary } from '../gciLibrary';
import { executeFetchString } from '../browserQueries';
import * as sunit from '../sunitQueries';
import type { ActiveSession } from '../sessionManager';
import { testActiveSession } from './testActiveSession';

/**
 * A failing test reports the line of the test method it failed on, read off the
 * live stack on the stone. Nothing is committed: the classes are compiled in the
 * test's transaction, which the harness aborts. The Smalltalk stays ASCII-only
 * for the 3.6.x compiler.
 */
describe('the line a failing test reports (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
  });
  const session = (): ActiveSession => testActiveSession(gci, handle);

  const methods = [
    'testFailsOnLine5\n\t| x |\n\tx := 3.\n\tself assert: x = 3.\n\tself assert: x = 4',
    'testErrorsInCallee\n\t| x |\n\tx := 3.\n\tself assert: x = 3.\n\tself helper',
    'testFailsInBlock\n\t#(1 2) do: [:i |\n\t\tself assert: i < 2]',
    'testPasses\n\tself assert: true',
    'testFailsWithTwoLineMessage\n\tself assert: false description: #first asString, (String with: Character lf), #second asString',
    'helper\n\t^nil foo',
  ];

  beforeEach(() => {
    const compiles = methods
      .map(
        (src) =>
          `c compileMethod: '${src}' dictionaries: System myUserProfile symbolList category: 'tests' environmentId: 0.`,
      )
      .join('\n');
    executeFetchString(
      session(),
      `| c |
c := TestCase subclass: 'JasperFailingLineTest' instVarNames: #() classVars: #()
  classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals options: #().
${compiles}
c subclass: 'JasperFailingLineSubTest' instVarNames: #() classVars: #()
  classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals options: #().
'ok'`,
    );
  });

  const lineOf = (className: string, selector: string) =>
    sunit.runTestMethod(session(), className, selector, 'UserGlobals').line;

  it('is the failing assertion', () => {
    expect(lineOf('JasperFailingLineTest', 'testFailsOnLine5')).toBe(5);
  });

  it('is the line that called the method that raised the error', () => {
    expect(lineOf('JasperFailingLineTest', 'testErrorsInCallee')).toBe(5);
  });

  it('is the line inside a block of the test', () => {
    expect(lineOf('JasperFailingLineTest', 'testFailsInBlock')).toBe(3);
  });

  it('is found for a test the class inherits', () => {
    expect(lineOf('JasperFailingLineSubTest', 'testFailsOnLine5')).toBe(5);
  });

  it('is absent for a test that passes', () => {
    expect(lineOf('JasperFailingLineTest', 'testPasses')).toBeUndefined();
  });

  it('is reported for each failing test of a class run', () => {
    const results = sunit.runTestClass(session(), 'JasperFailingLineTest', 'UserGlobals');
    const lines = Object.fromEntries(results.map((r) => [r.selector, r.line]));
    expect(lines).toEqual({
      testFailsOnLine5: 5,
      testErrorsInCallee: 5,
      testFailsInBlock: 3,
      testPasses: undefined,
      testFailsWithTwoLineMessage: 2,
    });
  });

  it('keeps a message that spans lines on one line, so the rows after it stay intact', () => {
    const results = sunit.runTestClass(session(), 'JasperFailingLineTest', 'UserGlobals');
    expect(results).toHaveLength(5);
    expect(results.find((r) => r.selector === 'testFailsWithTwoLineMessage')?.message).toBe(
      'TestFailure: first second',
    );
  });
});

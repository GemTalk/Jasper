import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import { useIntegrationTest } from '../../__tests__/useIntegrationTest';
import { GciLibrary } from '../../gciLibrary';
import { RESULT_PRINT_MAX_CHARS, resultPrintExpr } from '../resultPrint';
import { wrapCellCode, wrapExecuteCode } from '../executeCode';
import { fetchCellResult } from '../../notebookCellResult';
import { testActiveSession } from '../../__tests__/testActiveSession';
import {
  definePrintRecorder,
  largestPrintLanded,
  PRINT_RECORDER_CLASS,
  defineOwnPrintString,
  OWN_PRINT_STRING,
  OWN_PRINT_STRING_CLASS,
} from '../../__tests__/printRecorderFixture';

/**
 * The print of a result that Display It, a notebook cell and MCP `execute_code`
 * show, against a real stone. Classes defined here go in UserGlobals inside the
 * harness transaction, which is aborted after each test.
 */
describe('the shown print of a result (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
  });

  const execute = (code: string): string => gci.executeAndFetchString(handle, code);

  it('prints a result only as far as the cap, and says where it was cut', () => {
    definePrintRecorder(execute);

    const shown = execute(resultPrintExpr(`${PRINT_RECORDER_CLASS} new`, 50));

    expect(shown).toBe(`${'x'.repeat(50)}... (cut at 50 characters)`);
    expect(largestPrintLanded(execute)).toBeLessThan(60);
  });

  it('shows the print a class gives by overriding printString', () => {
    defineOwnPrintString(execute);

    expect(execute(resultPrintExpr(`${OWN_PRINT_STRING_CLASS} new`))).toBe(OWN_PRINT_STRING);
    expect(execute(wrapExecuteCode(`${OWN_PRINT_STRING_CLASS} new`))).toBe(OWN_PRINT_STRING);
  });

  it('cuts a printString override that runs past the cap', () => {
    defineOwnPrintString(execute);

    expect(execute(resultPrintExpr(`${OWN_PRINT_STRING_CLASS} new`, 5))).toBe(
      `${OWN_PRINT_STRING.slice(0, 5)}... (cut at 5 characters)`,
    );
  });

  it('shows a result as long as the cap whole', () => {
    expect(execute(resultPrintExpr("'abc'", 5))).toBe("'abc'");
  });

  it('keeps characters outside ASCII intact', () => {
    expect(
      execute(
        resultPrintExpr(
          `'caf' , (String with: (Character codePoint: 233)) , (String with: (Character codePoint: 16r263A))`,
        ),
      ),
    ).toBe("'café☺'");
  });

  const twoMillionChars = '(String new: 2000000) atAllPut: $a; yourself';
  const cutNote = `... (cut at ${RESULT_PRINT_MAX_CHARS.toLocaleString('en-US')} characters)`;

  it('cuts an MCP execute_code result at the cap', () => {
    const shown = execute(wrapExecuteCode(twoMillionChars));

    expect(shown.length).toBe(RESULT_PRINT_MAX_CHARS + cutNote.length);
    expect(shown.endsWith(cutNote)).toBe(true);
  }, 30_000);

  it('cuts a notebook cell result at the cap', () => {
    const shown = execute(wrapCellCode(twoMillionChars));

    expect(shown.length).toBe(RESULT_PRINT_MAX_CHARS + cutNote.length);
    expect(shown.endsWith(cutNote)).toBe(true);
  }, 30_000);

  it('reads a notebook cell result back whole, its cut note included', () => {
    const resultOop = gci.execute(handle, wrapCellCode(twoMillionChars));

    const shown = fetchCellResult(testActiveSession(gci, handle), resultOop);

    expect(shown.length).toBe(RESULT_PRINT_MAX_CHARS + cutNote.length);
    expect(shown.endsWith(cutNote)).toBe(true);
  }, 30_000);

  it('still reports an error the code raises as an error', () => {
    expect(execute(wrapExecuteCode('1/0'))).toMatch(/^Error: ZeroDivide/);
  });

  it('reports a result whose print fails as an error', () => {
    execute(`| cls |
cls := Object subclass: 'JasperResultUnprintable'
  instVarNames: #() classVars: #() classInstVars: #() poolDictionaries: #()
  inDictionary: UserGlobals.
cls compileMethod: 'printOn: aStream self error: ''cannot print me'''
  dictionaries: System myUserProfile symbolList category: 'jasper-test'.
'ok'`);

    expect(execute(wrapExecuteCode('JasperResultUnprintable new'))).toMatch(
      /^Error: .*cannot print me/,
    );
  });
});

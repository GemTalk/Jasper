import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import { useIntegrationTest } from '../../__tests__/useIntegrationTest';
import { GciLibrary } from '../../gciLibrary';
import { DUMP_PAYLOAD_TEMPS, dumpPayloadPrelude, unescapeDumpField } from '../dumpPayload';
import {
  definePrintRecorder,
  largestPrintLanded,
  PRINT_RECORDER_CLASS,
  defineOwnPrintString,
  OWN_PRINT_STRING,
  OWN_PRINT_STRING_CLASS,
} from '../../__tests__/printRecorderFixture';

/**
 * The print every Inspector and debugger row shows, made by the dump prelude's
 * `psOf`, against a real stone. Classes defined here go in UserGlobals inside
 * the harness transaction, which is aborted after each test.
 */
describe('a printed field of an inspector or debugger dump (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
  });

  const execute = (code: string): string => gci.executeAndFetchString(handle, code);

  const printedField = (expr: string, maxFieldChars?: number): string =>
    unescapeDumpField(
      execute(`| ${DUMP_PAYLOAD_TEMPS} |
${dumpPayloadPrelude(maxFieldChars)}psOf value: (${expr})`),
    );

  it('prints an object only as far as the field shows', () => {
    definePrintRecorder(execute);

    const field = printedField(`${PRINT_RECORDER_CLASS} new`, 50);

    expect(field).toBe(`${'x'.repeat(50)}...`);
    expect(largestPrintLanded(execute)).toBeLessThan(60);
  });

  it('shows the print a class gives by overriding printString', () => {
    defineOwnPrintString(execute);

    expect(printedField(`${OWN_PRINT_STRING_CLASS} new`)).toBe(OWN_PRINT_STRING);
  });

  it('shows a print that fits the field whole', () => {
    expect(printedField("'abc'", 5)).toBe("'abc'");
  });

  it('marks a print one character too long for the field as cut', () => {
    expect(printedField("'abc'", 4)).toBe("'abc...");
  });

  it('escapes line breaks and tabs in the print', () => {
    expect(
      execute(`| ${DUMP_PAYLOAD_TEMPS} |
${dumpPayloadPrelude()}psOf value: 'a' , (String with: Character lf with: Character tab) , 'b'`),
    ).toBe("'a\\n\\tb'");
  });

  it('shows an object whose print fails as unprintable', () => {
    execute(`| cls |
cls := Object subclass: 'JasperDumpUnprintable'
  instVarNames: #() classVars: #() classInstVars: #() poolDictionaries: #()
  inDictionary: UserGlobals.
cls compileMethod: 'printOn: aStream self error: ''cannot print me'''
  dictionaries: System myUserProfile symbolList category: 'jasper-test'.
'ok'`);

    expect(printedField('JasperDumpUnprintable new')).toBe('<unprintable>');
  });
});

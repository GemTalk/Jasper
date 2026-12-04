import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import { useIntegrationTest } from '../../__tests__/useIntegrationTest';
import { testActiveSession } from '../../__tests__/testActiveSession';
import { GciLibrary } from '../../gciLibrary';
import { executeFetchString } from '../../browserQueries';
import { fetchEntries, fetchItems, fetchSlots } from '../queries/basicInspectorQueries';
import { DEFAULT_MAX_FIELD_CHARS } from '../../queries/dumpPayload';
import {
  definePrintRecorder,
  defineOwnPrintString,
  largestPrintLanded,
  OWN_PRINT_STRING,
  OWN_PRINT_STRING_CLASS,
  PRINT_RECORDER_CLASS,
} from '../../__tests__/printRecorderFixture';

/**
 * The rows each tab reads, against a real stone: every field of every row
 * agrees with what the stone says about the same object. Values and keys carry
 * a tab and a newline, the payload's own separators, so a field that skips its
 * escaping shows up as a broken row.
 */
describe('reading Inspector rows (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((ctx) => {
    gci = ctx.gciLibrary;
    handle = ctx.session;
  });

  const run = (code: string) => executeFetchString(testActiveSession(gci, handle), code);

  /** Build an object with `expr`, keep it alive, and answer its OOP. */
  function make(expr: string): bigint {
    return BigInt(
      run(`(SessionTemps current at: #JasperRowTest put: (${expr})) asOop printString`),
    );
  }

  const awkward = `('a', (String with: Character tab), 'b', (String with: Character lf), 'c')`;

  /** What the stone says about the object at `oop`: printString, class name, OOP. */
  function facts(oop: string): [string, string] {
    const obj = `(Object _objectForOop: ${oop})`;
    return [run(`${obj} printString`), run(`${obj} class name asString`)];
  }

  it('reads each slot as its name, value, class, slot number and declaring class', () => {
    const oop = make(`Association new key: ${awkward} value: 7`);
    const rows = fetchSlots(run, oop);

    expect(rows.length).toBe(
      Number(run(`(Object _objectForOop: ${oop}) class instSize printString`)),
    );
    rows.forEach((r, i) => {
      const at = `((Object _objectForOop: ${oop}) instVarAt: ${i + 1})`;
      expect(r.label).toBe(
        run(`((Object _objectForOop: ${oop}) class allInstVarNames at: ${i + 1}) asString`),
      );
      expect(r.oop).toBe(run(`${at} asOop printString`));
      expect([r.value, r.className]).toEqual(facts(r.oop));
      expect(r.index).toBe(i + 1);
      expect(
        run(`((Globals at: #${r.definingClass}) instVarNames includes: #${r.label}) printString`),
      ).toBe('true');
      expect(r.dynamic).toBeUndefined();
    });
    expect(rows.some((r) => r.value.includes('\t') && r.value.includes('\n'))).toBe(true);
  });

  it('reads each element as its position, value, class and the index it is written at', () => {
    const oop = make(`Array with: ${awkward} with: 42 with: nil`);
    const rows = fetchItems(run, oop, 1, 10);

    expect(rows.map((r) => [r.label, r.index])).toEqual([
      ['[1]', 1],
      ['[2]', 2],
      ['[3]', 3],
    ]);
    rows.forEach((r, i) => {
      expect(r.oop).toBe(run(`((Object _objectForOop: ${oop}) at: ${i + 1}) asOop printString`));
      expect([r.value, r.className]).toEqual(facts(r.oop));
    });
  });

  it('gives an unordered collection’s elements no index to write at', () => {
    const oop = make(`IdentitySet with: ${awkward} with: 42`);
    const rows = fetchItems(run, oop, 1, 10);

    expect(rows.map((r) => r.label)).toEqual(['[1]', '[2]']);
    expect(rows.map((r) => r.index)).toEqual([0, 0]);
    for (const r of rows) expect([r.value, r.className]).toEqual(facts(r.oop));
  });

  it('reads each entry as its key, value, class and the key’s own OOP', () => {
    const oop = make(`Dictionary new at: ${awkward} put: 42; yourself`);
    const [row] = fetchEntries(run, oop, 1, 10);
    const key = `((Object _objectForOop: ${oop}) keys detect: [:k | true])`;

    expect(row.label).toBe(run(`${key} printString`));
    expect(row.label).toContain('\t');
    expect(row.keyOop).toBe(run(`${key} asOop printString`));
    expect(row.oop).toBe(run(`((Object _objectForOop: ${oop}) at: ${key}) asOop printString`));
    expect([row.value, row.className]).toEqual(facts(row.oop));
    expect(row.index).toBe(0);
  });

  it('prints a huge key only as far as its label shows', () => {
    definePrintRecorder(run);
    const oop = make(`Dictionary new at: ${PRINT_RECORDER_CLASS} new put: 42; yourself`);
    const [row] = fetchEntries(run, oop, 1, 10);

    expect(row.label).toBe(`${'x'.repeat(DEFAULT_MAX_FIELD_CHARS)}...`);
    expect(largestPrintLanded(run)).toBeLessThan(DEFAULT_MAX_FIELD_CHARS + 100);
  });

  it('labels a key by the print its class gives by overriding printString', () => {
    defineOwnPrintString(run);
    const oop = make(`Dictionary new at: ${OWN_PRINT_STRING_CLASS} new put: 42; yourself`);

    expect(fetchEntries(run, oop, 1, 10)[0].label).toBe(OWN_PRINT_STRING);
  });

  it('cuts a key whose own printString is huge at the label’s length', () => {
    run(`| cls |
cls := Object subclass: 'JasperHugeOwnPrintString'
  instVarNames: #() classVars: #() classInstVars: #() poolDictionaries: #()
  inDictionary: UserGlobals.
cls compileMethod: 'printString ^(String new: 300000) atAllPut: $y; yourself'
  dictionaries: System myUserProfile symbolList category: 'jasper-test'.
'ok'`);
    const oop = make('Dictionary new at: JasperHugeOwnPrintString new put: 42; yourself');

    expect(fetchEntries(run, oop, 1, 10)[0].label).toBe(
      `${'y'.repeat(DEFAULT_MAX_FIELD_CHARS)}...`,
    );
  });

  it('reads a dynamic instance variable whose name holds the payload separators', () => {
    const oop = make(`Object new dynamicInstVarAt: ${awkward} asSymbol put: 7; yourself`);
    const [row] = fetchSlots(run, oop);

    expect(row.label).toBe('a\tb\nc');
    expect(row.dynamic).toBe(true);
    expect([row.value, row.className]).toEqual(['7', 'SmallInteger']);
    expect(row.index).toBe(0);
  });

  it('reads an indexed object that is not a collection by its raw slots, each writable', () => {
    const oop = make('2 raisedTo: 100');
    const rows = fetchItems(run, oop, 1, 3);

    expect(rows.map((r) => [r.label, r.index])).toEqual([
      ['[1]', 1],
      ['[2]', 2],
      ['[3]', 3],
    ]);
    rows.forEach((r, i) => {
      expect(r.value).toBe(run(`((Object _objectForOop: ${oop}) _basicAt: ${i + 1}) printString`));
    });
  });
});

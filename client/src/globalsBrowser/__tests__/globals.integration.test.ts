import { describe, it, expect, vi } from 'vitest';

// Real GCI, but stub the `vscode` module the query layer pulls in via gciLog.
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import { useIntegrationTest } from '../../__tests__/useIntegrationTest';
import { GciLibrary } from '../../gciLibrary';
import * as q from '../../browserQueries';
import { globalLookup } from '../queries/getGlobalsForDictionary';
import type { ActiveSession } from '../../sessionManager';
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
 * The Globals tab's reads against a live stone: the list of a dictionary's globals,
 * and the lookup Inspect uses to reach one of them. Only a stone can say that the
 * Smalltalk we emit compiles and answers what the tab shows.
 *
 * Every test is transient. The harness wraps each in a begin/abort pair, so the
 * globals, the fixture class and the extra symbol-list dictionary are never
 * committed. Source stays ASCII-only for the 3.6.x compiler.
 */
describe('Globals tab queries (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
  });

  const session = (): ActiveSession => testActiveSession(gci, handle);
  const exec = (code: string): string => q.executeFetchString(session(), code);

  const indexOf = (dictName: string): number =>
    parseInt(
      exec(
        `| sl | sl := System myUserProfile symbolList. ` +
          `(sl indexOf: (sl detect: [:d | d name = #'${dictName.replace(/'/g, "''")}'])) printString`,
      ),
      10,
    );

  const globalsOf = (dictName: string) =>
    q.getGlobalsForDictionary(session(), indexOf(dictName), dictName);
  const rowNamed = async (dictName: string, name: string) =>
    (await globalsOf(dictName)).find((g) => g.name === name);

  /** Puts a dictionary named `name` at the front of the symbol list, holding `JasperProbe`. */
  const addShadowDictionary = (name: string): void => {
    exec(
      `| d | d := SymbolDictionary new name: #'${name.replace(/'/g, "''")}'; yourself. ` +
        `d at: #JasperProbe put: 'shadow'. ` +
        `System myUserProfile insertDictionary: d at: 1. 'ok'`,
    );
  };

  describe("listing a dictionary's globals", () => {
    it('lists a global with its class, its OOP and its printString', async () => {
      exec(`UserGlobals at: #JasperProbe put: (Array with: 1 with: 2). 'ok'`);

      const row = await rowNamed('UserGlobals', 'JasperProbe');

      expect(row).toBeDefined();
      expect(row!.className).toBe('Array');
      expect(row!.value).toBe(exec(`(UserGlobals at: #JasperProbe) printString`));
      expect(row!.oop).toBe(exec(`(UserGlobals at: #JasperProbe) asOop printString`));
    });

    it('shows the exact OOP of a float, whose OOP is too large for a JavaScript number', async () => {
      exec(`UserGlobals at: #JasperProbe put: 1.5. 'ok'`);

      const oop = exec(`(UserGlobals at: #JasperProbe) asOop printString`);

      expect(BigInt(oop)).toBeGreaterThan(BigInt(Number.MAX_SAFE_INTEGER));
      expect((await rowNamed('UserGlobals', 'JasperProbe'))!.oop).toBe(oop);
    });

    it('keeps a printString with line breaks and tabs on its own row', async () => {
      exec(
        `UserGlobals at: #JasperMultiLine put: ('a' , (String with: Character lf) , ` +
          `'b' , (String with: Character tab) , 'c'); at: #JasperProbe put: 1. 'ok'`,
      );

      expect((await rowNamed('UserGlobals', 'JasperMultiLine'))!.value).toBe(`'a b c'`);
      expect((await rowNamed('UserGlobals', 'JasperProbe'))!.value).toBe('1');
    });

    it('leaves out classes, including a global that only refers to one', async () => {
      exec(`UserGlobals at: #JasperClassRef put: Object. 'ok'`);

      const names = (await globalsOf('Globals')).map((g) => g.name);

      expect(names).not.toContain('Object');
      expect(await rowNamed('UserGlobals', 'JasperClassRef')).toBeUndefined();
    });

    it('cuts a long printString to 120 characters and marks the cut', async () => {
      exec(
        `| s | s := String new: 200. 1 to: 200 do: [:i | s at: i put: $a]. ` +
          `UserGlobals at: #JasperLong put: s. 'ok'`,
      );

      const value = (await rowNamed('UserGlobals', 'JasperLong'))!.value;

      expect(value).toBe(`'${'a'.repeat(119)}...`);
    });

    it('prints a global only as far as the list shows', async () => {
      definePrintRecorder(exec);
      exec(`UserGlobals at: #JasperBigPrint put: ${PRINT_RECORDER_CLASS} new. 'ok'`);

      const value = (await rowNamed('UserGlobals', 'JasperBigPrint'))!.value;

      expect(value).toBe(`${'x'.repeat(120)}...`);
      expect(largestPrintLanded(exec)).toBeLessThan(130);
    });

    it('shows the print a class gives by overriding printString', async () => {
      defineOwnPrintString(exec);
      exec(`UserGlobals at: #JasperOwnPrinted put: ${OWN_PRINT_STRING_CLASS} new. 'ok'`);

      expect((await rowNamed('UserGlobals', 'JasperOwnPrinted'))!.value).toBe(OWN_PRINT_STRING);
    });

    it('shows a printString that fails as an error, and still lists the rest', async () => {
      q.compileClassDefinition(
        session(),
        `Object subclass: 'JasperBadPrint' instVarNames: #() classVars: #() ` +
          'classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals',
      );
      q.compileMethod(
        session(),
        'JasperBadPrint',
        false,
        'printing',
        `printOn: aStream self error: 'boom'`,
      );
      exec(`UserGlobals at: #JasperBad put: JasperBadPrint new; at: #JasperProbe put: 1. 'ok'`);

      const row = await rowNamed('UserGlobals', 'JasperBad');

      expect(row!.value).toMatch(/^<error: .*boom/);
      expect((await rowNamed('UserGlobals', 'JasperProbe'))!.value).toBe('1');
    });

    it('reads the named dictionary even when the index it was given has gone stale', async () => {
      exec(`UserGlobals at: #JasperProbe put: 'mine'. 'ok'`);
      const staleIndex = indexOf('UserGlobals');
      addShadowDictionary('JasperShadow');

      const rows = await q.getGlobalsForDictionary(session(), staleIndex, 'UserGlobals');

      expect(rows.find((g) => g.name === 'JasperProbe')!.value).toBe("'mine'");
    });
  });

  describe('looking up one global for Inspect', () => {
    const inspected = (dictName: string, dictIndex: number, name: string): string =>
      exec(`(${globalLookup(dictName, dictIndex, name)}) printString`);

    it("answers the global from the tab's dictionary, not a same-named one earlier in the list", async () => {
      exec(`UserGlobals at: #JasperProbe put: 'mine'. 'ok'`);
      addShadowDictionary('JasperShadow');

      expect(exec(`JasperProbe printString`)).toBe("'shadow'");
      expect(inspected('UserGlobals', indexOf('UserGlobals'), 'JasperProbe')).toBe("'mine'");
    });

    it('finds the dictionary by name when the symbol list has shifted under the tab', async () => {
      exec(`UserGlobals at: #JasperProbe put: 'mine'. 'ok'`);
      const staleIndex = indexOf('UserGlobals');
      addShadowDictionary('JasperShadow');

      expect(indexOf('UserGlobals')).toBe(staleIndex + 1);
      expect(inspected('UserGlobals', staleIndex, 'JasperProbe')).toBe("'mine'");
    });

    it('fails with a plain message when the dictionary is no longer in the symbol list', async () => {
      expect(() => inspected('JasperNoSuchDictionary', 1, 'JasperProbe')).toThrow(
        /Dictionary JasperNoSuchDictionary is no longer in the symbol list/,
      );
    });

    it('handles quotes in the dictionary and global names', async () => {
      addShadowDictionary("Jasper'Quoted");
      exec(
        `(System myUserProfile symbolList detect: [:d | d name = #'Jasper''Quoted']) ` +
          `at: #'it''s' put: 'quoted'. 'ok'`,
      );

      expect(inspected("Jasper'Quoted", indexOf("Jasper'Quoted"), "it's")).toBe("'quoted'");
      expect((await globalsOf("Jasper'Quoted")).map((g) => g.name)).toContain("it's");
    });
  });
});

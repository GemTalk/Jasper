import { describe, it, expect, vi } from 'vitest';

// Real GCI, but stub the `vscode` module the query layer pulls in via gciLog.
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import { useIntegrationTest } from '../../__tests__/useIntegrationTest';
import { GciLibrary } from '../../gciLibrary';
import * as q from '../../browserQueries';
import type { ActiveSession } from '../../sessionManager';
import { testActiveSession } from '../../__tests__/testActiveSession';
import { classInspectTarget, dictionaryInspectTarget, methodInspectTarget } from '../inspectTarget';

/**
 * What Inspect on an Explorer row evaluates, against a live stone: only a stone can say
 * the Smalltalk compiles and answers the object the row shows. Every test is transient
 * (the harness aborts after each), and source stays ASCII-only for the 3.6.x compiler.
 */
describe('Inspect from the Explorer (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
  });

  const session = (): ActiveSession => testActiveSession(gci, handle);
  const exec = (code: string): string => q.executeFetchString(session(), code);
  const isSame = (code: string, expected: string): string =>
    exec(`((${code}) == (${expected})) printString`);

  const indexOf = (dictName: string): number =>
    parseInt(
      exec(
        `| sl | sl := System myUserProfile symbolList. ` +
          `(sl indexOf: (sl detect: [:d | d name = #'${dictName}'])) printString`,
      ),
      10,
    );

  /** Puts a dictionary named `name` at the front of the symbol list, holding `Object` as a String. */
  const addShadowDictionary = (name: string): void => {
    exec(
      `| d | d := SymbolDictionary new name: #'${name}'; yourself. ` +
        `d at: #Object put: 'shadow'. ` +
        `System myUserProfile insertDictionary: d at: 1. 'ok'`,
    );
  };

  const defineProbeClass = (): void => {
    q.compileClassDefinition(
      session(),
      `Object subclass: 'JasperInspectProbe' instVarNames: #() classVars: #() ` +
        'classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals',
    );
    q.compileMethod(session(), 'JasperInspectProbe', false, 'accessing', 'probe ^1');
    q.compileMethod(session(), 'JasperInspectProbe', true, 'accessing', 'probe ^2');
  };

  it('inspects the dictionary in the row, by its place in the symbol list', () => {
    const { code } = dictionaryInspectTarget('UserGlobals', indexOf('UserGlobals'));

    expect(isSame(code, 'UserGlobals')).toBe('true');
  });

  it("inspects the class held in the row's dictionary, not a same-named global earlier in the list", () => {
    addShadowDictionary('JasperShadow');

    const { code } = classInspectTarget('Object', indexOf('Globals'), 'Globals');

    expect(isSame(code, 'Globals at: #Object')).toBe('true');
  });

  it('looks up two different objects for same-named classes in two dictionaries', () => {
    exec(
      `| d | d := SymbolDictionary new name: #'JasperOther'; yourself. ` +
        `System myUserProfile insertDictionary: d at: 1. 'ok'`,
    );
    q.compileClassDefinition(
      session(),
      `Object subclass: 'JasperTwin' instVarNames: #() classVars: #() ` +
        'classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals',
    );
    q.compileClassDefinition(
      session(),
      `Array subclass: 'JasperTwin' instVarNames: #() classVars: #() ` +
        'classInstVars: #() poolDictionaries: #() inDictionary: JasperOther',
    );
    const inUserGlobals = classInspectTarget('JasperTwin', indexOf('UserGlobals'), 'UserGlobals');
    const inOther = classInspectTarget('JasperTwin', indexOf('JasperOther'), 'JasperOther');

    const oops = [inUserGlobals, inOther].map((t) => exec(`(${t.code}) asOop printString`));

    expect(oops[0]).not.toBe(oops[1]);
    expect(isSame(inOther.code, 'JasperOther at: #JasperTwin')).toBe('true');
    expect(inUserGlobals.label).not.toBe(inOther.label);
  });

  it('inspects the method on the side of the class the row is on', () => {
    defineProbeClass();
    const dict = indexOf('UserGlobals');

    const instanceSide = methodInspectTarget(
      'JasperInspectProbe',
      dict,
      'UserGlobals',
      false,
      'probe',
    );
    const classSide = methodInspectTarget('JasperInspectProbe', dict, 'UserGlobals', true, 'probe');

    expect(isSame(instanceSide.code, 'JasperInspectProbe compiledMethodAt: #probe')).toBe('true');
    expect(isSame(classSide.code, 'JasperInspectProbe class compiledMethodAt: #probe')).toBe(
      'true',
    );
  });

  it('says a class removed since the pane was drawn is gone, rather than inspecting nil', () => {
    const { code } = classInspectTarget('JasperNoSuchClass', indexOf('UserGlobals'), 'UserGlobals');

    expect(exec(`[${code}. 'answered'] on: Error do: [:e | e messageText]`)).toBe(
      'No class named JasperNoSuchClass is in that dictionary any more',
    );
  });
});

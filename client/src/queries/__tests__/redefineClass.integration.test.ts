import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import { useIntegrationTest } from '../../__tests__/useIntegrationTest';
import { GciLibrary } from '../../gciLibrary';
import * as q from '../../browserQueries';
import type { ActiveSession } from '../../sessionManager';
import { testActiveSession } from '../../__tests__/testActiveSession';
import { redefineClass } from '../redefineClass';
import { saveClassDefinition, savedClassDefinitionText } from '../saveClassDefinition';
import {
  applyClassSlotOps,
  captureClassSlots,
  getClassDefinitionPairs,
  newStashKey,
} from '../../undo/queries/classSlotQueries';

import { planClassReversal } from '../../undo/classSlotPlan';

/**
 * Saving a class definition that changes the class's shape, on a stone without the refactoring
 * engine: nothing here needs it. Ungated for that reason. The harness aborts each test, so
 * nothing is committed. ASCII-only Smalltalk for the 3.6.x matrix.
 */
describe('saving a class definition that changes its shape (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
  });

  const session = (): ActiveSession => testActiveSession(gci, handle);
  const exec = (code: string): string => q.executeFetchString(session(), code);

  const CLS = 'JfpRedefAccount';
  const SUB = 'JfpRedefSavings';
  const SUBSUB = 'JfpRedefIsa';
  const DICT = 'UserGlobals';

  const definition = (name: string, sup: string, ivars: string, classVars = ''): string =>
    `${sup} subclass: '${name}' instVarNames: #(${ivars}) classVars: #(${classVars}) ` +
    `classInstVars: #() poolDictionaries: #() inDictionary: ${DICT}`;

  const define = (name: string, sup: string, ivars: string, classVars = ''): void => {
    q.compileClassDefinition(session(), definition(name, sup, ivars, classVars));
  };

  const compile = (name: string, source: string, category = 'accessing', meta = false): void => {
    q.compileMethod(session(), name, meta, category, source, 0, DICT);
  };

  const ask = (expr: string): string => exec(`(${expr}) printString`);

  /** The account class with `balance` and a method on each side, plus a subclass chain. */
  const defineHierarchy = (): void => {
    define(CLS, 'Object', 'balance');
    compile(CLS, 'balance\n  ^ balance', 'reading');
    compile(CLS, 'deposit: n\n  balance := (balance ifNil: [0]) + n', 'writing');
    compile(CLS, 'kind\n  ^ #account');
    compile(CLS, 'open\n  ^ self new', 'instance creation', true);
    define(SUB, CLS, 'rate', 'Floor');
    compile(SUB, 'rate\n  ^ rate', 'reading');
    compile(SUB, 'setFloor\n  Floor := 7', 'setup', true);
    compile(SUB, 'floor\n  ^ Floor', 'setup', true);
    exec(
      `${SUB} setFloor. ${SUB} comment: 'a savings account'. ${SUB} category: 'Jfp-Savings'. 'ok'`,
    );
    define(SUBSUB, SUB, '');
    compile(SUBSUB, 'tax\n  ^ 0', 'reading');
  };

  it('keeps every method of the class on both sides, in the same categories', () => {
    defineHierarchy();
    const result = redefineClass(exec, definition(CLS, 'Object', 'balance owner'), CLS, DICT);

    expect(result.newVersion).toBe(true);
    expect(result.notCopied).toEqual([]);
    expect(ask(`${CLS} classHistory size`)).toBe('2');
    expect(ask(`${CLS} selectors asSortedCollection asArray`)).toContain("#'deposit:'");
    expect(ask(`${CLS} categoryOfSelector: #deposit:`)).toBe("#'writing'");
    expect(ask(`${CLS} class categoryOfSelector: #open`)).toBe("#'instance creation'");
    expect(ask(`(${CLS} new deposit: 5; yourself) balance`)).toBe('5');
  });

  it('keeps the methods and subclasses when saved from its source alone, as the MCP tools save it', () => {
    defineHierarchy();

    const saved = saveClassDefinition(exec, definition(CLS, 'Object', 'owner'));

    expect(ask(`${CLS} instVarNames`)).toBe("anArray( #'owner')");
    expect(ask(`(${CLS} includesSelector: #kind) & (${CLS} class includesSelector: #open)`)).toBe(
      'true',
    );
    expect(ask(`${SUB} superclass == ${CLS}`)).toBe('true');
    expect(savedClassDefinitionText(saved)).toContain(
      `${CLS}>>balance (undefined symbol: balance)`,
    );
  });

  it('copies a method the compiler only warns about, and keeps going', () => {
    defineHierarchy();
    compile(CLS, 'sum: c\n  ^ c inject: 0 into: [:acc :each | acc + each]');
    compile(CLS, 'spare\n  | unused |\n  ^ 1');
    const result = redefineClass(exec, definition(CLS, 'Object', 'balance each'), CLS, DICT);

    expect(result.notCopied).toEqual([]);
    expect(ask(`${CLS} new sum: #(1 2)`)).toBe('3');
    expect(ask(`${CLS} new spare`)).toBe('1');
    expect(result.reversionedSubclasses.map((s) => s.slot.className)).toEqual([SUB, SUBSUB]);
  });

  it('reports a method that no longer compiles, by name, instead of dropping it silently', () => {
    defineHierarchy();
    const result = redefineClass(exec, definition(CLS, 'Object', 'owner'), CLS, DICT);

    expect(result.notCopied.map((m) => `${m.className}>>${m.selector}`).sort()).toEqual([
      `${CLS}>>balance`,
      `${CLS}>>deposit:`,
    ]);
    const balance = result.notCopied.find((m) => m.selector === 'balance');
    expect(balance?.reason).toBe('undefined symbol: balance');
    expect(balance?.source).toBe('balance\n  ^ balance');
    expect(balance?.offset).toBe('balance\n  ^ balance'.indexOf('^ balance') + 3);
    expect(result.oldDefinition).toContain('instVarNames: #( balance)');
    expect(result.newDefinition).toContain('instVarNames: #( owner)');
    expect(ask(`${CLS} includesSelector: #kind`)).toBe('true');
  });

  it('gives every subclass, at every depth, a new version under the new class, with its methods', () => {
    defineHierarchy();
    const result = redefineClass(exec, definition(CLS, 'Object', 'balance owner'), CLS, DICT);

    expect(result.reversionedSubclasses.map((s) => s.slot.className)).toEqual([SUB, SUBSUB]);
    expect(ask(`${SUB} superclass == ${CLS}`)).toBe('true');
    expect(ask(`${SUBSUB} superclass == ${SUB}`)).toBe('true');
    expect(ask(`${SUB} allInstVarNames`)).toBe("anArray( #'balance', #'owner', #'rate')");
    expect(ask(`${SUB} categoryOfSelector: #rate`)).toBe("#'reading'");
    expect(ask(`${SUBSUB} new tax`)).toBe('0');
  });

  it('reports a current subclass bound only under another name, instead of skipping it silently', () => {
    defineHierarchy();
    exec(`${DICT} at: #JfpRedefAlias put: ${SUB}. ${DICT} removeKey: #${SUB}. 'ok'`);
    const result = redefineClass(exec, definition(CLS, 'Object', 'balance owner'), CLS, DICT);

    expect(result.reversionedSubclasses).toEqual([]);
    expect(result.notReversioned).toEqual([
      { className: SUB, reason: 'not bound under its own name in your symbol list' },
    ]);
  });

  it("keeps a subclass's class-variable values, comment and class category", () => {
    defineHierarchy();
    redefineClass(exec, definition(CLS, 'Object', 'balance owner'), CLS, DICT);

    expect(ask(`${SUB} floor`)).toBe('7');
    expect(ask(`${SUB} _extraDictAt: #comment`)).toBe("'a savings account'");
    expect(ask(`${SUB} category`)).toBe("'Jfp-Savings'");
    expect(ask(`${SUBSUB} _extraDictAt: #comment`)).toBe('nil');
  });

  it('reports a subclass method that names an instance variable the class no longer has', () => {
    defineHierarchy();
    compile(SUB, 'doubled\n  ^ balance * 2');
    const result = redefineClass(exec, definition(CLS, 'Object', 'owner'), CLS, DICT);

    expect(result.notCopied).toContainEqual(
      expect.objectContaining({ className: SUB, isMeta: false, selector: 'doubled' }),
    );
  });

  it('changes nothing when the save keeps the same shape', () => {
    defineHierarchy();
    const result = redefineClass(exec, definition(CLS, 'Object', 'balance'), CLS, DICT);

    expect(result).toEqual({
      className: CLS,
      newVersion: false,
      oldDefinition: '',
      newDefinition: '',
      reversionedSubclasses: [],
      notCopied: [],
      notReversioned: [],
    });
    expect(ask(`${SUB} classHistory size`)).toBe('1');
  });

  it('creates a class that did not exist, with nothing to copy', () => {
    const result = redefineClass(exec, definition(CLS, 'Object', 'balance'), CLS, DICT);
    expect(result.className).toBe(CLS);
    expect(result.newVersion).toBe(false);
  });

  it('leaves an older version of a subclass alone, so it is not rebound over the current one', () => {
    defineHierarchy();
    define(SUB, CLS, 'rate interest', 'Floor'); // the old SUB version still hangs off CLS
    const result = redefineClass(exec, definition(CLS, 'Object', 'balance owner'), CLS, DICT);

    expect(result.reversionedSubclasses.map((s) => s.slot.className)).toEqual([SUB]);
    expect(ask(`${SUB} allInstVarNames`)).toBe(
      "anArray( #'balance', #'owner', #'rate', #'interest')",
    );
  });

  it("holds each subclass's earlier version for Revert, and reports what it was", () => {
    defineHierarchy();
    const earlierSub = captureClassSlots(exec, [{ dict: DICT, className: SUB }])[0];
    const result = redefineClass(
      exec,
      definition(CLS, 'Object', 'balance owner'),
      CLS,
      DICT,
      'JfpRedefStash',
    );

    const [savings] = result.reversionedSubclasses;
    expect(savings.stashKey).toBe('JfpRedefStash_s1');
    expect(savings.before).toEqual(earlierSub);
    expect(ask(`(SessionTemps current at: #JfpRedefStash_s1) asOop printString`)).toBe(
      `'${earlierSub.oop}'`,
    );
  });

  it('can be reverted, putting the class and all its subclasses back as they were', () => {
    defineHierarchy();
    const rootKey = newStashKey(1);
    const rootSlot = { dict: DICT, className: CLS };
    const [rootBefore] = captureClassSlots(exec, [rootSlot], [rootKey]);

    const result = redefineClass(
      exec,
      definition(CLS, 'Object', 'balance owner'),
      CLS,
      DICT,
      'JfpRedefStash',
    );
    const subs = result.reversionedSubclasses;
    const slots = [rootSlot, ...subs.map((s) => s.slot)];
    const before = [rootBefore, ...subs.map((s) => s.before)];
    const keys = [rootKey, ...subs.map((s) => s.stashKey)];
    const after = captureClassSlots(exec, slots);
    const ops = planClassReversal(slots, before, after, keys, after);
    const results = applyClassSlotOps(exec, ops);

    expect(results.every((r) => r.error === null)).toBe(true);
    expect(captureClassSlots(exec, slots)).toEqual(before);
    expect(ask(`${SUBSUB} superclass superclass allInstVarNames`)).toBe("anArray( #'balance')");
    // The versions the save made are gone from each history, not left beside the restored one.
    for (const name of [CLS, SUB, SUBSUB]) expect(ask(`${name} classHistory size`)).toBe('1');
  });

  it('names a method fixed or edited on the new version as something Revert would lose', () => {
    defineHierarchy();
    const rootKey = newStashKey(1);
    const rootSlot = { dict: DICT, className: CLS };
    captureClassSlots(exec, [rootSlot], [rootKey]);
    redefineClass(exec, definition(CLS, 'Object', 'balance owner'), CLS, DICT);
    compile(CLS, 'kind\n  ^ #savingsAccount'); // edited after the save
    compile(CLS, 'owner\n  ^ owner'); // added after the save

    const [pair] = getClassDefinitionPairs(exec, [rootSlot], [rootKey]);

    expect(pair.changed.sort()).toEqual(['kind', 'owner']);
  });

  it("leaves someone else's later version in the history when Revert removes the save's own", () => {
    defineHierarchy();
    const rootKey = newStashKey(1);
    const slots = [{ dict: DICT, className: CLS }];
    const before = captureClassSlots(exec, slots, [rootKey]);
    redefineClass(exec, definition(CLS, 'Object', 'balance owner'), CLS, DICT);
    const after = captureClassSlots(exec, slots);
    define(CLS, 'Object', 'balance owner extra'); // somebody else's change
    const theirs = captureClassSlots(exec, slots)[0].oop;

    applyClassSlotOps(
      exec,
      planClassReversal(slots, before, captureClassSlots(exec, slots), [rootKey], after),
    );

    const history = ask(`${CLS} classHistory collect: [:v | v asOop printString]`);
    expect(history).toContain(`'${theirs}'`);
    expect(history).not.toContain(`'${after[0].oop}'`);
  });
});

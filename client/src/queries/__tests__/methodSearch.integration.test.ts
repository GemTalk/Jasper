// Integration tests for the method-search queries against a live stone, over the release matrix.
// Base-image reflection only — no server plugin — so they run in both the bare and plugin CI passes.
//
// Two suites, each guarding a case where the generated Smalltalk compiled and ran but the ENGINE
// API underneath it did not mean what the query assumed. A unit test that asserts on the generated
// string cannot catch that; only a live stone can.
//
//   - literalSymbolReferencesAsync: searching the Literals scope for a *symbol* returned methods that
//     only SEND the selector, never using it as a data literal — so their source doesn't contain
//     the symbol at all. The reproduction case is `#not`: `ClassOrganizer sendersOf: #not` reports
//     0 senders while `referencesToLiteral: #not` reports hundreds (the selector still sits in each
//     method's literal frame), so the "literal refs MINUS senders" heuristic subtracted nothing and
//     every `x not` method leaked in as a bogus literal hit.
//
//   - hierarchyImplementorsOf: the walk asked `includesSelector:` plus a bare `compiledMethodAt:`,
//     both of which answer for environment 0 whatever environment the caller asked about — so an
//     implementor compiled only into a higher environment was invisible, and a sweep over
//     0..maxEnvironment re-collected the same environment-0 answer once per environment.
import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import { useIntegrationTest } from '../../__tests__/useIntegrationTest';
import { GciLibrary } from '../../gciLibrary';
import * as q from '../../browserQueries';
import { nbQueryExecutorUsing } from '../../browserQueries';
import { dedupeMethodResults, literalSymbolReferencesAsync } from '../methodSearch';
import type { ActiveSession } from '../../sessionManager';
import { testActiveSession } from '../../__tests__/testActiveSession';

describe('finding methods that use a symbol literal (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
  });

  const session = (): ActiveSession => testActiveSession(gci, handle);

  const CLS = 'SymbolLiteralDemo';

  // A transient fixture (rolled back by the harness's abort). One method uses `#not` as a genuine
  // DATA literal; the other only SENDS `not`. Selector spellings are unique to the fixture.
  const defineFixture = (): void => {
    q.compileClassDefinition(
      session(),
      `Object subclass: '${CLS}' instVarNames: #() classVars: #() ` +
        'classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals',
    );
    const m = (src: string): void => {
      q.compileMethod(session(), CLS, false, 'accessing', src);
    };
    m('usesNotAsLiteral\n\t^Array with: #not'); // #not is a data literal — source contains "#not"
    m('onlySendsNot: aFlag\n\t^aFlag not'); // sends not to a variable — source has "not", never "#not"
  };

  it('returns methods that use the symbol as a data literal, not ones that merely send it', async () => {
    defineFixture();

    const rows = await literalSymbolReferencesAsync(nbQueryExecutorUsing(session()), '#not');
    const fixtureRow = (selector: string) =>
      rows.find((r) => r.className === CLS && !r.isMeta && r.selector === selector);

    expect(fixtureRow('usesNotAsLiteral')).toBeDefined();
    expect(fixtureRow('onlySendsNot:')).toBeUndefined();
  });
});

// Senders of a LIST of selectors walks the image once, testing each method against the whole set,
// where `ClassOrganizer>>sendersOf:` walks it once per selector. The walk is our own Smalltalk, so
// what is pinned is that it answers exactly what asking for each selector in turn answers --
// including the two kinds `sendersOf:` treats specially: optimized selectors (`_isArray`),
// found through literal references, and `not`, which the method's selector pool can list
// where `sendersOf:` does not report it (3.7.5 reports no senders of `not` at all).
describe('sendersOf a list of selectors (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
  });

  const session = (): ActiveSession => testActiveSession(gci, handle);

  const CLS = 'SendersListDemo';

  // A transient fixture (rolled back by the harness's abort). Selector spellings are unique to it.
  const defineFixture = (): void => {
    q.compileClassDefinition(
      session(),
      `Object subclass: '${CLS}' instVarNames: #() classVars: #() ` +
        'classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals',
    );
    const m = (src: string, isMeta = false, env = 0): void => {
      q.compileMethod(session(), CLS, isMeta, 'accessing', src, env);
    };
    m('sendsAlpha\n\t^self slAlpha');
    m('sendsBetaInBlock\n\t^#(1) collect: [:x | x slBeta]');
    m('sendsBoth\n\tself slAlpha.\n\t^self slBeta');
    m('sendsGamma\n\t^self slGamma', true);
    m('namesAlphaAsData\n\t^#slAlpha');
    m('namesAlphaInComment\n\t"self slAlpha"\n\t^0');
    m('sendsDeltaInEnvOne\n\t^self slDelta', false, 1);
  };

  const key = (r: {
    className: string;
    isMeta: boolean;
    selector: string;
    environmentId: number;
  }) => `${r.className}${r.isMeta ? ' class' : ''}>>${r.selector}@${r.environmentId}`;

  const fixtureSenders = (selectors: string[], env = 0): string[] =>
    q
      .sendersOf(session(), selectors, env)
      .filter((r) => r.className === CLS)
      .map(key)
      .sort();

  it('finds every method that sends any of the selectors, each once', () => {
    defineFixture();

    expect(fixtureSenders(['slAlpha', 'slBeta', 'slGamma'])).toEqual([
      `${CLS} class>>sendsGamma@0`,
      `${CLS}>>sendsAlpha@0`,
      `${CLS}>>sendsBetaInBlock@0`,
      `${CLS}>>sendsBoth@0`,
    ]);
  });

  it('finds the senders compiled into the environment it was asked about', () => {
    defineFixture();

    expect(fixtureSenders(['slDelta', 'slAlpha'], 1)).toEqual([`${CLS}>>sendsDeltaInEnvOne@1`]);
    expect(fixtureSenders(['slDelta', 'slAlpha'], 0)).not.toContain(`${CLS}>>sendsDeltaInEnvOne@1`);
  });

  // Base-image selectors with few senders, so neither answer reaches the result cap.
  const MIXED = ['slAlpha', 'slBeta', 'basicAt:', 'perform:', 'not', '_isArray'];

  it.each([0, 1])(
    'answers the same methods as asking for each selector in turn, in environment %i',
    (env) => {
      defineFixture();

      const one = (s: string) => q.sendersOf(session(), s, env);
      const eachInTurn = [...new Set(MIXED.flatMap((s) => one(s).map(key)))].sort();
      const together = q.sendersOf(session(), MIXED, env).map(key).sort();

      expect(eachInTurn.length).toBeLessThan(500);
      expect(together).toEqual(eachInTurn);
    },
  );
});

describe('hierarchyImplementorsOf (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
  });

  const session = (): ActiveSession => testActiveSession(gci, handle);

  const BASE = 'HierEnvDemoBase';
  const MIDDLE = 'HierEnvDemoMiddle';
  const UPPER = 'HierEnvDemoUpper';
  const LEAF = 'HierEnvDemoLeaf';
  const SEL = 'hedValue';
  const META_SEL = 'hedClassValue';

  // A four-deep transient chain (rolled back by the harness's abort) implementing the SAME
  // selector on four classes across THREE environments — one distinct class per
  // (direction, environment) pair:
  //
  //   HierEnvDemoBase        hedValue in environment 0   <- pivot for 'down'
  //     HierEnvDemoMiddle    hedValue in environment 1
  //       HierEnvDemoUpper   hedValue in environment 2
  //         HierEnvDemoLeaf  hedValue in environment 0   <- pivot for 'up'
  //
  // Three environments rather than one is what lets these tests fail the old behavior. When every
  // environment answered environment 0, each pass of a sweep returned the SAME class — so a fixture
  // holding a single implementor would still have looked correct at environment 0, and a fixture
  // holding one implementor per environment is the smallest one whose answers differ per pass.
  //
  // 'up' starts at the pivot's SUPERCLASS and 'down' walks allSubclasses, so each pivot's own
  // implementation lies outside its own walk — which is why both ends can carry an environment-0
  // method without either direction's test seeing it.
  const defineFixture = (): void => {
    const subclass = (superName: string, name: string): void => {
      q.compileClassDefinition(
        session(),
        `${superName} subclass: '${name}' instVarNames: #() classVars: #() ` +
          'classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals',
      );
    };
    subclass('Object', BASE);
    subclass(BASE, MIDDLE);
    subclass(MIDDLE, UPPER);
    subclass(UPPER, LEAF);

    const m = (cls: string, isMeta: boolean, src: string, env: number): void => {
      q.compileMethod(session(), cls, isMeta, 'accessing', src, env);
    };
    m(BASE, false, `${SEL}\n\t^'base'`, 0);
    m(MIDDLE, false, `${SEL}\n\t^'middle'`, 1);
    m(UPPER, false, `${SEL}\n\t^'upper'`, 2);
    m(LEAF, false, `${SEL}\n\t^'leaf'`, 0);
    // Class side, environment 1 only. The walk's `sub class` / `class class` branch is separately
    // generated Smalltalk, so it can carry the same environment bug on its own.
    m(MIDDLE, true, `${META_SEL}\n\t^'middle class'`, 1);
  };

  const dictIndex = (): number => q.getDictionaryNames(session()).indexOf('UserGlobals') + 1;

  const implementors = (
    className: string,
    direction: 'up' | 'down',
    environmentId: number,
    isMeta = false,
    selector = SEL,
  ) =>
    q.hierarchyImplementorsOf(
      session(),
      dictIndex(),
      className,
      selector,
      isMeta,
      direction,
      environmentId,
    );

  // Class names of the implementors found, having first asserted that every row carries the
  // environment it was asked for. That stamp is part of a row's identity for
  // dedupeMethodResults, and is what opens the method that was actually found.
  const classesFound = (...args: Parameters<typeof implementors>): string[] => {
    const rows = implementors(...args);
    for (const r of rows) expect(r.environmentId).toBe(args[2]);
    return rows.map((r) => r.className);
  };

  it('walks up to the implementor compiled in each environment', () => {
    defineFixture();

    expect(classesFound(LEAF, 'up', 0)).toEqual([BASE]);
    expect(classesFound(LEAF, 'up', 1)).toEqual([MIDDLE]);
    expect(classesFound(LEAF, 'up', 2)).toEqual([UPPER]);
  });

  it('walks down to the implementor compiled in each environment', () => {
    defineFixture();

    expect(classesFound(BASE, 'down', 0)).toEqual([LEAF]);
    expect(classesFound(BASE, 'down', 1)).toEqual([MIDDLE]);
    expect(classesFound(BASE, 'down', 2)).toEqual([UPPER]);
  });

  it('collects class-side implementors in the environment they were compiled into', () => {
    defineFixture();

    expect(classesFound(LEAF, 'up', 1, true, META_SEL)).toEqual([MIDDLE]);
    expect(classesFound(BASE, 'down', 1, true, META_SEL)).toEqual([MIDDLE]);
    // Compiled into environment 1 only, so environment 0 must answer nothing rather than
    // falling back to it.
    expect(classesFound(LEAF, 'up', 0, true, META_SEL)).toEqual([]);
    expect(classesFound(BASE, 'down', 0, true, META_SEL)).toEqual([]);
  });

  it('returns a row naming the class, side, category and environment it was found in', () => {
    defineFixture();

    expect(implementors(LEAF, 'up', 2)).toEqual([
      {
        dictName: 'UserGlobals',
        className: UPPER,
        isMeta: false,
        selector: SEL,
        category: 'accessing',
        environmentId: 2,
      },
    ]);
  });

  it('answers each implementor exactly once across a 0..maxEnvironment sweep', () => {
    defineFixture();

    // What the gemstone.hierarchyImplementorsOf command does: one query per environment, then
    // dedupe. The old walk made this sweep answer the environment-0 implementor three times,
    // stamped 0, 1 and 2 — three rows dedupeMethodResults could not fold together because it
    // keys on the environment, two of which opened nothing.
    const sweep = (className: string, direction: 'up' | 'down') =>
      dedupeMethodResults([0, 1, 2].flatMap((env) => implementors(className, direction, env)))
        .map((r) => `${r.className}@${r.environmentId}`)
        .sort();

    expect(sweep(LEAF, 'up')).toEqual([`${BASE}@0`, `${MIDDLE}@1`, `${UPPER}@2`]);
    expect(sweep(BASE, 'down')).toEqual([`${LEAF}@0`, `${MIDDLE}@1`, `${UPPER}@2`]);
  });
});

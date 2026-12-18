import { beforeAll, describe, it, expect, vi, type TestContext } from 'vitest';
vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import * as fs from 'fs';
import * as path from 'path';
import { useIntegrationTest } from './useIntegrationTest';
import { testActiveSession } from './testActiveSession';
import { knownGemStoneBugs, skipForKnownGemStoneBug } from './knownGemStoneBugs';
import { GciLibrary } from '../gciLibrary';
import { executeFetchString } from '../browserQueries';
import type { ActiveSession } from '../sessionManager';
import { textExpression } from '../queries/util';

/**
 * Format Document must change only layout. The language server's own check compares tokens; this
 * asks the GemStone compiler, which is the definition of "the same code": each formatted method
 * must compile to the same bytecodes and literals as its original.
 *
 * The pairs come from the server's formatter corpus (`test-fixtures/formatterPairs.json`, kept in
 * step with the formatter by `server/src/services/__tests__/formatterCorpus.test.ts`). Nothing is
 * installed: each method is compiled into a throwaway method dictionary.
 */

type Pair = { name: string; original: string; formatted: string };

const PAIRS: Pair[] = (
  JSON.parse(
    fs.readFileSync(
      path.resolve(__dirname, '..', '..', '..', 'test-fixtures', 'formatterPairs.json'),
      'utf8',
    ),
  ) as { pairs: Pair[] }
).pairs;

const PSEUDO_VARIABLES = new Set([
  'self',
  'super',
  'true',
  'false',
  'nil',
  'thisContext',
  '_remoteNil',
]);

/**
 * Every name in the source, so the methods compile outside their own class: an instance variable
 * or a global the stone lacks resolves to a throwaway global of that name, the same way in both.
 */
function namesIn(source: string): string[] {
  const names = new Set(source.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []);
  return [...names].filter((n) => !PSEUDO_VARIABLES.has(n));
}

/**
 * Smalltalk answering `same`, `different`, or why a version didn't compile. A method's
 * `debugInfo` (its source and where each statement sits in it) is left out, since layout changes
 * it; the header, selector, bytecodes and literals are compared, blocks by their own compiled
 * method, literals by class as well as value, since `1.0 = 1`.
 */
function compareCompiled(pair: Pair): string {
  return `| dict syms compile sameLit sameMethod a b |
dict := SymbolDictionary new.
#(${namesIn(pair.original)
    .map((n) => `#${n}`)
    .join(' ')}) do: [:n | dict at: n put: nil].
syms := SymbolList new.
syms add: dict; addAll: System myUserProfile symbolList.
compile := [:src | [Object compileMethod: src dictionaries: syms category: #formatterCheck
    intoMethodDict: GsMethodDictionary new intoCategories: GsMethodDictionary new environmentId: 0]
  on: Error do: [:e | e return: e messageText]].
sameLit := nil.
sameLit := [:x :y | x class == y class and: [
  (x isKindOf: Array)
    ifTrue: [x size = y size and: [| ok | ok := true.
      1 to: x size do: [:i | ok := ok and: [sameLit value: (x at: i) value: (y at: i)]]. ok]]
    ifFalse: [x = y]]].
sameMethod := nil.
sameMethod := [:m :n | | ok |
  ok := m size = n size and: [(m instVarAt: 1) = (n instVarAt: 1) and: [m selector == n selector]].
  ok ifTrue: [1 to: m size do: [:i | | x y |
    x := m at: i. y := n at: i.
    ok := ok and: [(x isKindOf: ExecBlock)
      ifTrue: [(y isKindOf: ExecBlock) and: [sameMethod value: x method value: y method]]
      ifFalse: [(x isKindOf: GsNMethod)
        ifTrue: [(y isKindOf: GsNMethod) and: [sameMethod value: x value: y]]
        ifFalse: [sameLit value: x value: y]]]]].
  ok].
a := compile value: ${textExpression(pair.original)}.
b := compile value: ${textExpression(pair.formatted)}.
a isString
  ifTrue: ['the original did not compile: ', a]
  ifFalse: [b isString
    ifTrue: ['the formatted method did not compile: ', b]
    ifFalse: [(sameMethod value: a value: b) ifTrue: ['same'] ifFalse: ['different']]]`;
}

const PRIMITIVE = /<\s*(protected\s+|unprotected\s+)?primitive:/;
const PRIMITIVE_PAIRS = PAIRS.filter((p) => PRIMITIVE.test(p.original));
const PLAIN_PAIRS = PAIRS.filter((p) => !PRIMITIVE_PAIRS.includes(p));

function isAscii(text: string): boolean {
  return [...text].every((c) => (c.codePointAt(0) as number) < 128);
}

function expectSameCode(session: ActiveSession, pair: Pair, ctx: TestContext): void {
  if (!isAscii(pair.original)) {
    skipForKnownGemStoneBug(knownGemStoneBugs.nonAsciiSourceCompile, ctx, session);
  }
  expect(executeFetchString(session, compareCompiled(pair))).toBe('same');
}

describe('a formatted method compiles to the same code as its original (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((ctx) => {
    gci = ctx.gciLibrary;
    handle = ctx.session;
  });
  const session = (): ActiveSession => testActiveSession(gci, handle);

  it('has pairs to check', () => {
    expect(PLAIN_PAIRS.length).toBeGreaterThan(0);
  });

  it.for(PLAIN_PAIRS.map((p) => [p.name, p] as const))('%s', ([, pair], ctx) => {
    expectSameCode(session(), pair, ctx);
  });

  it('tells apart methods that compile differently', () => {
    const changed = (original: string, formatted: string): string =>
      executeFetchString(session(), compareCompiled({ name: '', original, formatted }));
    expect(changed('foo ^1 + (2 * 3)', 'foo ^1 + 2 * 3')).toBe('different');
    expect(changed('foo ^#(#a 1.0)', "foo ^#('a' 1)")).toBe('different');
    expect(changed('foo ^#(#(1 2) 3)', 'foo ^#(#(1 2 3))')).toBe('different');
    expect(changed('foo ^[:x | x + 1]', 'foo ^[:x | x + 2]')).toBe('different');
    expect(changed('foo ^[:x | x + 1]', 'foo\n  "c"\n  ^[:x |\n    x + 1.\n  ]')).toBe('same');
  });
});

describe('a formatted primitive method compiles to the same code as its original (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  let login: (options?: { user?: string }) => void;
  // login() keeps the session before it, so the SystemUser login is a second one.
  useIntegrationTest(
    (ctx) => {
      gci = ctx.gciLibrary;
      handle = ctx.session;
      login = ctx.login;
    },
    { sessions: 2 },
  );
  const session = (): ActiveSession => testActiveSession(gci, handle);

  // Compiling a primitive needs the CompilePrimitives privilege, which the usual test user lacks.
  beforeAll(() => {
    login({ user: 'SystemUser' });
  });

  it('has primitive pairs to check', () => {
    expect(PRIMITIVE_PAIRS.length).toBeGreaterThan(0);
  });

  it('logs in as SystemUser, who may compile primitives', () => {
    expect(executeFetchString(session(), 'System myUserProfile userId')).toBe('SystemUser');
  });

  it.for(PRIMITIVE_PAIRS.map((p) => [p.name, p] as const))('%s', ([, pair], ctx) => {
    expectSameCode(session(), pair, ctx);
  });
});

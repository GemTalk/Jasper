// What points at an object, as the stone answers it: the classes, their counts, the one object
// of a class that has only one, and the refusals. Only the stone can say the picture is true.
// Fixtures are never committed; the harness aborts after each test.
import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => import('../../../__mocks__/vscode.js'));

import { useIntegrationTest } from '../../../__tests__/useIntegrationTest';
import { GciLibrary } from '../../../gciLibrary';
import { executeFetchString, nbQueryExecutorUsing } from '../../../browserQueries';
import { testActiveSession } from '../../../__tests__/testActiveSession';
import { pathToRoot, referrerCollection, referrerObjects, referrers } from '../referrers';

describe('what points at an object (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
  });

  const exec = (code: string): string => executeFetchString(testActiveSession(gci, handle), code);
  const nb = () => nbQueryExecutorUsing(testActiveSession(gci, handle));
  const oopOf = (expression: string): bigint =>
    BigInt(exec(`${expression} asOop printString`).trim());

  it('answers each class whose instances point at the object, with a count, the biggest first', async () => {
    const result = await referrers(nb(), oopOf('(Globals at: #Array)'));

    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') return;
    expect(result.groups.length).toBeGreaterThan(0);
    expect(
      result.groups.every((g) => g.referrerClass !== '' && /^\d+$/.test(g.referrerClassOop)),
    ).toBe(true);
    const counts = result.groups.map((g) => g.count);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
  });

  it('names the one object of a class that has only one, and none for a class with more', async () => {
    const result = await referrers(nb(), oopOf('(Globals at: #Array)'));

    if (result.kind !== 'ok') throw new Error(result.kind);
    const singles = result.groups.filter((g) => g.count === 1);
    expect(singles.length).toBeGreaterThan(0);
    expect(singles.every((g) => /^\d+$/.test(g.soleOop ?? '') && g.solePrintString)).toBe(true);
    expect(result.groups.filter((g) => g.count > 1).every((g) => g.soleOop === undefined)).toBe(
      true,
    );
  });

  it("names the dictionary of a referring class the user's symbol list holds", async () => {
    const result = await referrers(nb(), oopOf('(Globals at: #Array)'));

    if (result.kind !== 'ok') throw new Error(result.kind);
    const inGlobals = result.groups.filter((g) => g.dictName === 'Globals');
    expect(inGlobals.length).toBeGreaterThan(0);
  });

  it('holds the one object of a class that has only one, so inspecting it later finds it', async () => {
    const result = await referrers(nb(), oopOf('(Globals at: #Array)'));

    if (result.kind !== 'ok') throw new Error(result.kind);
    const sole = result.groups.find((g) => g.soleOop)!;
    expect(
      exec(
        `((SessionTemps current at: #JasperAssistantInspected) includes: (Object _objectForOop: ${sole.soleOop})) printString`,
      ),
    ).toBe('true');
  });

  it("gathers a class's objects that point at the object into one held collection, for inspecting", async () => {
    const target = oopOf('(Globals at: #Array)');
    const result = await referrers(nb(), target);
    if (result.kind !== 'ok') throw new Error(result.kind);
    const group = result.groups[0];

    const gathered = await referrerCollection(nb(), target, BigInt(group.referrerClassOop));

    if (gathered.kind !== 'ok') throw new Error(gathered.kind);
    expect(gathered.total).toBe(group.count);
    expect(exec(`(Object _objectForOop: ${gathered.oop}) size printString`)).toBe(
      String(group.count),
    );
    expect(
      exec(
        `((Object _objectForOop: ${gathered.oop}) detect: [:o | o class asOop ~= ${group.referrerClassOop}] ifNone: [nil]) isNil printString`,
      ),
    ).toBe('true');
  });

  it("lists a class's objects that point at the object, each with the slot it holds it in", async () => {
    const target = oopOf('(Globals at: #Array)');
    const scan = await referrers(nb(), target);
    if (scan.kind !== 'ok') throw new Error(scan.kind);
    const associations = scan.groups.find((g) => g.referrerClass === 'SymbolAssociation')!;

    const result = await referrerObjects(nb(), target, BigInt(associations.referrerClassOop));

    if (result.kind !== 'ok') throw new Error(result.kind);
    expect(result.total).toBe(associations.count);
    expect(result.objects.map((o) => [o.className, o.via])).toContainEqual([
      'SymbolAssociation',
      'value',
    ]);
  });

  // GemStone's path finder starts from every class and symbol dictionary in a symbol list, so the
  // example is a global's entry in Globals, which is neither.
  it('finds the chain from a root to the object, each step with the slot that holds the next', async () => {
    const result = await pathToRoot(nb(), oopOf('(Globals associationAt: #Array)'));

    if (result.kind !== 'ok') throw new Error(result.kind);
    const [holder, last] = result.steps.slice(-2);
    expect(holder.via).not.toBe('');
    expect([last.className, last.via]).toEqual(['SymbolAssociation', '']);
  });

  it('answers a class in a symbol list as a root, a path of just that class', async () => {
    const result = await pathToRoot(nb(), oopOf('(Globals at: #Array)'));

    if (result.kind !== 'ok') throw new Error(result.kind);
    expect(result.steps.map((s) => s.className)).toEqual(['Array class']);
  });

  it('answers a root, such as a user profile, as a path of just that object', async () => {
    const result = await pathToRoot(nb(), oopOf('System myUserProfile'));

    if (result.kind !== 'ok') throw new Error(result.kind);
    expect(result.steps.map((s) => [s.className, s.via])).toEqual([['UserProfile', '']]);
  });

  it('refuses, rather than discard work, while the session has uncommitted changes', async () => {
    const target = oopOf('(Globals at: #Array)');
    exec("UserGlobals at: #JasperDirtyProbe put: 'dirty'");

    expect(await referrers(nb(), target)).toEqual({ kind: 'needsCommit' });
    expect(await pathToRoot(nb(), target)).toEqual({ kind: 'needsCommit' });
    expect(await referrerObjects(nb(), target, target)).toEqual({ kind: 'needsCommit' });
  });

  it("says why it can't scan for an immediate such as a SmallInteger", async () => {
    const result = await referrers(nb(), oopOf('7'));

    expect(result.kind).toBe('unavailable');
  });
});

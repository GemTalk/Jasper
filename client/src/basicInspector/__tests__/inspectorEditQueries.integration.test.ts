import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import { useIntegrationTest } from '../../__tests__/useIntegrationTest';
import { testActiveSession } from '../../__tests__/testActiveSession';
import { GciLibrary } from '../../gciLibrary';
import { executeFetchString, nbQueryExecutorUsing } from '../../browserQueries';
import type { ActiveSession } from '../../sessionManager';
import { symbolExpression, textExpression } from '../../queries/util';
import { fetchEntries, fetchObjectHeader, fetchSlots } from '../queries/basicInspectorQueries';
import {
  committedAmong,
  addElement,
  addEntry,
  releaseHeld,
  removeRows,
  restoreSlot,
  revertAddedElement,
  revertAddedEntry,
  writeSlot,
} from '../queries/inspectorEditQueries';

/**
 * The Inspector's writes against a real stone, across the collection classes a
 * user meets: each kind of add and remove, undoing an add, writing and
 * restoring a slot, and the refusals — an object the user may not write, an
 * invariant one, an expression that won't compile.
 *
 * Every object a test edits is parked in SessionTemps, so it outlives the doit
 * that built it; the harness aborts after each test, so nothing reaches the
 * repository.
 */
describe('editing objects from the Inspector (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((ctx) => {
    gci = ctx.gciLibrary;
    handle = ctx.session;
  });

  const session = (): ActiveSession => testActiveSession(gci, handle);
  const nb = () => nbQueryExecutorUsing(session());
  const run = (code: string) => executeFetchString(session(), code);

  /** Build an object with `expr`, keep it alive, and answer its OOP. */
  function make(expr: string): bigint {
    return BigInt(
      run(`(SessionTemps current at: #JasperEditTest put: (${expr})) asOop printString`),
    );
  }

  /** The printString of the object at `oop`. */
  const print = (oop: bigint) => run(`(Object _objectForOop: ${oop}) printString`);

  describe("a dictionary key's OOP", () => {
    it("opens that row's own key, whatever kind of object it is", () => {
      const oop = make(
        "Dictionary new at: #(1 2) put: 'pair'; at: Object new put: 7; at: 42 put: nil; yourself",
      );
      const rows = fetchEntries(run, oop, 1, 10);
      const keyClasses = rows.map((r) => fetchObjectHeader(run, BigInt(r.keyOop!))!.className);

      expect([...keyClasses].sort()).toEqual(['Array', 'Object', 'SmallInteger']);
      for (const r of rows) {
        const valueOop = run(
          `| d k | d := Object _objectForOop: ${oop}. k := Object _objectForOop: ${r.keyOop}.
(d keys detect: [:each | each == k] ifNone: [^'not a key']) == k
  ifTrue: [(d at: k) asOop printString]`,
        );
        expect(valueOop).toBe(r.oop);
      }
    });
  });

  describe('dynamic instance variables', () => {
    /** An Association whose dynamic variables are a `key` beside its declared one, and `color`. */
    const association = () =>
      make(
        "(5 -> 1) copy dynamicInstVarAt: #key put: 3; dynamicInstVarAt: #color put: 'red'; yourself",
      );
    const dynamicNames = (oop: bigint) =>
      run(`(Object _objectForOop: ${oop}) dynamicInstanceVariables printString`);

    it('counts them in the header, and lists them after the declared slots, marked dynamic', () => {
      const oop = association();

      expect(fetchObjectHeader(run, oop)).toMatchObject({ namedSize: 2, dynamicCount: 2 });
      expect(fetchSlots(run, oop).map((r) => [r.label, r.value, !!r.dynamic])).toEqual([
        ['key', '5', false],
        ['value', '1', false],
        ['key', '3', true],
        ['color', "'red'", true],
      ]);
    });

    it('gives an Array with only dynamic variables a row for each', () => {
      const oop = make("#(1 2) copy dynamicInstVarAt: #note put: 'hi'; yourself");

      expect(fetchObjectHeader(run, oop)).toMatchObject({ namedSize: 0, dynamicCount: 1 });
      expect(fetchSlots(run, oop).map((r) => r.label)).toEqual(['note']);
    });

    it('writes and restores one by name, leaving the declared slot of the same name alone', async () => {
      const oop = association();
      const slot = { kind: 'dynamic' as const, index: 0, name: 'key' };

      const result = await writeSlot(nb(), oop, slot, 'self value + 41', null);

      expect(result.ok).toBe(true);
      expect(run(`((Object _objectForOop: ${oop}) dynamicInstVarAt: #key) printString`)).toBe('42');
      expect(run(`(Object _objectForOop: ${oop}) key printString`)).toBe('5');

      await restoreSlot(nb(), oop, slot, result.ok ? result.previousOop : 0n);

      expect(run(`((Object _objectForOop: ${oop}) dynamicInstVarAt: #key) printString`)).toBe('3');
    });

    it('removes them by name', async () => {
      const oop = association();

      const result = await removeRows(nb(), oop, { by: 'dynamic', names: ['key', 'color'] });

      expect(result).toEqual({ ok: true, removed: 2 });
      expect(dynamicNames(oop)).toBe('anArray( )');
      expect(run(`(Object _objectForOop: ${oop}) key printString`)).toBe('5');
    });

    it.each([
      ['an identifier', 'color'],
      ['a name with a space and a quote', "it's red"],
      ['a name that is not ASCII', 'caf\u00e9'],
      ['a name beyond Latin-1', '\u6771\u4eac'],
    ])("lists %s on the Evaluate tab as Smalltalk that reads the variable's value", (_n, name) => {
      const oop = make(`Object new dynamicInstVarAt: ${symbolExpression(name)} put: 42; yourself`);
      const read = fetchSlots(run, oop).find((r) => r.label === name)!.readExpression!;

      expect(
        run(
          `(${textExpression(read)} evaluateInContext: (Object _objectForOop: ${oop}) symbolList: System myUserProfile symbolList) printString`,
        ),
      ).toBe('42');
    });

    it.each([
      ['a class', 'Object'],
      ['a SmallInteger', '3'],
    ])('reads %s, which holds no dynamic variables, without failing', (_n, expr) => {
      const oop = make(expr);

      expect(fetchObjectHeader(run, oop)).toMatchObject({ dynamicCount: 0 });
      expect(fetchSlots(run, oop).filter((r) => r.dynamic)).toEqual([]);
    });

    it.each([
      ['not ASCII', 'caf\u00e9'],
      ['beyond Latin-1', '\u6771\u4eac'],
    ])('writes, lists and removes a name that is %s', async (_n, name) => {
      const oop = make('Object new');
      const slot = { kind: 'dynamic' as const, index: 0, name };

      expect((await writeSlot(nb(), oop, slot, '7', null)).ok).toBe(true);
      expect(fetchSlots(run, oop).map((r) => [r.label, r.value])).toEqual([[name, '7']]);
      expect(await removeRows(nb(), oop, { by: 'dynamic', names: [name] })).toEqual({
        ok: true,
        removed: 1,
      });
    });
  });

  describe('adding', () => {
    it.each([
      [
        'OrderedCollection',
        'OrderedCollection with: 1 with: 2',
        'anOrderedCollection( 1, 2, 9)',
        3,
      ],
      ['Array', 'Array with: 1 with: 2', 'anArray( 1, 2, 9)', 3],
      ['SortedCollection', 'SortedCollection withAll: #(1 20)', 'aSortedCollection( 1, 9, 20)', 2],
    ])(
      'adds the value of an expression to an %s, and says where it landed',
      async (_n, expr, after, position) => {
        const oop = make(expr);

        const result = await addElement(nb(), oop, '4 + 5', null);

        expect(result).toMatchObject({ ok: true, position });
        expect(print(oop)).toBe(after);
      },
    );

    it.each([
      ['Set', 'Set with: 1'],
      ['IdentitySet', 'IdentitySet with: 1'],
      ['Bag', 'Bag with: 1 with: 1'],
    ])('adds to a %s, which has no positions', async (_n, expr) => {
      const oop = make(expr);

      const result = await addElement(nb(), oop, '9', null);

      expect(result).toMatchObject({ ok: true, position: 0 });
      expect(run(`((Object _objectForOop: ${oop}) includes: 9) printString`)).toBe('true');
    });

    it('evaluates with the collection as self', async () => {
      const oop = make('OrderedCollection with: 1 with: 2');

      await addElement(nb(), oop, 'self size * 10', null);

      expect(print(oop)).toBe('anOrderedCollection( 1, 2, 20)');
    });

    it('accepts an expression with temporaries over several lines', async () => {
      const oop = make('OrderedCollection new');

      await addElement(nb(), oop, '| a |\na := 3.\na + 4', null);

      expect(print(oop)).toBe('anOrderedCollection( 7)');
    });

    it('accepts non-ASCII text in the expression', async () => {
      const oop = make('OrderedCollection new');

      const result = await addElement(nb(), oop, "'café' size", null);

      expect(result.ok).toBe(true);
      expect(print(oop)).toBe('anOrderedCollection( 4)');
    });

    it('compares typed accented text with an ordinary String without a Unicode error', async () => {
      const oop = make('OrderedCollection new');

      const result = await addElement(
        nb(),
        oop,
        "'ü' = (String with: (Character codePoint: 252))",
        null,
      );

      expect(result.ok).toBe(true);
      expect(print(oop)).toBe('anOrderedCollection( true)');
    });

    // ASCII text stays a literal, so it is the class a workspace's literals are;
    // where those are Unicode (3.6.x, 3.7.2) comparing one with a String raises 2718.
    const workspaceRaisesOnStringUnicode = (): boolean => {
      try {
        run("(3 printString = '3') printString");
        return false;
      } catch {
        return true;
      }
    };

    it('compares plain-ASCII text with a String, where a workspace does', async (ctx) => {
      if (workspaceRaisesOnStringUnicode()) {
        return ctx.skip('a workspace on this release raises on a String = Unicode comparison');
      }
      const oop = make('OrderedCollection new');

      const result = await addElement(nb(), oop, "3 printString = '3'", null);

      expect(result.ok).toBe(true);
      expect(print(oop)).toBe('anOrderedCollection( true)');
    });

    it('reports the Unicode comparison error for plain-ASCII text, where a workspace does', async (ctx) => {
      if (!workspaceRaisesOnStringUnicode()) {
        return ctx.skip('a workspace on this release compares a String with a literal');
      }
      const oop = make('OrderedCollection new');

      const result = await addElement(nb(), oop, "3 printString = '3'", null);

      expect(result).toMatchObject({
        ok: false,
        error: expect.stringContaining('Unicode argument disallowed'),
      });
      expect(print(oop)).toBe('anOrderedCollection( )');
    });

    it('changes nothing when the expression will not compile', async () => {
      const oop = make('OrderedCollection with: 1');

      const result = await addElement(nb(), oop, 'self +', null);

      expect(result.ok).toBe(false);
      expect(print(oop)).toBe('anOrderedCollection( 1)');
    });

    it.each([
      ['Dictionary', 'Dictionary new'],
      ['IdentityDictionary', 'IdentityDictionary new'],
      ['SymbolDictionary', 'SymbolDictionary new'],
      ['KeyValueDictionary', 'KeyValueDictionary new'],
    ])('adds a key and its value to a %s', async (_n, expr) => {
      const oop = make(expr);

      const result = await addEntry(nb(), oop, '#rate', '1 + 1', null);

      expect(result.ok).toBe(true);
      expect(run(`((Object _objectForOop: ${oop}) at: #rate) printString`)).toBe('2');
    });

    it('refuses a key the dictionary already has, and leaves its value alone', async () => {
      const oop = make('Dictionary new at: #rate put: 1; yourself');

      const result = await addEntry(nb(), oop, '#rate', '99', null);

      expect(result.ok).toBe(false);
      expect(run(`((Object _objectForOop: ${oop}) at: #rate) printString`)).toBe('1');
    });

    it('refuses to add to an Interval, which cannot grow', async () => {
      const oop = make('1 to: 3');

      const result = await addElement(nb(), oop, '4', null);

      expect(result.ok).toBe(false);
    });
  });

  describe('removing', () => {
    it.each([
      [
        'OrderedCollection',
        'OrderedCollection with: 1 with: 2 with: 3',
        'anOrderedCollection( 1, 3)',
      ],
      ['Array', 'Array with: 1 with: 2 with: 3', 'anArray( 1, 3)'],
      ['SortedCollection', 'SortedCollection withAll: #(1 2 3)', 'aSortedCollection( 1, 3)'],
      ['String', "String withAll: 'abc'", "'ac'"],
    ])('removes the element at a position from an %s', async (_n, expr, after) => {
      const oop = make(expr);

      const result = await removeRows(nb(), oop, { by: 'index', indexes: [2] });

      expect(result.ok).toBe(true);
      expect(print(oop)).toBe(after);
    });

    it.each([
      [
        'OrderedCollection',
        'OrderedCollection withAll: #(1 2 3 4 5)',
        'anOrderedCollection( 1, 3, 5)',
      ],
      ['Array', 'Array withAll: #(1 2 3 4 5)', 'anArray( 1, 3, 5)'],
      ['SortedCollection', 'SortedCollection withAll: #(1 2 3 4 5)', 'aSortedCollection( 1, 3, 5)'],
      ['String', "String withAll: 'abcde'", "'ace'"],
    ])('removes several positions from an %s, each the element meant', async (_n, expr, after) => {
      const oop = make(expr);

      const result = await removeRows(nb(), oop, { by: 'index', indexes: [2, 4] });

      expect(result).toEqual({ ok: true, removed: 2 });
      expect(print(oop)).toBe(after);
    });

    it.each([
      ['Set', 'Set with: 1 with: 2'],
      ['IdentitySet', 'IdentitySet with: 1 with: 2'],
      ['Bag', 'Bag with: 1 with: 2'],
    ])('removes the element itself from a %s', async (_n, expr) => {
      const oop = make(expr);
      const two = BigInt(run('2 asOop printString'));

      const result = await removeRows(nb(), oop, { by: 'element', elementOops: [two] });

      expect(result.ok).toBe(true);
      expect(run(`((Object _objectForOop: ${oop}) includes: 2) printString`)).toBe('false');
    });

    it.each([
      ['Set', 'Set withAll: #(1 2 3)'],
      ['IdentitySet', 'IdentitySet withAll: #(1 2 3)'],
      ['Bag', 'Bag withAll: #(1 2 3)'],
    ])('removes several elements from a %s', async (_n, expr) => {
      const oop = make(expr);
      const oops = [1, 3].map((n) => BigInt(run(`${n} asOop printString`)));

      const result = await removeRows(nb(), oop, { by: 'element', elementOops: oops });

      expect(result).toEqual({ ok: true, removed: 2 });
      expect(run(`(Object _objectForOop: ${oop}) size printString`)).toBe('1');
    });

    it.each([
      ['Dictionary', 'Dictionary new'],
      ['IdentityDictionary', 'IdentityDictionary new'],
      ['SymbolDictionary', 'SymbolDictionary new'],
      ['KeyValueDictionary', 'KeyValueDictionary new'],
    ])('removes a key from a %s', async (_n, expr) => {
      const oop = make(`${expr} at: #a put: 1; at: #b put: 2; yourself`);
      const key = BigInt(run('#a asOop printString'));

      const result = await removeRows(nb(), oop, { by: 'key', keyOops: [key] });

      expect(result.ok).toBe(true);
      expect(run(`((Object _objectForOop: ${oop}) includesKey: #a) printString`)).toBe('false');
      expect(run(`((Object _objectForOop: ${oop}) includesKey: #b) printString`)).toBe('true');
    });
  });

  it('removes several keys from a Dictionary in one call', async () => {
    const oop = make('Dictionary new at: #a put: 1; at: #b put: 2; at: #c put: 3; yourself');
    const keys = ['#a', '#c'].map((k) => BigInt(run(`${k} asOop printString`)));

    const result = await removeRows(nb(), oop, { by: 'key', keyOops: keys });

    expect(result).toEqual({ ok: true, removed: 2 });
    expect(run(`(Object _objectForOop: ${oop}) keys asSortedCollection asArray printString`)).toBe(
      "anArray( #'b')",
    );
  });

  it('says how many it removed before the stone refused the rest', async () => {
    const oop = make('Dictionary new at: #a put: 1; at: #b put: 2; yourself');
    const keys = ['#a', '#JasperEditTestAbsent', '#b'].map((k) =>
      BigInt(run(`${k} asOop printString`)),
    );

    const result = await removeRows(nb(), oop, { by: 'key', keyOops: keys });

    expect(result).toMatchObject({ ok: false, removed: 1 });
    expect(!result.ok && result.error).toMatch(/^1 of the 3 were removed before GemStone refused/);
  });

  describe('undoing an add', () => {
    it('removes the object it added from where a SortedCollection sorted it', async () => {
      const oop = make('SortedCollection withAll: #(10 30)');
      const added = await addElement(nb(), oop, "'twenty' size + 14", 'JasperEditTestHeld');
      if (!added.ok) throw new Error(added.error);

      const result = await revertAddedElement(nb(), oop, added.addedOop, added.position);

      expect(added.position).toBe(2);
      expect(result).toEqual({ ok: true });
      expect(print(oop)).toBe('aSortedCollection( 10, 30)');
    });

    it('takes back an added duplicate, not the copy that was already there', async () => {
      const oop = make('OrderedCollection withAll: #(1 2 3)');
      const added = await addElement(nb(), oop, '1', 'JasperEditTestHeld');
      if (!added.ok) throw new Error(added.error);

      const result = await revertAddedElement(nb(), oop, added.addedOop, added.position);

      expect(added.position).toBe(4);
      expect(result).toEqual({ ok: true });
      expect(print(oop)).toBe('anOrderedCollection( 1, 2, 3)');
    });

    it('removes the element it added from a Set', async () => {
      const oop = make('Set with: 1');
      const added = await addElement(nb(), oop, '9', 'JasperEditTestHeld');
      if (!added.ok) throw new Error(added.error);

      const result = await revertAddedElement(nb(), oop, added.addedOop, added.position);

      expect(result).toEqual({ ok: true });
      expect(print(oop)).toBe('aSet( 1)');
    });

    it('says so when the object it added is no longer there', async () => {
      const oop = make('OrderedCollection with: 1');
      const added = await addElement(nb(), oop, 'Object new', 'JasperEditTestHeld');
      if (!added.ok) throw new Error(added.error);
      run(`(Object _objectForOop: ${oop}) removeAll: (Object _objectForOop: ${oop}) copy. 'ok'`);

      const result = await revertAddedElement(nb(), oop, added.addedOop, added.position);

      expect(result).toMatchObject({ ok: false, gone: true });
    });

    it('removes a key it added', async () => {
      const oop = make('Dictionary new at: #a put: 1; yourself');
      const added = await addEntry(nb(), oop, '#b', '2', 'JasperEditTestHeld');
      if (!added.ok) throw new Error(added.error);

      const result = await revertAddedEntry(nb(), oop, added.keyOop);

      expect(result.ok).toBe(true);
      expect(
        run(`(Object _objectForOop: ${oop}) keys asSortedCollection asArray printString`),
      ).toBe("anArray( #'a')");
    });
  });

  describe('writing and restoring a slot', () => {
    it('answers what the slot held, and can put that very object back', async () => {
      const oop = make("Array with: 'original' copy with: 2");
      const original = BigInt(run(`((Object _objectForOop: ${oop}) at: 1) asOop printString`));

      const written = await writeSlot(
        nb(),
        oop,
        { kind: 'indexed', index: 1 },
        '42',
        'JasperEditTestHeld',
      );
      expect(written).toEqual({ ok: true, previousOop: original });
      expect(print(oop)).toBe('anArray( 42, 2)');

      const restored = await restoreSlot(nb(), oop, { kind: 'indexed', index: 1 }, original);
      expect(restored.ok).toBe(true);
      expect(run(`((Object _objectForOop: ${oop}) at: 1) asOop printString`)).toBe(
        String(original),
      );
    });

    it('keeps the replaced object alive on the stone, so its OOP cannot be reused', async () => {
      const oop = make("Array with: 'only reference' copy");

      const written = await writeSlot(
        nb(),
        oop,
        { kind: 'indexed', index: 1 },
        'nil',
        'JasperEditTestHeld',
      );
      if (!written.ok) throw new Error(written.error);

      expect(
        run(
          `((SessionTemps current at: #JasperEditTestHeld) includesIdentical: (Object _objectForOop: ${written.previousOop})) printString`,
        ),
      ).toBe('true');
      await releaseHeld(nb(), 'JasperEditTestHeld');
      expect(run('(SessionTemps current includesKey: #JasperEditTestHeld) printString')).toBe(
        'false',
      );
    });

    it('keeps an object once, however often its column is opened', async () => {
      const oop = make('OrderedCollection new');

      fetchObjectHeader(run, oop, 'JasperEditTestHeld');
      fetchObjectHeader(run, oop, 'JasperEditTestHeld');

      expect(run('(SessionTemps current at: #JasperEditTestHeld) size printString')).toBe('1');
      await releaseHeld(nb(), 'JasperEditTestHeld');
    });

    it('writes a named instance variable', async () => {
      const oop = make('3 -> 4');

      await writeSlot(nb(), oop, { kind: 'instvar', index: 2 }, 'self key * 10', null);

      expect(print(oop)).toBe('3->30');
    });

    it('writes accented text into a slot as typed, as an ordinary String', async () => {
      const oop = make('3 -> 4');

      await writeSlot(nb(), oop, { kind: 'instvar', index: 2 }, "'Z\u00fcrich'", null);

      expect(run(`(Object _objectForOop: ${oop}) value size printString`)).toBe('6');
      expect(run(`((Object _objectForOop: ${oop}) value class == String) printString`)).toBe(
        'true',
      );
    });

    it('writes a dictionary value at its key', async () => {
      const oop = make('Dictionary new at: #a put: 1; yourself');
      const key = BigInt(run('#a asOop printString'));

      await writeSlot(nb(), oop, { kind: 'entry', index: 0, keyOop: key }, '5', null);

      expect(run(`((Object _objectForOop: ${oop}) at: #a) printString`)).toBe('5');
    });
  });

  describe('objects the user may not change', () => {
    it('says the user lacks permission, and changes nothing, on an object they may not write', async () => {
      const globals = BigInt(run('Globals asOop printString'));

      const result = await addEntry(nb(), globals, '#JasperEditTestKey', '1', null);

      expect(!result.ok && result.error).toMatch(
        /^You don't have permission to change this object/,
      );
      expect(run('(Globals includesKey: #JasperEditTestKey) printString')).toBe('false');
    });

    it('says an invariant object cannot be changed', async () => {
      const symbol = BigInt(run('#JasperEditTest asOop printString'));

      const result = await removeRows(nb(), symbol, { by: 'index', indexes: [1] });

      expect(!result.ok && result.error).toMatch(/^This object can't be changed/);
    });

    it('tells the Inspector an object it may not write is read-only', () => {
      const header = fetchObjectHeader(run, BigInt(run('Globals asOop printString')));

      expect(header?.writable).toBe(false);
    });

    it('tells the Inspector an invariant object is read-only', () => {
      const header = fetchObjectHeader(run, BigInt(run('#JasperEditTest asOop printString')));

      expect(header?.writable).toBe(false);
    });
  });

  describe('what an abort can undo', () => {
    it('says a new collection is not committed, and a global is', () => {
      expect(fetchObjectHeader(run, make('OrderedCollection new'))?.committed).toBe(false);
      expect(fetchObjectHeader(run, BigInt(run('Globals asOop printString')))?.committed).toBe(
        true,
      );
    });

    it('picks out the committed objects from a list', async () => {
      const fresh = make('OrderedCollection new');
      const globals = BigInt(run('Globals asOop printString'));

      expect(await committedAmong(nb(), [fresh, globals])).toEqual([globals]);
    });
  });

  describe('keeping an inspected object alive', () => {
    it('keeps the object a header was read for in the slot it was given', () => {
      const oop = make('OrderedCollection new');

      fetchObjectHeader(run, oop, 'JasperEditTestHeld');

      expect(
        run(
          `((SessionTemps current at: #JasperEditTestHeld) includesIdentical: (Object _objectForOop: ${oop})) printString`,
        ),
      ).toBe('true');
    });
  });

  describe('what the header says an object supports', () => {
    it.each([
      ['OrderedCollection new', 'element', 'index'],
      ['Array new', 'element', 'index'],
      ['Set new', 'element', 'element'],
      ['Bag new', 'element', 'element'],
      ['Dictionary new', 'entry', 'key'],
      ['3 -> 4', '', ''],
      ['1 to: 3', '', ''],
    ])('%s: adds as %j, removes by %j', (expr, addKind, removeKind) => {
      const header = fetchObjectHeader(run, make(expr));

      expect(header).toMatchObject({ writable: true, addKind, removeKind });
    });
  });
});

import { describe, it, expect, vi } from 'vitest';
import {
  addElement,
  addEntry,
  releaseHeld,
  removeElement,
  removeEntry,
  restoreSlot,
  revertAddedElement,
  revertAddedEntry,
  writeSlot,
} from '../queries/inspectorEditQueries';

/**
 * The Inspector's writes, from the client's side: what each one asks the stone
 * to do, and how it reads the answer. Each write is a single call, so the
 * Smalltalk itself is exercised against a live stone in
 * inspectorEditQueries.integration.test.ts; this file pins the parts that are
 * decided here — the text that goes out, and what an answer or a refusal
 * becomes.
 */

/** An executor that records the code it was given and answers `reply`. */
function stone(reply: string) {
  const exec = vi.fn((_code: string) => Promise.resolve(reply));
  return { exec, code: () => exec.mock.calls.at(-1)![0] };
}

const isAscii = (s: string) => [...s].every((c) => c.charCodeAt(0) < 128);

describe('what a write sends to the stone', () => {
  it('evaluates the typed expression with the edited object as self, in the same call', async () => {
    const s = stone('ok\t555');
    await writeSlot(s.exec, 100n, { kind: 'instvar', index: 2 }, 'self balance * 2', null);

    expect(s.exec).toHaveBeenCalledTimes(1);
    expect(s.code()).toContain("'self balance * 2' evaluateInContext: obj");
    expect(s.code()).toContain('instVarAt: 2 put:');
  });

  it('keeps the Smalltalk it sends ASCII-only when the expression is not', async () => {
    const s = stone('ok\t555');
    await writeSlot(s.exec, 100n, { kind: 'indexed', index: 1 }, "'café'", null);

    expect(isAscii(s.code())).toBe(true);
    expect(s.code()).toContain('Character codePoint:');
  });

  it('doubles a quote in the expression rather than ending the string early', async () => {
    const s = stone('ok\t555');
    await addElement(s.exec, 100n, "'it''s'", null);

    expect(s.code()).toContain("'''it''''s'''");
  });

  it('keeps the value a slot held only when asked to', async () => {
    const held = stone('ok\t555');
    await writeSlot(held.exec, 100n, { kind: 'instvar', index: 1 }, '3', 'JasperHeld7');
    const notHeld = stone('ok\t555');
    await writeSlot(notHeld.exec, 100n, { kind: 'instvar', index: 1 }, '3', null);

    expect(held.code()).toContain('JasperHeld7');
    expect(notHeld.code()).not.toContain('SessionTemps');
  });

  it('writes a dictionary entry at its key', async () => {
    const s = stone('ok\t555');
    await writeSlot(s.exec, 100n, { kind: 'entry', index: 0, keyOop: 4242n }, '3', null);

    expect(s.code()).toContain('at: (Object _objectForOop: 4242) put:');
  });

  it('puts back the original object itself, without evaluating anything', async () => {
    const s = stone('ok');
    await restoreSlot(s.exec, 100n, { kind: 'indexed', index: 3 }, 555n);

    expect(s.code()).toContain('at: 3 put: (Object _objectForOop: 555)');
    expect(s.code()).not.toContain('evaluateInContext:');
  });

  it('removes from an ordered collection by position', async () => {
    const s = stone('ok');
    await removeElement(s.exec, 100n, { index: 4 });

    expect(s.code()).toContain('removeIndex: 4');
  });

  it('removes from an unordered collection the element itself', async () => {
    const s = stone('ok');
    await removeElement(s.exec, 100n, { elementOop: 777n });

    expect(s.code()).toContain('remove: (Object _objectForOop: 777)');
  });

  it('removes a dictionary entry by its key', async () => {
    const s = stone('ok');
    await removeEntry(s.exec, 100n, 4242n);

    expect(s.code()).toContain('removeKey: (Object _objectForOop: 4242)');
  });

  it('undoes an add by finding the very object it added', async () => {
    const s = stone('ok\t3');
    await revertAddedElement(s.exec, 100n, 777n);

    expect(s.code()).toContain('indexOfIdentical: added');
  });

  it('undoes a new key by removing that key', async () => {
    const s = stone('ok');
    await revertAddedEntry(s.exec, 100n, 4242n);

    expect(s.code()).toContain('removeKey: (Object _objectForOop: 4242)');
  });

  it('evaluates a new key and its value with the dictionary as self', async () => {
    const s = stone('ok\t4242');
    await addEntry(s.exec, 100n, '#rate', '0.5', null);

    expect(s.code()).toContain("'#rate' evaluateInContext: obj");
    expect(s.code()).toContain("'0.5' evaluateInContext: obj");
  });

  it('releases what a panel held by dropping its one session-temp slot', async () => {
    const s = stone('ok');
    await releaseHeld(s.exec, 'JasperHeld7');

    expect(s.code()).toContain('removeKey: #JasperHeld7');
  });
});

describe('reading what the stone answered', () => {
  it('answers the object a slot held before the write', async () => {
    const result = await writeSlot(
      stone('ok\t555').exec,
      100n,
      { kind: 'instvar', index: 1 },
      '3',
      null,
    );

    expect(result).toEqual({ ok: true, previousOop: 555n });
  });

  it('answers the object an add put in, and where it landed', async () => {
    const result = await addElement(stone('ok\t777\t4').exec, 100n, '3', null);

    expect(result).toEqual({ ok: true, addedOop: 777n, position: 4 });
  });

  it('answers position 0 for an add to a collection with no positions', async () => {
    const result = await addElement(stone('ok\t777\t0').exec, 100n, '3', null);

    expect(result).toEqual({ ok: true, addedOop: 777n, position: 0 });
  });

  it('answers the key a new entry went in under', async () => {
    const result = await addEntry(stone('ok\t4242').exec, 100n, '#a', '1', null);

    expect(result).toEqual({ ok: true, keyOop: 4242n });
  });

  it('answers where an undone add had been, so the reverts after it can be dropped', async () => {
    const result = await revertAddedElement(stone('ok\t3').exec, 100n, 777n);

    expect(result).toEqual({ ok: true, position: 3 });
  });

  it('treats an answer it cannot read as a failure, never as success', async () => {
    const result = await writeSlot(stone('').exec, 100n, { kind: 'instvar', index: 1 }, '3', null);

    expect(result.ok).toBe(false);
  });
});

describe('a write the stone refuses', () => {
  it('says the user lacks permission, when object security refuses the write', async () => {
    const reply =
      'err\t2116\tAn attempt was made to modify the object aSymbolDictionary in objectSecurityPolicyId 1 with insufficient authorization.';
    const result = await addEntry(stone(reply).exec, 100n, '#a', '1', null);

    expect(result).toMatchObject({ ok: false });
    expect(!result.ok && result.error).toMatch(/^You don't have permission to change this object/);
    expect(!result.ok && result.error).toContain('insufficient authorization');
  });

  it('says the object cannot be changed at all, when it is invariant', async () => {
    const reply = 'err\t2031\tAttempt to modify invariant object';
    const result = await removeElement(stone(reply).exec, 100n, { index: 1 });

    expect(!result.ok && result.error).toMatch(/^This object can't be changed/);
  });

  it("reports any other error in GemStone's own words", async () => {
    const reply = 'err\t1001\tCompileError: expected an expression';
    const result = await addElement(stone(reply).exec, 100n, 'self +', null);

    expect(result).toEqual({ ok: false, error: 'CompileError: expected an expression' });
  });

  it('keeps a tab or newline in the message the stone escaped', async () => {
    const reply = 'err\t2010\tfirst line\\nsecond line';
    const result = await addElement(stone(reply).exec, 100n, 'nil foo', null);

    expect(!result.ok && result.error).toBe('first line\nsecond line');
  });

  it('says a key is already present rather than overwriting its value', async () => {
    const result = await addEntry(stone('exists').exec, 100n, '#a', '1', null);

    expect(!result.ok && result.error).toMatch(/already has that key/);
  });

  it('passes on why the call itself was refused, such as a busy session', async () => {
    const exec = vi.fn(() => Promise.reject(new Error('Session is busy')));
    const result = await writeSlot(exec, 100n, { kind: 'instvar', index: 1 }, '3', null);

    expect(result).toEqual({ ok: false, error: 'Session is busy' });
  });
});

// Moving a class to another dictionary, against a live stone.
//
// Fully transient: the harness aborts after each test, which also drops the dictionaries a test
// adds to the symbol list.

import { describe, it, expect } from 'vitest';
import { useIntegrationTest } from '../../__tests__/useIntegrationTest';
import { GciLibrary } from '../../gciLibrary';
import { moveClass } from '../moveClass';

const SRC = 'JasperMoveClassFrom';
const DEST = 'JasperMoveClassTo';
const CLS = 'JasperMoveClassAccount';

describe('moving a class to another dictionary', () => {
  let gci: GciLibrary;
  let session: unknown;
  const exec = (code: string): string => gci.executeAndFetchString(session, code);
  const ask = (expr: string): string => exec(`(${expr}) printString`);
  const execute = (code: string): string => exec(code);

  useIntegrationTest((c) => {
    gci = c.gciLibrary;
    session = c.session;
  });

  /** Adds SRC then DEST to the end of the symbol list, with a class CLS in SRC. Answers their
   *  symbol-list indices. */
  function install(): { src: number; dest: number } {
    const [src, dest] = exec(`| sl src dest |
sl := System myUserProfile symbolList.
src := SymbolDictionary new name: #${SRC}; yourself.
dest := SymbolDictionary new name: #${DEST}; yourself.
sl addLast: src; addLast: dest.
Object subclass: '${CLS}' instVarNames: #(fromSource) classVars: #() classInstVars: #()
  poolDictionaries: #() inDictionary: src options: #().
(sl indexOf: src) printString , ' ' , (sl indexOf: dest) printString`)
      .split(' ')
      .map(Number);
    return { src, dest };
  }

  const at = (dict: string, key = CLS) =>
    `((System myUserProfile symbolList objectNamed: #${dict}) at: #${key} ifAbsent: [nil])`;

  it('moves the class when the target dictionary does not have its name', () => {
    const { src, dest } = install();

    expect(moveClass(execute, src, dest, CLS)).toBe(`Moved class: ${CLS}`);

    expect(ask(`${at(DEST)} instVarNames`)).toContain('fromSource');
    expect(ask(at(SRC))).toBe('nil');
  });

  it('says the class is not in the source dictionary, and changes nothing in the target', () => {
    const { src, dest } = install();
    exec(`(System myUserProfile symbolList at: ${src}) removeKey: #${CLS}.
'ok'`);

    expect(moveClass(execute, src, dest, CLS)).toBe(`Class not found in source dictionary: ${CLS}`);

    expect(ask(at(DEST))).toBe('nil');
  });

  it('refuses to replace a different class of the same name, and leaves both where they were', () => {
    const { src, dest } = install();
    exec(`Object subclass: '${CLS}' instVarNames: #(fromTarget) classVars: #() classInstVars: #()
  poolDictionaries: #() inDictionary: (System myUserProfile symbolList at: ${dest}) options: #().
'ok'`);

    const answer = moveClass(execute, src, dest, CLS);

    expect(answer).not.toMatch(/^Moved class:/);
    expect(answer).toContain(`${DEST} already has ${CLS}`);
    expect(ask(`${at(DEST)} instVarNames`)).toContain('fromTarget');
    expect(ask(`${at(SRC)} instVarNames`)).toContain('fromSource');
  });

  it('refuses to replace a global of the same name that is not a class', () => {
    const { src, dest } = install();
    exec(`(System myUserProfile symbolList at: ${dest}) at: #${CLS} put: 'a saved setting'.
'ok'`);

    const answer = moveClass(execute, src, dest, CLS);

    expect(answer).toContain(`${DEST} already has ${CLS}`);
    expect(ask(at(DEST))).toBe("'a saved setting'");
    expect(ask(`${at(SRC)} instVarNames`)).toContain('fromSource');
  });

  it('refuses to fill a name the target declares with no value, and says so', () => {
    const { src, dest } = install();
    exec(`(System myUserProfile symbolList at: ${dest}) at: #${CLS} put: nil.
'ok'`);

    const answer = moveClass(execute, src, dest, CLS);

    expect(answer).toBe(
      `${DEST} already declares ${CLS}, with no value. Moving the class there would fill it in.`,
    );
    expect(ask(`(System myUserProfile symbolList at: ${dest}) includesKey: #${CLS}`)).toBe('true');
    expect(ask(at(DEST))).toBe('nil');
    expect(ask(`${at(SRC)} instVarNames`)).toContain('fromSource');
  });

  it('keeps the class in its source when the target dictionary cannot be written', () => {
    const { src } = install();
    const globals = Number(exec(`(System myUserProfile symbolList indexOf: Globals) printString`));

    expect(() => moveClass(execute, src, globals, CLS)).toThrow(/SecurityError|authoriz/i);

    expect(ask(`${at(SRC)} instVarNames`)).toContain('fromSource');
    expect(ask(`Globals includesKey: #${CLS}`)).toBe('false');
  });

  it('keeps the class when the source and target are the same dictionary listed twice', () => {
    const { src } = install();
    const again = Number(
      exec(`| sl |
sl := System myUserProfile symbolList.
sl addLast: (sl at: ${src}).
sl size printString`),
    );

    expect(moveClass(execute, src, again, CLS)).toBe(`Moved class: ${CLS}`);

    expect(ask(`${at(SRC)} instVarNames`)).toContain('fromSource');
  });

  it('moves the class when the target already holds that same class under its name', () => {
    const { src, dest } = install();
    exec(`(System myUserProfile symbolList at: ${dest}) at: #${CLS} put: ${at(SRC)}.
'ok'`);

    expect(moveClass(execute, src, dest, CLS)).toBe(`Moved class: ${CLS}`);

    expect(ask(`${at(DEST)} instVarNames`)).toContain('fromSource');
    expect(ask(at(SRC))).toBe('nil');
  });
});

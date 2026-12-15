// What the stone says about the class an assistant refactoring names, before Jasper opens its
// preview. Fixtures are never committed; the harness aborts after each test.
import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('vscode', () => import('../../../__mocks__/vscode.js'));

import { useIntegrationTest } from '../../../__tests__/useIntegrationTest';
import { GciLibrary } from '../../../gciLibrary';
import { executeFetchString } from '../../../browserQueries';
import { testActiveSession } from '../../../__tests__/testActiveSession';
import { findRefactoringTarget } from '../refactoringTarget';

describe('checking the class an assistant refactoring names (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
  });

  const exec = (code: string): string => executeFetchString(testActiveSession(gci, handle), code);

  beforeEach(() => {
    exec(`| base sub |
base := Object subclass: 'JasperRefactorBase' instVarNames: #(qty) classVars: #(Rate) classInstVars: #()
  poolDictionaries: #() inDictionary: UserGlobals options: #().
sub := base subclass: 'JasperRefactorSub' instVarNames: #(price) classVars: #() classInstVars: #()
  poolDictionaries: #() inDictionary: UserGlobals options: #().
base compileMethod: 'total ^ qty' dictionaries: System myUserProfile symbolList category: 'x'.
base class compileMethod: 'make ^ self new' dictionaries: System myUserProfile symbolList category: 'x'.
'ok'`);
  });

  it('finds a class with the dictionary that defines it and its place in the symbol list', () => {
    const found = findRefactoringTarget(exec, 'JasperRefactorBase', { kind: 'class' });

    const index = Number(
      exec(`(System myUserProfile symbolList indexOf: UserGlobals) printString`).trim(),
    );
    expect(found).toEqual({
      className: 'JasperRefactorBase',
      dictIndex: index,
      dictName: 'UserGlobals',
    });
  });

  it('says when there is no such class, naming the dictionary it looked in', () => {
    expect(findRefactoringTarget(exec, 'JasperNoSuchClass', { kind: 'class' })).toEqual({
      error: 'There is no class named JasperNoSuchClass.',
    });
    expect(findRefactoringTarget(exec, 'JasperRefactorBase', { kind: 'class' }, 'Globals')).toEqual(
      { error: 'There is no class named JasperRefactorBase in Globals.' },
    );
  });

  it('accepts methods on the side asked for, and names the ones that side lacks', () => {
    const methods = (isMeta: boolean, selectors: string[]) =>
      findRefactoringTarget(exec, 'JasperRefactorBase', { kind: 'methods', isMeta, selectors });

    expect(methods(false, ['total'])).not.toHaveProperty('error');
    expect(methods(true, ['make'])).not.toHaveProperty('error');
    expect(methods(true, ['total', 'size'])).toEqual({
      error: 'JasperRefactorBase class does not define #total, #size.',
    });
    expect(methods(false, ['make'])).toEqual({
      error: 'JasperRefactorBase does not define #make.',
    });
  });

  it('accepts an instance variable the class defines, and refuses an inherited or unknown one', () => {
    const instVar = (className: string, name: string) =>
      findRefactoringTarget(exec, className, { kind: 'instVar', name });

    expect(instVar('JasperRefactorSub', 'price')).not.toHaveProperty('error');
    expect(instVar('JasperRefactorSub', 'qty')).toEqual({
      error: 'qty is defined by JasperRefactorBase, not JasperRefactorSub.',
    });
    expect(instVar('JasperRefactorBase', 'nope')).toEqual({
      error: 'JasperRefactorBase has no instance variable nope.',
    });
  });

  it('accepts a class variable the class defines, and refuses an inherited or unknown one', () => {
    const classVar = (className: string, name: string) =>
      findRefactoringTarget(exec, className, { kind: 'classVar', name });

    expect(classVar('JasperRefactorBase', 'Rate')).not.toHaveProperty('error');
    expect(classVar('JasperRefactorSub', 'Rate')).toEqual({
      error: 'Rate is defined by JasperRefactorBase, not JasperRefactorSub.',
    });
    expect(classVar('JasperRefactorBase', 'Nope')).toEqual({
      error: 'JasperRefactorBase has no class variable Nope.',
    });
  });

  it('accepts an instance variable to add only when the class has none by that name', () => {
    const adding = (name: string) =>
      findRefactoringTarget(exec, 'JasperRefactorSub', { kind: 'newInstVar', name });

    expect(adding('discount')).not.toHaveProperty('error');
    expect(adding('price')).toEqual({
      error: 'JasperRefactorSub already has an instance variable price.',
    });
    expect(adding('qty')).toEqual({
      error: 'JasperRefactorSub already has an instance variable qty, from JasperRefactorBase.',
    });
  });

  it('finds a kernel class in Globals', () => {
    const found = findRefactoringTarget(exec, 'OrderedCollection', {
      kind: 'methods',
      isMeta: false,
      selectors: ['add:'],
    });

    expect(found).toMatchObject({ className: 'OrderedCollection', dictName: 'Globals' });
  });
});

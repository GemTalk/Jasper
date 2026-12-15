import { describe, it, expect } from 'vitest';
import {
  type AssistantRefactoring,
  describeRefactoring,
  newInstVarNameProblem,
  newSelectorProblem,
  refactoringReply,
} from '../refactorings';

const ORDER_LINE = { className: 'OrderLine', dictIndex: 2, dictName: 'UserGlobals' };
const ORDER = { className: 'Order', dictIndex: 2, dictName: 'UserGlobals' };

describe('which new names an assistant refactoring accepts', () => {
  it('accepts a new selector with the same number of arguments', () => {
    expect(newSelectorProblem('total', 'sum')).toBeUndefined();
    expect(newSelectorProblem('at:put:', 'atIndex:put:')).toBeUndefined();
    expect(newSelectorProblem('+', '-')).toBeUndefined();
  });

  it('refuses the selector it already has, and one of another shape', () => {
    expect(newSelectorProblem('total', 'total')).toMatch(/already has/);
    expect(newSelectorProblem('total', 'sum:')).toBeDefined();
    expect(newSelectorProblem('+', 'plus')).toBeDefined();
  });

  it('says a change in the number of arguments is a change of signature', () => {
    expect(newSelectorProblem('at:put:', 'at:')).toMatch(/change of signature/);
  });

  it('accepts an identifier as an instance variable name, and refuses the same or a bad one', () => {
    expect(newInstVarNameProblem('qty', 'quantity')).toBeUndefined();
    expect(newInstVarNameProblem('qty', ' qty ')).toMatch(/already has/);
    expect(newInstVarNameProblem('qty', 'two words')).toBeDefined();
  });
});

describe('what the assistant is told about a refactoring Jasper opens', () => {
  const rename: AssistantRefactoring = {
    kind: 'renameMethod',
    target: ORDER_LINE,
    isMeta: true,
    selector: 'new',
    newSelector: 'make',
    scope: 'hierarchy',
  };

  it('names each kind of refactoring in plain words', () => {
    expect(describeRefactoring(rename)).toBe(
      'the rename of OrderLine class>>new to #make, in the class and its hierarchy',
    );
    expect(
      describeRefactoring({ kind: 'renameInstVar', target: ORDER_LINE, name: 'qty', newName: 'n' }),
    ).toBe('the rename of instance variable qty of OrderLine to n');
    expect(
      describeRefactoring({
        kind: 'pushMethods',
        direction: 'up',
        target: ORDER_LINE,
        isMeta: false,
        selectors: ['tax', 'total'],
      }),
    ).toBe('the push up to the superclass of 2 methods of OrderLine (#tax, #total)');
    const move = { kind: 'moveMethods', isMeta: false, selectors: ['tax'], target: ORDER_LINE };
    expect(describeRefactoring({ ...move, destination: ORDER } as AssistantRefactoring)).toBe(
      'the move of OrderLine>>tax to Order',
    );
    expect(describeRefactoring({ ...move, destination: ORDER_LINE } as AssistantRefactoring)).toBe(
      'the move of OrderLine>>tax to the class side',
    );
  });

  it('says nothing has changed, and asks for the scope and why on a method rename', () => {
    const reply = refactoringReply(rename);
    expect(reply).toMatch(/^Jasper opened the rename/);
    expect(reply).toContain('Nothing has changed yet');
    expect(reply).toContain('which scope you chose and why');
    expect(
      refactoringReply({ kind: 'renameInstVar', target: ORDER_LINE, name: 'a', newName: 'b' }),
    ).not.toContain('scope');
  });

  it('says it will open when the answer is finished, while the answer is held', () => {
    expect(refactoringReply(rename, 'when your answer is finished')).toMatch(
      /^Jasper will open the rename .* when your answer is finished, as a preview/,
    );
  });
});

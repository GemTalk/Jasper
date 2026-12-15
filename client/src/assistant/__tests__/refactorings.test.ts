import { describe, it, expect } from 'vitest';
import {
  type AssistantRefactoring,
  describeRefactoring,
  newClassNameProblem,
  newInstVarNameProblem,
  newSelectorProblem,
  refactoringReply,
  signatureRowsFor,
  undoReply,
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

describe('which new class names an assistant class rename accepts', () => {
  it('accepts a class name that differs from the old one', () => {
    expect(newClassNameProblem('OrderLine', 'LineItem')).toBeUndefined();
  });

  it('refuses the name it already has, and one that is not a class name', () => {
    expect(newClassNameProblem('OrderLine', ' OrderLine ')).toMatch(/already has/);
    expect(newClassNameProblem('OrderLine', 'Line Item')).toBeDefined();
    expect(newClassNameProblem('OrderLine', '2Lines')).toBeDefined();
  });
});

describe("turning the assistant's new signature into the signature editor's rows", () => {
  const ARGS = ['anIndex', 'anObject'];

  it('keeps existing arguments by name, in the new order, and adds a new one with its default', () => {
    const made = signatureRowsFor('at:put:', ARGS, [
      { keyword: 'put:', argument: 'anObject' },
      { keyword: 'at:', argument: 'anIndex' },
      { keyword: 'currency:', newArgument: 'aCurrency', default: '#USD' },
    ]);

    expect(made).toEqual({
      newSelector: 'put:at:currency:',
      rows: [
        { part: 'put:', hasArg: true, argName: 'anObject', defaultValue: '', originalIndex: 2 },
        { part: 'at:', hasArg: true, argName: 'anIndex', defaultValue: '', originalIndex: 1 },
        {
          part: 'currency:',
          hasArg: true,
          argName: 'aCurrency',
          defaultValue: '#USD',
          originalIndex: 0,
        },
      ],
    });
  });

  it('drops an argument the new signature leaves out', () => {
    const made = signatureRowsFor('at:put:', ARGS, [{ keyword: 'at:', argument: 'anIndex' }]);

    expect(made).toMatchObject({ newSelector: 'at:' });
  });

  it('turns a unary selector into a keyword one with a new argument', () => {
    const made = signatureRowsFor(
      'total',
      [],
      [{ keyword: 'totalIn:', newArgument: 'aCurrency', default: 'nil' }],
    );

    expect(made).toMatchObject({ newSelector: 'totalIn:' });
  });

  it('names the current arguments when asked to keep one the method does not have', () => {
    const made = signatureRowsFor('at:put:', ARGS, [{ keyword: 'at:', argument: 'index' }]);

    expect(made).toEqual({
      error: 'at:put: has no argument named index; its arguments are anIndex, anObject.',
    });
  });

  it('refuses a new argument without the value its senders should pass', () => {
    const made = signatureRowsFor(
      'at:',
      ['anIndex'],
      [
        { keyword: 'at:', argument: 'anIndex' },
        { keyword: 'in:', newArgument: 'aDict' },
      ],
    );

    expect(made).toMatchObject({ error: expect.stringMatching(/in: needs a default/) });
  });

  it('refuses a keyword part with no argument, and an argument kept twice', () => {
    expect(signatureRowsFor('at:', ['anIndex'], [{ keyword: 'at:' }])).toMatchObject({
      error: expect.any(String),
    });
    expect(
      signatureRowsFor('at:put:', ARGS, [
        { keyword: 'at:', argument: 'anIndex' },
        { keyword: 'put:', argument: 'anIndex' },
      ]),
    ).toMatchObject({ error: expect.stringMatching(/anIndex.*more than once/) });
  });

  it('refuses a signature that changes nothing', () => {
    expect(
      signatureRowsFor('at:put:', ARGS, [
        { keyword: 'at:', argument: 'anIndex' },
        { keyword: 'put:', argument: 'anObject' },
      ]),
    ).toMatchObject({ error: expect.stringMatching(/unchanged/) });
  });
});

describe('what the assistant is told about a class rename, a signature change and an undo', () => {
  it('names each in plain words', () => {
    expect(
      describeRefactoring({
        kind: 'renameClass',
        target: ORDER_LINE,
        newName: 'LineItem',
        scope: 'wholeSystem',
      }),
    ).toBe('the rename of class OrderLine to LineItem, in the whole system');
    expect(
      describeRefactoring({
        kind: 'changeSignature',
        target: ORDER_LINE,
        isMeta: false,
        selector: 'at:',
        newSelector: 'at:in:',
        rows: [],
        scope: 'hierarchy',
      }),
    ).toBe('the change of OrderLine>>at: to #at:in:, in the class and its hierarchy');
  });

  it('asks for the scope and why on a class rename and a signature change', () => {
    expect(
      refactoringReply({
        kind: 'renameClass',
        target: ORDER_LINE,
        newName: 'LineItem',
        scope: 'wholeSystem',
      }),
    ).toContain('which scope you chose and why');
  });
});

describe('what the assistant is told about undoing the last change', () => {
  it('names the change, and says a refactoring opens a preview of its reversal', () => {
    const reply = undoReply({ kind: 'refactoring', label: 'Push up from OrderLine' });

    expect(reply).toMatch(/^Jasper opened the undo of "Push up from OrderLine"/);
    expect(reply).toContain('a preview of what it reverses');
    expect(reply).toContain('Nothing is undone unless they apply it.');
  });

  it('says any other change is undone only once the user confirms', () => {
    const reply = undoReply(
      { kind: 'methodEdit', label: 'Edit OrderLine>>total' },
      'when your answer is finished',
    );

    expect(reply).toMatch(
      /^Jasper will open the undo of "Edit OrderLine>>total" when your answer is finished/,
    );
    expect(reply).toContain('Nothing is undone unless they confirm it.');
  });
});

import { describe, it, expect } from 'vitest';
import {
  moveDestinationsFor,
  type AssistantRefactoring,
  describeRefactoring,
  hoistFor,
  newClassNameProblem,
  newClassVarNameProblem,
  newComponentClassNameProblem,
  newInstVarProblem,
  newInstVarNameProblem,
  newSelectorProblem,
  refactoringReply,
  signatureRowsFor,
  splitInstVarsFor,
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

describe('which names the class-variable and class-reshaping refactorings accept', () => {
  it('accepts a new class-variable name, and refuses the same or a bad one', () => {
    expect(newClassVarNameProblem('Rate', 'TaxRate')).toBeUndefined();
    expect(newClassVarNameProblem('Rate', 'Rate')).toBe('Rate is the name it already has.');
    expect(newClassVarNameProblem('Rate', 'Tax Rate')).toBeDefined();
  });

  it('accepts an instance variable to add only when it starts lowercase or with an underscore', () => {
    expect(newInstVarProblem('discount')).toBeUndefined();
    expect(newInstVarProblem('_cache')).toBeUndefined();
    expect(newInstVarProblem('Discount')).toBe(
      'Discount is not an instance-variable name: a lowercase letter or underscore, then ' +
        'letters, digits or underscores.',
    );
  });

  it('accepts a new class name only when it starts with an uppercase letter', () => {
    expect(newComponentClassNameProblem('Address')).toBeUndefined();
    expect(newComponentClassNameProblem('address')).toBe(
      'address is not a class name: an uppercase letter, then letters, digits or underscores.',
    );
  });
});

describe('which members an assistant superclass extraction pulls up', () => {
  const candidates = {
    decline: null,
    sharedParent: 'Object',
    methods: [
      { selector: 'total', kind: 'identical' as const, defaultChecked: true, reason: null },
      { selector: 'tax', kind: 'divergent' as const, defaultChecked: false, reason: null },
      {
        selector: 'rate',
        kind: 'unhoistable' as const,
        defaultChecked: false,
        reason:
          'Cannot pull up #rate: it uses class/pool variable(s) not defined on the new superclass (Rate).',
      },
    ],
    instVars: [
      { name: 'qty', kind: 'identical' as const, defaultChecked: true },
      { name: 'note', kind: 'partial' as const, defaultChecked: false },
    ],
  };

  it("pulls up what Jasper's own extraction offers by default when the assistant names nothing", () => {
    expect(hoistFor(candidates)).toEqual({ methods: ['total'], instVars: ['qty'] });
  });

  it('pulls up exactly the members named, and nothing of a kind left unnamed', () => {
    expect(hoistFor(candidates, ['tax'])).toEqual({ methods: ['tax'], instVars: [] });
    expect(hoistFor(candidates, undefined, ['note'])).toEqual({ methods: [], instVars: ['note'] });
  });

  it('says why a member cannot be pulled up, and names the ones that can', () => {
    expect(hoistFor(candidates, ['rate'])).toEqual({
      error:
        'Cannot pull up #rate: it uses class/pool variable(s) not defined on the new superclass (Rate).',
    });
    expect(hoistFor(candidates, ['size'])).toEqual({
      error: 'There is no method #size to pull up; the ones that can be are #total, #tax.',
    });
    expect(hoistFor(candidates, [], ['price'])).toEqual({
      error: 'There is no instance variable price to pull up; the ones that can be are qty, note.',
    });
  });
});

describe('which instance variables an assistant class split extracts', () => {
  it("extracts the class's own instance variables named, once each", () => {
    expect(
      splitInstVarsFor('Person', ['street', 'city', 'name'], [' street', 'city', 'city']),
    ).toEqual(['street', 'city']);
  });

  it('names its own instance variables when asked for one it does not have', () => {
    expect(splitInstVarsFor('Person', ['street', 'city'], ['zip'])).toEqual({
      error: 'Person has no instance variable of its own named zip; its own are street, city.',
    });
    expect(splitInstVarsFor('Person', [], ['zip'])).toEqual({
      error: 'Person has no instance variables of its own to extract.',
    });
  });
});

describe('what the assistant is told about the class-variable and class-reshaping refactorings', () => {
  it('names each in plain words', () => {
    const cases: Array<[AssistantRefactoring, string]> = [
      [
        { kind: 'renameClassVar', target: ORDER_LINE, name: 'Rate', newName: 'TaxRate' },
        'the rename of class variable Rate of OrderLine to TaxRate',
      ],
      [
        { kind: 'addInstVar', target: ORDER_LINE, name: 'discount', accessors: true },
        'the addition of instance variable discount, with accessors, to OrderLine',
      ],
      [
        { kind: 'addInstVar', target: ORDER_LINE, name: 'discount', accessors: false },
        'the addition of instance variable discount to OrderLine',
      ],
      [
        { kind: 'removeInstVar', target: ORDER_LINE, name: 'note' },
        'the removal of instance variable note from OrderLine',
      ],
      [
        {
          kind: 'extractSuperclass',
          target: ORDER_LINE,
          newName: 'Line',
          siblings: ['TaxLine'],
          hoist: { methods: ['total'], instVars: ['qty'] },
        },
        'the extraction of superclass Line above OrderLine and TaxLine, pulling up #total and qty',
      ],
      [
        {
          kind: 'extractSuperclass',
          target: ORDER_LINE,
          newName: 'Line',
          siblings: [],
          hoist: { methods: [], instVars: [] },
        },
        'the extraction of superclass Line above OrderLine',
      ],
      [
        { kind: 'splitClass', target: ORDER, newName: 'Address', instVars: ['street', 'city'] },
        'the split of Order, moving street and city into a new class Address',
      ],
    ];

    expect(cases.map(([r]) => describeRefactoring(r))).toEqual(cases.map(([, words]) => words));
  });
});

describe('where an instance variable can move to', () => {
  const at = (className: string, dictIndex = 1) => ({
    className,
    dictIndex,
    dictName: `D${dictIndex}`,
  });
  const ancestors = [at('Line', 2), at('Object')];

  it("takes each destination from the class's own lineage, with its dictionary", () => {
    expect(moveDestinationsFor('up', 'OrderLine', ['Line'], ancestors)).toEqual([at('Line', 2)]);
  });

  it('refuses a class outside the lineage, naming the ones that are in it', () => {
    expect(moveDestinationsFor('up', 'OrderLine', ['Order'], ancestors)).toEqual({
      error: 'Order is not a superclass of OrderLine; its superclasses are Line and Object.',
    });
    expect(moveDestinationsFor('down', 'OrderLine', ['Order'], [at('RushLine')])).toEqual({
      error: 'Order is not a subclass of OrderLine; its subclasses are RushLine.',
    });
  });

  it('says so when there is nowhere to move it', () => {
    expect(moveDestinationsFor('down', 'OrderLine', ['RushLine'], [])).toEqual({
      error: 'OrderLine has no subclasses to move it down to.',
    });
  });
});

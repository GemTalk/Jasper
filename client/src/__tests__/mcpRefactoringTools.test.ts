import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../browserQueries', () => ({
  executeFetchString: vi.fn((_session: unknown, _code: string) => ''),
  queuedNbQueryExecutorUsing: vi.fn(),
  getMethodSource: vi.fn(() => ''),
  getSiblingClassNames: vi.fn(() => []),
  globalNameInUse: vi.fn(() => false),
  getClassHierarchy: vi.fn(() => []),
  getClassDescendantNames: vi.fn(() => []),
  BrowserQueryError: class BrowserQueryError extends Error {},
}));

import * as queries from '../browserQueries';
import { McpUiHooks, REFACTORING_NOT_INSTALLED, registerMcpTools } from '../mcpTools';
import { fakeActiveSession } from './fakeActiveSession';
import { SYSTEM_PROMPT } from '../assistant/assistantPanel';
import { REFACTORING_TOOLS } from '../mcpSharedText';

type Handler = (
  args: Record<string, unknown>,
) => Promise<{ content: Array<{ type: string; text: string }>; isError?: boolean }>;

const descriptions = new Map<string, string>();

function register(rbSupportAvailable: boolean | undefined) {
  const tools = new Map<string, Handler>();
  const server = {
    tool: (name: string, description: string, _schema: unknown, handler: Handler) => {
      descriptions.set(name, description);
      tools.set(name, handler);
    },
  };
  const ui = {
    startRefactoring: vi.fn(async () => 'opened'),
    undoLast: vi.fn(async () => 'undo opened'),
  } as unknown as McpUiHooks;
  registerMcpTools(
    server as unknown as Parameters<typeof registerMcpTools>[0],
    () =>
      fakeActiveSession({ id: 7, gci: {}, handle: {}, stoneVersion: '3.7.4', rbSupportAvailable }),
    () => {},
    ui,
  );
  return { tools, ui };
}

/** The stone finds every class the tools ask about, in UserGlobals at index 2, unless `problem`
 *  names what it reports instead. */
function stoneFinds(problem?: string): void {
  vi.mocked(queries.executeFetchString).mockImplementation(() =>
    problem ? `error\t${problem}` : 'found\t2\tUserGlobals',
  );
}

const ORDER_LINE = { className: 'OrderLine', dictIndex: 2, dictName: 'UserGlobals' };

describe('the refactoring tools both MCP servers list', () => {
  it('are each carried out in the window, under the same name the standalone server refuses', () => {
    const { tools } = register(true);

    expect(REFACTORING_TOOLS.map((t) => t.name).filter((name) => !tools.has(name))).toEqual([]);
    expect(
      [...tools.keys()]
        .filter((name) =>
          /^(rename|push|move_(methods|instance)|change|undo|add_instance|remove_instance|extract|split)_/.test(
            name,
          ),
        )
        .sort(),
    ).toEqual(REFACTORING_TOOLS.map((t) => t.name).sort());
  });
});

describe('what the assistant does when the user leaves out what a refactoring needs', () => {
  it.each([
    ['rename_method_in_jasper', 'the new selector'],
    ['rename_instance_variable_in_jasper', 'the new name'],
    ['move_methods_in_jasper', 'the class to move them to'],
    ['move_instance_variable_in_jasper', 'the class to move it to'],
    ['rename_class_in_jasper', 'the new name'],
    [
      'change_method_signature_in_jasper',
      'the new signature, or what senders pass for a new argument',
    ],
    ['rename_class_variable_in_jasper', 'the new name'],
    ['add_instance_variable_in_jasper', 'its name'],
    ['extract_superclass_in_jasper', "the new superclass's name"],
    ['split_class_in_jasper', "the new class's name, or which instance variables move to it"],
  ])('%s tells the model to ask in the chat for %s rather than invent it', (tool, what) => {
    register(true);

    expect(descriptions.get(tool)).toContain(
      `When the user has not given ${what}, ask for it in the chat; never make one up.`,
    );
  });

  it('the system prompt forbids reshaping classes by hand where a refactoring tool does it', () => {
    expect(SYSTEM_PROMPT).toContain(
      'Never rename classes or class variables, add, remove, rename or move instance variables, extract a superclass, split a class, or rename, re-sign or move methods, by compiling class definitions or methods yourself',
    );
  });

  it('the system prompt keeps a new instance variable or a class move in the one proposal with the code that needs it', () => {
    expect(SYSTEM_PROMPT).toContain(
      "Everything one request needs goes in that one proposal, so one Apply does it all in the right order: an instance variable the new code uses goes in its class's definition, and a class moved to another dictionary or class category is a moveClass change.",
    );
    expect(SYSTEM_PROMPT).toContain('When the request is only a refactoring, nothing else,');
  });

  it('the system prompt says to ask in the chat before refactoring with a missing name', () => {
    expect(SYSTEM_PROMPT).toContain(
      "When the user has not said the new name, the new arguments, the new class's name, or where methods should move to, ask in the chat before calling the tool; never make one up.",
    );
  });
});

describe("the assistant's refactorings, which only ever open Jasper's own preview", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stoneFinds();
  });

  it.each([
    [
      'rename_method_in_jasper',
      { className: 'OrderLine', selector: 'total', newSelector: 'sum', scope: 'class' },
    ],
    [
      'rename_instance_variable_in_jasper',
      { className: 'OrderLine', name: 'qty', newName: 'quantity' },
    ],
    ['push_methods_in_jasper', { direction: 'up', className: 'OrderLine', selectors: ['tax'] }],
    [
      'move_methods_in_jasper',
      { className: 'OrderLine', selectors: ['tax'], targetClass: 'Order' },
    ],
    [
      'move_instance_variable_in_jasper',
      { direction: 'up', className: 'OrderLine', name: 'qty', to: ['Line'] },
    ],
    [
      'rename_class_in_jasper',
      { className: 'OrderLine', newName: 'LineItem', scope: 'wholeSystem' },
    ],
    [
      'change_method_signature_in_jasper',
      {
        className: 'OrderLine',
        selector: 'tax',
        newSignature: [{ keyword: 'taxIn:', newArgument: 'aRegion', default: 'nil' }],
        scope: 'class',
      },
    ],
    [
      'rename_class_variable_in_jasper',
      { className: 'OrderLine', name: 'Rate', newName: 'TaxRate' },
    ],
    ['add_instance_variable_in_jasper', { className: 'OrderLine', name: 'discount' }],
    ['remove_instance_variable_in_jasper', { className: 'OrderLine', name: 'note' }],
    ['extract_superclass_in_jasper', { className: 'OrderLine', newName: 'Line' }],
    [
      'split_class_in_jasper',
      { className: 'Order', instanceVariables: ['street'], newName: 'Address' },
    ],
  ])(
    '%s refuses, saying how to install it, when the stone has no refactoring engine',
    async (tool, args) => {
      for (const installed of [false, undefined]) {
        const { tools, ui } = register(installed);
        const result = await tools.get(tool)!(args);
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toBe(`Error: ${REFACTORING_NOT_INSTALLED}`);
        expect(ui.startRefactoring).not.toHaveBeenCalled();
      }
      expect(REFACTORING_NOT_INSTALLED).toContain('Install Server Support');
    },
  );

  it('opens a method rename with the new selector, the scope and why, in the session it read', async () => {
    const { tools, ui } = register(true);
    const result = await tools.get('rename_method_in_jasper')!({
      className: 'OrderLine',
      classSide: true,
      selector: 'at:put:',
      newSelector: 'atIndex:put:',
      scope: 'wholeSystem',
      why: 'Senders are in other dictionaries.',
    });

    expect(result.content[0].text).toBe('opened');
    expect(ui.startRefactoring).toHaveBeenCalledWith(
      {
        kind: 'renameMethod',
        target: ORDER_LINE,
        isMeta: true,
        selector: 'at:put:',
        newSelector: 'atIndex:put:',
        scope: 'wholeSystem',
        why: 'Senders are in other dictionaries.',
      },
      7,
    );
    const asked = vi.mocked(queries.executeFetchString).mock.calls[0][1];
    expect(asked).toContain("#(#'at:put:') reject:");
    expect(asked).toContain('value: cls class');
  });

  it('refuses a method rename that changes the number of arguments, before asking the stone', async () => {
    const { tools, ui } = register(true);
    const result = await tools.get('rename_method_in_jasper')!({
      className: 'OrderLine',
      selector: 'at:put:',
      newSelector: 'put:',
      scope: 'class',
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/keep 2 selector parts.*change of signature/);
    expect(queries.executeFetchString).not.toHaveBeenCalled();
    expect(ui.startRefactoring).not.toHaveBeenCalled();
  });

  it("passes on the stone's reason when the class lacks what the refactoring works on", async () => {
    stoneFinds('OrderLine does not define #tax.');
    const { tools, ui } = register(true);
    const result = await tools.get('push_methods_in_jasper')!({
      direction: 'down',
      className: 'OrderLine',
      selectors: ['tax'],
    });

    expect(result.content[0].text).toBe('Error: OrderLine does not define #tax.');
    expect(ui.startRefactoring).not.toHaveBeenCalled();
  });

  it('opens an instance-variable rename with the new name, trimmed', async () => {
    const { tools, ui } = register(true);
    await tools.get('rename_instance_variable_in_jasper')!({
      className: 'OrderLine',
      name: 'qty',
      newName: ' quantity ',
    });

    expect(ui.startRefactoring).toHaveBeenCalledWith(
      { kind: 'renameInstVar', target: ORDER_LINE, name: 'qty', newName: 'quantity' },
      7,
    );
  });

  it('refuses an instance-variable name that is not an identifier', async () => {
    const { tools, ui } = register(true);
    const result = await tools.get('rename_instance_variable_in_jasper')!({
      className: 'OrderLine',
      name: 'qty',
      newName: '2qty',
    });

    expect(result.isError).toBe(true);
    expect(ui.startRefactoring).not.toHaveBeenCalled();
  });

  it('opens a push of several methods in the direction asked', async () => {
    const { tools, ui } = register(true);
    await tools.get('push_methods_in_jasper')!({
      direction: 'down',
      className: 'OrderLine',
      selectors: ['tax', 'total'],
    });

    expect(ui.startRefactoring).toHaveBeenCalledWith(
      {
        kind: 'pushMethods',
        direction: 'down',
        target: ORDER_LINE,
        isMeta: false,
        selectors: ['tax', 'total'],
      },
      7,
    );
  });

  it("finds a move's target class too, looking in the source's dictionary for a side flip", async () => {
    const { tools, ui } = register(true);
    await tools.get('move_methods_in_jasper')!({
      className: 'OrderLine',
      dictionary: 'Orders',
      selectors: ['tax'],
      targetClass: 'OrderLine',
    });

    const calls = vi.mocked(queries.executeFetchString).mock.calls.map((c) => c[1]);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain('Orders');
    expect(ui.startRefactoring).toHaveBeenCalledWith(
      {
        kind: 'moveMethods',
        target: ORDER_LINE,
        isMeta: false,
        selectors: ['tax'],
        destination: ORDER_LINE,
      },
      7,
    );
  });

  it('moves an instance variable to the subclasses named, each as its own lineage has it', async () => {
    const { tools, ui } = register(true);
    const below = (className: string) => ({ ...ORDER_LINE, className, parentName: 'OrderLine' });
    vi.mocked(queries.getClassDescendantNames).mockReturnValue([
      below('TaxLine'),
      below('GiftLine'),
      below('RushLine'),
    ]);

    await tools.get('move_instance_variable_in_jasper')!({
      direction: 'down',
      className: 'OrderLine',
      name: 'qty',
      to: ['TaxLine', 'GiftLine'],
    });

    const calls = vi.mocked(queries.executeFetchString).mock.calls.map((c) => c[1]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("#'qty'");
    expect(ui.startRefactoring).toHaveBeenCalledWith(
      {
        kind: 'moveInstVar',
        direction: 'down',
        target: ORDER_LINE,
        name: 'qty',
        destinations: [
          { ...ORDER_LINE, className: 'TaxLine' },
          { ...ORDER_LINE, className: 'GiftLine' },
        ],
      },
      7,
    );
  });

  it("refuses a destination outside the class's lineage, naming the classes that are in it", async () => {
    const { tools, ui } = register(true);
    vi.mocked(queries.getClassHierarchy).mockReturnValue([
      { kind: 'superclass', className: 'Object', dictIndex: 1, dictName: 'Globals' },
      { kind: 'superclass', className: 'Line', dictIndex: 2, dictName: 'UserGlobals' },
    ] as ReturnType<typeof queries.getClassHierarchy>);

    const result = await tools.get('move_instance_variable_in_jasper')!({
      direction: 'up',
      className: 'OrderLine',
      name: 'qty',
      to: ['Order'],
    });

    expect(ui.startRefactoring).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain(
      'Order is not a superclass of OrderLine; its superclasses are Line and Object.',
    );
  });
});

/** As stoneFinds, and the method's current arguments when the signature is analysed. */
function stoneFindsMethodWithArguments(argNames: string[]): void {
  vi.mocked(queries.executeFetchString).mockImplementation((_session, code: string) =>
    code.includes('GsChangeSignatureRefactoring')
      ? JSON.stringify({ selectorKind: 'keyword', arity: argNames.length, argNames, decline: null })
      : 'found\t2\tUserGlobals',
  );
}

describe('a class rename, a signature change and an undo the assistant asks for', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stoneFinds();
  });

  it('opens a class rename with the new name, the scope and why, in the session it read', async () => {
    const { tools, ui } = register(true);

    await tools.get('rename_class_in_jasper')!({
      className: 'OrderLine',
      newName: ' LineItem ',
      scope: 'hierarchy',
      why: 'Only its subclasses refer to it.',
    });

    expect(ui.startRefactoring).toHaveBeenCalledWith(
      {
        kind: 'renameClass',
        target: ORDER_LINE,
        newName: 'LineItem',
        scope: 'hierarchy',
        why: 'Only its subclasses refer to it.',
      },
      7,
    );
  });

  it('refuses a new class name that is not a class name, before asking the stone', async () => {
    const { tools, ui } = register(true);

    const result = await tools.get('rename_class_in_jasper')!({
      className: 'OrderLine',
      newName: 'Line Item',
      scope: 'wholeSystem',
    });

    expect(result.isError).toBe(true);
    expect(queries.executeFetchString).not.toHaveBeenCalled();
    expect(ui.startRefactoring).not.toHaveBeenCalled();
  });

  it("opens a signature change built from the method's own arguments, in the order asked", async () => {
    stoneFindsMethodWithArguments(['anIndex', 'anObject']);
    const { tools, ui } = register(true);

    await tools.get('change_method_signature_in_jasper')!({
      className: 'OrderLine',
      selector: 'at:put:',
      newSignature: [
        { keyword: 'put:', argument: 'anObject' },
        { keyword: 'at:', argument: 'anIndex' },
      ],
      scope: 'wholeSystem',
      why: 'Senders are everywhere.',
    });

    expect(ui.startRefactoring).toHaveBeenCalledWith(
      {
        kind: 'changeSignature',
        target: ORDER_LINE,
        isMeta: false,
        selector: 'at:put:',
        newSelector: 'put:at:',
        rows: [
          { part: 'put:', hasArg: true, argName: 'anObject', defaultValue: '', originalIndex: 2 },
          { part: 'at:', hasArg: true, argName: 'anIndex', defaultValue: '', originalIndex: 1 },
        ],
        scope: 'wholeSystem',
        why: 'Senders are everywhere.',
      },
      7,
    );
  });

  it('names the arguments the method has when asked to keep one it does not', async () => {
    stoneFindsMethodWithArguments(['anIndex']);
    const { tools, ui } = register(true);

    const result = await tools.get('change_method_signature_in_jasper')!({
      className: 'OrderLine',
      selector: 'at:',
      newSignature: [{ keyword: 'at:', argument: 'index' }],
      scope: 'class',
    });

    expect(result.content[0].text).toBe(
      'Error: at: has no argument named index; its arguments are anIndex.',
    );
    expect(ui.startRefactoring).not.toHaveBeenCalled();
  });

  it('opens the undo of the last change in the session it works in, with or without the refactoring engine', async () => {
    for (const installed of [true, false]) {
      const { tools, ui } = register(installed);

      const result = await tools.get('undo_last_change_in_jasper')!({});

      expect(result.content[0].text).toBe('undo opened');
      expect(ui.undoLast).toHaveBeenCalledWith(7);
    }
  });
});

/** As stoneFinds, and the engine's answers for a superclass extraction or a class split. */
function stoneFindsForReshape(answers: { candidates?: object; decline?: string }): void {
  vi.mocked(queries.executeFetchString).mockImplementation((_session, code: string) => {
    if (code.includes('candidatesForClass:')) return JSON.stringify(answers.candidates ?? {});
    if (
      code.includes('GsExtractSuperclassRefactoring') ||
      code.includes('GsSplitClassRefactoring')
    ) {
      return JSON.stringify({ decline: answers.decline ?? null, affectedCount: 1 });
    }
    return 'found\t2\tUserGlobals';
  });
}

const LINE_CANDIDATES = {
  decline: null,
  methods: [
    { selector: 'total', kind: 'identical', defaultChecked: true },
    { selector: 'tax', kind: 'divergent', defaultChecked: false },
  ],
  instVars: [{ name: 'qty', kind: 'identical', defaultChecked: true }],
};

describe('the class-variable and class-reshaping refactorings the assistant asks for', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stoneFinds();
  });

  it('opens a class-variable rename with the new name, after checking the class defines it', async () => {
    const { tools, ui } = register(true);

    await tools.get('rename_class_variable_in_jasper')!({
      className: 'OrderLine',
      name: 'Rate',
      newName: ' TaxRate ',
    });

    expect(vi.mocked(queries.executeFetchString).mock.calls[0][1]).toContain('classVarNames');
    expect(ui.startRefactoring).toHaveBeenCalledWith(
      { kind: 'renameClassVar', target: ORDER_LINE, name: 'Rate', newName: 'TaxRate' },
      7,
    );
  });

  it('opens the addition of an instance variable, with accessors only when asked', async () => {
    const { tools, ui } = register(true);

    await tools.get('add_instance_variable_in_jasper')!({
      className: 'OrderLine',
      name: 'discount',
    });
    await tools.get('add_instance_variable_in_jasper')!({
      className: 'OrderLine',
      name: 'discount',
      accessors: true,
    });

    expect(vi.mocked(ui.startRefactoring).mock.calls.map((c) => c[0])).toEqual([
      { kind: 'addInstVar', target: ORDER_LINE, name: 'discount', accessors: false },
      { kind: 'addInstVar', target: ORDER_LINE, name: 'discount', accessors: true },
    ]);
  });

  it('refuses to add an instance variable whose name starts with a capital, before asking the stone', async () => {
    const { tools, ui } = register(true);

    const result = await tools.get('add_instance_variable_in_jasper')!({
      className: 'OrderLine',
      name: 'Discount',
    });

    expect(result.isError).toBe(true);
    expect(queries.executeFetchString).not.toHaveBeenCalled();
    expect(ui.startRefactoring).not.toHaveBeenCalled();
  });

  it('opens the removal of an instance variable the class defines', async () => {
    const { tools, ui } = register(true);

    await tools.get('remove_instance_variable_in_jasper')!({
      className: 'OrderLine',
      name: 'note',
    });

    expect(ui.startRefactoring).toHaveBeenCalledWith(
      { kind: 'removeInstVar', target: ORDER_LINE, name: 'note' },
      7,
    );
  });

  it('opens a superclass extraction pulling up what Jasper offers by default, when no members are named', async () => {
    stoneFindsForReshape({ candidates: LINE_CANDIDATES });
    vi.mocked(queries.getSiblingClassNames).mockReturnValue(['TaxLine', 'GiftLine']);
    const { tools, ui } = register(true);

    await tools.get('extract_superclass_in_jasper')!({
      className: 'OrderLine',
      newName: 'Line',
      siblings: ['TaxLine'],
    });

    expect(ui.startRefactoring).toHaveBeenCalledWith(
      {
        kind: 'extractSuperclass',
        target: ORDER_LINE,
        newName: 'Line',
        siblings: ['TaxLine'],
        hoist: { methods: ['total'], instVars: ['qty'] },
      },
      7,
    );
  });

  it('names the siblings there are when asked to pull up a class that is not one', async () => {
    vi.mocked(queries.getSiblingClassNames).mockReturnValue(['TaxLine']);
    const { tools, ui } = register(true);

    const result = await tools.get('extract_superclass_in_jasper')!({
      className: 'OrderLine',
      newName: 'Line',
      siblings: ['Order'],
    });

    expect(result.content[0].text).toBe(
      'Error: Order is not a sibling of OrderLine; its siblings are TaxLine.',
    );
    expect(ui.startRefactoring).not.toHaveBeenCalled();
  });

  it("refuses a new class name already in use, and passes on the engine's own refusal", async () => {
    stoneFindsForReshape({ candidates: LINE_CANDIDATES });
    vi.mocked(queries.globalNameInUse).mockReturnValueOnce(true);
    const { tools, ui } = register(true);

    const taken = await tools.get('extract_superclass_in_jasper')!({
      className: 'OrderLine',
      newName: 'Line',
    });
    stoneFindsForReshape({
      candidates: { instVars: [{ name: 'street' }] },
      decline: 'Cannot split.',
    });
    const declined = await tools.get('split_class_in_jasper')!({
      className: 'OrderLine',
      instanceVariables: ['street'],
      newName: 'Address',
    });

    expect(taken.content[0].text).toBe('Error: The name Line is already in use. Choose another.');
    expect(declined.content[0].text).toBe('Error: Cannot split.');
    expect(ui.startRefactoring).not.toHaveBeenCalled();
  });

  it("opens a class split moving the class's own instance variables named into the new class", async () => {
    stoneFindsForReshape({ candidates: { instVars: [{ name: 'street' }, { name: 'city' }] } });
    const { tools, ui } = register(true);

    await tools.get('split_class_in_jasper')!({
      className: 'OrderLine',
      instanceVariables: ['street', 'city'],
      newName: 'Address',
    });

    expect(ui.startRefactoring).toHaveBeenCalledWith(
      { kind: 'splitClass', target: ORDER_LINE, newName: 'Address', instVars: ['street', 'city'] },
      7,
    );
  });
});

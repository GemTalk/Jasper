import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../browserQueries', () => ({
  executeFetchString: vi.fn((_session: unknown, _code: string) => ''),
  queuedNbQueryExecutorUsing: vi.fn(),
  getMethodSource: vi.fn(() => ''),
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
  const ui = { startRefactoring: vi.fn(async () => 'opened') } as unknown as McpUiHooks;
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
    expect([...tools.keys()].filter((name) => /^(rename|push|move)_/.test(name)).sort()).toEqual(
      REFACTORING_TOOLS.map((t) => t.name).sort(),
    );
  });
});

describe('what the assistant does when the user leaves out what a refactoring needs', () => {
  it.each([
    ['rename_method_in_jasper', 'the new selector'],
    ['rename_instance_variable_in_jasper', 'the new name'],
    ['move_methods_in_jasper', 'the class to move them to'],
    ['move_instance_variable_in_jasper', 'the class to move it to'],
  ])('%s tells the model to ask in the chat for %s rather than invent it', (tool, what) => {
    register(true);

    expect(descriptions.get(tool)).toContain(
      `When the user has not given ${what}, ask for it in the chat; never make one up.`,
    );
  });

  it('the system prompt forbids reshaping classes by hand where a refactoring tool does it', () => {
    expect(SYSTEM_PROMPT).toContain(
      'Never rename, add to or move instance variables, or rename or move methods, by compiling class definitions or methods yourself',
    );
  });

  it('the system prompt says to ask in the chat before refactoring with a missing name', () => {
    expect(SYSTEM_PROMPT).toContain(
      'When the user has not said the new name, or where methods should move to, ask in the chat before calling the tool; never make one up.',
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

  it('moves an instance variable to the classes named, after finding each, in the session it read', async () => {
    const { tools, ui } = register(true);

    await tools.get('move_instance_variable_in_jasper')!({
      direction: 'down',
      className: 'OrderLine',
      name: 'qty',
      to: ['TaxLine', 'GiftLine'],
    });

    const calls = vi.mocked(queries.executeFetchString).mock.calls.map((c) => c[1]);
    expect(calls).toHaveLength(3);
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
});

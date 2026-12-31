/**
 * Run Test, Push Up and Push Down each come as two gestures, split the way Remove is
 * (explorerRemoveMethodsCommand.test.ts): VS Code hands a command in a multi-select tree both
 * the clicked row and the selection, so the button drawn on a row acts on that row, and the
 * right-click entry acts on the selection.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', () => ({
  getClassesWithCategory: vi.fn(() => []),
  getClassEnvironments: vi.fn(() => []),
  getDictionaryNames: vi.fn(() => ['UserGlobals']),
  getClassHierarchy: vi.fn(() => []),
  getClassDescendantNames: vi.fn(() => []),
  getMethodInstVarAccess: vi.fn(() => []),
  isKernelClass: vi.fn(() => false),
}));
vi.mock('../../gciLog', () => ({
  logInfo: vi.fn(),
  logWarning: vi.fn(),
  logError: vi.fn(),
  getGciLog: vi.fn(() => ({ show: vi.fn(), appendLine: vi.fn() })),
  _resetGciLogForTests: vi.fn(),
}));

import * as vscode from 'vscode';
import { __resetConfig } from '../../__mocks__/vscode';
import { ExplorerController, IvarItem, MethodItem } from '../../gemstoneExplorer';
import { registeredExplorerCommand } from '../helpers/explorerCommands';

function row(selector: string, isMeta = false): MethodItem {
  return new MethodItem(
    isMeta,
    { selector, category: 'tests', overrideBits: 0, sessionBit: 0 },
    'tests',
  );
}

let runTestMethods: ReturnType<typeof vi.fn>;
let pushMethod: ReturnType<typeof vi.fn>;
let pushMethods: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  __resetConfig();
  runTestMethods = vi
    .spyOn(ExplorerController.prototype, 'runTestMethods')
    .mockResolvedValue(undefined);
  pushMethod = vi.spyOn(ExplorerController.prototype, 'pushMethod').mockResolvedValue(undefined);
  pushMethods = vi.spyOn(ExplorerController.prototype, 'pushMethods').mockResolvedValue(undefined);
});

describe("a test row's ▶ button", () => {
  it('runs its own row, and only that row, when several are selected', () => {
    const [a, b] = [row('testA'), row('testB')];

    registeredExplorerCommand('gemstone.explorer.runTestMethod')(a, [a, b]);

    expect(runTestMethods).toHaveBeenCalledTimes(1);
    expect(runTestMethods).toHaveBeenCalledWith([a]);
  });
});

describe('Run Test(s) on the context menu', () => {
  it('runs the whole selection in one call', () => {
    const [a, b, c] = [row('testA'), row('testB'), row('testC')];

    registeredExplorerCommand('gemstone.explorer.runTestMethods')(b, [a, b, c]);

    expect(runTestMethods).toHaveBeenCalledTimes(1);
    expect(runTestMethods).toHaveBeenCalledWith([a, b, c]);
  });

  it('runs just the right-clicked row when it is outside the selection', () => {
    const [a, b, c] = [row('testA'), row('testB'), row('testC')];

    registeredExplorerCommand('gemstone.explorer.runTestMethods')(c, [a, b]);

    expect(runTestMethods).toHaveBeenCalledWith([c]);
  });

  it('runs just the clicked row on a one-argument call', () => {
    const a = row('testA');

    registeredExplorerCommand('gemstone.explorer.runTestMethods')(a);

    expect(runTestMethods).toHaveBeenCalledWith([a]);
  });

  it('leaves out selected rows that are not methods', () => {
    const a = row('testA');

    registeredExplorerCommand('gemstone.explorer.runTestMethods')(a, [a, new IvarItem('X', 'y')]);

    expect(runTestMethods).toHaveBeenCalledWith([a]);
  });
});

describe.each([
  ['up', 'gemstone.explorer.pushUpMethod', 'gemstone.explorer.pushUpMethods'],
  ['down', 'gemstone.explorer.pushDownMethod', 'gemstone.explorer.pushDownMethods'],
] as const)('pushing %s', (direction, rowCommand, selectionCommand) => {
  it("the row's arrow pushes its own row, and only that row, when several are selected", () => {
    const [a, b] = [row('a'), row('b')];

    registeredExplorerCommand(rowCommand)(a, [a, b]);

    expect(pushMethod).toHaveBeenCalledWith(a, direction);
    expect(pushMethods).not.toHaveBeenCalled();
  });

  it('the context-menu entry pushes the whole selection in one call', () => {
    const [a, b, c] = [row('a'), row('b'), row('c')];

    registeredExplorerCommand(selectionCommand)(a, [a, b, c]);

    expect(pushMethods).toHaveBeenCalledTimes(1);
    expect(pushMethods).toHaveBeenCalledWith([a, b, c], direction);
    expect(pushMethod).not.toHaveBeenCalled();
  });

  it('the context-menu entry pushes just the right-clicked row when it is outside the selection', () => {
    const [a, b, c] = [row('a'), row('b'), row('c')];

    registeredExplorerCommand(selectionCommand)(c, [a, b]);

    expect(pushMethods).toHaveBeenCalledWith([c], direction);
  });

  it('reports a push that throws instead of dropping it', async () => {
    pushMethods.mockRejectedValue(new Error('session gone'));

    registeredExplorerCommand(selectionCommand)(row('a'));

    await vi.waitFor(() =>
      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining('session gone'),
      ),
    );
  });
});

describe('selecting methods in the Methods pane', () => {
  it('tells the right-click menu whether the selection holds a test', () => {
    const sync = vi
      .spyOn(ExplorerController.prototype, 'syncMethodSelectionContext')
      .mockImplementation(() => {});
    registeredExplorerCommand('gemstone.explorer.runTestMethods');
    const createTreeView = vi.mocked(vscode.window.createTreeView);
    const index = createTreeView.mock.calls.findIndex((c) => c[0] === 'gemstoneExplorerMethods');
    const methodView = createTreeView.mock.results[index].value as {
      onDidChangeSelection: ReturnType<typeof vi.fn>;
    };
    const listeners = methodView.onDidChangeSelection.mock.calls.map(
      (c) => c[0] as (e: { selection: unknown[] }) => void,
    );
    const selection = [row('tearDown'), row('testA')];
    vi.spyOn(ExplorerController.prototype, 'openClickedMethod').mockResolvedValue(true);

    for (const listener of listeners) listener({ selection });

    expect(sync).toHaveBeenCalledWith(selection);
  });
});

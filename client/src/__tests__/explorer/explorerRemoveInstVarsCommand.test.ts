/**
 * The instance-variable rows' two removal gestures, split the way the Methods pane's are
 * (explorerRemoveMethodsCommand.test.ts): VS Code hands both the clicked row and the selection,
 * so the row's 🗑 (`removeInstVar`) removes its own row, and **Remove Instance Variable(s)…** on
 * the context menu (`removeInstVars`) removes the selection in one call, so one question and one
 * reshape cover all of it.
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

const REMOVE_ROW = 'gemstone.explorer.removeInstVar';
const REMOVE_SELECTION = 'gemstone.explorer.removeInstVars';

const ivar = (name: string, className = 'Account'): IvarItem => new IvarItem(className, name);

let removeInstVar: ReturnType<typeof vi.fn>;
let removeInstVars: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  __resetConfig();
  removeInstVar = vi
    .spyOn(ExplorerController.prototype, 'removeInstVar')
    .mockResolvedValue(undefined);
  removeInstVars = vi
    .spyOn(ExplorerController.prototype, 'removeInstVars')
    .mockResolvedValue(undefined);
});

describe("an instance-variable row's trash button", () => {
  it('removes its own row, and only that row, when several are selected', () => {
    const [a, b, c] = [ivar('balance'), ivar('owner'), ivar('opened')];

    registeredExplorerCommand(REMOVE_ROW)(a, [a, b, c]);

    expect(removeInstVar).toHaveBeenCalledTimes(1);
    expect(removeInstVar).toHaveBeenCalledWith(a);
    expect(removeInstVars).not.toHaveBeenCalled();
  });
});

describe('Remove Instance Variable(s)… on the context menu', () => {
  it('passes the whole selection in one call', () => {
    const [a, b, c] = [ivar('balance'), ivar('owner'), ivar('opened')];

    registeredExplorerCommand(REMOVE_SELECTION)(a, [a, b, c]);

    expect(removeInstVars).toHaveBeenCalledTimes(1);
    expect(removeInstVars).toHaveBeenCalledWith([a, b, c]);
    expect(removeInstVar).not.toHaveBeenCalled();
  });

  it('removes just the right-clicked row when it is outside the selection', () => {
    // VS Code does not select a row right-clicked outside the selection, so it means itself.
    const [a, b, c] = [ivar('balance'), ivar('owner'), ivar('opened')];

    registeredExplorerCommand(REMOVE_SELECTION)(c, [a, b]);

    expect(removeInstVars).toHaveBeenCalledWith([c]);
  });

  it('removes just the clicked row on a one-argument call', () => {
    const a = ivar('balance');

    registeredExplorerCommand(REMOVE_SELECTION)(a);

    expect(removeInstVars).toHaveBeenCalledWith([a]);
  });

  it('leaves out selected rows that are not instance variables', () => {
    const a = ivar('balance');
    const method = new MethodItem(
      false,
      { selector: 'balance', category: 'accessing', overrideBits: 0, sessionBit: 0 },
      'accessing',
    );

    registeredExplorerCommand(REMOVE_SELECTION)(a, [a, method]);

    expect(removeInstVars).toHaveBeenCalledWith([a]);
  });

  it('does nothing when handed no instance-variable row', () => {
    registeredExplorerCommand(REMOVE_SELECTION)(undefined, []);

    expect(removeInstVars).not.toHaveBeenCalled();
  });

  it('reports a removal that throws instead of dropping it', async () => {
    removeInstVars.mockRejectedValue(new Error('session gone'));

    registeredExplorerCommand(REMOVE_SELECTION)(ivar('balance'));

    await vi.waitFor(() =>
      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining('session gone'),
      ),
    );
  });
});

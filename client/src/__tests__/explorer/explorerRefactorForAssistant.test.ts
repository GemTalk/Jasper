import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
// The controller module pulls in browserQueries (-> native GCI). Stub it; each flow below is
// spied out, or stops at its first prompt or at a preview that finds nothing to change.
vi.mock('../../browserQueries', () => ({
  startRenameInstVarPreview: vi.fn(() => '{"changes":[]}'),
  clearRenameInstVarPreview: vi.fn(),
}));
vi.mock('../../refactoring/pushMethodCommand', () => ({ pushMethod: vi.fn() }));
vi.mock('../../refactoring/instVarStructureCommand', () => ({ moveInstVar: vi.fn() }));

import * as vscode from 'vscode';
import { ExplorerController } from '../../gemstoneExplorer';
import { pushMethod } from '../../refactoring/pushMethodCommand';
import { moveInstVar } from '../../refactoring/instVarStructureCommand';
import * as queries from '../../browserQueries';
import type { SessionManager, ActiveSession } from '../../sessionManager';
import type { AssistantRefactoring } from '../../assistant/refactorings';

const ORDER_LINE = { className: 'OrderLine', dictIndex: 3, dictName: 'Orders' };
const ORDER = { className: 'Order', dictIndex: 4, dictName: 'Sales' };

function makeController(): ExplorerController {
  const session = { rbSupportAvailable: true } as unknown as ActiveSession;
  const sessionManager = { getSelectedSession: () => session } as unknown as SessionManager;
  return new ExplorerController(sessionManager);
}

beforeEach(() => vi.clearAllMocks());

describe("opening the Jasper Assistant's refactorings as the Explorer's own", () => {
  it("opens a method rename on the assistant's class, filled in with its selector, scope and reason", async () => {
    const ctl = makeController();
    const rename = vi.spyOn(ctl, 'renameMethodNamed').mockResolvedValue(false);

    await ctl.refactorForAssistant({
      kind: 'renameMethod',
      target: ORDER_LINE,
      isMeta: true,
      selector: 'at:put:',
      newSelector: 'atIndex:put:',
      scope: 'wholeSystem',
      why: 'Senders are everywhere.',
    });

    expect(rename).toHaveBeenCalledWith('OrderLine', 'at:put:', true, 3, 'Orders', {
      parts: ['atIndex:', 'put:'],
      scope: 'wholeSystem',
      note: expect.stringMatching(
        /Jasper Assistant, in the whole system\. Senders are everywhere\./,
      ),
    });
  });

  it('previews an instance-variable rename under the name agreed in the chat, without asking for it again', async () => {
    const ctl = makeController();

    await ctl.refactorForAssistant({
      kind: 'renameInstVar',
      target: ORDER_LINE,
      name: 'qty',
      newName: 'quantity',
    });

    expect(vscode.window.showInputBox).not.toHaveBeenCalled();
    const call = vi.mocked(queries.startRenameInstVarPreview).mock.calls[0];
    expect([call[1], call[2], call[3], call[5]]).toEqual(['OrderLine', 'qty', 'quantity', 3]);
  });

  it("pushes the assistant's methods from its class, not the one the Explorer shows", async () => {
    vi.mocked(pushMethod).mockResolvedValue(undefined);
    const ctl = makeController();
    ctl.state.className = 'Unrelated';
    ctl.state.dictIndex = 1;

    await ctl.refactorForAssistant({
      kind: 'pushMethods',
      direction: 'down',
      target: ORDER_LINE,
      isMeta: false,
      selectors: ['tax', 'total'],
    });

    expect(pushMethod).toHaveBeenCalledWith(
      expect.objectContaining({
        direction: 'down',
        sourceClass: 'OrderLine',
        selectors: ['tax', 'total'],
        dict: 3,
      }),
    );
  });

  it('moves methods to another class, or to the other side when the class is their own', async () => {
    const ctl = makeController();
    const run = vi
      .spyOn(ctl as unknown as { runMoveToClass: () => Promise<void> }, 'runMoveToClass')
      .mockResolvedValue();
    const move = (destination: typeof ORDER): AssistantRefactoring => ({
      kind: 'moveMethods',
      target: ORDER_LINE,
      isMeta: false,
      selectors: ['tax'],
      destination,
    });

    await ctl.refactorForAssistant(move(ORDER));
    await ctl.refactorForAssistant(move(ORDER_LINE));

    const payload = [{ selector: 'tax', isMeta: false, category: '', ...ORDER_LINE }];
    expect(run.mock.calls[0].slice(1)).toEqual([payload, 'Order', 'Sales', 4, false]);
    expect(run.mock.calls[1].slice(1)).toEqual([payload, 'OrderLine', 'Orders', 3, true]);
  });

  it('moves an instance variable to the classes named, without asking which', async () => {
    vi.mocked(moveInstVar).mockResolvedValue(false);
    const ctl = makeController();

    await ctl.refactorForAssistant({
      kind: 'moveInstVar',
      direction: 'up',
      target: ORDER_LINE,
      name: 'qty',
      destinations: [ORDER],
    });

    expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
    expect(vi.mocked(moveInstVar).mock.calls[0].slice(1)).toEqual([
      'up',
      'OrderLine',
      'qty',
      [ORDER],
      3,
    ]);
  });
});

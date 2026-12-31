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
vi.mock('../../refactoring/instVarRefactorCommand', () => ({
  runInstVarRefactor: vi.fn(async () => undefined),
}));
vi.mock('../../refactoring/safeDelete', async (orig) => ({
  ...(await orig()),
  decideSafeDelete: vi.fn(async () => 'silent'),
}));
vi.mock('../../refactoring/extractSuperclassCommand', () => ({
  extractSuperclassCommand: vi.fn(async () => undefined),
  insertSuperclassCommand: vi.fn(),
}));
vi.mock('../../refactoring/splitClassCommand', () => ({
  splitClassCommand: vi.fn(async () => undefined),
}));
vi.mock('../../refactoring/changeSignatureCommand', () => ({
  beginChangeSignature: vi.fn(async () => false),
  changeSignatureCommand: vi.fn(),
}));

import * as vscode from 'vscode';
import { ExplorerController } from '../../gemstoneExplorer';
import { pushMethod } from '../../refactoring/pushMethodCommand';
import { moveInstVar } from '../../refactoring/instVarStructureCommand';
import { beginChangeSignature } from '../../refactoring/changeSignatureCommand';
import { runInstVarRefactor } from '../../refactoring/instVarRefactorCommand';
import { extractSuperclassCommand } from '../../refactoring/extractSuperclassCommand';
import { splitClassCommand } from '../../refactoring/splitClassCommand';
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

  it("opens a class rename on the assistant's class, filled in with its new name, scope and reason", async () => {
    const ctl = makeController();
    const rename = vi.spyOn(ctl, 'renameClassNamed').mockResolvedValue();

    await ctl.refactorForAssistant({
      kind: 'renameClass',
      target: ORDER_LINE,
      newName: 'LineItem',
      scope: 'hierarchy',
      why: 'Only its subclasses refer to it.',
    });

    expect(rename).toHaveBeenCalledWith('OrderLine', 3, {
      newName: 'LineItem',
      scope: 'hierarchy',
      note: expect.stringMatching(
        /Jasper Assistant, in the class and its hierarchy\. Only its subclasses refer to it\./,
      ),
    });
  });

  it("opens a signature change on the assistant's method, filled in with its new signature and scope", async () => {
    const ctl = makeController();
    const rows = [
      { part: 'at:', hasArg: true, argName: 'k', defaultValue: '', originalIndex: 1 },
      { part: 'in:', hasArg: true, argName: 'aDict', defaultValue: 'nil', originalIndex: 0 },
    ];

    await ctl.refactorForAssistant({
      kind: 'changeSignature',
      target: ORDER_LINE,
      isMeta: true,
      selector: 'at:',
      newSelector: 'at:in:',
      rows,
      scope: 'class',
    });

    expect(beginChangeSignature).toHaveBeenCalledWith(
      { className: 'OrderLine', selector: 'at:', isMeta: true, dictIndex: 3, dictName: 'Orders' },
      expect.objectContaining({ onApplied: expect.any(Function) }),
      {
        rows,
        scope: 'class',
        note: expect.stringMatching(/Jasper Assistant, in this class only\./),
      },
    );
  });

  it('renames a class variable under the name agreed in the chat', async () => {
    const ctl = makeController();
    const rename = vi.spyOn(ctl, 'renameClassVarNamed').mockResolvedValue(false);

    await ctl.refactorForAssistant({
      kind: 'renameClassVar',
      target: ORDER_LINE,
      name: 'Rate',
      newName: 'TaxRate',
    });

    expect(rename).toHaveBeenCalledWith('OrderLine', 'Rate', 3, 'TaxRate');
  });

  it("adds an instance variable to the assistant's class, with accessors as agreed, asking nothing", async () => {
    const ctl = makeController();
    ctl.state.dictIndex = 1;

    await ctl.refactorForAssistant({
      kind: 'addInstVar',
      target: ORDER_LINE,
      name: 'discount',
      accessors: true,
    });

    expect(vscode.window.showInputBox).not.toHaveBeenCalled();
    expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
    expect(runInstVarRefactor).toHaveBeenCalledWith(
      expect.objectContaining({
        op: 'add',
        className: 'OrderLine',
        ivarNames: 'discount',
        dict: 3,
        accessorSpecs: expect.any(Array),
      }),
    );
  });

  it('opens the removal of an instance variable as a preview, even one no method uses', async () => {
    const ctl = makeController();
    vi.spyOn(
      ctl as unknown as { scanReferences: () => Promise<unknown> },
      'scanReferences',
    ).mockResolvedValue({ references: [], scanFailed: false, truncated: false });

    await ctl.refactorForAssistant({ kind: 'removeInstVar', target: ORDER_LINE, name: 'note' });

    expect(runInstVarRefactor).toHaveBeenCalledWith(
      expect.objectContaining({
        op: 'remove',
        className: 'OrderLine',
        ivarNames: ['note'],
        dict: 3,
        autoApply: false,
      }),
    );
  });

  it("extracts a superclass from the assistant's class with its name, siblings and members", async () => {
    const ctl = makeController();
    const hoist = { methods: ['total'], instVars: ['qty'] };

    await ctl.refactorForAssistant({
      kind: 'extractSuperclass',
      target: ORDER_LINE,
      newName: 'Line',
      siblings: ['TaxLine'],
      hoist,
    });

    expect(vi.mocked(extractSuperclassCommand).mock.calls[0]).toEqual([
      expect.objectContaining({ className: 'OrderLine', dict: 3 }),
      { newName: 'Line', siblings: ['TaxLine'], hoist },
    ]);
  });

  it("splits the assistant's class, moving the instance variables named into the new class", async () => {
    const ctl = makeController();

    await ctl.refactorForAssistant({
      kind: 'splitClass',
      target: ORDER,
      newName: 'Address',
      instVars: ['street', 'city'],
    });

    expect(vi.mocked(splitClassCommand).mock.calls[0]).toEqual([
      expect.objectContaining({ className: 'Order', dict: 4 }),
      { newName: 'Address', instVars: ['street', 'city'] },
    ]);
  });
});

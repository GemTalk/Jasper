import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', () => ({
  defaultQueryExecutorUsing: () => execute,
  deleteMethod: vi.fn(() => 'Deleted: Order class>>old'),
  getDictionaryNames: vi.fn(() => ['UserGlobals', 'Sales']),
  moveClass: vi.fn(() => 'Moved class: Order'),
  recategorizeClass: vi.fn(() => 'Recategorized: Order'),
}));
vi.mock('../../undo/recordClassEdit', () => ({
  beginClassDeletion: vi.fn(),
  beginClassEdit: vi.fn(() => recording('Move class Order to Sales')),
}));
vi.mock('../../undo/recordClassCategoryEdit', () => ({
  beginClassCategoryEdit: vi.fn(() => ({
    commit: () => pushUndoEntry({ ...deletion, label: 'Move class Order to category Billing' }),
  })),
}));
vi.mock('../../undo/recordMethodEdit', () => ({
  beginMethodDeletion: vi.fn(() => ({ commit: () => pushUndoEntry(deletion) })),
}));

import * as vscode from 'vscode';
import * as queries from '../../browserQueries';
import { proposalApplyDeps, rereadWhenFree } from '../proposalApply';
import type { ProposedChange } from '../proposedChanges';
import { fakeActiveSession } from '../../__tests__/fakeActiveSession';
import { SESSION_BUSY_MESSAGE } from '../../gciLibraryError';
import {
  collectClaimedSave,
  peekUndoEntry,
  pushUndoEntry,
  resetUndoStacks,
  UndoCollector,
} from '../../undo/undoStack';
import type { NewUndoEntry } from '../../undo/undoTypes';

const deletion: NewUndoEntry = {
  kind: 'methodEdit',
  sessionId: 3,
  label: 'Delete Order class>>#old',
  slots: [],
  before: [],
  after: [],
};
let collector: UndoCollector;
/** A recording that pushes an entry labelled `label` when committed, and notes an abandon. */
const recording = (label: string) => ({
  commit: () => pushUndoEntry({ ...deletion, label }),
  abandon: vi.fn(() => abandoned.push(label)),
});
let abandoned: string[] = [];

let execute = vi.fn((_code: string) => '');
const writeFile = vi.fn(async (_uri: vscode.Uri, _bytes: Uint8Array) => {});
const session = fakeActiveSession({ id: 3, gci: {}, handle: {}, stoneVersion: '3.7.5' });
const written = () =>
  writeFile.mock.calls.map(([uri, bytes]) => [uri.toString(), new TextDecoder().decode(bytes)]);

const method: ProposedChange = {
  kind: 'method',
  className: 'Order',
  isMeta: false,
  dictName: 'UserGlobals',
  selector: 'tax',
  category: 'accessing',
  oldSource: '',
  newSource: 'tax\n\t^tax',
};

const move: ProposedChange = {
  kind: 'moveClass',
  className: 'Order',
  dictName: 'UserGlobals',
  toDictName: 'Sales',
  toCategory: 'Billing',
  oldSource: '',
  newSource: '',
};

describe("applying a proposed change through Jasper's own save", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    writeFile.mockReset();
    writeFile.mockImplementation(async () => {});
    execute = vi.fn((_code: string) => '');
    resetUndoStacks();
    collector = { sessionId: 3, entries: [] };
    abandoned = [];
    (vscode.workspace as unknown as { fs: unknown }).fs = { writeFile };
  });

  it("saves a method through its class's new-method document, in its category", async () => {
    const change: ProposedChange = {
      kind: 'method',
      className: 'Order',
      isMeta: false,
      dictName: 'UserGlobals',
      selector: 'total',
      category: 'accessing',
      oldSource: 'total\n\t^x',
      newSource: 'total\n\t^x rounded',
    };

    await proposalApplyDeps(session, collector).apply(change, 'total\n\t^x rounded');

    expect(written()).toEqual([
      ['gemstone://3/UserGlobals/Order/instance/accessing/new-method', 'total\n\t^x rounded'],
    ]);
  });

  it('deletes a method, and says why when GemStone refuses', async () => {
    const change: ProposedChange = {
      kind: 'deleteMethod',
      className: 'Order',
      isMeta: true,
      dictName: 'UserGlobals',
      selector: 'old',
      category: 'deprecated',
      oldSource: 'old',
    };
    await proposalApplyDeps(session, collector).apply(change, '');
    vi.mocked(queries.deleteMethod).mockReturnValueOnce('Not found: old');

    await expect(proposalApplyDeps(session, collector).apply(change, '')).rejects.toThrow(
      'Not found: old',
    );
    expect(queries.deleteMethod).toHaveBeenCalledWith(session, 'Order', true, 'old', 'UserGlobals');
  });

  it('moves a class to another dictionary and category, each recorded as part of the Apply', async () => {
    await proposalApplyDeps(session, collector).apply(move, '');

    expect(collector.entries.map((e) => e.label)).toEqual([
      'Move class Order to Sales',
      'Move class Order to category Billing',
    ]);
  });

  it('says a class moved to its new dictionary when GemStone refuses its new category', async () => {
    vi.mocked(queries.recategorizeClass).mockReturnValueOnce('Not a class: Order');

    const note = await proposalApplyDeps(session, collector).apply(move, '');

    expect(note).toBe(
      "Moved Order to Sales, but could not file it under 'Billing': Not a class: Order",
    );
    expect(collector.entries.map((e) => e.label)).toEqual(['Move class Order to Sales']);
  });

  it('records nothing for a move that failed partway, and lets go of its recording', async () => {
    vi.mocked(queries.moveClass).mockImplementationOnce(() => {
      throw new Error('lost the session');
    });

    await expect(proposalApplyDeps(session, collector).apply(move, '')).rejects.toThrow(
      'lost the session',
    );
    expect(abandoned).toEqual(['Move class Order to Sales']);
    expect(collector.entries).toEqual([]);
  });

  it('stops, says why, and files nothing when the target dictionary already has the class name', async () => {
    const refusal = 'Sales already has Order. Moving it there would replace it.';
    vi.mocked(queries.moveClass).mockReturnValueOnce(refusal);

    await expect(proposalApplyDeps(session, collector).apply(move, '')).rejects.toThrow(refusal);
    expect(queries.recategorizeClass).not.toHaveBeenCalled();
    expect(abandoned).toEqual(['Move class Order to Sales']);
    expect(collector.entries).toEqual([]);
  });

  it('moves a class to its new dictionary only once when the busy session refuses its new category', async () => {
    vi.mocked(queries.recategorizeClass).mockImplementationOnce(() => {
      throw new Error(SESSION_BUSY_MESSAGE);
    });

    await proposalApplyDeps(session, collector).apply(move, '');

    expect(queries.moveClass).toHaveBeenCalledTimes(1);
    expect(collector.entries.map((e) => e.label)).toEqual([
      'Move class Order to Sales',
      'Move class Order to category Billing',
    ]);
  });

  it('records a deletion as part of the Apply, not on the stack', async () => {
    const change: ProposedChange = {
      kind: 'deleteMethod',
      className: 'Order',
      isMeta: true,
      dictName: 'UserGlobals',
      selector: 'old',
      category: 'deprecated',
      oldSource: 'old',
    };

    await proposalApplyDeps(session, collector).apply(change, '');

    expect(collector.entries.map((e) => e.label)).toEqual(['Delete Order class>>#old']);
    expect(peekUndoEntry(3)).toBeUndefined();
  });

  it("collects its own save when it lands, and not the user's save of other text to the same document", async () => {
    const recordSave = (uri: vscode.Uri, bytes: Uint8Array) =>
      collectClaimedSave(uri.toString(), new TextDecoder().decode(bytes), () =>
        pushUndoEntry({ ...deletion, label: new TextDecoder().decode(bytes) }),
      );
    writeFile.mockImplementation(async (uri, bytes) => {
      const users = new TextEncoder().encode('tax\n\t^0');
      recordSave(uri, users);
      recordSave(uri, bytes);
    });

    await proposalApplyDeps(session, collector).apply(method, method.newSource);
    recordSave(vscode.Uri.parse(written()[0][0]), new TextEncoder().encode(method.newSource));

    expect(collector.entries.map((e) => e.label)).toEqual([method.newSource]);
    expect(peekUndoEntry(3)?.label).toBe(method.newSource);
  });

  it("lets go of its claim on a save that failed, so the same text saved later is the user's", async () => {
    writeFile.mockRejectedValue(new Error('Unable to write file: line 2: expected expression'));

    await expect(
      proposalApplyDeps(session, collector).apply(method, method.newSource),
    ).rejects.toThrow('expected expression');
    collectClaimedSave(written()[0][0], method.newSource, () => pushUndoEntry(deletion));

    expect(collector.entries).toEqual([]);
    expect(peekUndoEntry(3)?.label).toBe(deletion.label);
  });

  it('saves a changed definition, then says which methods and subclasses stayed on the old version', async () => {
    const R = '\u0002';
    const F = '\u0001';
    execute.mockImplementation((code: string) =>
      code.includes('_objectForOop:')
        ? `Order>>tax${F}${R}OrderLine${F}`
        : code.includes('asOop printString')
          ? '12345'
          : '',
    );
    const change: ProposedChange = {
      kind: 'classDefinition',
      className: 'Order',
      dictName: 'UserGlobals',
      oldSource: "Object subclass: 'Order'",
      newSource: "Object subclass: 'Order' instVarNames: #(lines)",
    };

    const note = await proposalApplyDeps(session, collector).apply(change, change.newSource);

    expect(written()[0][0]).toBe('gemstone://3/UserGlobals/Order/definition');
    expect(execute.mock.calls.some(([code]) => code.includes('_objectForOop: 12345'))).toBe(true);
    expect(note).toBe(
      'These methods do not compile against the new shape of Order and stay on its old ' +
        'version: Order>>tax. OrderLine could not be given a new version, so it still inherits ' +
        'from the old version of Order.',
    );
  });

  it('retries a save the busy session refused, once it is free, and saves it once', async () => {
    writeFile.mockRejectedValueOnce(new Error(SESSION_BUSY_MESSAGE));

    await proposalApplyDeps(session, collector).apply(method, method.newSource);

    expect(written()).toEqual([
      ['gemstone://3/UserGlobals/Order/instance/accessing/new-method', method.newSource],
      ['gemstone://3/UserGlobals/Order/instance/accessing/new-method', method.newSource],
    ]);
  });

  it('retries a save whose error VS Code reworded, when the session is still busy after it', async () => {
    let busy = false;
    const held = fakeActiveSession({
      id: 3,
      gci: {},
      handle: {},
      stoneVersion: '3.7.5',
      isBusy: () => busy,
      onFreed: () => () => {},
    });
    writeFile.mockImplementationOnce(async () => {
      busy = true;
      setTimeout(() => (busy = false), 50);
      throw new Error('Unable to write file');
    });

    await proposalApplyDeps(held, collector).apply(method, method.newSource);

    expect(writeFile).toHaveBeenCalledTimes(2);
  });

  it('waits to save until the session is free', async () => {
    let busy = true;
    let freed = () => {};
    const held = fakeActiveSession({
      id: 3,
      gci: {},
      handle: {},
      stoneVersion: '3.7.5',
      isBusy: () => busy,
      onFreed: (listener: () => void) => {
        freed = listener;
        return () => {};
      },
    });

    const applying = proposalApplyDeps(held, collector).apply(method, method.newSource);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const savedWhileBusy = writeFile.mock.calls.length;
    busy = false;
    freed();
    await applying;

    expect([savedWhileBusy, writeFile.mock.calls.length]).toEqual([0, 1]);
  });

  it('retries only the read of what a definition left behind when the busy session refused it', async () => {
    let refused = false;
    execute.mockImplementation((code: string) => {
      if (code.includes('_objectForOop:') && !refused) {
        refused = true;
        throw new Error(SESSION_BUSY_MESSAGE);
      }
      return code.includes('_objectForOop:') ? '\u0002' : '12345';
    });
    const change: ProposedChange = {
      kind: 'classDefinition',
      className: 'Order',
      dictName: 'UserGlobals',
      oldSource: "Object subclass: 'Order'",
      newSource: "Object subclass: 'Order' instVarNames: #(lines)",
    };

    await proposalApplyDeps(session, collector).apply(change, change.newSource);

    expect(written()).toHaveLength(1);
    expect(
      execute.mock.calls.filter(([code]) => code.includes('_objectForOop: 12345')),
    ).toHaveLength(2);
    expect(execute.mock.calls.filter(([code]) => code.includes('asOop printString'))).toHaveLength(
      1,
    );
  });

  it('applies the fixes for methods a reshaped class left behind, and does not report them stranded', async () => {
    const R = '\u0002';
    const F = '\u0001';
    execute.mockImplementation((code: string) =>
      code.includes('_objectForOop:')
        ? `Order>>total${F}Order>>rate${F}${R}`
        : code.includes('asOop printString')
          ? '12345'
          : '',
    );
    const definition: ProposedChange = {
      kind: 'classDefinition',
      className: 'Order',
      dictName: 'UserGlobals',
      oldSource: "Object subclass: 'Order' instVarNames: #(lines rate)",
      newSource: "Object subclass: 'Order' instVarNames: #(lines)",
    };
    const fix: ProposedChange = { ...method, selector: 'total', oldSource: 'total\n\t^rate' };
    const drop: ProposedChange = {
      ...fix,
      kind: 'deleteMethod',
      selector: 'rate',
      oldSource: 'rate\n\t^rate',
    };
    const deps = proposalApplyDeps(session, collector, {
      title: 't',
      changes: [definition, fix, drop],
    });

    const note = await deps.apply(definition, definition.newSource);
    execute.mockClear();
    const reads = [await deps.currentSource(fix), await deps.currentSource(drop)];
    await deps.apply(drop, '');

    expect(note).toBeUndefined();
    expect(reads).toEqual([fix.oldSource, drop.oldSource]);
    expect(execute).not.toHaveBeenCalled();
    expect(queries.deleteMethod).not.toHaveBeenCalled();
  });

  it('reads a proposal again only once the session is free', async () => {
    let busy = true;
    const freed: Array<() => void> = [];
    const held = fakeActiveSession({
      id: 3,
      gci: {},
      handle: {},
      stoneVersion: '3.7.5',
      isBusy: () => busy,
      onFreed: (f: () => void) => (freed.push(f), () => {}),
    });
    const busyAtEachRead: boolean[] = [];
    execute.mockImplementation(() => (busyAtEachRead.push(busy), ''));
    setTimeout(() => {
      busy = false;
      freed.forEach((f) => f());
    }, 20);

    await rereadWhenFree(held, { title: 't', changes: [method] });

    expect(busyAtEachRead.length).toBeGreaterThan(0);
    expect(busyAtEachRead.every((b) => !b)).toBe(true);
  });

  it('gives up on a failure it cannot name as busy after two tries, though the session is busy each time', async () => {
    let busy = false;
    const held = fakeActiveSession({
      id: 3,
      gci: {},
      handle: {},
      stoneVersion: '3.7.5',
      isBusy: () => busy,
      onFreed: () => () => {},
    });
    writeFile.mockImplementation(async () => {
      busy = true;
      setTimeout(() => (busy = false), 20);
      throw new Error('Unable to write file: line 2: expected expression');
    });

    const attempt = proposalApplyDeps(held, collector).apply(method, method.newSource);

    await expect(attempt).rejects.toThrow('expected expression');
    expect(writeFile).toHaveBeenCalledTimes(3);
  });

  it('creates a new class through the new-class document, with nothing to carry over', async () => {
    const change: ProposedChange = {
      kind: 'classDefinition',
      className: 'Invoice',
      dictName: 'UserGlobals',
      oldSource: '',
      newSource: "Object subclass: 'Invoice'",
    };

    const note = await proposalApplyDeps(session, collector).apply(change, change.newSource);

    expect(written()[0][0]).toBe('gemstone://3/UserGlobals/new-class');
    expect(note).toBeUndefined();
    expect(execute).not.toHaveBeenCalled();
  });
});

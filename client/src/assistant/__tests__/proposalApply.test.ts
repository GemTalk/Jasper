import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', () => ({
  defaultQueryExecutorUsing: () => execute,
  deleteMethod: vi.fn(() => 'Deleted: Order class>>old'),
}));
vi.mock('../../undo/recordMethodEdit', () => ({
  beginMethodDeletion: vi.fn(() => ({ commit: () => undefined })),
}));

import * as vscode from 'vscode';
import * as queries from '../../browserQueries';
import { proposalApplyDeps } from '../proposalApply';
import type { ProposedChange } from '../proposedChanges';
import { fakeActiveSession } from '../../__tests__/fakeActiveSession';
import { SESSION_BUSY_MESSAGE } from '../../gciLibraryError';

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

describe("applying a proposed change through Jasper's own save", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    writeFile.mockReset();
    writeFile.mockImplementation(async () => {});
    execute = vi.fn((_code: string) => '');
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

    await proposalApplyDeps(session).apply(change, 'total\n\t^x rounded');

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
    await proposalApplyDeps(session).apply(change, '');
    vi.mocked(queries.deleteMethod).mockReturnValueOnce('Not found: old');

    await expect(proposalApplyDeps(session).apply(change, '')).rejects.toThrow('Not found: old');
    expect(queries.deleteMethod).toHaveBeenCalledWith(session, 'Order', true, 'old', 'UserGlobals');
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

    const note = await proposalApplyDeps(session).apply(change, change.newSource);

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

    await proposalApplyDeps(session).apply(method, method.newSource);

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

    await proposalApplyDeps(held).apply(method, method.newSource);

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

    const applying = proposalApplyDeps(held).apply(method, method.newSource);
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

    await proposalApplyDeps(session).apply(change, change.newSource);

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
    const deps = proposalApplyDeps(session, { title: 't', changes: [definition, fix, drop] });

    const note = await deps.apply(definition, definition.newSource);
    execute.mockClear();
    const reads = [await deps.currentSource(fix), await deps.currentSource(drop)];
    await deps.apply(drop, '');

    expect(note).toBeUndefined();
    expect(reads).toEqual([fix.oldSource, drop.oldSource]);
    expect(execute).not.toHaveBeenCalled();
    expect(queries.deleteMethod).not.toHaveBeenCalled();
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

    const attempt = proposalApplyDeps(held).apply(method, method.newSource);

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

    const note = await proposalApplyDeps(session).apply(change, change.newSource);

    expect(written()[0][0]).toBe('gemstone://3/UserGlobals/new-class');
    expect(note).toBeUndefined();
    expect(execute).not.toHaveBeenCalled();
  });
});

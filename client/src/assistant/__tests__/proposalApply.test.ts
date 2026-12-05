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

let execute = vi.fn((_code: string) => '');
const writeFile = vi.fn(async (_uri: vscode.Uri, _bytes: Uint8Array) => {});
const session = fakeActiveSession({ id: 3, gci: {}, handle: {}, stoneVersion: '3.7.5' });
const written = () =>
  writeFile.mock.calls.map(([uri, bytes]) => [uri.toString(), new TextDecoder().decode(bytes)]);

describe("applying a proposed change through Jasper's own save", () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
      oldSource: 'old',
    };
    await proposalApplyDeps(session).apply(change, '');
    vi.mocked(queries.deleteMethod).mockReturnValueOnce('Not found: old');

    await expect(proposalApplyDeps(session).apply(change, '')).rejects.toThrow('Not found: old');
    expect(queries.deleteMethod).toHaveBeenCalledWith(session, 'Order', true, 'old', 'UserGlobals');
  });

  it('saves a changed definition, then carries the methods to the new version and says what stayed', async () => {
    const R = '\u0002';
    const F = '\u0001';
    execute.mockImplementation((code: string) =>
      code.includes('_objectForOop:')
        ? `4${R}Order>>tax${F}${R}OrderLine${F}`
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

    expect(written()[0][0]).toBe('gemstone://3/UserGlobals/Order/definition/Order');
    expect(execute.mock.calls.some(([code]) => code.includes('_objectForOop: 12345'))).toBe(true);
    expect(note).toBe(
      'These methods do not compile against the new shape of Order and stay on its old ' +
        'version: Order>>tax. OrderLine still descends from the old version of Order.',
    );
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

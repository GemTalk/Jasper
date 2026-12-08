import { describe, it, expect, beforeEach, vi } from 'vitest';
vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../inspectRouter', () => ({ routeInspect: vi.fn() }));

import * as vscode from 'vscode';
import { conflictInspectAction, inspectConflictingObject } from '../conflictInspect';
import { routeInspect } from '../inspectRouter';
import {
  ConflictingObjectSummary,
  parseTransactionConflicts,
} from '../queries/transactionConflicts';
import { WRITE_WRITE_ANSWER } from '../queries/__tests__/conflictFixtures';
import { fakeActiveSession } from './fakeActiveSession';

const ACCOUNT: ConflictingObjectSummary = {
  oop: '12200449',
  className: 'Account',
  printString: 'an Account',
  kinds: ['Write-Write'],
};
const USER_GLOBALS: ConflictingObjectSummary = {
  oop: '12086785',
  className: 'SymbolDictionary',
  printString: "aSymbolDictionary( name: #'UserGlobals' )",
  kinds: ['Write-Write', 'Write-Dependency'],
};

describe('inspecting an object a refused commit collided on', () => {
  const open = vi.fn();
  const pick = vi.mocked(vscode.window.showQuickPick);

  beforeEach(() => {
    open.mockReset();
    pick.mockReset();
    vi.mocked(vscode.window.showInformationMessage).mockClear();
  });

  it('opens the only conflicting object without asking which', async () => {
    await inspectConflictingObject([ACCOUNT], open);

    expect(pick).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith(12200449n, 'Account (oop 12200449)');
  });

  it('asks which one when several collided, showing each by its print, class and oop', async () => {
    pick.mockResolvedValue(undefined);

    await inspectConflictingObject([ACCOUNT, USER_GLOBALS], open);

    const [items] = pick.mock.calls[0] as unknown as [vscode.QuickPickItem[]];
    expect(items.map((i) => i.label)).toEqual([
      'an Account',
      "aSymbolDictionary( name: #'UserGlobals' )",
    ]);
    expect(items[1].description).toBe('SymbolDictionary · oop 12086785');
    expect(items[1].detail).toBe('Collided in Write-Write, Write-Dependency');
  });

  it('opens the object picked from the list', async () => {
    pick.mockImplementation(async (items) => (items as vscode.QuickPickItem[])[1]);

    await inspectConflictingObject([ACCOUNT, USER_GLOBALS], open);

    expect(open).toHaveBeenCalledWith(12086785n, 'SymbolDictionary (oop 12086785)');
  });

  it('opens nothing when the list is dismissed', async () => {
    pick.mockResolvedValue(undefined);

    await inspectConflictingObject([ACCOUNT, USER_GLOBALS], open);

    expect(open).not.toHaveBeenCalled();
  });

  it('falls back to the class name for an object whose print did not come back', async () => {
    pick.mockResolvedValue(undefined);

    await inspectConflictingObject([{ ...ACCOUNT, printString: undefined }, USER_GLOBALS], open);

    const [items] = pick.mock.calls[0] as unknown as [vscode.QuickPickItem[]];
    expect(items[0].label).toBe('Account');
  });

  // The oop came back as text from the stone, and an oop can exceed what a JS
  // number holds exactly, so it must reach the Inspector as a bigint.
  it('passes an oop too large for a JS number through exactly', async () => {
    await inspectConflictingObject([{ ...ACCOUNT, oop: '9007199254740993' }], open);

    expect(open).toHaveBeenCalledWith(9007199254740993n, 'Account (oop 9007199254740993)');
  });

  it('tells the user, and opens nothing, when the stone named no objects', async () => {
    await inspectConflictingObject([], open);

    expect(open).not.toHaveBeenCalled();
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'The stone named no conflicting objects to inspect.',
    );
  });
});

describe('the Inspect action a refused commit offers', () => {
  const session = fakeActiveSession({ id: 3 });

  beforeEach(() => {
    vi.mocked(routeInspect).mockReset();
    vi.mocked(vscode.window.showQuickPick).mockReset();
  });

  it('opens a conflicting object in the session whose commit was refused', async () => {
    vi.mocked(vscode.window.showQuickPick).mockImplementation(
      async (items) => (items as vscode.QuickPickItem[])[1],
    );

    await conflictInspectAction(session, parseTransactionConflicts(WRITE_WRITE_ANSWER))?.();

    expect(routeInspect).toHaveBeenCalledWith(session, 12200449n, 'Account (oop 12200449)');
  });

  it('is not offered when the stone named no objects', () => {
    expect(
      conflictInspectAction(session, { commitResult: 'failure', categories: [] }),
    ).toBeUndefined();
  });

  it('is not offered when the conflict set could not be read', () => {
    expect(conflictInspectAction(session, undefined)).toBeUndefined();
  });
});

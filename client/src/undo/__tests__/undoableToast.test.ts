import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import * as vscode from 'vscode';
import { notifyUndoable, notifyUndoableFailure, notifyUndoableWarning } from '../undoableToast';
import { UNDO_COMMAND } from '../undoUi';
import { NewUndoEntry, UndoEntry } from '../undoTypes';
import { collectInto, popUndoEntry, pushUndoEntry, resetUndoStacks } from '../undoStack';

/**
 * The notice that follows an undoable action (#434).
 *
 * This is the affordance with no discovery cost — it is where the user is already looking.
 * What is pinned here is that the button appears only when something was actually recorded
 * (a dead Undo button is worse than none), and that the notice never makes the edit that
 * triggered it wait on the user's answer.
 */

const entry: UndoEntry = {
  id: 1,
  kind: 'methodEdit',
  sessionId: 1,
  label: 'Save Account>>#balance',
  slots: [],
  before: [],
  after: [],
};

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.clearAllMocks();
  resetUndoStacks();
  vi.mocked(vscode.window.showInformationMessage).mockResolvedValue(undefined);
  vi.mocked(vscode.window.showErrorMessage).mockResolvedValue(undefined);
  vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(undefined);
});

describe('notifyUndoableFailure', () => {
  it('offers Undo on an error notice, for the part that did go through', async () => {
    notifyUndoableFailure('Remove methods — not removed: #b. Removed: #a.', entry);
    await settle();
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      'Remove methods — not removed: #b. Removed: #a.',
      'Undo',
    );
  });

  it('runs the undo command when that button is pressed', async () => {
    vi.mocked(vscode.window.showErrorMessage).mockResolvedValue('Undo' as never);
    notifyUndoableFailure('Remove methods — not removed: #b. Removed: #a.', entry);
    await settle();
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(UNDO_COMMAND);
  });

  it('shows the error plain when nothing was recorded', async () => {
    notifyUndoableFailure('Remove methods — not removed: #a. Removed: none.', undefined);
    await settle();
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      'Remove methods — not removed: #a. Removed: none.',
    );
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });
});

describe('a warning notice after a change that went through with something left behind', () => {
  it('offers Undo on a warning notice for an action that went through with something left behind', async () => {
    notifyUndoableWarning(
      'Class definition updated; 1 method stays on the earlier version.',
      entry,
    );
    await settle();
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      'Class definition updated; 1 method stays on the earlier version.',
      'Undo',
    );
  });

  it('runs an extra button and then shows the notice again, so Undo is still offered', async () => {
    const run = vi.fn();
    const onTop = pushUndoEntry({ ...entry, id: undefined } as unknown as NewUndoEntry);
    vi.mocked(vscode.window.showWarningMessage)
      .mockResolvedValueOnce('Show Details' as never)
      .mockResolvedValueOnce('Undo' as never);
    notifyUndoableWarning('1 method stays on the earlier version.', onTop, {
      label: 'Show Details',
      run,
    });
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
    expect(vscode.window.showWarningMessage).toHaveBeenNthCalledWith(
      2,
      '1 method stays on the earlier version.',
      'Show Details',
      'Undo',
    );
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(UNDO_COMMAND);
  });

  it('stops offering Undo once its change is no longer the latest, so it cannot undo another', async () => {
    const run = vi.fn();
    const onTop = pushUndoEntry({ ...entry, id: undefined } as unknown as NewUndoEntry);
    vi.mocked(vscode.window.showWarningMessage)
      .mockImplementationOnce((async () => {
        popUndoEntry(onTop.sessionId); // reverted from somewhere else meanwhile
        return 'Show Details';
      }) as never)
      .mockResolvedValueOnce(undefined);
    notifyUndoableWarning('1 method stays on the earlier version.', onTop, {
      label: 'Show Details',
      run,
    });
    await settle();
    expect(vscode.window.showWarningMessage).toHaveBeenNthCalledWith(
      2,
      '1 method stays on the earlier version.',
      'Show Details',
    );
  });

  it('shows the warning plain when nothing was recorded', async () => {
    notifyUndoableWarning('Class definition updated.', undefined);
    await settle();
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith('Class definition updated.');
  });
});

describe('notifyUndoable', () => {
  it("holds back the notice of a step an action collects, and only that step's", async () => {
    collectInto({ sessionId: 1, entries: [] }, () =>
      notifyUndoable('Compiled method A>>#a', undefined),
    );

    notifyUndoable('Compiled method B>>#b', undefined);

    await vi.waitFor(() => expect(vscode.window.showInformationMessage).toHaveBeenCalled());
    expect(vi.mocked(vscode.window.showInformationMessage).mock.calls).toEqual([
      ['Compiled method B>>#b'],
    ]);
  });

  it('offers Undo when the action recorded one', async () => {
    notifyUndoable('Compiled method Account>>#balance', entry);
    await settle();
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'Compiled method Account>>#balance',
      'Undo',
    );
  });

  it('runs the undo command when the button is pressed', async () => {
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValue('Undo' as never);
    notifyUndoable('Compiled method Account>>#balance', entry);
    await settle();
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(UNDO_COMMAND);
  });

  it('labels the button Revert for a class edit', async () => {
    notifyUndoable('Class definition updated for Account', {
      id: 2,
      kind: 'classEdit',
      sessionId: 1,
      label: 'Redefine class Account',
      slots: [],
      before: [],
      after: [],
      stashKeys: [],
    });
    await settle();
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'Class definition updated for Account',
      'Revert',
    );
  });

  it('runs the undo command from the Revert button too — one command, one stack', async () => {
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValue('Revert' as never);
    notifyUndoable('Class definition updated for Account', {
      id: 2,
      kind: 'classEdit',
      sessionId: 1,
      label: 'Redefine class Account',
      slots: [],
      before: [],
      after: [],
      stashKeys: [],
    });
    await settle();
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(UNDO_COMMAND);
  });

  it('shows a plain notice when nothing was recorded', async () => {
    notifyUndoable('Compiled method Account>>#balance', undefined);
    await settle();
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'Compiled method Account>>#balance',
    );
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });

  it('does nothing when the toast is dismissed', async () => {
    notifyUndoable('Compiled method Account>>#balance', entry);
    await settle();
    expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith(UNDO_COMMAND);
  });

  it('returns while the toast is still unanswered', async () => {
    // The save must finish even if the toast sits there unanswered.
    vi.mocked(vscode.window.showInformationMessage).mockReturnValue(new Promise(() => {}) as never);
    expect(notifyUndoable('Compiled method Account>>#balance', entry)).toBeUndefined();
    await settle();
    expect(vscode.window.showInformationMessage).toHaveBeenCalled();
  });
});

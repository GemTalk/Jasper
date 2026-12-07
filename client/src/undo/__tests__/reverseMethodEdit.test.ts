import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', () => ({ defaultQueryExecutorUsing: () => () => '' }));
vi.mock('../../gciLog', () => ({ logInfo: vi.fn(), logWarning: vi.fn() }));
vi.mock('../queries/methodSlotQueries', () => ({
  captureMethodSlots: vi.fn(),
  applyMethodSlotOps: vi.fn(),
}));
vi.mock('../afterUndo', () => ({
  closeEditorsForRemovedMethods: vi.fn(),
  refreshExplorer: vi.fn(),
  refreshSearch: vi.fn(),
  reloadGemstoneEditors: vi.fn(),
  revealMethod: vi.fn(),
}));

import * as vscode from 'vscode';
import { applyMethodSlotOps, captureMethodSlots } from '../queries/methodSlotQueries';
import { closeEditorsForRemovedMethods, refreshSearch, revealMethod } from '../afterUndo';
import { reverseMethodEdit } from '../reverseMethodEdit';
import { MethodEditUndoEntry, MethodSlotState } from '../undoTypes';
import type { ActiveSession } from '../../sessionManager';
import {
  _resetAutoCommitStateForTests,
  registerSessionAutoCommit,
} from '../../autoCommit/autoCommitState';

/**
 * Undoing a method edit (#434).
 *
 * A method edit reverses with no preview: the user just made it, and it is one method.
 * (Naming the change and asking is the dispatcher's job, done for every kind alike — see
 * `undoLastCommand`.) What is pinned here is what this module asks on top of that — DRIFT.
 * If the method has changed since the edit was recorded, putting the old source back throws
 * that change away, and the user is asked first. Drift is a warning, never a refusal, which
 * is the same policy the refactoring undo follows.
 *
 * And what it does AFTER: a method the reversal deleted has its editors closed rather than
 * reloaded, since there is nothing left to read.
 */

const session = { id: 1 } as ActiveSession;

const has = (source: string): MethodSlotState => ({ exists: true, source, category: 'accessing' });
const gone: MethodSlotState = { exists: false, source: null, category: null };

function entry(before: MethodSlotState[], after: MethodSlotState[]): MethodEditUndoEntry {
  return {
    id: 1,
    kind: 'methodEdit',
    sessionId: session.id,
    label: 'Save Account>>#balance',
    slots: [
      { dict: 4, className: 'Account', isMeta: false, selector: 'balance', environmentId: 0 },
    ],
    before,
    after,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(applyMethodSlotOps).mockImplementation((_e, ops) =>
    ops.map((op) => ({ op, error: null })),
  );
});

describe('reverseMethodEdit', () => {
  it('puts the earlier source back and says it did not commit', async () => {
    vi.mocked(captureMethodSlots).mockReturnValue([has('balance ^2')]);

    const spent = await reverseMethodEdit(session, entry([has('balance ^1')], [has('balance ^2')]));

    expect(spent).toBe(true);
    const ops = vi.mocked(applyMethodSlotOps).mock.calls[0][1];
    expect(ops).toEqual([expect.objectContaining({ kind: 'recompile', source: 'balance ^1' })]);
    expect(vi.mocked(vscode.window.showInformationMessage).mock.calls[0][0]).toContain(
      'NOT committed',
    );
  });

  it('asks before discarding a change made since, and backs out if refused', async () => {
    vi.mocked(captureMethodSlots).mockReturnValue([has('balance ^99')]);
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(undefined);

    const spent = await reverseMethodEdit(session, entry([has('balance ^1')], [has('balance ^2')]));

    expect(spent).toBe(false);
    expect(applyMethodSlotOps).not.toHaveBeenCalled();
    // Modal, because it is destructive and easy to miss in a toast.
    expect(vi.mocked(vscode.window.showWarningMessage).mock.calls[0][1]).toEqual({ modal: true });
  });

  it('names every drifted method when there is more than one', async () => {
    vi.mocked(captureMethodSlots).mockReturnValue([has('a ^9'), has('b ^9')]);
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(undefined);
    const multi: MethodEditUndoEntry = {
      ...entry([has('a ^1'), has('b ^1')], [has('a ^2'), has('b ^2')]),
      slots: [
        { className: 'Account', isMeta: false, selector: 'a', environmentId: 0 },
        { className: 'Account', isMeta: false, selector: 'b', environmentId: 0 },
      ],
    };

    await reverseMethodEdit(session, multi);

    expect(vi.mocked(vscode.window.showWarningMessage).mock.calls[0][0]).toContain(
      '2 methods (Account>>#a, Account>>#b)',
    );
  });

  it('goes ahead when the drift is accepted — drift is a warning, not a refusal', async () => {
    vi.mocked(captureMethodSlots).mockReturnValue([has('balance ^99')]);
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Undo Anyway' as never);

    const spent = await reverseMethodEdit(session, entry([has('balance ^1')], [has('balance ^2')]));

    expect(spent).toBe(true);
    expect(applyMethodSlotOps).toHaveBeenCalled();
  });

  it('says so quietly when the method is already as it was, and uses the entry up', async () => {
    vi.mocked(captureMethodSlots).mockReturnValue([has('balance ^1')]);

    const spent = await reverseMethodEdit(session, entry([has('balance ^1')], [has('balance ^1')]));

    expect(spent).toBe(true);
    expect(applyMethodSlotOps).not.toHaveBeenCalled();
    expect(vscode.window.setStatusBarMessage).toHaveBeenCalled();
  });

  it('lands the Explorer on a method it brought back, in the dictionary it came back to', async () => {
    // Without the dictionary the Explorer takes the first class of that name on the symbol
    // list, which for a name bound twice is the one the undo never touched.
    vi.mocked(captureMethodSlots).mockReturnValue([gone]);

    await reverseMethodEdit(session, entry([has('balance ^1')], [gone]));

    expect(revealMethod).toHaveBeenCalledWith('Account', 'balance', false, 4);
  });

  it('does not go looking for a method it just removed', async () => {
    vi.mocked(captureMethodSlots).mockReturnValue([has('balance ^1')]);

    await reverseMethodEdit(session, entry([gone], [has('balance ^1')]));

    expect(revealMethod).not.toHaveBeenCalled();
  });

  it('closes the editors for a method it removed, naming the slot it removed', async () => {
    // Undoing a method you had just added deletes it, and a tab left open over it is one
    // save away from compiling it straight back.
    vi.mocked(captureMethodSlots).mockReturnValue([has('balance ^1')]);

    await reverseMethodEdit(session, entry([gone], [has('balance ^1')]));

    expect(closeEditorsForRemovedMethods).toHaveBeenCalledWith(session.id, [
      { dict: 4, className: 'Account', isMeta: false, selector: 'balance', environmentId: 0 },
    ]);
  });

  it('closes nothing when the reversal only put source back', async () => {
    // A restored or recompiled method still has source to read, so its editor is reloaded
    // rather than closed.
    vi.mocked(captureMethodSlots).mockReturnValue([has('balance ^2')]);

    await reverseMethodEdit(session, entry([has('balance ^1')], [has('balance ^2')]));

    expect(closeEditorsForRemovedMethods).toHaveBeenCalledWith(session.id, []);
  });

  it('keeps the entry when the reversal could not even run', async () => {
    // A throw means nothing was attempted, unlike a reversal the stone refused per slot —
    // which is reported and still uses the entry up, because the recorded "before" no
    // longer describes anything.
    vi.mocked(captureMethodSlots).mockReturnValue([gone]);
    vi.mocked(applyMethodSlotOps).mockImplementation(() => {
      throw new Error('session busy');
    });

    const spent = await reverseMethodEdit(session, entry([has('balance ^1')], [gone]));

    expect(spent).toBe(false);
    expect(vi.mocked(vscode.window.showErrorMessage).mock.calls[0][0]).toContain('session busy');
    expect(refreshSearch).not.toHaveBeenCalled();
  });

  it('resyncs GemStone Search, which caches what it searches', async () => {
    // A method the undo took away, or put back, changes what a source or selector search
    // should find. Search caches; it has to be told.
    vi.mocked(captureMethodSlots).mockReturnValue([gone]);

    await reverseMethodEdit(session, entry([has('balance ^1')], [gone]));

    expect(refreshSearch).toHaveBeenCalledWith(session.id);
  });

  it('reports a reversal that wrote nothing, and keeps the entry on offer', async () => {
    // Nothing landed, so the stone holds exactly what the entry describes. Using the entry up
    // there showed as the button moving on to the previous change the moment the failure was
    // reported, which reads as the undo having been silently spent.
    vi.mocked(captureMethodSlots).mockReturnValue([has('balance ^2')]);
    vi.mocked(applyMethodSlotOps).mockImplementation((_e, ops) =>
      ops.map((op) => ({ op, error: 'not writable' })),
    );

    const spent = await reverseMethodEdit(session, entry([has('balance ^1')], [has('balance ^2')]));

    expect(spent).toBe(false);
    expect(vi.mocked(vscode.window.showErrorMessage).mock.calls[0][0]).toContain('not writable');
  });

  it('uses the entry up when part of the reversal landed', async () => {
    // The recorded "before" no longer describes anything the stone holds, so offering the
    // entry again would reverse from a state it does not know.
    const twoSlots: MethodEditUndoEntry = {
      ...entry([has('balance ^1'), has('rate ^1')], [gone, has('rate ^2')]),
      slots: [
        { className: 'Account', isMeta: false, selector: 'balance', environmentId: 0 },
        { className: 'Account', isMeta: false, selector: 'rate', environmentId: 0 },
      ],
    };
    vi.mocked(captureMethodSlots).mockReturnValue([gone, has('rate ^2')]);
    vi.mocked(applyMethodSlotOps).mockImplementation((_e, ops) =>
      ops.map((op, i) => ({ op, error: i === 0 ? null : 'not writable' })),
    );

    const spent = await reverseMethodEdit(session, twoSlots);

    expect(spent).toBe('partial');
    expect(vi.mocked(vscode.window.showErrorMessage).mock.calls[0][0]).toContain('was partial');
  });

  it('keeps the entry when the current state could not even be read', async () => {
    vi.mocked(captureMethodSlots).mockImplementation(() => {
      throw new Error('session busy');
    });

    const spent = await reverseMethodEdit(session, entry([has('balance ^1')], [has('balance ^2')]));

    expect(spent).toBe(false);
    expect(vscode.window.showErrorMessage).toHaveBeenCalled();
  });
});

/**
 * Auto-commit (issue #254). The reversal writes through a raw executor, never through
 * `browserQueries`' `writing`, so it is the reverser that has to commit it: once when it
 * landed whole, and not at all when it landed in part.
 */
describe('reverseMethodEdit on an auto-commit session', () => {
  const commit = vi.fn(() => ({ success: true, err: { number: 0, message: '' } }));
  const armed = { id: 7, GciTsCommit: commit } as unknown as ActiveSession;
  const armedEntry = (): MethodEditUndoEntry => ({
    ...entry([has('balance ^1')], [has('balance ^2')]),
    sessionId: 7,
  });

  beforeEach(() => {
    _resetAutoCommitStateForTests();
    registerSessionAutoCommit(7, true);
    commit.mockClear();
  });
  afterEach(() => _resetAutoCommitStateForTests());

  it('commits the reversal once, and says so', async () => {
    vi.mocked(captureMethodSlots).mockReturnValue([has('balance ^2')]);

    await reverseMethodEdit(armed, armedEntry());

    expect(commit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(vscode.window.showInformationMessage).mock.calls[0][0]).toContain(
      'Committed — this session has auto-commit on.',
    );
  });

  it('commits nothing when part of the reversal failed, and says how to discard it', async () => {
    const twoSlots: MethodEditUndoEntry = {
      ...armedEntry(),
      slots: [
        { className: 'Account', isMeta: false, selector: 'balance', environmentId: 0 },
        { className: 'Account', isMeta: false, selector: 'rate', environmentId: 0 },
      ],
      before: [has('balance ^1'), has('rate ^1')],
      after: [has('balance ^2'), has('rate ^2')],
    };
    vi.mocked(captureMethodSlots).mockReturnValue([has('balance ^2'), has('rate ^2')]);
    vi.mocked(applyMethodSlotOps).mockImplementation((_e, ops) =>
      ops.map((op, i) => ({ op, error: i === 0 ? null : 'not writable' })),
    );

    await reverseMethodEdit(armed, twoSlots);

    expect(commit).not.toHaveBeenCalled();
    expect(vi.mocked(vscode.window.showErrorMessage).mock.calls[0][0]).toContain(
      'Nothing was committed. Abort to discard it',
    );
  });
});

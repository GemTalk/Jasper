import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../gciLog', () => ({ logInfo: vi.fn(), logWarning: vi.fn() }));
const region = vi.hoisted(() => ({ depth: 0 }));
vi.mock('../../autoCommit/autoCommitRunner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../autoCommit/autoCommitRunner')>()),
  runWithAutoCommitDeferred: async (_s: unknown, _what: string, run: () => Promise<unknown>) => {
    region.depth++;
    try {
      return await run();
    } finally {
      region.depth--;
    }
  },
}));
vi.mock('../reverseMethodEdit', () => ({ reverseMethodEdit: vi.fn() }));
vi.mock('../reverseClassEdit', () => ({ reverseClassEdit: vi.fn() }));
vi.mock('../reverseClassComment', () => ({ reverseClassComment: vi.fn() }));
vi.mock('../reverseClassVarEdit', () => ({ reverseClassVarEdit: vi.fn() }));
vi.mock('../reverseMethodCategoryEdit', () => ({ reverseMethodCategoryEdit: vi.fn() }));
vi.mock('../reverseDictionaryEdit', () => ({ reverseDictionaryEdit: vi.fn() }));
vi.mock('../reverseClassCategoryEdit', () => ({ reverseClassCategoryEdit: vi.fn() }));
// undoVerb comes from the real module: it is a pure one-liner over the entry's kind, and a
// hand-written copy in the mock would be free to drift from the verb the UI actually shows.
vi.mock('../undoUi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../undoUi')>()),
  refreshUndoUi: vi.fn(),
}));
vi.mock('../../refactoring/refactoringUndoAvailability', () => ({
  checkRefactoringUndoAvailable: vi.fn(),
  warnUndoUnsupported: vi.fn(),
}));
vi.mock('../../refactoring/undoRefactoringCommand', () => ({
  undoLastRefactoringCommand: vi.fn(),
}));
vi.mock('../undoPlanPanel', () => ({ showUndoPlanPanel: vi.fn() }));
vi.mock('../queries/methodSlotQueries', () => ({ captureMethodSlots: vi.fn() }));
vi.mock('../queries/classVarQueries', () => ({ captureClassVar: vi.fn() }));
vi.mock('../queries/classSlotQueries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../queries/classSlotQueries')>()),
  captureClassSlots: vi.fn(() => []),
  getClassDefinitionPairs: vi.fn(() => []),
}));
// Only the dictionary-name read is stood in for; it is what the plan's row labels cost.
vi.mock('../../browserQueries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../browserQueries')>()),
  getDictionaryNames: vi.fn(() => ['UserGlobals', 'Globals']),
}));

import * as vscode from 'vscode';
import { captureClassSlots, getClassDefinitionPairs } from '../queries/classSlotQueries';
import { reverseMethodEdit } from '../reverseMethodEdit';
import { reverseClassEdit } from '../reverseClassEdit';
import { reverseClassComment } from '../reverseClassComment';
import { reverseClassVarEdit } from '../reverseClassVarEdit';
import { reverseMethodCategoryEdit } from '../reverseMethodCategoryEdit';
import { reverseDictionaryEdit } from '../reverseDictionaryEdit';
import { reverseClassCategoryEdit } from '../reverseClassCategoryEdit';
import { checkRefactoringUndoAvailable } from '../../refactoring/refactoringUndoAvailability';
import { undoLastRefactoringCommand } from '../../refactoring/undoRefactoringCommand';
import { showUndoPlanPanel } from '../undoPlanPanel';
import { getDictionaryNames } from '../../browserQueries';
import { readLiveState, undoLastCommand } from '../undoLastCommand';
import { captureMethodSlots } from '../queries/methodSlotQueries';
import { captureClassVar } from '../queries/classVarQueries';
import {
  peekUndoEntry,
  pushUndoEntry,
  collectInto,
  recordAsOne,
  resetUndoStacks,
  undoStackDepth,
} from '../undoStack';
import type { NewUndoEntry } from '../undoTypes';
import type { SessionManager } from '../../sessionManager';
import {
  _resetAutoCommitStateForTests,
  registerSessionAutoCommit,
} from '../../autoCommit/autoCommitState';
import {
  autoCommitAfterWrite,
  setAutoCommitFailureHandler,
} from '../../autoCommit/autoCommitRunner';
import { fakeActiveSession } from '../../__tests__/fakeActiveSession';

/**
 * The dispatcher (#434) — the single Undo every affordance runs.
 *
 * What is pinned here is the split that the whole design rests on: a METHOD EDIT reverses
 * straight away, a REFACTORING opens the preview it already has, and the dispatcher is the
 * only place that knows the difference. Plus the plan panel that now precedes every reversal
 * but the refactoring's — it lists what the reversal will do, because the top of the stack is
 * not always the last thing the user did (#396). Plus the two bookkeeping rules that keep the stack
 * honest — an entry is popped only when it was actually spent, and a refactoring entry the
 * stone no longer holds is dropped and skipped rather than previewed over nothing.
 */

const OK = { success: true, err: { number: 0, message: '' } };
let commit = vi.fn(() => OK);

const session = fakeActiveSession({
  id: 1,
  gci: {
    get GciTsCommit() {
      return commit;
    },
  },
  handle: {},
});
const sessions = { getSelectedSession: () => session } as unknown as SessionManager;

const status = (available: boolean, sequence = 1) => ({
  available,
  supported: true,
  label: 'Rename #total to #sum',
  engine: 'GsRenameMethodRefactoring',
  mechanism: 'changeSet' as const,
  reverseKind: null,
  sequence,
  total: 2,
});

const classEdit = (label: string): NewUndoEntry => ({
  kind: 'classEdit',
  sessionId: session.id,
  label,
  slots: [],
  before: [],
  after: [],
  stashKeys: [],
});

const methodEdit = (label: string): NewUndoEntry => ({
  kind: 'methodEdit',
  sessionId: session.id,
  label,
  slots: [],
  before: [],
  after: [],
});

const classComment = (label: string): NewUndoEntry => ({
  kind: 'classComment',
  sessionId: session.id,
  label,
  slot: { dict: 7, className: 'Account' },
  before: 'was',
  after: 'is',
});

const classVarEdit = (label: string): NewUndoEntry => ({
  kind: 'classVarEdit',
  sessionId: session.id,
  label,
  slot: { dict: 7, className: 'Account', varName: 'Registry' },
  before: { defined: false },
  after: { defined: true },
  accessorSlots: [],
  accessorBefore: [],
  accessorAfter: [],
});

const methodCategoryEdit = (label: string): NewUndoEntry => ({
  kind: 'methodCategoryEdit',
  sessionId: session.id,
  label,
  slot: { dict: 7, className: 'Account', isMeta: false },
  before: 'accessing',
  after: 'reading',
});

const classCategoryEdit = (label: string): NewUndoEntry => ({
  kind: 'classCategoryEdit',
  sessionId: session.id,
  label,
  dict: 3,
  changes: [{ className: 'A', before: 'Old', after: 'New' }],
});

const dictionaryEdit = (label: string): NewUndoEntry => ({
  kind: 'dictionaryEdit',
  sessionId: session.id,
  label,
  before: { present: true, name: 'Reports', index: 2 },
  after: { present: false, name: 'Reports', index: 2 },
  stashKey: 'k1',
});

/**
 * Accept the plan panel.
 *
 * Every undo shows a panel of what it will do before it reverses anything, so a test about the
 * DISPATCH would otherwise stop there. Accepting it unconditionally lets each test get to the
 * reverser it is actually about.
 */
function acceptThePlan(): void {
  vi.mocked(showUndoPlanPanel).mockResolvedValue(true);
}

beforeEach(() => {
  vi.clearAllMocks();
  resetUndoStacks();
  _resetAutoCommitStateForTests();
  setAutoCommitFailureHandler(undefined);
  commit = vi.fn(() => OK);
  acceptThePlan();
});

describe('undoLastCommand', () => {
  it('refuses plainly when there is nothing to undo', async () => {
    await undoLastCommand(sessions);
    expect(vi.mocked(vscode.window.showWarningMessage).mock.calls[0][0]).toContain(
      'nothing to undo',
    );
  });

  it('reverses a method edit once the plan is accepted', async () => {
    pushUndoEntry(methodEdit('Save Account>>#balance'));
    vi.mocked(reverseMethodEdit).mockResolvedValue(true);

    await undoLastCommand(sessions);

    expect(reverseMethodEdit).toHaveBeenCalled();
    expect(undoLastRefactoringCommand).not.toHaveBeenCalled();
    expect(undoStackDepth(session.id)).toBe(0);
  });

  it('undoes a group in one go, last part first, after one plan panel and with one notice', async () => {
    await recordAsOne(session.id, 'Apply "Add tax"', async (c) =>
      collectInto(c, () => {
        pushUndoEntry(classEdit('Redefine class Order'));
        pushUndoEntry(methodEdit('Save Order>>#tax'));
      }),
    );
    const order: string[] = [];
    vi.mocked(reverseMethodEdit).mockImplementation(async (_s, e) => (order.push(e.label), true));
    vi.mocked(reverseClassEdit).mockImplementation(async (_s, e) => (order.push(e.label), true));

    await undoLastCommand(sessions);

    expect(order).toEqual(['Save Order>>#tax', 'Redefine class Order']);
    expect(showUndoPlanPanel).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reverseMethodEdit).mock.calls[0][2]).toEqual({ quiet: true });
    expect(vi.mocked(vscode.window.showInformationMessage).mock.calls[0][0]).toMatch(
      /^Undid Apply "Add tax"\./,
    );
    expect(undoStackDepth(session.id)).toBe(0);
  });

  it('shows the plan of a group that changed a class definition as a Revert', async () => {
    await recordAsOne(session.id, 'Apply "Add tax"', async (c) =>
      collectInto(c, () => {
        pushUndoEntry(classEdit('Redefine class Order'));
        pushUndoEntry(methodEdit('Save Order>>#tax'));
      }),
    );
    vi.mocked(showUndoPlanPanel).mockResolvedValueOnce(false);

    await undoLastCommand(sessions);

    expect(vi.mocked(showUndoPlanPanel).mock.calls[0][0].verb).toBe('Revert');
  });

  it('takes a group back inside one auto-commit region, and reports once it has closed', async () => {
    await recordAsOne(session.id, 'Apply "Add tax"', async (c) =>
      collectInto(c, () => {
        pushUndoEntry(classEdit('Redefine class Order'));
        pushUndoEntry(methodEdit('Save Order>>#tax'));
      }),
    );
    const depthAt: number[] = [];
    vi.mocked(reverseMethodEdit).mockImplementation(async () => (depthAt.push(region.depth), true));
    vi.mocked(reverseClassEdit).mockImplementation(async () => (depthAt.push(region.depth), true));
    let depthAtNotice = -1;
    vi.mocked(vscode.window.showInformationMessage).mockImplementation(async () => {
      depthAtNotice = region.depth;
      return undefined;
    });

    await undoLastCommand(sessions);

    expect(depthAt).toEqual([1, 1]);
    expect(depthAtNotice).toBe(0);
  });

  it('says nothing of a group as a whole when a part of it was undone only partly', async () => {
    await recordAsOne(session.id, 'Apply "Add tax"', async (c) =>
      collectInto(c, () => {
        pushUndoEntry(classEdit('Redefine class Order'));
        pushUndoEntry(methodEdit('Save Order>>#tax'));
      }),
    );
    vi.mocked(reverseMethodEdit).mockResolvedValue('partial');
    vi.mocked(reverseClassEdit).mockResolvedValue(true);

    await undoLastCommand(sessions);

    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
    expect(undoStackDepth(session.id)).toBe(0);
  });

  it('tells the user when a group holds a part Undo cannot take back with it', async () => {
    await recordAsOne(session.id, 'Apply "Add tax"', async (c) =>
      collectInto(c, () => {
        pushUndoEntry(methodEdit('Save Order>>#tax'));
        pushUndoEntry({ kind: 'refactoring', sessionId: session.id, label: 'Rename', sequence: 1 });
      }),
    );

    await undoLastCommand(sessions);

    expect(vi.mocked(vscode.window.showWarningMessage).mock.calls[0][0]).toMatch(
      /^Apply "Add tax" cannot be undone: it holds a refactoring/,
    );
  });

  it('stops a group at a part it cannot undo, and offers the rest again', async () => {
    await recordAsOne(session.id, 'Apply "Add tax"', async (c) =>
      collectInto(c, () => {
        pushUndoEntry(classEdit('Redefine class Order'));
        pushUndoEntry(methodEdit('Save Order>>#tax'));
      }),
    );
    vi.mocked(reverseMethodEdit).mockResolvedValue(true);
    vi.mocked(reverseClassEdit).mockResolvedValue(false);

    await undoLastCommand(sessions);

    const left = peekUndoEntry(session.id);
    expect(left?.kind === 'group' && left.entries.map((e) => e.label)).toEqual([
      'Redefine class Order',
    ]);
  });

  it('hands a class edit to the class reverser, after the same plan panel', async () => {
    pushUndoEntry(classEdit('Redefine class Account'));
    vi.mocked(reverseClassEdit).mockResolvedValue(true);

    await undoLastCommand(sessions);

    expect(reverseClassEdit).toHaveBeenCalled();
    expect(reverseMethodEdit).not.toHaveBeenCalled();
    expect(undoLastRefactoringCommand).not.toHaveBeenCalled();
    expect(undoStackDepth(session.id)).toBe(0);
  });

  it('leaves a class edit on the stack when the user backs out of the cost', async () => {
    pushUndoEntry(classEdit('Redefine class Account'));
    vi.mocked(reverseClassEdit).mockResolvedValue(false);

    await undoLastCommand(sessions);

    expect(undoStackDepth(session.id)).toBe(1);
  });

  it('hands a class comment to the comment reverser, and calls it an undo', async () => {
    pushUndoEntry(classComment('Save comment for Account'));
    vi.mocked(reverseClassComment).mockResolvedValue(true);

    await undoLastCommand(sessions);

    expect(reverseClassComment).toHaveBeenCalled();
    expect(reverseClassEdit).not.toHaveBeenCalled();
    expect(undoLastRefactoringCommand).not.toHaveBeenCalled();
    expect(undoStackDepth(session.id)).toBe(0);
  });

  it('hands an added class variable to its own reverser', async () => {
    pushUndoEntry(classVarEdit('Add class variable Registry to Account'));
    vi.mocked(reverseClassVarEdit).mockResolvedValue(true);

    await undoLastCommand(sessions);

    expect(reverseClassVarEdit).toHaveBeenCalled();
    expect(reverseClassEdit).not.toHaveBeenCalled();
    expect(undoStackDepth(session.id)).toBe(0);
  });

  it('leaves a class comment and a class variable on the stack when they are declined', async () => {
    pushUndoEntry(classComment('Save comment for Account'));
    vi.mocked(reverseClassComment).mockResolvedValue(false);
    await undoLastCommand(sessions);
    expect(undoStackDepth(session.id)).toBe(1);

    pushUndoEntry(classVarEdit('Add class variable Registry to Account'));
    vi.mocked(reverseClassVarEdit).mockResolvedValue(false);
    await undoLastCommand(sessions);
    expect(undoStackDepth(session.id)).toBe(2);
  });

  it('leaves a method edit on the stack when the user backs out of it', async () => {
    pushUndoEntry(methodEdit('Save Account>>#balance'));
    vi.mocked(reverseMethodEdit).mockResolvedValue(false);

    await undoLastCommand(sessions);

    expect(undoStackDepth(session.id)).toBe(1);
  });

  it('hands a method-category rename to its own reverser', async () => {
    pushUndoEntry(methodCategoryEdit("Rename category 'accessing' to 'reading' in Account"));
    vi.mocked(reverseMethodCategoryEdit).mockResolvedValue(true);

    await undoLastCommand(sessions);

    expect(reverseMethodCategoryEdit).toHaveBeenCalled();
    expect(undoLastRefactoringCommand).not.toHaveBeenCalled();
    expect(undoStackDepth(session.id)).toBe(0);
  });

  it('hands a symbol-list change to its own reverser', async () => {
    pushUndoEntry(dictionaryEdit('Remove dictionary Reports'));
    vi.mocked(reverseDictionaryEdit).mockResolvedValue(true);

    await undoLastCommand(sessions);

    expect(reverseDictionaryEdit).toHaveBeenCalled();
    expect(undoStackDepth(session.id)).toBe(0);
  });

  it('leaves a category rename and a symbol-list change on the stack when they refuse', async () => {
    pushUndoEntry(methodCategoryEdit('Rename category'));
    vi.mocked(reverseMethodCategoryEdit).mockResolvedValue(false);
    await undoLastCommand(sessions);
    expect(undoStackDepth(session.id)).toBe(1);

    pushUndoEntry(dictionaryEdit('Remove dictionary Reports'));
    vi.mocked(reverseDictionaryEdit).mockResolvedValue(false);
    await undoLastCommand(sessions);
    expect(undoStackDepth(session.id)).toBe(2);
  });

  it('hands a class-category change to its own reverser', async () => {
    pushUndoEntry(classCategoryEdit('Rename class category Old to New'));
    vi.mocked(reverseClassCategoryEdit).mockResolvedValue(true);

    await undoLastCommand(sessions);

    expect(reverseClassCategoryEdit).toHaveBeenCalled();
    expect(undoLastRefactoringCommand).not.toHaveBeenCalled();
    expect(undoStackDepth(session.id)).toBe(0);
  });

  it('leaves a class-category change on the stack when it refuses', async () => {
    pushUndoEntry(classCategoryEdit('Rename class category Old to New'));
    vi.mocked(reverseClassCategoryEdit).mockResolvedValue(false);

    await undoLastCommand(sessions);

    expect(undoStackDepth(session.id)).toBe(1);
  });

  it('hands a refactoring to the engine reverser, which keeps its preview', async () => {
    pushUndoEntry({ kind: 'refactoring', sessionId: session.id, label: 'Rename', sequence: 1 });
    vi.mocked(checkRefactoringUndoAvailable)
      .mockReturnValueOnce(status(true))
      .mockReturnValueOnce(status(false));

    await undoLastCommand(sessions);

    expect(undoLastRefactoringCommand).toHaveBeenCalledWith(sessions);
    expect(reverseMethodEdit).not.toHaveBeenCalled();
    expect(undoStackDepth(session.id)).toBe(0);
  });

  it('keeps the refactoring entry when the stone still holds its record', async () => {
    // A cancelled panel, or a partial undo: the stone's record survives, so the offer must.
    pushUndoEntry({ kind: 'refactoring', sessionId: session.id, label: 'Rename', sequence: 1 });
    vi.mocked(checkRefactoringUndoAvailable).mockReturnValue(status(true));

    await undoLastCommand(sessions);

    expect(undoStackDepth(session.id)).toBe(1);
  });

  it('drops a refactoring entry the stone has forgotten and falls through to the next', async () => {
    // The stone's record is per session; a reconnect clears it while the client entry
    // remains. Answering "nothing to undo" over a stack that still has entries would be a lie.
    pushUndoEntry(methodEdit('Save Account>>#balance'));
    pushUndoEntry({ kind: 'refactoring', sessionId: session.id, label: 'Rename', sequence: 1 });
    vi.mocked(checkRefactoringUndoAvailable).mockReturnValue(status(false));
    vi.mocked(reverseMethodEdit).mockResolvedValue(true);

    await undoLastCommand(sessions);

    expect(undoLastRefactoringCommand).not.toHaveBeenCalled();
    expect(reverseMethodEdit).toHaveBeenCalled();
    expect(undoStackDepth(session.id)).toBe(0);
  });

  it('drops a refactoring entry the stone has since replaced', async () => {
    // The sequence moves on when another refactoring is applied elsewhere in the session.
    pushUndoEntry({ kind: 'refactoring', sessionId: session.id, label: 'Rename', sequence: 1 });
    vi.mocked(checkRefactoringUndoAvailable).mockReturnValue(status(true, 9));

    await undoLastCommand(sessions);

    expect(undoLastRefactoringCommand).not.toHaveBeenCalled();
    expect(peekUndoEntry(session.id)).toBeUndefined();
  });

  describe('the confirmation every undo asks first', () => {
    // Undo takes the top of the STACK, which is not always the last thing the user did:
    // an action that cannot be reversed records nothing, so the entry underneath becomes
    // what a click reverses. Naming the change before reversing it is what stops a quick
    // click from undoing something the user did not mean (review of #507).
    it('names the change, and reverses nothing until it is answered', async () => {
      pushUndoEntry(methodEdit('Save Account>>#balance'));
      vi.mocked(showUndoPlanPanel).mockResolvedValue(false);

      await undoLastCommand(sessions);

      expect(vi.mocked(showUndoPlanPanel).mock.calls[0][0].label).toContain(
        'Save Account>>#balance',
      );
      expect(reverseMethodEdit).not.toHaveBeenCalled();
      expect(undoStackDepth(session.id)).toBe(1);
    });

    it('reads the dictionary names once for the whole plan, not once per row', async () => {
      // Every row names its class with its dictionary, and a slot records the dictionary as a
      // SymbolList index. Turning each index into a name with its own round trip made a
      // thirty-class category undo cost thirty GCI calls before the panel even opened.
      const slots = Array.from({ length: 30 }, (_, i) => ({ dict: 1, className: `C${i}` }));
      pushUndoEntry({
        ...classEdit('Move 30 classes to Kernel'),
        slots,
        before: slots.map(() => ({ bound: true, oop: '1', selectors: [] })),
        after: slots.map(() => ({ bound: true, oop: '2', selectors: [] })),
      } as NewUndoEntry);
      vi.mocked(showUndoPlanPanel).mockResolvedValue(false);

      await undoLastCommand(sessions);

      expect(getDictionaryNames).toHaveBeenCalledTimes(1);
      const rows = vi.mocked(showUndoPlanPanel).mock.calls[0][0].rows;
      expect(rows).toHaveLength(30);
      expect(rows.every((r) => r.target.endsWith('(UserGlobals)'))).toBe(true);
    });

    it('leaves the plan’s note for what the reversal costs, not the standing caveat', async () => {
      // The standing caveat lives in the panel itself as a disclosure -- see the panel's own
      // tests. What the dispatcher must NOT do is graft it onto the plan's note, which is
      // reserved for what THIS reversal costs and is shown as a banner.
      pushUndoEntry(methodEdit('Save Account>>#balance'));
      vi.mocked(showUndoPlanPanel).mockResolvedValue(false);

      await undoLastCommand(sessions);

      expect(vi.mocked(showUndoPlanPanel).mock.calls[0][0].note).toBeUndefined();
    });

    it('offers Undo for a method edit and Revert for a class edit', async () => {
      pushUndoEntry(methodEdit('Save Account>>#balance'));
      await undoLastCommand(sessions);
      expect(vi.mocked(showUndoPlanPanel).mock.calls[0][0].verb).toBe('Undo');

      vi.mocked(showUndoPlanPanel).mockClear();
      pushUndoEntry(classEdit('Redefine class Account'));
      vi.mocked(reverseClassEdit).mockResolvedValue(true);
      await undoLastCommand(sessions);
      expect(vi.mocked(showUndoPlanPanel).mock.calls[0][0].verb).toBe('Revert');
    });

    it('does not ask twice for a refactoring, which has its own preview', async () => {
      // The preview lists every reversal with its diff and its own checkbox — a fuller form
      // of the same question, so a modal in front of it would be Jasper asking twice.
      pushUndoEntry({ kind: 'refactoring', sessionId: session.id, label: 'Rename', sequence: 1 });
      vi.mocked(checkRefactoringUndoAvailable)
        .mockReturnValueOnce(status(true))
        .mockReturnValueOnce(status(false));

      await undoLastCommand(sessions);

      expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
      expect(undoLastRefactoringCommand).toHaveBeenCalledWith(sessions);
    });
  });

  it('asks for a session before anything else', async () => {
    const none = { getSelectedSession: () => undefined } as unknown as SessionManager;
    await undoLastCommand(none);
    expect(vi.mocked(vscode.window.showWarningMessage).mock.calls[0][0]).toContain('session');
  });
});

/**
 * Undo and auto-commit (issue #254).
 *
 * Each reverser commits its own writes, once, and not at all when they fail part-way (pinned
 * beside each reverser). What is pinned here is that the dispatcher holds nothing back itself:
 * the plan panel is a webview, so a save the user makes while it is open must still commit.
 */
describe('undoLastCommand and auto-commit', () => {
  it('lets a save made while the plan panel is open commit at once', async () => {
    registerSessionAutoCommit(session.id, true);
    pushUndoEntry(methodEdit('Save Account>>#balance'));
    vi.mocked(showUndoPlanPanel).mockImplementation(async () => {
      autoCommitAfterWrite(session, 'save');
      expect(commit).toHaveBeenCalledTimes(1);
      return false;
    });

    await undoLastCommand(sessions);

    expect(commit).toHaveBeenCalledTimes(1);
  });

  it('commits nothing when the user cancels the plan panel', async () => {
    registerSessionAutoCommit(session.id, true);
    pushUndoEntry(methodEdit('Save Account>>#balance'));
    vi.mocked(showUndoPlanPanel).mockResolvedValue(false);

    await undoLastCommand(sessions);

    expect(reverseMethodEdit).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
  });
});

// The plan panel is a WEBVIEW, not a modal: the user can keep working while it is open, and a
// save pushes a NEWER entry. Reversing the peeked entry and then popping "the top" spent somebody
// else's entry -- losing its reversal, and leaving this one to be applied again over whatever was
// written since. That is silent source loss (#396 review).
describe('the stack can move while the non-modal panel is open', () => {
  it('reverses nothing when a newer entry arrived, and says so', async () => {
    pushUndoEntry(methodEdit('Save Account>>#older'));
    // the panel is open; the user saves something else, which pushes a newer entry
    vi.mocked(showUndoPlanPanel).mockImplementation(async () => {
      pushUndoEntry(methodEdit('Save Account>>#newer'));
      return true;
    });

    await undoLastCommand(sessions);

    expect(reverseMethodEdit).not.toHaveBeenCalled();
    expect(undoStackDepth(session.id)).toBe(2);
    expect(vi.mocked(vscode.window.showWarningMessage).mock.calls[0][0]).toContain('stack changed');
  });

  it('spends the entry it reversed by id, not whatever is on top', async () => {
    // Belt and braces for the same defect: even if the guard were lifted, the entry that was
    // reversed is the one removed.
    pushUndoEntry(methodEdit('Save Account>>#only'));
    vi.mocked(reverseMethodEdit).mockResolvedValue(true);

    await undoLastCommand(sessions);

    expect(undoStackDepth(session.id)).toBe(0);
  });
});

describe('readLiveState', () => {
  const methodEdit = {
    kind: 'methodEdit' as const,
    sessionId: session.id,
    label: 'Save balance in Account',
    slots: [{ className: 'Account', isMeta: false, selector: 'balance', environmentId: 0 }],
    before: [],
    after: [],
  };

  it("reads the live state of a method edit's slots", () => {
    const live = [{ exists: true, source: 'balance\n\t^1', category: 'accessing' }];
    vi.mocked(captureMethodSlots).mockReturnValueOnce(live);

    expect(readLiveState({ id: 9, ...methodEdit }, session)?.slots).toBe(live);
    expect(vi.mocked(captureMethodSlots).mock.calls.at(-1)?.[1]).toBe(methodEdit.slots);
  });

  const one = { exists: true, source: 'balance\n\t^1', category: 'accessing' };
  const two = { exists: true, source: 'balance\n\t^2', category: 'accessing' };
  const editOfTwo = {
    ...methodEdit,
    slots: [
      ...methodEdit.slots,
      { className: 'Account', isMeta: false, selector: 'deposit:', environmentId: 0 },
    ],
    before: [one, one],
    after: [two, two],
  };

  it('is what the panel plan is built from', async () => {
    // By undo time the user has already put `balance` back by hand; `deposit:` still differs.
    pushUndoEntry(editOfTwo);
    vi.mocked(captureMethodSlots).mockReturnValueOnce([one, two]);

    await undoLastCommand(sessions);

    expect(vi.mocked(showUndoPlanPanel).mock.calls[0][0].rows.map((r) => r.target)).toEqual([
      'Account >> #deposit:',
    ]);
  });

  it('still asks, with no rows, when every slot is already put back', async () => {
    // Accepting spends the entry, so skipping the panel would spend a change the user was never
    // shown -- and the next Undo would reach an older one.
    pushUndoEntry(editOfTwo);
    vi.mocked(captureMethodSlots).mockReturnValueOnce([one, one]);
    vi.mocked(showUndoPlanPanel).mockResolvedValueOnce(false);

    await undoLastCommand(sessions);

    expect(vi.mocked(showUndoPlanPanel).mock.calls[0][0].rows).toEqual([]);
    expect(reverseMethodEdit).not.toHaveBeenCalled();
  });

  it('takes the entry off the stack when the user accepts a panel with no rows', async () => {
    // The button promises "Remove from Undo". This pins the dispatcher's half; the reversers'
    // half -- answering true on their "already as it was" path -- is pinned in their own tests.
    pushUndoEntry(editOfTwo);
    vi.mocked(captureMethodSlots).mockReturnValueOnce([one, one]);
    vi.mocked(reverseMethodEdit).mockResolvedValueOnce(true);

    await undoLastCommand(sessions);

    expect(vi.mocked(showUndoPlanPanel).mock.calls[0][0].rows).toEqual([]);
    expect(reverseMethodEdit).toHaveBeenCalled();
    expect(undoStackDepth(session.id)).toBe(0);
  });

  it("reads a class-variable edit's declaration as well as its accessors", () => {
    const slot = { dict: 7, className: 'Account', varName: 'Registry' };
    vi.mocked(captureMethodSlots).mockReturnValueOnce([]);
    vi.mocked(captureClassVar).mockReturnValueOnce({ defined: false });

    const live = readLiveState(
      {
        id: 11,
        kind: 'classVarEdit',
        sessionId: session.id,
        label: 'Add class variable Registry to Account',
        slot,
        before: { defined: false },
        after: { defined: true },
        accessorSlots: [],
        accessorBefore: [],
        accessorAfter: [],
      },
      session,
    );

    expect(live?.classVar).toEqual({ defined: false });
    expect(vi.mocked(captureClassVar).mock.calls.at(-1)?.[1]).toBe(slot);
  });

  it('answers undefined, so the plan uses the recorded state, when the read fails', () => {
    vi.mocked(captureMethodSlots).mockImplementationOnce(() => {
      throw new Error('lost connection');
    });

    expect(readLiveState({ id: 9, ...methodEdit }, session)).toBeUndefined();
  });

  it('answers undefined too when the class variable cannot be read', () => {
    // Not a half-read state: with the accessors live but no variable, the plan would fall back
    // to the recorded variable while trusting the live accessors.
    vi.mocked(captureMethodSlots).mockReturnValueOnce([]);
    vi.mocked(captureClassVar).mockImplementationOnce(() => {
      throw new Error('lost connection');
    });

    expect(
      readLiveState(
        {
          id: 12,
          kind: 'classVarEdit',
          sessionId: session.id,
          label: 'Add class variable Registry to Account',
          slot: { dict: 7, className: 'Account', varName: 'Registry' },
          before: { defined: false },
          after: { defined: true },
          accessorSlots: [],
          accessorBefore: [],
          accessorAfter: [],
        },
        session,
      ),
    ).toBeUndefined();
  });

  it('reads nothing for a kind with no live state to plan from', () => {
    vi.mocked(captureMethodSlots).mockClear();

    expect(
      readLiveState({ id: 10, ...classComment('Save comment for Account') }, session),
    ).toBeUndefined();
    expect(captureMethodSlots).not.toHaveBeenCalled();
  });

  it("reads a class edit's bindings and definitions, so its plan can show the change", () => {
    vi.mocked(captureClassSlots).mockReturnValueOnce([
      { bound: true, oop: '2', selectors: ['balance', 'extra'] },
    ]);
    vi.mocked(getClassDefinitionPairs).mockReturnValueOnce([
      { now: 'new', earlier: 'old', nowInstVars: 'a b', earlierInstVars: 'a', changed: [] },
    ]);

    expect(readLiveState({ id: 10, ...classEdit('Edit Account') }, session)).toEqual({
      classSlots: [{ bound: true, oop: '2', selectors: ['balance', 'extra'] }],
      classDefinitions: [
        { now: 'new', earlier: 'old', nowInstVars: 'a b', earlierInstVars: 'a', changed: [] },
      ],
    });
  });

  it('plans a class edit without definitions when they cannot be read', () => {
    vi.mocked(captureClassSlots).mockImplementationOnce(() => {
      throw new Error('session busy');
    });
    expect(readLiveState({ id: 10, ...classEdit('Edit Account') }, session)).toBeUndefined();
  });
});

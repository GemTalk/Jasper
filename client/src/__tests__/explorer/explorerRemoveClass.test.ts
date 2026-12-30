import { describe, it, expect, beforeEach, afterEach, onTestFinished, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', async (orig) => ({
  ...(await orig()),
  canClassBeWritten: vi.fn(() => true),
  getClassDescendantNames: vi.fn(() => []),
  getClassesWithCategory: vi.fn(() => []),
  getDictionaryListingAsync: vi.fn(async () => ({
    entries: [],
    definedIvarCounts: new Map(),
    definedClassVarCounts: new Map(),
    classVersions: new Map(),
  })),
  deleteClass: vi.fn(() => 'Deleted class: X'),
  defaultQueryExecutorUsing: vi.fn(() => () => ''),
  referencesToClassInDictAsync: vi.fn(() => []),
}));
// The revert recorder's one round trip, stubbed so the snapshot is data this test controls
// rather than a live doit (#434).
vi.mock('../../undo/queries/classSlotQueries', () => ({
  captureClassSlots: vi.fn(),
  applyClassSlotOps: vi.fn(),
  forgetStashKeys: vi.fn(),
  newStashKey: vi.fn(() => 'k1'),
  releaseStashKeys: vi.fn(),
}));
vi.mock('../../nbRunner', async (orig) => {
  const real = await orig<typeof import('../../nbRunner')>();
  return { ...real, whenSessionFreeOrRefused: vi.fn(real.whenSessionFreeOrRefused) };
});
vi.mock('../../methodResultsPicker', () => ({
  showMethodResults: vi.fn(),
  describeMethodResult: (r: { className: string; isMeta: boolean; selector: string }) =>
    `${r.className}${r.isMeta ? ' class' : ''} >> #${r.selector}`,
}));

import { window, type MessageOptions } from 'vscode';
import { ExplorerController } from '../../gemstoneExplorer';
import {
  canClassBeWritten,
  getClassDescendantNames,
  getClassesWithCategory,
  getDictionaryListingAsync,
  deleteClass,
  referencesToClassInDictAsync,
} from '../../browserQueries';
import { captureClassSlots } from '../../undo/queries/classSlotQueries';
import { peekUndoEntry, resetUndoStacks } from '../../undo/undoStack';
import type { SessionManager, ActiveSession } from '../../sessionManager';
import {
  _resetAutoCommitStateForTests,
  registerSessionAutoCommit,
} from '../../autoCommit/autoCommitState';
import { autoCommitAfterWrite } from '../../autoCommit/autoCommitRunner';
import type { MethodSearchResult } from '../../queries/methodSearch';
import { onDidChangeMethods } from '../../methodsChanged';
import { cancelDuringScan, turnComesFree, whileScanning } from './safeDeleteScanControl';
import { whenSessionFreeOrRefused } from '../../nbRunner';

const commit = vi.fn(() => ({ success: true, err: { number: 0, message: '' } }));

function makeController(onClassRemoved?: (sessionId: number, className: string) => void) {
  const session = { id: 1, GciTsCommit: () => commit() } as unknown as ActiveSession;
  const sessionManager = { getSelectedSession: () => session } as unknown as SessionManager;
  const ctl = new ExplorerController(sessionManager, undefined, onClassRemoved);
  ctl.state.dictName = 'UserGlobals';
  ctl.state.dictIndex = 1;
  ctl.state.className = 'Doomed';
  return ctl;
}

// Narrowed to the string overload removeClass uses; see .claude/rules/client/tests.md.
const showStringWarning: (
  message: string,
  options: MessageOptions,
  ...items: string[]
) => Thenable<string | undefined> = window.showWarningMessage;
const warn = vi.mocked(showStringWarning);
const info = vi.mocked(window.showInformationMessage);
const error = vi.mocked(window.showErrorMessage);
const deleteClassMock = vi.mocked(deleteClass);
const descendantsMock = vi.mocked(getClassDescendantNames);
const writableMock = vi.mocked(canClassBeWritten);
const referencesMock = vi.mocked(referencesToClassInDictAsync);

// A descendant now carries the dictionary that binds it (resolved by object identity
// in the query layer), so removeClass never has to guess by name.
/** Click the dialog's confirm button — the LAST one it offered — whatever it is labeled.
 *  Answering with a hard-coded string instead would silently turn every one of these into a
 *  "cancelled" run the day the label changes; the label itself is pinned by its own test below. */
const confirmSubtreeOnce = () =>
  warn.mockImplementationOnce((_message, _options, ...items) =>
    Promise.resolve(items[items.length - 1]),
  );

const descendant = (className: string, dictIndex: number, dictName = 'UserGlobals') => ({
  className,
  parentName: 'Doomed',
  dictIndex,
  dictName,
});

const reference = (over: Partial<MethodSearchResult> = {}): MethodSearchResult => ({
  dictName: 'UserGlobals',
  className: 'Caller',
  isMeta: false,
  selector: 'buildsOne',
  category: 'instance creation',
  environmentId: 0,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  writableMock.mockReturnValue(true);
  deleteClassMock.mockReturnValue('Deleted class: X');
  descendantsMock.mockReturnValue([]);
  referencesMock.mockResolvedValue([]);
  // clearAllMocks keeps implementations, so an undo capture stubbed by one describe would
  // otherwise leak into another and put a button on a notice that test asserts is plain.
  vi.mocked(captureClassSlots).mockReset();
});

describe('the Classes pane after a class is removed', () => {
  it('lists what the dictionary still holds, read without blocking VS Code', async () => {
    const ctl = makeController();
    vi.mocked(getDictionaryListingAsync).mockResolvedValueOnce({
      entries: [{ className: 'Survivor', category: 'Kernel', hasComment: false }],
      definedIvarCounts: new Map([['Survivor', 1]]),
      definedClassVarCounts: new Map(),
      classVersions: new Map(),
    });

    await ctl.removeClass();

    expect(getDictionaryListingAsync).toHaveBeenCalledWith(expect.anything(), 1, expect.anything());
    expect(getClassesWithCategory).not.toHaveBeenCalled();
    expect(ctl.classNames()).toEqual(['Survivor']);
    expect(ctl.classHasDefinedVars('Survivor')).toBe(true);
  });
});

describe('ExplorerController.removeClass — nothing references the class', () => {
  it('deletes a leaf class dict-scoped without asking', async () => {
    const ctl = makeController();

    await ctl.removeClass();

    expect(warn).not.toHaveBeenCalled();
    expect(deleteClassMock).toHaveBeenCalledTimes(1);
    expect(deleteClassMock).toHaveBeenCalledWith(expect.anything(), 1, 'Doomed');
    expect(ctl.state.className).toBeUndefined();
  });

  it('announces the removal so it is not silent', async () => {
    // This describe stubs no capture, so there is no undo entry and the notice is plain; the
    // button is asserted where a capture IS set up, in the revert describe below.
    const ctl = makeController();

    await ctl.removeClass();

    expect(info).toHaveBeenCalledWith(expect.stringContaining('Removed class Doomed'));
  });

  it('does not count the class’s own methods as references to it', async () => {
    // Doomed class >> new naming Doomed goes away with the class, so it is no reason to ask.
    referencesMock.mockResolvedValue([reference({ className: 'Doomed', isMeta: true })]);
    const ctl = makeController();

    await ctl.removeClass();

    expect(warn).not.toHaveBeenCalled();
    expect(deleteClassMock).toHaveBeenCalled();
  });

  it('does not count a doomed subclass’s methods as references either', async () => {
    descendantsMock.mockReturnValue([descendant('Sub1', 1)]);
    referencesMock.mockResolvedValue([reference({ className: 'Sub1' })]);
    const ctl = makeController();
    confirmSubtreeOnce();

    await ctl.removeClass();

    expect(warn.mock.calls[0][1].detail).not.toContain('Sub1 >> #buildsOne');
  });

  // The scan resolves its target through the dictionary by object identity precisely so a
  // same-named class elsewhere cannot collide. Excluding the doomed subtree by bare NAME put
  // that collision back: an unrelated class that merely shares a name with a subclass had its
  // real, surviving reference thrown away, and the delete went through as "nothing references
  // it" — the silent wrong answer this guard exists to prevent.
  it('still counts a reference from an unrelated class that shares a doomed subclass’s name', async () => {
    // "Shadowed" in dict 3 is going away with Doomed. A DIFFERENT class, also called
    // "Shadowed", lives in OtherDict and is not going anywhere — its reference survives.
    descendantsMock.mockReturnValue([descendant('Shadowed', 3, 'MyDict')]);
    referencesMock.mockResolvedValue([
      reference({ className: 'Shadowed', dictName: 'OtherDict', selector: 'stillUsesIt' }),
    ]);
    const ctl = makeController();
    warn.mockResolvedValueOnce(undefined);

    await ctl.removeClass();

    expect(warn).toHaveBeenCalled();
    expect(warn.mock.calls[0][1].detail).toContain('Shadowed >> #stillUsesIt');
    expect(deleteClassMock).not.toHaveBeenCalled();
  });

  // The other half of the same rule: the genuinely doomed one, matched on name AND dictionary,
  // is still excluded — the fix must not turn every subclass reference back into a question.
  it('does not count a reference from the doomed subclass in its own dictionary', async () => {
    descendantsMock.mockReturnValue([descendant('Shadowed', 3, 'MyDict')]);
    referencesMock.mockResolvedValue([
      reference({ className: 'Shadowed', dictName: 'MyDict', selector: 'goesAwayToo' }),
    ]);
    const ctl = makeController();
    confirmSubtreeOnce();

    await ctl.removeClass();

    expect(warn.mock.calls[0][1].detail).not.toContain('#goesAwayToo');
  });
});

describe('ExplorerController.removeClass — methods still reference the class', () => {
  beforeEach(() => {
    referencesMock.mockResolvedValue([reference()]);
  });

  it('asks before deleting', async () => {
    const ctl = makeController();
    warn.mockResolvedValueOnce(undefined);

    await ctl.removeClass();

    expect(warn).toHaveBeenCalled();
    expect(deleteClassMock).not.toHaveBeenCalled();
    expect(ctl.state.className).toBe('Doomed');
  });

  it('names the referencing methods in the confirmation', async () => {
    const ctl = makeController();
    warn.mockResolvedValueOnce(undefined);

    await ctl.removeClass();

    expect(warn.mock.calls[0][1].detail).toContain('Caller >> #buildsOne');
  });

  it('deletes when the user chooses to remove it anyway', async () => {
    const ctl = makeController();
    warn.mockResolvedValueOnce('Remove Anyway');

    await ctl.removeClass();

    expect(deleteClassMock).toHaveBeenCalledWith(expect.anything(), 1, 'Doomed');
  });

  it('asks rather than deleting unasked when the reference scan fails', async () => {
    referencesMock.mockImplementation(() => {
      throw new Error('a SecurityError occurred');
    });
    const ctl = makeController();
    warn.mockResolvedValueOnce(undefined);

    await ctl.removeClass();

    expect(warn).toHaveBeenCalled();
    expect(deleteClassMock).not.toHaveBeenCalled();
  });
});

describe('ExplorerController.removeClass — the class has subclasses', () => {
  it('removes the whole subtree, deleting each member in its OWN dictionary', async () => {
    const ctl = makeController();
    // Sub2 lives in a different dictionary (index 3) than the root (index 1).
    descendantsMock.mockReturnValue([descendant('Sub1', 1), descendant('Sub2', 3, 'OtherDict')]);
    confirmSubtreeOnce();

    await ctl.removeClass();

    expect(deleteClassMock).toHaveBeenCalledTimes(3);
    expect(deleteClassMock).toHaveBeenCalledWith(expect.anything(), 1, 'Sub1');
    expect(deleteClassMock).toHaveBeenCalledWith(expect.anything(), 3, 'Sub2');
    expect(deleteClassMock).toHaveBeenCalledWith(expect.anything(), 1, 'Doomed');
  });

  it('always asks first, even when nothing references the subtree', async () => {
    const ctl = makeController();
    descendantsMock.mockReturnValue([descendant('Sub1', 1)]);
    warn.mockResolvedValueOnce(undefined);

    await ctl.removeClass();

    expect(warn).toHaveBeenCalled();
    expect(deleteClassMock).not.toHaveBeenCalled();
  });

  // The Classes pane allows a multi-row selection, so a confirm button reading "Remove All"
  // next to a dialog titled after ONE class says "every row you selected" — and then only the
  // clicked class and its subtree went. The button names the subtree instead. The inline trash
  // is a row control (VS Code hands it its own row and nothing else), so a selection-wide
  // remove is not what it could have meant.
  it('names the subtree in the confirm button rather than calling it "All"', async () => {
    const ctl = makeController();
    descendantsMock.mockReturnValue([descendant('Sub1', 1)]);
    warn.mockResolvedValueOnce(undefined);

    await ctl.removeClass();

    const buttons = warn.mock.calls[0].slice(2) as string[];
    expect(buttons).toContain('Remove With Subclass');
    expect(buttons.join(' ')).not.toContain('All');
  });

  it('pluralizes the confirm button when more than one subclass goes with it', async () => {
    const ctl = makeController();
    descendantsMock.mockReturnValue([descendant('Sub1', 1), descendant('Sub2', 1)]);
    warn.mockResolvedValueOnce(undefined);

    await ctl.removeClass();

    expect(warn.mock.calls[0].slice(2)).toContain('Remove With Subclasses');
  });

  it('names the subclasses that go with it in the confirmation', async () => {
    const ctl = makeController();
    descendantsMock.mockReturnValue([descendant('Sub1', 1)]);
    warn.mockResolvedValueOnce(undefined);

    await ctl.removeClass();

    expect(warn.mock.calls[0][1].detail).toContain('Sub1');
  });

  it('deletes a subclass in its own dictionary even when its name is shadowed elsewhere', async () => {
    const ctl = makeController();
    // The real subclass "Shadowed" lives in dict index 3; a different, unrelated class
    // of the same name lives in dict index 1. The query resolved by object identity,
    // so the descendant carries dictIndex 3 — deleteClass must target 3, not 1.
    descendantsMock.mockReturnValue([descendant('Shadowed', 3, 'OtherDict')]);
    confirmSubtreeOnce();

    await ctl.removeClass();

    expect(deleteClassMock).toHaveBeenCalledWith(expect.anything(), 3, 'Shadowed');
    // Never the shadow in dict 1.
    expect(deleteClassMock).not.toHaveBeenCalledWith(expect.anything(), 1, 'Shadowed');
  });

  it('aborts (all-or-none) without deleting when a descendant cannot be located', async () => {
    const ctl = makeController();
    descendantsMock.mockReturnValue([descendant('Sub1', 1), descendant('Lost', 0, '')]);

    await ctl.removeClass();

    expect(deleteClassMock).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('all-or-none'));
    // No confirmation was even offered — we can't deliver the removal.
    expect(warn).not.toHaveBeenCalled();
  });

  it('aborts (all-or-none) without deleting when a descendant is not writable', async () => {
    const ctl = makeController();
    descendantsMock.mockReturnValue([descendant('Sub1', 1), descendant('Locked', 2, 'Kernel')]);
    // Root writable; the "Locked" descendant is not.
    writableMock.mockImplementation((_s: unknown, name: string) => name !== 'Locked');

    await ctl.removeClass();

    expect(deleteClassMock).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Locked'));
  });

  it('cancels the subtree removal when the all-or-none confirmation is dismissed', async () => {
    const ctl = makeController();
    descendantsMock.mockReturnValue([descendant('Sub1', 1)]);
    warn.mockResolvedValueOnce(undefined);

    await ctl.removeClass();

    expect(deleteClassMock).not.toHaveBeenCalled();
  });
});

describe('ExplorerController.removeClass — guards', () => {
  it('refuses to remove a root class that cannot be written in this repository', async () => {
    const ctl = makeController();
    writableMock.mockReturnValue(false);

    await ctl.removeClass();

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('cannot be modified'));
    expect(deleteClassMock).not.toHaveBeenCalled();
  });
});

// A removal is uncommitted, so nothing else announces it: without this hook a deleted class stayed
// listed — and clickable — in an open GemStone Search until the next commit/abort. Fired per class rather
// than per command, because Remove Class takes the whole subtree.
describe('ExplorerController.removeClass — telling cached corpora what went', () => {
  it('reports a removed leaf class with its session', async () => {
    const onClassRemoved = vi.fn();
    const ctl = makeController(onClassRemoved);

    await ctl.removeClass();

    expect(onClassRemoved).toHaveBeenCalledTimes(1);
    expect(onClassRemoved).toHaveBeenCalledWith(1, 'Doomed');
  });

  it('reports every member of a removed subtree, not just the root', async () => {
    const onClassRemoved = vi.fn();
    const ctl = makeController(onClassRemoved);
    descendantsMock.mockReturnValue([descendant('Kid', 1), descendant('GrandKid', 1)]);
    confirmSubtreeOnce();

    await ctl.removeClass();

    expect(onClassRemoved.mock.calls.map((c) => c[1])).toEqual(['Doomed', 'Kid', 'GrandKid']);
  });

  it('stays silent about a class the delete did not actually remove', async () => {
    const onClassRemoved = vi.fn();
    const ctl = makeController(onClassRemoved);
    descendantsMock.mockReturnValue([descendant('Kid', 1)]);
    confirmSubtreeOnce();
    // Root deletes; the subclass reports a failure — dropping it from the corpus would hide a class
    // that is still in the image.
    deleteClassMock
      .mockReturnValueOnce('Deleted class: Doomed')
      .mockReturnValueOnce('Error: could not delete Kid');

    await ctl.removeClass();

    expect(onClassRemoved).toHaveBeenCalledTimes(1);
    expect(onClassRemoved).toHaveBeenCalledWith(1, 'Doomed');
  });

  it('reports nothing when the confirmation is dismissed', async () => {
    const onClassRemoved = vi.fn();
    const ctl = makeController(onClassRemoved);
    referencesMock.mockResolvedValue([reference()]);
    warn.mockResolvedValueOnce(undefined);

    await ctl.removeClass();

    expect(onClassRemoved).not.toHaveBeenCalled();
  });
});

describe('removeClass records a revert (#434)', () => {
  /**
   * `deleteClass` only unbinds the name — the class version itself survives — so the very
   * same version can be bound again. That is only true while something still holds it, which
   * is why the capture has to happen BEFORE the removal, and why it stashes.
   */
  const bound = (oop: string) => ({ bound: true, oop, selectors: [] });
  const unbound = { bound: false, oop: null, selectors: [] };

  beforeEach(() => {
    resetUndoStacks();
    vi.mocked(captureClassSlots).mockReset();
  });

  it('captures and stashes before the class is removed', async () => {
    const order: string[] = [];
    vi.mocked(captureClassSlots).mockImplementation((_e, _slots, keys) => {
      order.push(keys ? 'capture-with-stash' : 'capture-plain');
      return keys ? [bound('1')] : [unbound];
    });
    deleteClassMock.mockImplementation(() => {
      order.push('delete');
      return 'Deleted class: Doomed';
    });
    warn.mockResolvedValue('Remove');

    await makeController().removeClass();

    expect(order[0]).toBe('capture-with-stash');
    expect(order[1]).toBe('delete');
  });

  it('records one entry naming the class, with its stash key', async () => {
    vi.mocked(captureClassSlots)
      .mockReturnValueOnce([bound('1')])
      .mockReturnValueOnce([unbound]);
    warn.mockResolvedValue('Remove');

    await makeController().removeClass();

    expect(peekUndoEntry(1)).toMatchObject({
      kind: 'classEdit',
      label: 'Remove class Doomed',
      stashKeys: ['k1'],
    });
  });

  it('records the whole subtree as ONE entry', async () => {
    descendantsMock.mockReturnValue([descendant('Child', 1)]);
    vi.mocked(captureClassSlots)
      .mockReturnValueOnce([bound('1'), bound('2')])
      .mockReturnValueOnce([unbound, unbound]);
    warn.mockResolvedValue('Remove With Subclass');

    await makeController().removeClass();

    const entry = peekUndoEntry(1);
    expect(entry?.kind === 'classEdit' && entry.slots).toHaveLength(2);
    expect(entry?.label).toContain('2 classes');
  });

  it('puts Revert on the silent-delete notice, rather than a second notice beside it', async () => {
    // Safe delete's own sentence is the ONE notice for a deletion nothing referenced, so it is
    // the one that carries the way back. "Revert" rather than "Undo" because a class edit binds
    // an earlier version rather than rolling anything back.
    vi.mocked(captureClassSlots)
      .mockReturnValueOnce([bound('1')])
      .mockReturnValueOnce([unbound]);
    warn.mockResolvedValue('Remove');

    await makeController().removeClass();

    expect(window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining('nothing referenced it'),
      'Revert',
    );
  });

  it('records nothing when the removal was refused at the prompt', async () => {
    // Safe delete only PROMPTS when something references the class; with nothing referencing
    // it the removal goes through silently and there is no prompt to refuse.
    referencesMock.mockResolvedValue([reference({ className: 'Other', selector: 'usesIt' })]);
    warn.mockResolvedValue(undefined);

    await makeController().removeClass();

    expect(deleteClassMock).not.toHaveBeenCalled();
    expect(captureClassSlots).not.toHaveBeenCalled();
    expect(peekUndoEntry(1)).toBeUndefined();
  });

  it('removes the class normally when the capture fails', async () => {
    // Recording must never be the reason a removal fails.
    vi.mocked(captureClassSlots).mockImplementation(() => {
      throw new Error('session busy');
    });
    warn.mockResolvedValue('Remove');

    await expect(makeController().removeClass()).resolves.toBeUndefined();
    expect(deleteClassMock).toHaveBeenCalled();
    expect(peekUndoEntry(1)).toBeUndefined();
  });
});

// The scan is capped per query, server-side, and the client cannot tell a full page from an
// exact answer — so at the cap the count has to read as a floor. Each delete kind wires the cap
// through from its own scan, so each needs its own test; removeClass matters most, because it is
// the kind that also EXCLUDES rows (the doomed subtree) after the scan, and it is exactly that
// exclusion which can take a capped count back under the cap and hide that it was cut off.
describe('ExplorerController.removeClass — reporting a scan that came back full', () => {
  const CAP = 500;
  const fullPage = () =>
    Array.from({ length: CAP }, (_, i) => reference({ className: `C${i}`, selector: 'usesIt' }));

  it('states the count as a floor and says the list is incomplete', async () => {
    referencesMock.mockResolvedValue(fullPage());
    warn.mockResolvedValueOnce(undefined);
    const ctl = makeController();

    await ctl.removeClass();

    const detail = warn.mock.calls[0][1].detail as string;
    expect(detail).toContain(`At least ${CAP} methods still reference it`);
    expect(detail).toContain('not complete');
  });

  it('still hedges when excluding the doomed subtree took the count under the cap', async () => {
    // A capped page of 500 whose last row belongs to a subclass going away with the target:
    // the exclusion drops it to 499, which no longer looks capped, but the list WAS cut off.
    descendantsMock.mockReturnValue([descendant('Sub1', 1)]);
    referencesMock.mockResolvedValue([
      ...fullPage().slice(0, CAP - 1),
      reference({ className: 'Sub1', selector: 'goesAwayToo' }),
    ]);
    warn.mockResolvedValueOnce(undefined);
    const ctl = makeController();

    await ctl.removeClass();

    const detail = warn.mock.calls[0][1].detail as string;
    expect(detail).toContain(`At least ${CAP - 1} methods still reference it`);
    expect(detail).toContain('not complete');
    expect(detail).not.toContain('#goesAwayToo');
  });

  it('states a short count plainly, with no hedge', async () => {
    referencesMock.mockResolvedValue([reference()]);
    warn.mockResolvedValueOnce(undefined);
    const ctl = makeController();

    await ctl.removeClass();

    const detail = warn.mock.calls[0][1].detail as string;
    expect(detail).toContain('1 method still references it:');
    expect(detail).not.toContain('At least');
    expect(detail).not.toContain('not complete');
  });
});

/**
 * Auto-commit (issue #254): a subtree goes as one commit, and not at all when any class in it
 * failed to go — half a subtree in the repository is not what the user asked to remove. The
 * mocked `deleteClass` reports its write as the real one's `writing` wrapper does.
 */
describe('ExplorerController.removeClass on an auto-commit session', () => {
  beforeEach(() => {
    _resetAutoCommitStateForTests();
    registerSessionAutoCommit(1, true);
    commit.mockClear();
    descendantsMock.mockReturnValue([descendant('Kid', 1)]);
    confirmSubtreeOnce();
  });
  afterEach(() => _resetAutoCommitStateForTests());

  it('commits the whole subtree once', async () => {
    deleteClassMock.mockImplementation((s, _dict, name) => {
      autoCommitAfterWrite(s, 'class delete');
      return `Deleted class: ${name}`;
    });

    await makeController().removeClass();

    expect(commit).toHaveBeenCalledTimes(1);
  });

  it('commits nothing when one class in the subtree failed to go', async () => {
    deleteClassMock.mockImplementation((s, _dict, name) => {
      autoCommitAfterWrite(s, 'class delete');
      return name === 'Kid' ? 'Error: could not delete Kid' : `Deleted class: ${name}`;
    });

    await makeController().removeClass();

    expect(commit).not.toHaveBeenCalled();
    expect(error.mock.calls.at(-1)?.[0]).toContain('Nothing was committed');
  });
});

describe('removing a class tells the hover and Go to Definition its methods are gone', () => {
  it('says methods changed once the class is removed', async () => {
    const changed = vi.fn();
    const subscription = onDidChangeMethods(changed);
    onTestFinished(() => subscription.dispose());

    await makeController().removeClass();

    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('says nothing when the stone removed no class', async () => {
    deleteClassMock.mockReturnValue('Error: could not delete Doomed');
    const changed = vi.fn();
    const subscription = onDidChangeMethods(changed);
    onTestFinished(() => subscription.dispose());

    await makeController().removeClass();

    expect(changed).not.toHaveBeenCalled();
  });
});

describe('ExplorerController.removeClass — while the reference scan runs', () => {
  it('shows the scan under a notification the user can cancel', async () => {
    const ctl = makeController();

    await ctl.removeClass();

    expect(window.withProgress).toHaveBeenCalledWith(
      expect.objectContaining({ cancellable: true }),
      expect.any(Function),
    );
  });

  it('removes nothing and asks nothing when the scan is cancelled', async () => {
    cancelDuringScan(referencesMock);
    const ctl = makeController();

    await ctl.removeClass();

    expect(deleteClassMock).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(ctl.state.className).toBe('Doomed');
  });

  it('removes the class it scanned, from its own dictionary, even if the Explorer moved on', async () => {
    const ctl = makeController();
    whileScanning(referencesMock, () => {
      ctl.state.className = 'Survivor';
      ctl.state.dictIndex = 7;
    });

    await ctl.removeClass();

    expect(deleteClassMock).toHaveBeenCalledTimes(1);
    expect(deleteClassMock).toHaveBeenCalledWith(expect.anything(), 1, 'Doomed');
  });
});

describe('ExplorerController.removeClass — what the user did during the search', () => {
  it('lets go of a subclass the user selected during the search, since it went with the class', async () => {
    descendantsMock.mockReturnValue([descendant('Sub1', 1)]);
    confirmSubtreeOnce();
    const ctl = makeController();
    whileScanning(referencesMock, () => {
      ctl.state.className = 'Sub1';
    });

    await ctl.removeClass();

    expect(deleteClassMock).toHaveBeenCalledWith(expect.anything(), 1, 'Sub1');
    expect(ctl.state.className).toBeUndefined();
  });

  it('keeps a class of the same name selected in another dictionary', async () => {
    const ctl = makeController();
    whileScanning(referencesMock, () => {
      ctl.state.dictIndex = 2;
      ctl.state.dictName = 'Other';
    });

    await ctl.removeClass();

    expect(deleteClassMock).toHaveBeenCalledWith(expect.anything(), 1, 'Doomed');
    expect(ctl.state.className).toBe('Doomed');
  });

  it('starts removing a second class only once the first removal is done', async () => {
    const ctl = makeController();
    let finish: (rows: MethodSearchResult[]) => void = () => {};
    referencesMock.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));

    const first = ctl.removeClass();
    await vi.waitFor(() => expect(referencesMock).toHaveBeenCalledTimes(1));
    ctl.state.className = 'Other';
    const second = ctl.removeClass();
    await new Promise((resolve) => setImmediate(resolve));
    expect(writableMock).toHaveBeenCalledTimes(1);
    finish([]);
    await Promise.all([first, second]);

    expect(deleteClassMock).toHaveBeenCalledWith(expect.anything(), 1, 'Doomed');
    expect(deleteClassMock).toHaveBeenCalledWith(expect.anything(), 1, 'Other');
  });

  it('still drops the removed class from the list when the list fails to load afterwards', async () => {
    const ctl = makeController();
    const listed = (className: string) => ({ className, category: 'Kernel', hasComment: false });
    (ctl as unknown as { classCategoryEntries: unknown[] }).classCategoryEntries = [
      listed('Doomed'),
      listed('Keep'),
    ];
    vi.mocked(getDictionaryListingAsync).mockRejectedValueOnce(new Error('connection lost'));

    await ctl.removeClass();

    expect((ctl as unknown as { classCategoryEntries: unknown[] }).classCategoryEntries).toEqual([
      listed('Keep'),
    ]);
  });

  it('removes the class once, however often its trash is clicked during the search', async () => {
    const ctl = makeController();
    let finish: (rows: MethodSearchResult[]) => void = () => {};
    referencesMock.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));

    const first = ctl.removeClass();
    await vi.waitFor(() => expect(referencesMock).toHaveBeenCalled());
    await ctl.removeClass();
    finish([]);
    await first;

    expect(deleteClassMock).toHaveBeenCalledTimes(1);
  });

  it('keeps Undo and tells GemStone Search the class went, even if the class list then fails to load', async () => {
    vi.mocked(captureClassSlots)
      .mockReturnValueOnce([{ bound: true, oop: '1', selectors: [] }])
      .mockReturnValueOnce([{ bound: false, oop: null, selectors: [] }]);
    warn.mockResolvedValue('Remove');
    const onClassRemoved = vi.fn();
    const ctl = makeController(onClassRemoved);
    vi.mocked(getDictionaryListingAsync).mockRejectedValueOnce(new Error('connection lost'));

    await ctl.removeClass();

    expect(deleteClassMock).toHaveBeenCalledTimes(1);
    expect(peekUndoEntry(1)).toMatchObject({ label: 'Remove class Doomed' });
    expect(onClassRemoved).toHaveBeenCalledWith(1, 'Doomed');
    expect(ctl.state.className).toBeUndefined();
  });

  it('leaves the class list and selection of a session the user switched to during the search', async () => {
    const first = { id: 1, GciTsCommit: () => commit() } as unknown as ActiveSession;
    let selected: ActiveSession = first;
    const ctl = new ExplorerController({
      getSelectedSession: () => selected,
    } as unknown as SessionManager);
    ctl.state.dictName = 'UserGlobals';
    ctl.state.dictIndex = 1;
    ctl.state.className = 'Doomed';
    // The other session shows its own Doomed, in a dictionary at the same index.
    whileScanning(referencesMock, () => {
      selected = { id: 2 } as ActiveSession;
      ctl.state.className = 'Doomed';
      ctl.state.dictIndex = 1;
    });

    await ctl.removeClass();

    expect(deleteClassMock).toHaveBeenCalledWith(first, 1, 'Doomed');
    expect(getDictionaryListingAsync).not.toHaveBeenCalled();
    expect(ctl.state.className).toBe('Doomed');
  });

  it('checks and removes nothing, and says so, when a run holds the session as its turn comes', async () => {
    vi.mocked(whenSessionFreeOrRefused).mockResolvedValueOnce({ started: false });
    const ctl = makeController();

    await ctl.removeClass();

    expect(writableMock).not.toHaveBeenCalled();
    expect(deleteClassMock).not.toHaveBeenCalled();
    expect(window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('The class Doomed from'),
    );
  });

  it('removes nothing, and says so, when reads queued during the search keep the session busy', async () => {
    turnComesFree();
    vi.mocked(whenSessionFreeOrRefused).mockResolvedValueOnce({ started: false });
    const ctl = makeController();

    await ctl.removeClass();

    expect(deleteClassMock).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(ctl.state.className).toBe('Doomed');
    expect(window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('was not removed'),
    );
  });
});

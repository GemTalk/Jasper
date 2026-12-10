import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  clearUndoStack,
  dropUndoEntry,
  MAX_UNDO_DEPTH,
  onUndoEntriesReleased,
  onUndoStackChanged,
  peekUndoEntry,
  popUndoEntry,
  pushUndoEntry,
  claimSave,
  collectClaimedSave,
  collectInto,
  isCollecting,
  recordAsOne,
  resetUndoStacks,
  undoStackDepth,
  UndoReleaseReason,
} from '../undoStack';
import type { NewUndoEntry, UndoEntry } from '../undoTypes';

/**
 * The stack itself (#434).
 *
 * The two rules worth pinning are the ones a reader would not guess: a stack is PER
 * SESSION (an entry describes work in one session's transaction and means nothing in
 * another's), and a refactoring entry DISPLACES the previous one, because the stone keeps
 * exactly one refactoring undo and a second applied refactoring overwrites the first
 * server-side.
 */

const methodEdit = (sessionId: number, label: string): NewUndoEntry => ({
  kind: 'methodEdit',
  sessionId,
  label,
  slots: [],
  before: [],
  after: [],
});

const refactoring = (sessionId: number, label: string, sequence: number): NewUndoEntry => ({
  kind: 'refactoring',
  sessionId,
  label,
  sequence,
});

beforeEach(() => resetUndoStacks());

describe('the undo stack', () => {
  it('hands back the most recent entry first', () => {
    pushUndoEntry(methodEdit(1, 'first'));
    pushUndoEntry(methodEdit(1, 'second'));
    expect(peekUndoEntry(1)?.label).toBe('second');
    expect(popUndoEntry(1)?.label).toBe('second');
    expect(peekUndoEntry(1)?.label).toBe('first');
  });

  it('makes what one action recorded one entry, leaving what came before it alone', async () => {
    pushUndoEntry(methodEdit(1, 'before'));

    const { entry } = await recordAsOne(1, 'Apply "Add tax"', async (c) =>
      collectInto(c, () => {
        pushUndoEntry(methodEdit(1, 'first save'));
        pushUndoEntry(methodEdit(1, 'second save'));
      }),
    );

    expect(undoStackDepth(1)).toBe(2);
    expect(peekUndoEntry(1)).toBe(entry);
    expect(entry?.kind === 'group' && entry.entries.map((e) => e.label)).toEqual([
      'first save',
      'second save',
    ]);
  });

  it("keeps an edit the user makes while the action runs out of the action's entry", async () => {
    const { entry } = await recordAsOne(1, 'Apply', async (c) => {
      collectInto(c, () => pushUndoEntry(methodEdit(1, "Apply's save")));
      await Promise.resolve();
      pushUndoEntry(methodEdit(1, "the user's save"));
      collectInto(c, () => pushUndoEntry(methodEdit(1, "Apply's next save")));
    });

    expect(entry?.kind === 'group' && entry.entries.map((e) => e.label)).toEqual([
      "Apply's save",
      "Apply's next save",
    ]);
    expect(popUndoEntry(1)).toBe(entry);
    expect(peekUndoEntry(1)?.label).toBe("the user's save");
  });

  it('forgets what a running action recorded before an abort, and keeps what it records after', async () => {
    const released: Array<[string[], UndoReleaseReason]> = [];
    onUndoEntriesReleased((_id, gone, reason) => released.push([gone.map((e) => e.label), reason]));

    const { entry } = await recordAsOne(1, 'Apply', async (c) => {
      collectInto(c, () => {
        pushUndoEntry(methodEdit(1, 'before the abort'));
        pushUndoEntry(methodEdit(1, 'also before'));
      });
      clearUndoStack(1);
      collectInto(c, () => pushUndoEntry(methodEdit(1, 'after the abort')));
    });

    expect(entry?.label).toBe('after the abort');
    expect(undoStackDepth(1)).toBe(1);
    expect(released).toContainEqual([['before the abort', 'also before'], 'cleared']);
  });

  it('keeps what an action did undoable when it throws part-way', async () => {
    const run = recordAsOne(1, 'Apply', async (c) => {
      collectInto(c, () => {
        pushUndoEntry(methodEdit(1, 'first save'));
        pushUndoEntry(methodEdit(1, 'second save'));
      });
      throw new Error('session logged out');
    });

    await expect(run).rejects.toThrow('session logged out');
    const left = peekUndoEntry(1);
    expect(left?.kind === 'group' && left.entries.length).toBe(2);
  });

  it('refuses a step that does not finish before it returns, and collects nothing after it', async () => {
    const collector = { sessionId: 1, entries: [] };

    const run = () => collectInto(collector, async () => {});
    pushUndoEntry(methodEdit(1, 'later save'));

    expect(run).toThrow('collectInto takes a synchronous step');
    expect([collector.entries.length, isCollecting(), peekUndoEntry(1)?.label]).toEqual([
      0,
      false,
      'later save',
    ]);
  });

  it('collects a claimed save only once, and not after the claim is let go', () => {
    const collector = { sessionId: 1, entries: [] as UndoEntry[] };
    const save = (label: string) => () => pushUndoEntry(methodEdit(1, label));
    claimSave('doc', 'text', collector);
    const release = claimSave('other', 'text', collector);

    collectClaimedSave('doc', 'text', save('claimed'));
    collectClaimedSave('doc', 'text', save('same text again'));
    release();
    collectClaimedSave('other', 'text', save('after release'));

    expect(collector.entries.map((e) => e.label)).toEqual(['claimed']);
    expect(undoStackDepth(1)).toBe(2);
  });

  it('says a step is being collected only while it runs', () => {
    const during = collectInto({ sessionId: 1, entries: [] }, () => isCollecting());
    expect([during, isCollecting()]).toEqual([true, false]);
  });

  it('leaves one recorded entry as it is, and makes nothing of none', async () => {
    const one = await recordAsOne(1, 'Apply', async (c) =>
      collectInto(c, () => {
        pushUndoEntry(methodEdit(1, 'only save'));
      }),
    );
    const none = await recordAsOne(1, 'Apply', async () => {});

    expect([one.entry?.label, none.entry, undoStackDepth(1)]).toEqual(['only save', undefined, 1]);
  });

  it('keeps every entry of an action that records more than the stack holds', async () => {
    const { entry } = await recordAsOne(1, 'Apply', async (c) =>
      collectInto(c, () => {
        for (let i = 0; i < MAX_UNDO_DEPTH + 5; i += 1) pushUndoEntry(methodEdit(1, `save ${i}`));
      }),
    );

    expect(entry?.kind === 'group' && entry.entries.length).toBe(MAX_UNDO_DEPTH + 5);
    expect(undoStackDepth(1)).toBe(1);
  });

  it('keeps sessions apart', () => {
    pushUndoEntry(methodEdit(1, 'session one'));
    expect(peekUndoEntry(2)).toBeUndefined();
    expect(undoStackDepth(1)).toBe(1);
    expect(undoStackDepth(2)).toBe(0);
  });

  it('drops the older refactoring entry when a second refactoring is applied', () => {
    // The stone holds ONE refactoring undo. Keeping the first on the stack would offer an
    // undo the stone can no longer perform.
    pushUndoEntry(refactoring(1, 'Rename #a to #b', 1));
    pushUndoEntry(methodEdit(1, 'Save Account>>#x'));
    pushUndoEntry(refactoring(1, 'Extract #answer', 2));

    const labels: string[] = [];
    for (let e = popUndoEntry(1); e; e = popUndoEntry(1)) labels.push(e.label);
    expect(labels).toEqual(['Extract #answer', 'Save Account>>#x']);
  });

  it('does not displace method edits, which hold their own state', () => {
    pushUndoEntry(methodEdit(1, 'one'));
    pushUndoEntry(methodEdit(1, 'two'));
    expect(undoStackDepth(1)).toBe(2);
  });

  it('forgets the oldest entry once it is full', () => {
    for (let i = 0; i < MAX_UNDO_DEPTH + 3; i += 1) pushUndoEntry(methodEdit(1, `edit ${i}`));
    expect(undoStackDepth(1)).toBe(MAX_UNDO_DEPTH);
    const remaining: string[] = [];
    for (let e = popUndoEntry(1); e; e = popUndoEntry(1)) remaining.push(e.label);
    expect(remaining[remaining.length - 1]).toBe('edit 3');
  });

  it('can forget one entry from the middle, for a record the stone no longer holds', () => {
    const stale = pushUndoEntry(refactoring(1, 'stale', 1));
    pushUndoEntry(methodEdit(1, 'later'));
    dropUndoEntry(1, stale.id);
    expect(undoStackDepth(1)).toBe(1);
    expect(peekUndoEntry(1)?.label).toBe('later');
  });

  it('answers the depth, and 0 for a session that has never recorded anything', () => {
    // The depth is what a caller checks before offering to walk several edits back; a
    // session with no stack at all must read as empty rather than throw.
    expect(undoStackDepth(1)).toBe(0);
    expect(undoStackDepth(undefined)).toBe(0);

    pushUndoEntry(methodEdit(1, 'a'));
    pushUndoEntry(methodEdit(1, 'b'));

    expect(undoStackDepth(1)).toBe(2);
    expect(undoStackDepth(2)).toBe(0);
    popUndoEntry(1);
    expect(undoStackDepth(1)).toBe(1);
  });

  it('never counts past its own bound', () => {
    for (let i = 0; i < MAX_UNDO_DEPTH + 5; i += 1) pushUndoEntry(methodEdit(1, `edit ${i}`));

    expect(undoStackDepth(1)).toBe(MAX_UNDO_DEPTH);
  });

  it('shrugs off a drop for a session or an id it does not hold', () => {
    // Both are ordinary: the stone can report a record gone for a session whose stack was
    // already cleared, and the same entry can be dropped twice. Neither is a change, so
    // neither may wake the listeners that redraw the UI.
    const listener = vi.fn();
    onUndoStackChanged(listener);
    const entry = pushUndoEntry(methodEdit(1, 'only'));
    listener.mockClear();

    dropUndoEntry(99, entry.id);
    dropUndoEntry(1, entry.id + 1000);

    expect(peekUndoEntry(1)).toMatchObject({ label: 'only' });
    expect(listener).not.toHaveBeenCalled();
  });

  it('clears a whole session at once', () => {
    pushUndoEntry(methodEdit(1, 'a'));
    pushUndoEntry(methodEdit(2, 'b'));
    clearUndoStack(1);
    expect(peekUndoEntry(1)).toBeUndefined();
    expect(peekUndoEntry(2)?.label).toBe('b');
  });

  it('tells listeners about every change, so the UI never has to be updated by hand', () => {
    const listener = vi.fn();
    onUndoStackChanged(listener);
    const entry = pushUndoEntry(methodEdit(1, 'a'));
    expect(listener).toHaveBeenCalledTimes(1);
    popUndoEntry(1);
    expect(listener).toHaveBeenCalledTimes(2);
    const second = pushUndoEntry(methodEdit(1, 'b'));
    dropUndoEntry(1, second.id);
    expect(listener).toHaveBeenCalledTimes(4);
    pushUndoEntry(methodEdit(1, 'c'));
    clearUndoStack(1);
    expect(listener).toHaveBeenCalledTimes(6);
    // Clearing an already-empty stack changed nothing, so it says nothing.
    clearUndoStack(1);
    expect(listener).toHaveBeenCalledTimes(6);
    expect(entry.id).not.toBe(second.id);
  });

  it('stops telling a listener once it is disposed', () => {
    // The Explorer and the status bar subscribe for the life of the extension, but a test
    // seam or a disposed view must be able to let go — a listener that keeps firing after
    // its owner is gone is a leak that only shows up as a crash much later.
    const listener = vi.fn();
    const dispose = onUndoStackChanged(listener);
    pushUndoEntry(methodEdit(1, 'a'));
    expect(listener).toHaveBeenCalledTimes(1);

    dispose();
    pushUndoEntry(methodEdit(1, 'b'));

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('survives a listener that throws — an edit must not fail because its UI did', () => {
    onUndoStackChanged(() => {
      throw new Error('boom');
    });
    expect(() => pushUndoEntry(methodEdit(1, 'a'))).not.toThrow();
  });
});

/**
 * Entries LEAVING the stack are announced separately, because for two kinds the stack is not
 * the only thing holding state: a class edit and a dictionary removal each pin an object in
 * the stone's SessionTemps, and the entry going away does not release it. Without this the
 * pin count would track every class edit of the session rather than the depth of the stack.
 */
describe('what the stack says when entries leave it', () => {
  const released: { labels: string[]; reason: UndoReleaseReason }[] = [];
  const record = (_id: number, entries: UndoEntry[], reason: UndoReleaseReason): void => {
    released.push({ labels: entries.map((e) => e.label), reason });
  };

  beforeEach(() => {
    released.length = 0;
    onUndoEntriesReleased(record);
  });

  it('names the entry the cap evicted, which is the case the cap alone does not cover', () => {
    for (let i = 0; i <= MAX_UNDO_DEPTH; i += 1) pushUndoEntry(methodEdit(1, `edit ${i}`));

    expect(released).toEqual([{ labels: ['edit 0'], reason: 'evicted' }]);
  });

  it('says nothing while the stack has room', () => {
    pushUndoEntry(methodEdit(1, 'a'));
    pushUndoEntry(methodEdit(1, 'b'));

    expect(released).toEqual([]);
  });

  it('names a displaced refactoring, whose server-side record the next one overwrote', () => {
    pushUndoEntry(refactoring(1, 'first', 1));

    pushUndoEntry(refactoring(1, 'second', 2));

    expect(released).toEqual([{ labels: ['first'], reason: 'evicted' }]);
  });

  it('distinguishes a spent entry from a dropped one', () => {
    const stale = pushUndoEntry(refactoring(1, 'stale', 1));
    pushUndoEntry(methodEdit(1, 'later'));

    popUndoEntry(1);
    dropUndoEntry(1, stale.id);

    expect(released).toEqual([
      { labels: ['later'], reason: 'spent' },
      { labels: ['stale'], reason: 'dropped' },
    ]);
  });

  it('announces a clear even with nothing on the stack', () => {
    // The one place a zero-entry release is deliberate: a `cleared` is also how a key issued
    // by a capture whose edit then failed — one that never reached an entry — gets let go.
    clearUndoStack(1);

    expect(released).toEqual([{ labels: [], reason: 'cleared' }]);
  });

  it('hands over the whole session on a clear', () => {
    pushUndoEntry(methodEdit(1, 'a'));
    pushUndoEntry(methodEdit(1, 'b'));
    pushUndoEntry(methodEdit(2, 'other session'));

    clearUndoStack(1);

    expect(released).toEqual([{ labels: ['a', 'b'], reason: 'cleared' }]);
  });

  it('survives a release listener that throws — an edit must not fail because of one', () => {
    onUndoEntriesReleased(() => {
      throw new Error('boom');
    });

    expect(() => clearUndoStack(1)).not.toThrow();
    expect(released).toEqual([{ labels: [], reason: 'cleared' }]);
  });

  it('stops telling a release listener once it is disposed', () => {
    const listener = vi.fn();
    const dispose = onUndoEntriesReleased(listener);
    clearUndoStack(1);
    expect(listener).toHaveBeenCalledTimes(1);

    dispose();
    clearUndoStack(1);

    expect(listener).toHaveBeenCalledTimes(1);
  });
});

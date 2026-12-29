import { describe, it, expect, beforeEach } from 'vitest';
import { vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import {
  ExplorerLanding,
  ExplorerNavigationHistory,
  MAX_LANDINGS,
  isMethodLanding,
  landingContext,
  landingKey,
  landingLabel,
  landingPath,
} from '../../explorerNavigationHistory';

// Landings in the shape the Explorer records them: a coordinate, not a handle.
const dict = (dictName = 'Globals'): ExplorerLanding => ({
  sessionId: 1,
  dictName,
});
const category = (path: string): ExplorerLanding => ({ ...dict(), classCategory: path });
const klass = (className: string, classCategory?: string): ExplorerLanding => ({
  ...dict(),
  classCategory,
  className,
});
const method = (
  className: string,
  selector: string,
  opts: { isMeta?: boolean; classCategory?: string } = {},
): ExplorerLanding => ({
  ...klass(className, opts.classCategory),
  selector,
  isMeta: opts.isMeta ?? false,
});

/** The same coordinate read from a second logged-in session. */
const inSession = (landing: ExplorerLanding, sessionId: number): ExplorerLanding => ({
  ...landing,
  sessionId,
});

describe('two dictionaries of one name are two places', () => {
  // Two dictionaries can share a name, so a landing's position is part of where it is (#396).
  const at = (landing: ExplorerLanding, dictIndex: number): ExplorerLanding => ({
    ...landing,
    dictIndex,
  });

  it('keys the same method in two same-named dictionaries apart', () => {
    expect(landingKey(at(method('Shadowed', 'balance'), 1))).not.toBe(
      landingKey(at(method('Shadowed', 'balance'), 3)),
    );
  });

  it('keys a landing the same wherever it is recorded from, given the same position', () => {
    expect(landingKey(at(method('Shadowed', 'balance'), 3))).toBe(
      landingKey(at(method('Shadowed', 'balance'), 3)),
    );
  });

  it('does not fold a class in one dictionary into its namesake in the other', () => {
    const history = new ExplorerNavigationHistory({ go: () => true } as never);
    history.record(at(klass('Shadowed'), 1));
    history.record(at(method('Shadowed', 'balance'), 3));

    expect(history.entries()).toHaveLength(2);
  });

  it('still folds a class into one of its own methods in the same dictionary', () => {
    const history = new ExplorerNavigationHistory({ go: () => true } as never);
    history.record(at(klass('Shadowed'), 3));
    history.record(at(method('Shadowed', 'balance'), 3));

    expect(history.entries()).toHaveLength(1);
  });
});

describe('ExplorerNavigationHistory', () => {
  let went: ExplorerLanding[];
  let reachable: boolean;
  let changes: number;
  let history: ExplorerNavigationHistory;

  beforeEach(() => {
    went = [];
    reachable = true;
    changes = 0;
    history = new ExplorerNavigationHistory({
      go: (landing) => {
        went.push(landing);
        // A real restore drives the panes, which record landings of their own;
        // replay that here so the suppression is actually exercised.
        if (reachable) {
          history.record(klass(landing.className ?? 'Unused', landing.classCategory));
          history.record(landing);
        }
        return Promise.resolve(reachable);
      },
      onChange: () => {
        changes++;
      },
    });
  });

  it('starts with nowhere to go', () => {
    expect(history.canGoBack()).toBe(false);
    expect(history.canGoForward()).toBe(false);
    expect(history.entries()).toEqual([]);
    expect(history.currentIndex()).toBe(-1);
  });

  it('does not record the place it is already showing twice', () => {
    history.record(method('Array', 'at:'));
    history.record(method('Array', 'at:'));
    expect(history.entries()).toHaveLength(1);
    expect(history.canGoBack()).toBe(false);
  });

  it('folds a method into the class landing it was reached through', () => {
    history.record(klass('Array', 'Collections'));
    history.record(method('Array', 'at:', { classCategory: 'Collections' }));
    expect(history.entries()).toHaveLength(1);
    expect(landingLabel(history.current()!)).toBe('Array>>at:');
  });

  it('folds a class into the dictionary landing it was reached through', () => {
    history.record(dict());
    history.record(klass('Array', 'Collections'));
    expect(history.entries()).toHaveLength(1);
    expect(landingLabel(history.current()!)).toBe('Array');
  });

  it('keeps separate entries for two methods of the same class', () => {
    history.record(method('Array', 'at:'));
    history.record(method('Array', 'at:put:'));
    expect(history.entries()).toHaveLength(2);
    expect(history.canGoBack()).toBe(true);
  });

  it('treats the instance and class sides of a selector as different places', () => {
    history.record(method('Array', 'new'));
    history.record(method('Array', 'new', { isMeta: true }));
    expect(history.entries()).toHaveLength(2);
    expect(landingLabel(history.current()!)).toBe('Array class>>new');
  });

  it('ignores a landing coarser than the one it is showing', () => {
    // Clicking a class category that still contains the selected class leaves the
    // user looking at the same method; it must not become a step of its own.
    history.record(method('Array', 'at:', { classCategory: 'Collections' }));
    history.record(klass('Array', 'Collections'));
    expect(history.entries()).toHaveLength(1);
    expect(landingLabel(history.current()!)).toBe('Array>>at:');
  });

  it('walks the whole chain one landing per press, then forward again', async () => {
    history.record(method('Array', 'at:'));
    history.record(method('Array', 'at:put:'));
    history.record(method('OrderedCollection', 'add:'));

    await history.back();
    expect(landingLabel(went[0])).toBe('Array>>at:put:');
    await history.back();
    expect(landingLabel(went[1])).toBe('Array>>at:');
    expect(history.canGoBack()).toBe(false);
    expect(history.canGoForward()).toBe(true);

    await history.forward();
    expect(landingLabel(went[2])).toBe('Array>>at:put:');
    await history.forward();
    expect(landingLabel(went[3])).toBe('OrderedCollection>>add:');
    expect(history.canGoForward()).toBe(false);
  });

  it('does not let the landings a restore provokes corrupt the chain', async () => {
    history.record(method('Array', 'at:'));
    history.record(method('OrderedCollection', 'add:'));
    await history.back();
    expect(history.entries()).toHaveLength(2);
    expect(history.currentIndex()).toBe(0);
    expect(history.canGoForward()).toBe(true);
  });

  it('discards the forward tail when a new landing happens after going back', async () => {
    history.record(method('Array', 'at:'));
    history.record(method('Array', 'at:put:'));
    await history.back();
    history.record(method('Set', 'add:'));

    expect(history.entries().map((l) => landingLabel(l))).toEqual(['Array>>at:', 'Set>>add:']);
    expect(history.canGoForward()).toBe(false);
  });

  it('drops the oldest landing once the ring is full', () => {
    for (let i = 0; i < MAX_LANDINGS + 5; i++) history.record(method('Array', `sel${i}`));
    expect(history.entries()).toHaveLength(MAX_LANDINGS);
    expect(landingLabel(history.entries()[0])).toBe('Array>>sel5');
    expect(history.currentIndex()).toBe(MAX_LANDINGS - 1);
  });

  it('drops a landing that no longer resolves and stays put, so a second press moves on', async () => {
    history.record(method('Array', 'gone'));
    history.record(method('Array', 'at:'));
    history.record(method('Set', 'add:'));
    reachable = false;

    await history.back();
    expect(history.entries().map((l) => landingLabel(l))).toEqual(['Array>>gone', 'Set>>add:']);
    expect(history.currentIndex()).toBe(1);
    expect(history.canGoBack()).toBe(true);
  });

  it('keeps the cursor on a landing that only partly resolved, rewritten to where it reached', async () => {
    // The method has gone but its class is still there, so `go` reports the class
    // it reached. Pruning and rewinding instead would leave the pinned line and
    // the trail's marker naming the method we came FROM, with Forward pointing at
    // a place we never left.
    const partial = new ExplorerNavigationHistory({
      go: (landing) =>
        Promise.resolve(
          landing.selector === 'gone'
            ? klass(landing.className ?? '', landing.classCategory)
            : true,
        ),
    });
    partial.record(method('Array', 'gone'));
    partial.record(method('Set', 'add:'));

    await partial.back();

    expect(partial.entries()).toHaveLength(2);
    expect(partial.currentIndex()).toBe(0);
    expect(partial.current()).toMatchObject({ className: 'Array' });
    expect(partial.current()?.selector).toBeUndefined();
    expect(partial.canGoForward()).toBe(true);
  });

  it('keeps a landing whose restore threw, rather than taking the error as proof it is gone', async () => {
    const boom = new ExplorerNavigationHistory({
      go: () => Promise.reject(new Error('stone went away')),
    });
    boom.record(method('Array', 'at:'));
    boom.record(method('Set', 'add:'));

    await expect(boom.back()).resolves.toBeUndefined();

    expect(boom.entries()).toHaveLength(2);
    expect(boom.currentIndex()).toBe(1);
  });

  it('keeps a landing the session refused to reach, and puts the cursor back', async () => {
    const busy = new ExplorerNavigationHistory({ go: () => Promise.resolve('refused') });
    busy.record(method('Array', 'at:'));
    busy.record(method('Set', 'add:'));

    await busy.goToIndex(0);

    expect(busy.entries().map((l) => landingLabel(l))).toEqual(['Array>>at:', 'Set>>add:']);
    expect(busy.currentIndex()).toBe(1);
  });

  it('leaves the cursor where a later jump put it when a refused one ends after it', async () => {
    let refuseFirst!: () => void;
    const busy = new ExplorerNavigationHistory({
      go: (landing) =>
        landing.selector === 'at:'
          ? new Promise((resolve) => (refuseFirst = () => resolve('refused')))
          : Promise.resolve(true),
    });
    busy.record(method('Array', 'at:'));
    busy.record(method('Array', 'size'));
    busy.record(method('Set', 'add:'));

    const first = busy.goToIndex(0);
    await busy.goToIndex(1);
    refuseFirst();
    await first;

    expect(busy.entries()).toHaveLength(3);
    expect(busy.currentIndex()).toBe(1);
  });

  it('puts the cursor back where the panes are when two waiting jumps are both refused', async () => {
    const refusals: Array<() => void> = [];
    const busy = new ExplorerNavigationHistory({
      go: () => new Promise((resolve) => refusals.push(() => resolve('refused'))),
    });
    for (const selector of ['a', 'b', 'c', 'd']) busy.record(method('Array', selector));

    const first = busy.goToIndex(2);
    const second = busy.goToIndex(0);
    refusals[0]();
    await first;
    refusals[1]();
    await second;

    expect(busy.currentIndex()).toBe(3);
    expect(busy.entries()).toHaveLength(4);
  });

  it('keeps the landings a later jump provokes out of the chain when an earlier jump ends first', async () => {
    let refuseFirst!: () => void;
    let landSecond!: () => void;
    const busy = new ExplorerNavigationHistory({
      go: (landing) =>
        new Promise((resolve) => {
          if (landing.selector === 'b') refuseFirst = () => resolve('refused');
          else landSecond = () => resolve(true);
        }),
    });
    for (const selector of ['a', 'b', 'c']) busy.record(method('Array', selector));

    const first = busy.goToIndex(1);
    const second = busy.goToIndex(0);
    refuseFirst();
    await first;
    busy.record(method('Set', 'add:'));
    landSecond();
    await second;

    expect(busy.entries().map((l) => landingLabel(l))).toEqual([
      'Array>>a',
      'Array>>b',
      'Array>>c',
    ]);
    expect(busy.currentIndex()).toBe(0);
  });

  it('goes back to where the panes are, not one further, after dropping an entry well behind them', async () => {
    for (const selector of ['a', 'b', 'c', 'd']) history.record(method('Array', selector));
    reachable = false;

    await history.goToIndex(0);

    expect(history.entries().map((l) => landingLabel(l))).toEqual([
      'Array>>b',
      'Array>>c',
      'Array>>d',
    ]);
    expect(landingLabel(history.current()!)).toBe('Array>>d');
  });

  it('says the panes are still where they were until a jump lands, then says they moved', async () => {
    let land!: () => void;
    let changes = 0;
    const slow = new ExplorerNavigationHistory({
      go: () => new Promise((resolve) => (land = () => resolve(true))),
      onChange: () => changes++,
    });
    slow.record(method('Array', 'at:'));
    slow.record(method('Set', 'add:'));

    const jump = slow.goToIndex(0);
    expect(landingLabel(slow.shown()!)).toBe('Set>>add:');
    const before = changes;
    land();
    await jump;

    expect(landingLabel(slow.shown()!)).toBe('Array>>at:');
    expect(changes).toBeGreaterThan(before);
  });

  it('takes back a waiting jump at once, so a place recorded next is kept, and the jump then changes nothing', async () => {
    let finish!: () => void;
    const busy = new ExplorerNavigationHistory({
      go: () => new Promise((resolve) => (finish = () => resolve(true))),
    });
    busy.record(method('Array', 'at:'));
    busy.record(method('Set', 'add:'));

    const jump = busy.goToIndex(0);
    busy.abandonWaitingJump();
    expect(busy.currentIndex()).toBe(1);
    busy.record(method('Bag', 'add:'));
    finish();
    await jump;

    expect(busy.entries().map((l) => landingLabel(l))).toEqual([
      'Array>>at:',
      'Set>>add:',
      'Bag>>add:',
    ]);
    expect(busy.currentIndex()).toBe(2);
  });

  it('ignores how an older jump ends once a newer one has started, so it cannot drop a good entry', async () => {
    let failFirst!: () => void;
    const busy = new ExplorerNavigationHistory({
      go: (landing) =>
        landing.selector === 'a'
          ? new Promise((resolve) => (failFirst = () => resolve(false)))
          : Promise.resolve(true),
    });
    for (const selector of ['a', 'b', 'c']) busy.record(method('Array', selector));

    const first = busy.goToIndex(0);
    await busy.goToIndex(1);
    failFirst();
    await first;

    expect(busy.entries()).toHaveLength(3);
    expect(busy.currentIndex()).toBe(1);
  });

  it('jumps straight to a landing picked out of the pane', async () => {
    history.record(method('Array', 'at:'));
    history.record(method('Array', 'at:put:'));
    history.record(method('Set', 'add:'));

    await history.goToIndex(0);
    expect(landingLabel(went[0])).toBe('Array>>at:');
    expect(history.currentIndex()).toBe(0);
    // A no-op for the entry already shown, and for an index off the end.
    await history.goToIndex(0);
    await history.goToIndex(99);
    expect(went).toHaveLength(1);
  });

  it('reports every move so the pane and the buttons can repaint', async () => {
    history.record(method('Array', 'at:'));
    history.record(method('Set', 'add:'));
    const afterRecords = changes;
    expect(afterRecords).toBeGreaterThanOrEqual(2);
    await history.back();
    expect(changes).toBeGreaterThan(afterRecords);
  });
});

describe('landingLabel', () => {
  it('names a dictionary, a category, a class and a method', () => {
    expect(landingLabel(dict())).toBe('Globals');
    expect(landingLabel(category('Collections'))).toBe('Globals · Collections');
    expect(landingLabel(klass('Array'))).toBe('Array');
    expect(landingLabel(method('Array', 'at:put:'))).toBe('Array>>at:put:');
    expect(landingLabel(method('Array', 'new', { isMeta: true }))).toBe('Array class>>new');
  });

  it('drops the class from a method when asked for selectors only', () => {
    expect(landingLabel(method('Array', 'at:put:'), 'selectors')).toBe('at:put:');
    expect(landingLabel(method('Array', 'new', { isMeta: true }), 'selectors')).toBe('new');
  });

  it('leaves landings with no method alone in either mode', () => {
    // There is nothing to shorten, so shortening must not blank them out.
    for (const mode of ['full', 'selectors'] as const) {
      expect(landingLabel(dict(), mode)).toBe('Globals');
      expect(landingLabel(category('Collections'), mode)).toBe('Globals · Collections');
      expect(landingLabel(klass('Array'), mode)).toBe('Array');
    }
  });
});

describe('landingContext', () => {
  it('is the dictionary when the label spells the location out', () => {
    expect(landingContext(method('Array', 'at:put:'))).toBe('Globals');
    expect(landingContext(klass('Array'))).toBe('Globals');
    expect(landingContext(dict())).toBe('Globals');
  });

  it('picks up the class the shortened label dropped', () => {
    expect(landingContext(method('Array', 'at:put:'), 'selectors')).toBe('Array');
    expect(landingContext(method('Array', 'new', { isMeta: true }), 'selectors')).toBe(
      'Array class',
    );
  });

  it('stays the dictionary for landings that never named a method', () => {
    expect(landingContext(klass('Array'), 'selectors')).toBe('Globals');
    expect(landingContext(category('Collections'), 'selectors')).toBe('Globals');
  });
});

describe('landingPath', () => {
  it('spells the whole coordinate out, for the places that have the width for it', () => {
    expect(landingPath(dict())).toBe('Globals');
    expect(landingPath(category('Collections'))).toBe('Globals · Collections');
    expect(landingPath(klass('Array', 'Collections'))).toBe('Globals · Collections · Array');
    expect(landingPath(method('Array', 'at:', { classCategory: 'Collections' }))).toBe(
      'Globals · Collections · Array>>at:',
    );
    expect(landingPath(method('Array', 'new', { isMeta: true }))).toBe(
      'Globals · Array class>>new',
    );
  });
});

describe('isMethodLanding', () => {
  it('is true only for a landing that reached a method', () => {
    expect(isMethodLanding(method('Array', 'at:'))).toBe(true);
    expect(isMethodLanding(klass('Array'))).toBe(false);
    expect(isMethodLanding(category('Collections'))).toBe(false);
    expect(isMethodLanding(dict())).toBe(false);
  });
});

// Browsing is reading methods; a dictionary or class you passed through on the way
// is not somewhere a press of Back should stop. The coarse landings stay in the
// chain — Recent Locations lists them — they just aren't steps.
describe('ExplorerNavigationHistory, over dictionaries and classes', () => {
  let history: ExplorerNavigationHistory;
  let went: ExplorerLanding[];

  beforeEach(() => {
    went = [];
    history = new ExplorerNavigationHistory({
      go: (landing) => {
        went.push(landing);
        return Promise.resolve(true);
      },
    });
  });

  it('keeps one entry, not two, when the user flips between dictionaries', () => {
    history.record(dict('Globals'));
    history.record(dict('Published'));
    history.record(dict('UserGlobals'));
    expect(history.entries().map((l) => landingLabel(l))).toEqual(['UserGlobals']);
  });

  it('replaces a class landing with the next class rather than stacking them', () => {
    history.record(klass('Array', 'Collections'));
    history.record(klass('Set', 'Collections'));
    expect(history.entries().map((l) => landingLabel(l))).toEqual(['Set']);
  });

  it('keeps the coarse landing in the chain when a method was recorded before it', () => {
    history.record(method('Array', 'at:'));
    history.record(dict('Published'));
    expect(history.entries().map((l) => landingLabel(l))).toEqual(['Array>>at:', 'Published']);
  });

  it('steps Back over a dictionary landing straight to the method before it', async () => {
    history.record(method('Array', 'at:'));
    history.record(dict('Published'));
    history.record(method('Set', 'add:'));
    // Globals · Set>>add: pushed a third entry, so the dictionary sits in the middle.
    expect(history.entries()).toHaveLength(3);

    await history.back();
    expect(landingLabel(went[0])).toBe('Array>>at:');
    expect(history.canGoBack()).toBe(false);

    await history.forward();
    expect(landingLabel(went[1])).toBe('Set>>add:');
  });

  it('lets Forward return to a trailing dictionary landing, so Back is undoable', async () => {
    history.record(method('Array', 'at:'));
    history.record(dict('Published'));
    expect(history.canGoBack()).toBe(true);

    await history.back();
    expect(landingLabel(went[0])).toBe('Array>>at:');
    expect(history.canGoForward()).toBe(true);

    await history.forward();
    expect(landingLabel(went[1])).toBe('Published');
  });

  it('still reaches a coarse landing mid-chain from Recent Locations', async () => {
    history.record(method('Array', 'at:'));
    history.record(dict('Published'));
    history.record(method('Set', 'add:'));
    await history.goToIndex(1);
    expect(landingLabel(went[0])).toBe('Published');
    expect(history.currentIndex()).toBe(1);
  });
});

// Our Back/Forward take over VS Code's keybindings wherever the Explorer or a
// gemstone:// editor has focus, so the two histories have to agree.
describe('ExplorerNavigationHistory, alongside VS Code’s own history', () => {
  let history: ExplorerNavigationHistory;
  let passed: string[];

  beforeEach(() => {
    passed = [];
    history = new ExplorerNavigationHistory({
      go: () => Promise.resolve(true),
      passThrough: (direction) => passed.push(direction),
    });
  });

  it('hands the press to VS Code when there is nothing of ours left that way', async () => {
    await history.back();
    await history.forward();
    expect(passed).toEqual(['back', 'forward']);

    history.record(method('Array', 'at:'));
    history.record(method('Set', 'add:'));
    passed = [];
    await history.back();
    expect(passed).toEqual([]);
    await history.back();
    expect(passed).toEqual(['back']);
  });

  it('moves the cursor with a native Back onto the entry before ours', () => {
    history.record(method('Array', 'at:'));
    history.record(method('Set', 'add:'));
    // VS Code reopened the earlier method's tab; the editor-focus sync reports it.
    history.record(method('Array', 'at:'), { fromEditor: true });
    expect(history.entries()).toHaveLength(2);
    expect(history.currentIndex()).toBe(0);
    expect(history.canGoForward()).toBe(true);
  });

  it('moves the cursor with a native Forward onto the entry after ours', async () => {
    history.record(method('Array', 'at:'));
    history.record(method('Set', 'add:'));
    await history.back();
    history.record(method('Set', 'add:'), { fromEditor: true });
    expect(history.entries()).toHaveLength(2);
    expect(history.currentIndex()).toBe(1);
  });

  it('moves the place forward when the same method is clicked in the tree', () => {
    history.record(method('Array', 'at:'));
    history.record(method('Set', 'add:'));
    history.record(method('Array', 'at:'));
    // A tree click is a fresh navigation, not the native history stepping onto a
    // neighbour: it lands at the END of the chain. It does not leave the earlier
    // visit behind as a second row.
    expect(history.entries().map((l) => landingLabel(l))).toEqual(['Set>>add:', 'Array>>at:']);
    expect(history.currentIndex()).toBe(1);
  });

  it('pushes an editor landing that is nowhere near the cursor', () => {
    history.record(method('Array', 'at:'));
    history.record(method('Set', 'add:'));
    history.record(method('Bag', 'do:'), { fromEditor: true });
    expect(history.entries()).toHaveLength(3);
    expect(history.currentIndex()).toBe(2);
  });
});

// A landing only means anything against the stone it was read from.
describe('ExplorerNavigationHistory, one chain per session', () => {
  let history: ExplorerNavigationHistory;
  let changes: number;

  beforeEach(() => {
    changes = 0;
    history = new ExplorerNavigationHistory({
      go: () => Promise.resolve(true),
      onChange: () => {
        changes++;
      },
    });
  });

  it('keeps each session’s landings to itself', () => {
    history.record(method('Array', 'at:'));
    history.record(inSession(method('Set', 'add:'), 2));
    expect(history.entries().map((l) => landingLabel(l))).toEqual(['Set>>add:']);

    history.setActiveSession(1);
    expect(history.entries().map((l) => landingLabel(l))).toEqual(['Array>>at:']);
    expect(history.currentIndex()).toBe(0);
  });

  it('shows an empty chain for a session that has not been anywhere', () => {
    history.record(method('Array', 'at:'));
    history.setActiveSession(7);
    expect(history.entries()).toEqual([]);
    expect(history.isEmpty()).toBe(true);
    expect(history.canGoBack()).toBe(false);
  });

  it('repaints when the shown session changes, and not when it does not', () => {
    history.record(method('Array', 'at:'));
    const before = changes;
    history.setActiveSession(1);
    expect(changes).toBe(before);
    history.setActiveSession(2);
    expect(changes).toBe(before + 1);
  });

  it('throws a session’s chain away when it logs out', () => {
    history.record(method('Array', 'at:'));
    history.dropSession(1);
    expect(history.entries()).toEqual([]);
    expect(history.isEmpty()).toBe(true);
    expect(history.currentSessionId()).toBeUndefined();
  });

  it('falls back to another logged-in session’s chain on a logout', () => {
    history.record(inSession(method('Bag', 'do:'), 2));
    history.record(method('Array', 'at:'));
    history.dropSession(1);
    expect(history.currentSessionId()).toBe(2);
    expect(history.entries().map((l) => landingLabel(l))).toEqual(['Bag>>do:']);
  });

  it('leaves the shown chain alone when a background session logs out', () => {
    history.record(inSession(method('Bag', 'do:'), 2));
    history.record(method('Array', 'at:'));
    history.dropSession(2);
    expect(history.currentSessionId()).toBe(1);
    expect(history.entries().map((l) => landingLabel(l))).toEqual(['Array>>at:']);
  });

  it('clears only the shown session’s chain', () => {
    history.record(inSession(method('Bag', 'do:'), 2));
    history.record(method('Array', 'at:'));
    history.clear();
    expect(history.entries()).toEqual([]);
    expect(history.isEmpty()).toBe(true);

    history.setActiveSession(2);
    expect(history.entries().map((l) => landingLabel(l))).toEqual(['Bag>>do:']);
  });

  it('records into a cleared chain again as if it were new', () => {
    history.record(method('Array', 'at:'));
    history.clear();
    history.record(method('Set', 'add:'));
    expect(history.entries().map((l) => landingLabel(l))).toEqual(['Set>>add:']);
    expect(history.currentIndex()).toBe(0);
  });
});

// A jump waits while a run holds its session. Going anywhere else in the Explorer takes it back,
// switching sessions included, and each session's trail stays where its own panes are.
describe('a jump waiting in one session never touches another session’s trail', () => {
  type Ending = boolean | ExplorerLanding | 'refused';
  let finish: (ending: Ending) => void;
  let history: ExplorerNavigationHistory;

  beforeEach(() => {
    history = new ExplorerNavigationHistory({
      go: () => new Promise<Ending>((resolve) => (finish = resolve)),
    });
    history.record(inSession(method('Bag', 'do:'), 2));
    for (const selector of ['a', 'b', 'c', 'd']) history.record(method('Array', selector));
  });

  const labels = (): string[] => history.entries().map((l) => landingLabel(l));

  it('keeps recording in the session switched to, and leaves the first session where its panes are', async () => {
    const jump = history.goToIndex(0);
    history.setActiveSession(2);
    expect(landingLabel(history.shown()!)).toBe('Bag>>do:');
    history.record(inSession(method('Set', 'add:'), 2));
    finish('refused');
    await jump;

    expect(labels()).toEqual(['Bag>>do:', 'Set>>add:']);
    expect(history.currentIndex()).toBe(1);
    history.setActiveSession(1);
    expect(labels()).toEqual(['Array>>a', 'Array>>b', 'Array>>c', 'Array>>d']);
    expect(history.currentIndex()).toBe(3);
  });

  it('leaves the session switched to alone when a click there takes back the waiting jump', async () => {
    const jump = history.goToIndex(0);
    history.setActiveSession(2);
    history.abandonWaitingJump();
    finish(true);
    await jump;

    expect(labels()).toEqual(['Bag>>do:']);
    expect(history.currentIndex()).toBe(0);
    history.setActiveSession(1);
    expect(history.currentIndex()).toBe(3);
  });

  it('takes back the jump when its session logs out', async () => {
    const jump = history.goToIndex(0);
    history.dropSession(1);
    history.record(inSession(method('Set', 'add:'), 2));
    finish(true);
    await jump;

    expect(labels()).toEqual(['Bag>>do:', 'Set>>add:']);
    expect(history.currentIndex()).toBe(1);
  });

  it('leaves the jump waiting when a session in the background logs out', async () => {
    const jump = history.goToIndex(0);
    history.dropSession(2);
    finish(true);
    await jump;

    expect(history.currentIndex()).toBe(0);
  });

  it('stops the jump from landing whenever it is taken back', async () => {
    const takeBack = vi.fn();
    const stopped = new ExplorerNavigationHistory({
      go: () => new Promise(() => {}),
      takeBack,
    });
    stopped.record(method('Array', 'a'));
    stopped.record(method('Array', 'b'));

    void stopped.goToIndex(0);
    stopped.setActiveSession(2);

    expect(takeBack).toHaveBeenCalledTimes(1);
  });

  it('stays put when the place the panes are on is picked while the jump waits', async () => {
    const jump = history.goToIndex(0);
    await history.goToIndex(3);
    finish(true);
    await jump;

    expect(history.currentIndex()).toBe(3);
    expect(landingLabel(history.shown()!)).toBe('Array>>d');
  });

  it('takes back the jump when its trail is cleared, so the next place starts a new trail', async () => {
    const jump = history.goToIndex(0);
    history.clear();
    history.record(method('Set', 'add:'));
    finish(false);
    await jump;

    expect(labels()).toEqual(['Set>>add:']);
    expect(history.currentIndex()).toBe(0);
  });
});

// A class has exactly one class category, and Back pins the category pane to it
// (revealClass) on the way to a method. So the same method carries a category when
// you walked back to it and none when you clicked it under "all classes" — and if
// that difference reached its identity, nothing would recognise the two as one
// place.
describe('a method is the same place however the panes got to it', () => {
  const uncategorised = method('GraphDemoOrder', 'printOn:');
  const categorised = method('GraphDemoOrder', 'printOn:', { classCategory: 'User Classes' });

  it('gives it one identity either way', () => {
    expect(landingKey(categorised)).toBe(landingKey(uncategorised));
  });

  it('still tells two categories of one dictionary apart', () => {
    // Where no class is named the category IS the place, so it has to count.
    expect(landingKey(category('User Classes'))).not.toBe(landingKey(category('SUnit')));
    expect(landingKey(category('User Classes'))).not.toBe(landingKey(dict()));
  });

  it('does not record it twice when the category pane caught up', () => {
    const history = new ExplorerNavigationHistory({ go: () => Promise.resolve(true) });
    history.record(uncategorised);
    history.record(categorised);
    expect(history.entries()).toHaveLength(1);
  });

  it('lets VS Code’s Back step onto it rather than appending a duplicate', () => {
    const history = new ExplorerNavigationHistory({ go: () => Promise.resolve(true) });
    history.record(uncategorised);
    history.record(method('GraphDemoOrder', 'addItem:'));
    history.record(categorised, { fromEditor: true });
    expect(history.entries()).toHaveLength(2);
    expect(history.currentIndex()).toBe(0);
  });
});

// The list the pane draws is not the Back/Forward chain. Going Back and then
// opening something else discards what was ahead *of the chain* — that is what
// keeps Back predictable — but nothing may vanish from the list, and no method may
// appear in it twice.
// The trail is the chain, and the chain is a browser's: going somewhere new after
// pressing Back discards what was ahead. What it must NOT do is list one method
// twice — walking around a class comes back to the same methods constantly, and a
// trail full of repeats is a trail you stop reading.
describe('the chain lists a place once, at its most recent visit', () => {
  let history: ExplorerNavigationHistory;
  let went: ExplorerLanding[];

  beforeEach(() => {
    went = [];
    history = new ExplorerNavigationHistory({
      go: (landing) => {
        went.push(landing);
        return Promise.resolve(true);
      },
    });
  });

  const listed = (): string[] => history.entries().map((l) => landingLabel(l));

  it('moves a method you return to rather than listing it twice', () => {
    history.record(method('Array', 'at:'));
    history.record(method('Set', 'add:'));
    history.record(method('Array', 'at:'));
    expect(listed()).toEqual(['Set>>add:', 'Array>>at:']);
    expect(history.currentIndex()).toBe(1);
  });

  it('still discards what was ahead when you go back and open something else', async () => {
    history.record(method('GraphDemoOrder', 'addItem:'));
    history.record(method('GraphDemoOrder', 'customer'));
    history.record(method('GraphDemoOrder', 'lineItems'));
    await history.back();
    await history.back();
    history.record(method('GraphDemoOrder', 'printOn:'));

    expect(listed()).toEqual(['GraphDemoOrder>>addItem:', 'GraphDemoOrder>>printOn:']);
    expect(history.canGoForward()).toBe(false);
  });

  it('keeps Back walking backwards after a place has moved', async () => {
    history.record(method('Array', 'at:'));
    history.record(method('Set', 'add:'));
    history.record(method('Bag', 'do:'));
    history.record(method('Set', 'add:')); // back to one we read earlier

    expect(listed()).toEqual(['Array>>at:', 'Bag>>do:', 'Set>>add:']);
    await history.back();
    expect(landingLabel(history.current()!)).toBe('Bag>>do:');
    await history.back();
    expect(landingLabel(history.current()!)).toBe('Array>>at:');
    expect(history.canGoBack()).toBe(false);
  });

  it('does not fold two methods of one class together', () => {
    // The de-duplication is by place, not by class — the guard against it folding
    // a whole class into one row.
    history.record(method('Array', 'at:'));
    history.record(method('Array', 'at:put:'));
    history.record(method('Array', 'new', { isMeta: true }));
    expect(listed()).toEqual(['Array>>at:', 'Array>>at:put:', 'Array class>>new']);
  });

  it('counts a drill-down as the one place it reached', () => {
    history.record(dict());
    history.record(klass('Array', 'Collections'));
    history.record(method('Array', 'at:', { classCategory: 'Collections' }));
    expect(listed()).toEqual(['Array>>at:']);
  });

  it('is what Clear empties, and what says whether there is anything to clear', () => {
    expect(history.isEmpty()).toBe(true);
    history.record(method('Array', 'at:'));
    expect(history.isEmpty()).toBe(false);
    history.clear();
    expect(history.entries()).toEqual([]);
    expect(history.isEmpty()).toBe(true);
  });
});

describe('a class the stone no longer has', () => {
  let history: ExplorerNavigationHistory;
  let changes: number;

  beforeEach(() => {
    changes = 0;
    history = new ExplorerNavigationHistory({
      go: () => Promise.resolve(true),
      onChange: () => {
        changes++;
      },
    });
  });

  it('forgets every landing on a class that has gone from the stone', () => {
    history.record(klass('Other'));
    history.record(method('Array', 'at:'));
    history.record(method('Array', 'at:put:'));

    history.forgetClass(1, 'Array');

    // Not just the current one: the methods of a removed class are gone with it, and a Back
    // onto any of them would only find that out the hard way.
    expect(history.entries()).toEqual([klass('Other')]);
    expect(history.current()).toEqual(klass('Other'));
  });

  it('leaves landings on classes that are still there', () => {
    history.record(method('Array', 'at:'));
    history.record(method('Set', 'add:'));

    history.forgetClass(1, 'Array');

    expect(history.current()).toEqual(method('Set', 'add:'));
    expect(history.entries()).toEqual([method('Set', 'add:')]);
  });

  it('says nothing changed when the class was never landed on', () => {
    history.record(method('Array', 'at:'));
    const before = changes;

    history.forgetClass(1, 'Bag');

    expect(changes).toBe(before);
    expect(history.entries()).toEqual([method('Array', 'at:')]);
  });

  it("leaves another session's chain alone", () => {
    history.record(method('Array', 'at:'));
    history.record(inSession(method('Array', 'at:'), 2));
    history.setActiveSession(1);

    history.forgetClass(2, 'Array');

    expect(history.entries()).toEqual([method('Array', 'at:')]);
  });

  it('empties the chain when the removed class is all it held', () => {
    history.record(method('Array', 'at:'));

    history.forgetClass(1, 'Array');

    expect(history.entries()).toEqual([]);
    expect(history.currentIndex()).toBe(-1);
    expect(history.isEmpty()).toBe(true);
  });

  describe('while a jump waits for a run', () => {
    type Ending = boolean | ExplorerLanding | 'refused';
    let finish: (ending: Ending) => void;
    let waiting: ExplorerNavigationHistory;

    beforeEach(() => {
      waiting = new ExplorerNavigationHistory({
        go: () => new Promise<Ending>((resolve) => (finish = resolve)),
      });
    });

    const labels = (): string[] => waiting.entries().map((l) => landingLabel(l));

    it('goes back to where the panes are when the jump is refused, after an earlier entry went', async () => {
      waiting.record(method('Gone', 'g'));
      for (const selector of ['a', 'b', 'c']) waiting.record(method('Array', selector));

      const jump = waiting.goToIndex(1);
      waiting.forgetClass(1, 'Gone');
      expect(landingLabel(waiting.shown()!)).toBe('Array>>c');
      finish('refused');
      await jump;

      expect(labels()).toEqual(['Array>>a', 'Array>>b', 'Array>>c']);
      expect(landingLabel(waiting.current()!)).toBe('Array>>c');
    });

    it('rewrites the entry it jumped to, not whatever moved into its place, when it lands somewhere coarser', async () => {
      waiting.record(method('Gone', 'g'));
      for (const selector of ['a', 'b', 'c']) waiting.record(method('Array', selector));

      const jump = waiting.goToIndex(2);
      waiting.forgetClass(1, 'Gone');
      finish(klass('Array'));
      await jump;

      expect(labels()).toEqual(['Array>>a', 'Array', 'Array>>c']);
      expect(landingLabel(waiting.current()!)).toBe('Array');
    });

    it('falls back to the jump’s target when the place the panes were on went while it waited', async () => {
      waiting.record(method('Array', 'a'));
      waiting.record(method('Gone', 'g'));

      const jump = waiting.goToIndex(0);
      waiting.forgetClass(1, 'Gone');
      finish('refused');
      await jump;

      expect(labels()).toEqual(['Array>>a']);
      expect(waiting.currentIndex()).toBe(0);
    });

    it('records the place as a new visit when it got there though its entry went while it waited', async () => {
      waiting.record(method('Gone', 'g'));
      waiting.record(method('Array', 'a'));

      const jump = waiting.goToIndex(0);
      waiting.forgetClass(1, 'Gone');
      finish(true);
      await jump;

      expect(labels()).toEqual(['Array>>a', 'Gone>>g']);
      expect(landingLabel(waiting.current()!)).toBe('Gone>>g');
    });

    it('drops nothing else when the place it jumped to went while it waited', async () => {
      waiting.record(method('Array', 'a'));
      waiting.record(method('Gone', 'g'));
      waiting.record(method('Set', 's'));

      const jump = waiting.goToIndex(1);
      waiting.forgetClass(1, 'Gone');
      finish(false);
      await jump;

      expect(labels()).toEqual(['Array>>a', 'Set>>s']);
      expect(landingLabel(waiting.current()!)).toBe('Set>>s');
    });
  });
});

/**
 * Every place besides a click that reads a dictionary's classes reads them, with their row
 * details, without blocking VS Code, in one round trip, waiting out a run as a dictionary click
 * does. The blocking reads throw here, so a test that reaches one fails.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', () => {
  const blocking = () =>
    vi.fn(() => {
      throw new Error('a blocking read was made');
    });
  const isBusy = (e: unknown) => e instanceof Error && e.message === 'busy';
  return {
    BrowserQueryError: class BrowserQueryError extends Error {},
    quietly: <T>(query: () => T): T => query(),
    isBusyRefusal: isBusy,
    isQuietEnding: (e: unknown) =>
      isBusy(e) || (e instanceof Error && e.name === 'NbCancelledError'),
    getDictionaryNamesAsync: vi.fn(),
    getDictionaryListingAsync: vi.fn(),
    getClassNameEntriesForAsync: vi.fn(),
    getClassEnvironmentsAsync: vi.fn(),
    getClassHierarchyAsync: vi.fn(),
    classRowContents: vi.fn(),
    getDictionaryNames: blocking(),
    getClassesWithCategory: blocking(),
    getClassEnvironments: blocking(),
    getClassHierarchy: blocking(),
    canClassBeWritten: vi.fn(() => true),
    isKernelClass: vi.fn(() => false),
  };
});
vi.mock('../../gciLog', () => ({
  logInfo: vi.fn(),
  logWarning: vi.fn(),
  logError: vi.fn(),
  getGciLog: vi.fn(() => ({ show: vi.fn(), appendLine: vi.fn() })),
  _resetGciLogForTests: vi.fn(),
}));

import { window } from '../../__mocks__/vscode';
import * as queries from '../../browserQueries';
import { ExplorerController, DictItem, ClassItem } from '../../gemstoneExplorer';
import { NbCancelledError } from '../../nbRunner';
import { logWarning } from '../../gciLog';
import type { SessionManager, ActiveSession } from '../../sessionManager';
import { fakeViews } from '../helpers/explorerContainerFocus';

const getDictionaryNamesAsync = vi.mocked(queries.getDictionaryNamesAsync);
const getDictionaryListingAsync = vi.mocked(queries.getDictionaryListingAsync);

type Listing = Awaited<ReturnType<typeof queries.getDictionaryListingAsync>>;
const listingOf = (...classNames: string[]): Listing => ({
  entries: classNames.map((className) => ({ className, category: 'Kernel', hasComment: false })),
  definedIvarCounts: new Map(classNames.map((name) => [name, 1])),
  definedClassVarCounts: new Map<string, number>(),
  classVersions: new Map(),
});
/** What the stone holds now; the Explorer starts out showing UserGlobals with only Alpha. */
const LISTINGS: Record<number, Listing> = {
  1: listingOf('Alpha', 'Beta'),
  2: listingOf('Gamma'),
  3: listingOf('Omega'),
};
const NAMES = ['UserGlobals', 'Globals', 'Published'];

/**
 * Answers a read as the real click executor does: one whose wait was already taken back
 * when it starts rejects without being sent.
 */
function answered<T>(wait: queries.ClickWait | undefined, answer: () => T): Promise<T> {
  if (wait?.withdraw.isCancellationRequested) return Promise.reject(new NbCancelledError());
  return Promise.resolve().then(answer);
}

/** A read that waits for a run until the test ends it, or until its wait is taken back. */
function waitingForRun<T>(wait: queries.ClickWait | undefined) {
  const run = Promise.withResolvers<T>();
  wait!.onWaitForRun();
  wait!.withdraw.onCancellationRequested(() => run.reject(new NbCancelledError()));
  return run;
}

let selected: ActiveSession | undefined;
const SESSION = { id: 1 } as ActiveSession;

beforeEach(() => {
  vi.clearAllMocks();
  // An answer held back for one call that a test never made would leak into the next test.
  getDictionaryNamesAsync.mockReset();
  getDictionaryListingAsync.mockReset();
  getDictionaryNamesAsync.mockImplementation((_s, wait) => answered(wait, () => NAMES));
  getDictionaryListingAsync.mockImplementation((_s, dict, wait) =>
    answered(wait, () => LISTINGS[dict as number]),
  );
  vi.mocked(queries.getClassEnvironmentsAsync).mockImplementation((_s, _d, _n, _m, wait) =>
    answered(wait, () => []),
  );
  vi.mocked(queries.getClassHierarchyAsync).mockImplementation((_s, _n, _d, wait) =>
    answered(wait, () => []),
  );
  vi.mocked(queries.getClassNameEntriesForAsync).mockImplementation(async (_s, name) =>
    name === 'Gamma' ? [{ className: 'Gamma', dictName: 'Globals', dictIndex: 2 }] : [],
  );
  vi.mocked(queries.classRowContents).mockResolvedValue({
    instVarNames: ['count'],
    classVarNames: [],
    ivarsCanMoveDown: false,
  });
});

/** An Explorer on SESSION, showing UserGlobals with only Alpha listed, or nothing at all. */
function explorer({ onUserGlobals = true } = {}) {
  selected = SESSION;
  const sessionManager = {
    getSelectedSession: () => selected,
    getSession: (id: number) => (id === SESSION.id ? SESSION : undefined),
    resolveSession: () => Promise.resolve(selected),
    onDidFreeSession: () => ({ dispose: () => {} }),
  } as unknown as SessionManager;
  const ctl = new ExplorerController(sessionManager);
  ctl.setViews(fakeViews() as never);
  if (onUserGlobals) {
    ctl.state.dictName = 'UserGlobals';
    ctl.state.dictIndex = 1;
    (ctl as unknown as { classCategoryEntries: unknown[] }).classCategoryEntries =
      listingOf('Alpha').entries;
  }
  return ctl;
}

function expectNoBlockingRead() {
  for (const read of [
    queries.getDictionaryNames,
    queries.getClassesWithCategory,
    queries.getClassEnvironments,
    queries.getClassHierarchy,
  ])
    expect(read).not.toHaveBeenCalled();
}

/** Draws the Dictionaries pane, so the Explorer knows the positions a click's index came from. */
function showDictionariesPane(ctl: ExplorerController, names = NAMES) {
  vi.mocked(queries.getDictionaryNames).mockReturnValueOnce(names);
  ctl.dictionaryNamesToShow();
  vi.mocked(queries.getDictionaryNames).mockClear();
}

const progressShownOn = (viewId: string) =>
  expect(window.withProgress).toHaveBeenCalledWith({ location: { viewId } }, expect.any(Function));

describe('a Refresh', () => {
  it('reads the classes and their row details in one round trip, without blocking VS Code', async () => {
    const ctl = explorer();

    await ctl.refreshRetainingSelection({ reveal: false });

    expect(getDictionaryListingAsync).toHaveBeenCalledTimes(1);
    expect(getDictionaryListingAsync).toHaveBeenCalledWith(SESSION, 1, expect.anything());
    expectNoBlockingRead();
    expect(ctl.classNames()).toEqual(['Alpha', 'Beta']);
    expect(ctl.classHasDefinedVars('Beta')).toBe(true);
  });

  it("waits out a run with the Classes pane's progress bar, then loads", async () => {
    const ctl = explorer();
    let run!: PromiseWithResolvers<Listing>;
    getDictionaryListingAsync.mockImplementationOnce((_s, _d, wait) => {
      run = waitingForRun(wait);
      return run.promise;
    });

    const refreshing = ctl.refreshRetainingSelection({ reveal: false });
    await vi.waitFor(() => expect(getDictionaryListingAsync).toHaveBeenCalled());

    progressShownOn('gemstoneExplorerClasses');
    expect(ctl.classNames()).toEqual(['Alpha']);
    run.resolve(LISTINGS[1]);
    await refreshing;
    expect(ctl.classNames()).toEqual(['Alpha', 'Beta']);
  });

  it('lets a dictionary click made while it reads land after it', async () => {
    const ctl = explorer();
    showDictionariesPane(ctl);
    const names = Promise.withResolvers<string[]>();
    getDictionaryNamesAsync.mockReturnValueOnce(names.promise);

    const refreshing = ctl.refreshRetainingSelection({ reveal: false });
    const click = ctl.selectDictFromTree(new DictItem('Globals', 2));
    names.resolve(NAMES);
    await refreshing;
    await click;

    expect(ctl.state.dictName).toBe('Globals');
    expect(ctl.classNames()).toEqual(['Gamma']);
  });

  it('drops a dictionary click made while it reads once it finds the dictionaries moved', async () => {
    const ctl = explorer();
    showDictionariesPane(ctl);
    const names = Promise.withResolvers<string[]>();
    getDictionaryNamesAsync.mockReturnValueOnce(names.promise);

    const refreshing = ctl.refreshRetainingSelection({ reveal: false });
    const click = ctl.selectDictFromTree(new DictItem('Globals', 2));
    names.resolve(['Published', 'UserGlobals', 'Globals']);
    await refreshing;
    await click;

    expect(ctl.state).toMatchObject({ dictName: 'UserGlobals', dictIndex: 2 });
  });

  it('lets a dictionary click already loading when it is pressed land', async () => {
    const ctl = explorer();
    showDictionariesPane(ctl);
    const globals = Promise.withResolvers<Listing>();
    getDictionaryListingAsync.mockReturnValueOnce(globals.promise);

    const click = ctl.selectDictFromTree(new DictItem('Globals', 2));
    await vi.waitFor(() => expect(getDictionaryListingAsync).toHaveBeenCalled());
    const refreshing = ctl.refreshRetainingSelection({ reveal: false });
    globals.resolve(LISTINGS[2]);
    await click;
    await refreshing;

    expect(ctl.state.dictName).toBe('Globals');
    expect(ctl.classNames()).toEqual(['Gamma']);
  });

  it('lets a dictionary another command selects while it reads land after it', async () => {
    const ctl = explorer();
    const listing = Promise.withResolvers<Listing>();
    getDictionaryListingAsync.mockReturnValueOnce(listing.promise);

    const refreshing = ctl.refreshRetainingSelection({ reveal: false });
    await vi.waitFor(() => expect(getDictionaryListingAsync).toHaveBeenCalled());
    const selecting = ctl.selectDict(new DictItem('Globals', 2));
    listing.resolve(LISTINGS[1]);
    await refreshing;
    await selecting;

    expect(ctl.state.dictName).toBe('Globals');
    expect(ctl.classNames()).toEqual(['Gamma']);
  });

  it('drops what it read once a newer Refresh has started', async () => {
    const ctl = explorer();
    const names = Promise.withResolvers<string[]>();
    getDictionaryNamesAsync.mockReturnValueOnce(names.promise);

    const older = ctl.refreshRetainingSelection({ reveal: false });
    const newer = ctl.refreshRetainingSelection({ reveal: false });
    names.resolve(NAMES);
    await older;
    await newer;

    expect(getDictionaryListingAsync).toHaveBeenCalledTimes(1);
    expect(ctl.classNames()).toEqual(['Alpha', 'Beta']);
  });

  it('takes back an older Refresh still waiting for a run', async () => {
    const ctl = explorer();
    getDictionaryNamesAsync.mockReturnValueOnce(new Promise(() => {}));

    void ctl.refreshRetainingSelection({ reveal: false });
    await vi.waitFor(() => expect(getDictionaryNamesAsync).toHaveBeenCalled());
    const olderWait = getDictionaryNamesAsync.mock.calls[0][1]!;
    void ctl.refreshRetainingSelection({ reveal: false });

    expect(olderWait.withdraw.isCancellationRequested).toBe(true);
  });

  it('shows nothing it read for a session the user has switched away from', async () => {
    const ctl = explorer();
    const listing = Promise.withResolvers<Listing>();
    getDictionaryListingAsync.mockReturnValueOnce(listing.promise);

    const refreshing = ctl.refreshRetainingSelection({ reveal: false });
    await vi.waitFor(() => expect(getDictionaryListingAsync).toHaveBeenCalled());
    selected = { id: 2 } as ActiveSession;
    listing.resolve(LISTINGS[1]);
    await refreshing;

    expect(ctl.classNames()).toEqual(['Alpha']);
  });

  it('logs a failure other than a taken-back read, rather than hiding it', async () => {
    const ctl = explorer();
    vi.spyOn(ctl as unknown as { commitRefresh: () => void }, 'commitRefresh').mockImplementation(
      () => {
        throw new Error('the panes could not be filled');
      },
    );

    await ctl.refreshRetainingSelection({ reveal: false });

    expect(logWarning).toHaveBeenCalledWith(
      expect.stringContaining('the panes could not be filled'),
    );
  });
});

describe('going to a dictionary from GemStone Search', () => {
  it('reads its classes and their row details in one round trip, without blocking VS Code', async () => {
    const ctl = explorer();

    await ctl.revealDictionaryByName('Globals');

    expect(ctl.state.dictName).toBe('Globals');
    expect(ctl.classNames()).toEqual(['Gamma']);
    expect(ctl.classHasDefinedVars('Gamma')).toBe(true);
    expect(getDictionaryListingAsync).toHaveBeenCalledTimes(1);
    expectNoBlockingRead();
  });

  it('waits out a run for the dictionary names too, rather than being refused', async () => {
    const ctl = explorer();
    let run!: PromiseWithResolvers<string[]>;
    getDictionaryNamesAsync.mockImplementationOnce((_s, wait) => {
      run = waitingForRun(wait);
      return run.promise;
    });

    const going = ctl.revealDictionaryByName('Globals');
    await vi.waitFor(() => expect(getDictionaryNamesAsync).toHaveBeenCalled());

    progressShownOn('gemstoneExplorerDicts');
    run.resolve(NAMES);
    await going;
    expect(ctl.state.dictName).toBe('Globals');
  });

  it("waits out a run with the Dictionaries pane's progress bar, then selects it", async () => {
    const ctl = explorer();
    let run!: PromiseWithResolvers<Listing>;
    getDictionaryListingAsync.mockImplementationOnce((_s, _d, wait) => {
      run = waitingForRun(wait);
      return run.promise;
    });

    const going = ctl.revealDictionaryByName('Globals');
    await vi.waitFor(() => expect(getDictionaryListingAsync).toHaveBeenCalled());

    progressShownOn('gemstoneExplorerDicts');
    expect(ctl.state.dictName).toBe('UserGlobals');
    run.resolve(LISTINGS[2]);
    await going;
    expect(ctl.state.dictName).toBe('Globals');
  });

  it('is taken back while it waits for a run when the user switches sessions', async () => {
    const ctl = explorer();
    let run!: PromiseWithResolvers<Listing>;
    getDictionaryListingAsync.mockImplementationOnce((_s, _d, wait) => {
      run = waitingForRun(wait);
      return run.promise;
    });

    const going = ctl.revealDictionaryByName('Globals');
    await vi.waitFor(() => expect(getDictionaryListingAsync).toHaveBeenCalled());
    const wait = getDictionaryListingAsync.mock.calls[0][2]!;
    selected = { id: 2 } as ActiveSession;
    ctl.reset();
    await going;

    expect(wait.withdraw.isCancellationRequested).toBe(true);
    expect(ctl.state.dictName).not.toBe('Globals');
    expect(window.showWarningMessage).not.toHaveBeenCalled();
  });

  it('leaves the dictionary shown, and says why, when the read fails', async () => {
    const ctl = explorer();
    getDictionaryListingAsync.mockRejectedValueOnce(new Error('connection lost'));

    await ctl.revealDictionaryByName('Globals');

    expect(ctl.state.dictName).toBe('UserGlobals');
    expect(ctl.classNames()).toEqual(['Alpha']);
    expect(window.showWarningMessage).toHaveBeenCalledWith(
      "Couldn't open Globals: connection lost",
    );
  });

  it('says nothing more when the session is busy, since the busy notice has', async () => {
    const ctl = explorer();
    getDictionaryListingAsync.mockRejectedValueOnce(new Error('busy'));

    await ctl.revealDictionaryByName('Globals');

    expect(ctl.state.dictName).toBe('UserGlobals');
    expect(window.showWarningMessage).not.toHaveBeenCalled();
  });

  it('selects nothing for a session the user switched away from while it read', async () => {
    const ctl = explorer();
    const listing = Promise.withResolvers<Listing>();
    getDictionaryListingAsync.mockReturnValueOnce(listing.promise);

    const going = ctl.revealDictionaryByName('Globals');
    await vi.waitFor(() => expect(getDictionaryListingAsync).toHaveBeenCalled());
    selected = { id: 2 } as ActiveSession;
    listing.resolve(LISTINGS[2]);
    await going;

    expect(ctl.state.dictName).toBe('UserGlobals');
    expect(window.showWarningMessage).not.toHaveBeenCalled();
  });
});

describe('going to a class category from GemStone Search', () => {
  it('says nothing about the category when the dictionary could not be read', async () => {
    const ctl = explorer();
    getDictionaryListingAsync.mockRejectedValueOnce(new Error('busy'));

    await ctl.revealCategoryByPath('Globals', 'Kernel');

    expect(ctl.state.dictName).toBe('UserGlobals');
    expect(window.showWarningMessage).not.toHaveBeenCalled();
  });
});

describe('connecting to a session', () => {
  it('selects UserGlobals, reading it without blocking VS Code', async () => {
    const ctl = explorer({ onUserGlobals: false });

    ctl.reset();

    await vi.waitFor(() => expect(ctl.state.dictName).toBe('UserGlobals'));
    expect(ctl.classNames()).toEqual(['Alpha', 'Beta']);
    expectNoBlockingRead();
  });

  it('lets a dictionary click made while it reads land after it', async () => {
    const ctl = explorer({ onUserGlobals: false });
    const names = Promise.withResolvers<string[]>();
    getDictionaryNamesAsync.mockReturnValueOnce(names.promise);

    ctl.reset();
    const click = ctl.selectDictFromTree(new DictItem('Globals', 2));
    names.resolve(NAMES);
    await click;

    expect(ctl.state.dictName).toBe('Globals');
    expect(ctl.classNames()).toEqual(['Gamma']);
  });

  it('says why no dictionary was selected when the dictionary names could not be read', async () => {
    const ctl = explorer({ onUserGlobals: false });
    getDictionaryNamesAsync.mockRejectedValueOnce(new Error('connection lost'));

    ctl.reset();

    await vi.waitFor(() =>
      expect(window.showWarningMessage).toHaveBeenCalledWith(
        "Couldn't read the dictionaries: connection lost",
      ),
    );
    expect(ctl.state.dictName).toBeUndefined();
  });

  it('logs a failure while it picks the dictionary, since nothing waits on it', async () => {
    const ctl = explorer({ onUserGlobals: false });
    getDictionaryNamesAsync.mockRejectedValueOnce(new Error('connection lost'));
    vi.mocked(window.showWarningMessage).mockImplementationOnce(() => {
      throw new Error('the notice could not be shown');
    });

    ctl.reset();

    await vi.waitFor(() =>
      expect(logWarning).toHaveBeenCalledWith(
        expect.stringContaining('the notice could not be shown'),
      ),
    );
  });
});

describe('opening a class in another dictionary', () => {
  it("reads that dictionary, and the class's methods and hierarchy, without blocking VS Code", async () => {
    const ctl = explorer();

    await ctl.findClass('Gamma', SESSION.id, 'Globals');

    expect(ctl.state.dictName).toBe('Globals');
    expect(ctl.state.className).toBe('Gamma');
    expect(ctl.classNames()).toEqual(['Gamma']);
    expect(queries.getClassEnvironmentsAsync).toHaveBeenCalled();
    expect(queries.getClassHierarchyAsync).toHaveBeenCalled();
    expectNoBlockingRead();
  });

  it('lets a dictionary click made while it reads land after it', async () => {
    const ctl = explorer();
    const listing = Promise.withResolvers<Listing>();
    getDictionaryListingAsync.mockReturnValueOnce(listing.promise);

    const finding = ctl.findClass('Gamma', SESSION.id, 'Globals');
    await vi.waitFor(() => expect(getDictionaryListingAsync).toHaveBeenCalled());
    const click = ctl.selectDictFromTree(new DictItem('Published', 3));
    listing.resolve(LISTINGS[2]);
    await finding;
    await click;

    expect(ctl.state.dictName).toBe('Published');
    expect(ctl.classNames()).toEqual(['Omega']);
  });

  it('stays put when the user switched sessions while the dictionary was read', async () => {
    const ctl = explorer();
    const listing = Promise.withResolvers<Listing>();
    getDictionaryListingAsync.mockReturnValueOnce(listing.promise);

    const finding = ctl.findClass('Gamma', SESSION.id, 'Globals');
    await vi.waitFor(() => expect(getDictionaryListingAsync).toHaveBeenCalled());
    selected = { id: 2 } as ActiveSession;
    listing.resolve(LISTINGS[2]);
    await finding;

    expect(ctl.state.dictName).toBe('UserGlobals');
    expect(ctl.state.className).toBeUndefined();
  });
});

describe('going Back to a class in another dictionary', () => {
  it('is taken back, keeping its place in the history, by a click made while it waits for a run', async () => {
    const ctl = explorer();
    vi.mocked(queries.getDictionaryNames).mockReturnValue(NAMES);
    // Only a method entry adds a row: entries for a class or a dictionary replace each other.
    const method = (dictName: string, dictIndex: number, className: string) => ({
      sessionId: SESSION.id,
      dictName,
      dictIndex,
      className,
      selector: 'size',
      isMeta: false,
    });
    ctl.history.record(method('Globals', 2, 'Gamma'));
    ctl.history.record(method('UserGlobals', 1, 'Beta'));
    getDictionaryListingAsync.mockImplementationOnce(
      (_s, _d, wait) => waitingForRun<Listing>(wait).promise,
    );

    const back = ctl.history.back();
    await vi.waitFor(() => expect(getDictionaryListingAsync).toHaveBeenCalled());
    const click = ctl.selectClassFromTree(new ClassItem('Alpha'));
    await back;
    await click;

    expect(ctl.state).toMatchObject({ dictName: 'UserGlobals', className: 'Alpha' });
    expect(ctl.history.entries().map((l) => l.className)).toContain('Gamma');
  });
});

describe('saving a class definition', () => {
  it('lists the saved class, reading the dictionary without blocking VS Code', async () => {
    const ctl = explorer();
    getDictionaryListingAsync.mockResolvedValueOnce(listingOf('Alpha', 'Beta', 'Delta'));

    await ctl.onExternalClassCompiled(SESSION.id, 'Delta', 'UserGlobals', 1);

    expect(ctl.classNames()).toEqual(['Alpha', 'Beta', 'Delta']);
    expect(ctl.classHasDefinedVars('Delta')).toBe(true);
    expectNoBlockingRead();
  });

  it("waits out a run with the Classes pane's progress bar", async () => {
    const ctl = explorer();
    let run!: PromiseWithResolvers<Listing>;
    getDictionaryListingAsync.mockImplementationOnce((_s, _d, wait) => {
      run = waitingForRun(wait);
      return run.promise;
    });

    const saving = ctl.onExternalClassCompiled(SESSION.id, 'Delta', 'UserGlobals', 1);
    await vi.waitFor(() => expect(getDictionaryListingAsync).toHaveBeenCalled());

    progressShownOn('gemstoneExplorerClasses');
    run.resolve(listingOf('Alpha', 'Delta'));
    await saving;
    expect(ctl.classNames()).toEqual(['Alpha', 'Delta']);
  });

  it('shows nothing it read for a session the user switched away from', async () => {
    const ctl = explorer();
    const listing = Promise.withResolvers<Listing>();
    getDictionaryListingAsync.mockReturnValueOnce(listing.promise);

    const saving = ctl.onExternalClassCompiled(SESSION.id, 'Delta', 'UserGlobals', 1);
    await vi.waitFor(() => expect(getDictionaryListingAsync).toHaveBeenCalled());
    selected = { id: 2 } as ActiveSession;
    listing.resolve(listingOf('Alpha', 'Beta', 'Delta'));
    await saving;

    expect(ctl.classNames()).toEqual(['Alpha']);
  });

  it('keeps the listing it showed when the read fails', async () => {
    const ctl = explorer();
    getDictionaryListingAsync.mockRejectedValueOnce(new Error('connection lost'));

    await ctl.onExternalClassCompiled(SESSION.id, 'Delta', 'UserGlobals', 1);

    expect(ctl.classNames()).toEqual(['Alpha']);
  });

  it("reads an expanded class's variables again even when the listing could not be read", async () => {
    const ctl = explorer();
    await ctl.classRow('Alpha');
    getDictionaryListingAsync.mockRejectedValueOnce(new Error('connection lost'));

    await ctl.onExternalClassCompiled(SESSION.id, 'Delta', 'UserGlobals', 1);
    await ctl.classRow('Alpha');

    expect(queries.classRowContents).toHaveBeenCalledTimes(2);
  });
});

describe('a class refactoring', () => {
  const refreshAfterClassReshape = (ctl: ExplorerController, className: string) =>
    (
      ctl as unknown as { refreshAfterClassReshape(className: string): Promise<void> }
    ).refreshAfterClassReshape(className);

  it('reloads the Classes pane without blocking VS Code', async () => {
    const ctl = explorer();
    getDictionaryListingAsync.mockResolvedValueOnce(listingOf('Alpha', 'Renamed'));

    await refreshAfterClassReshape(ctl, 'Gone');

    expect(ctl.classNames()).toEqual(['Alpha', 'Renamed']);
    expect(queries.getDictionaryListingAsync).toHaveBeenCalledTimes(1);
  });

  it('reads the dictionary once when it lands on the reshaped class', async () => {
    const ctl = explorer();

    await refreshAfterClassReshape(ctl, 'Beta');

    expect(ctl.state.className).toBe('Beta');
    expect(getDictionaryListingAsync).toHaveBeenCalledTimes(1);
    expectNoBlockingRead();
  });

  it('leaves the panes on a dictionary selected before its reload took its turn', async () => {
    const ctl = explorer();
    const globals = Promise.withResolvers<Listing>();
    getDictionaryListingAsync.mockReturnValueOnce(globals.promise);

    const selecting = ctl.selectDict(new DictItem('Globals', 2));
    await vi.waitFor(() => expect(getDictionaryListingAsync).toHaveBeenCalled());
    const reshaping = refreshAfterClassReshape(ctl, 'Gone');
    globals.resolve(LISTINGS[2]);
    await selecting;
    await reshaping;

    expect(ctl.state.dictName).toBe('Globals');
    expect(ctl.classNames()).toEqual(['Gamma']);
  });
});

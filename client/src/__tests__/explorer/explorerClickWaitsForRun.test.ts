import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../nbRunner', async (orig) => ({
  ...(await orig<typeof import('../../nbRunner')>()),
  runHolds: vi.fn(),
  queuedReadHolds: vi.fn(),
}));
vi.mock('../../gciLog', async (orig) => ({
  ...(await orig()),
  logWarning: vi.fn(),
}));
vi.mock('../../browserQueries', async (orig) => ({
  ...(await orig()),
  getClassesWithCategory: vi.fn(() => []),
  getClassEnvironments: vi.fn(() => []),
  getDictionaryListingAsync: vi.fn(),
  getClassEnvironmentsAsync: vi.fn(),
  getClassHierarchyAsync: vi.fn(),
  classRowContents: vi.fn(),
  getDictionaryNamesAsync: vi.fn(),
  getClassNameEntriesForAsync: vi.fn(),
  waitForRunToEnd: vi.fn(),
  getDictionaryNames: vi.fn(() => ['AlphaDict', 'BetaDict', 'GammaDict']),
  methodSource: vi.fn(),
}));

import { Uri, window, workspace } from '../../__mocks__/vscode';
import {
  ExplorerController,
  ClassItem,
  ClassCategoryItem,
  HierarchyItem,
  MethodItem,
} from '../../gemstoneExplorer';
import {
  type ClickWait,
  getClassesWithCategory,
  getClassEnvironments,
  getDictionaryListingAsync,
  getClassEnvironmentsAsync,
  getClassHierarchyAsync,
  classRowContents,
  getDictionaryNames,
  BrowserQueryError,
  getDictionaryNamesAsync,
  getClassNameEntriesForAsync,
  waitForRunToEnd,
  methodSource,
} from '../../browserQueries';
import { runHolds, queuedReadHolds, NbCancelledError } from '../../nbRunner';
import { GCI_ERR_OP_IN_PROGRESS } from '../../gciConstants';
import { logWarning } from '../../gciLog';
import type { SessionManager, ActiveSession } from '../../sessionManager';
import { fakeViews } from '../helpers/explorerContainerFocus';
import { settle } from '../helpers/explorerClicks';

type DictRow = Parameters<ExplorerController['selectDict']>[0];
const dictRow = (dictName: string, dictIndex: number) => ({ dictName, dictIndex }) as DictRow;
const ALPHA = dictRow('AlphaDict', 1);
const BETA = dictRow('BetaDict', 2);
const GAMMA = dictRow('GammaDict', 3);
const listingOf = (dictIndex: number) => ({
  entries: [
    { className: `Class${dictIndex}`, category: `Category${dictIndex}`, hasComment: false },
  ],
  definedIvarCounts: new Map<string, number>(),
  definedClassVarCounts: new Map<string, number>(),
  classVersions: new Map(),
});
const ROW = { instVarNames: ['count'], classVarNames: [], ivarsCanMoveDown: false };

/**
 * A run holding the session, as the click executor sees it: a click made while it holds
 * says it waits, then answers once the run ends, or rejects once withdrawn.
 */
let run: { ends: Promise<void>; end: () => void } | undefined;
function startRun() {
  let resolve!: () => void;
  const ends = new Promise<void>((r) => (resolve = r));
  const started = {
    ends,
    end: () => {
      if (run === started) run = undefined;
      resolve();
    },
  };
  run = started;
  return started;
}
async function waitedFor<T>(click: ClickWait | undefined, answer: () => T): Promise<T> {
  const holding = run;
  if (holding && click) {
    click.onWaitForRun();
    await new Promise<void>((resolve, reject) => {
      if (click.withdraw.isCancellationRequested) reject(new NbCancelledError());
      click.withdraw.onCancellationRequested(() => reject(new NbCancelledError()));
      void holding.ends.then(resolve);
    });
  }
  return answer();
}

/** The promises the Explorer handed each pane's progress bar, by view. */
function progressBars() {
  const bars: Array<{ viewId: string; done: Promise<unknown> }> = [];
  window.withProgress.mockImplementation(
    async (opts: unknown, task: (progress: unknown, token: unknown) => Promise<unknown>) => {
      const done = task(
        { report: vi.fn() },
        { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) },
      );
      const location = (opts as { location: { viewId?: string } }).location;
      if (location.viewId) bars.push({ viewId: location.viewId, done });
      return await done;
    },
  );
  const settled = async (bar: { done: Promise<unknown> }) => {
    let isSettled = false;
    void bar.done.then(() => (isSettled = true));
    await settle();
    return isSettled;
  };
  return { bars, settled };
}

beforeEach(() => {
  vi.clearAllMocks();
  run = undefined;
  vi.mocked(runHolds).mockImplementation(() => run !== undefined);
  vi.mocked(queuedReadHolds).mockReturnValue(false);
  vi.mocked(getDictionaryNames).mockReturnValue(['AlphaDict', 'BetaDict', 'GammaDict']);
  vi.mocked(getClassEnvironments).mockReturnValue([]);
  vi.mocked(getClassesWithCategory).mockImplementation((_s, d) => listingOf(d as number).entries);
  vi.mocked(getDictionaryListingAsync).mockImplementation((_s, d, click) =>
    waitedFor(click, () => listingOf(d as number)),
  );
  // A jump reads a class's methods without blocking; tests set them on the blocking mock.
  vi.mocked(getClassEnvironmentsAsync).mockImplementation((s, d, n, m, click) =>
    waitedFor(click, () => vi.mocked(getClassEnvironments)(s, d, n, m)),
  );
  vi.mocked(getClassHierarchyAsync).mockImplementation((_s, _n, _d, click) =>
    waitedFor(click, () => []),
  );
  vi.mocked(classRowContents).mockImplementation((_s, _n, _d, click) =>
    waitedFor(click, () => ROW),
  );
  vi.mocked(getDictionaryNamesAsync).mockImplementation((_s, click) =>
    waitedFor(click, () => ['AlphaDict', 'BetaDict', 'GammaDict']),
  );
  vi.mocked(getClassNameEntriesForAsync).mockImplementation((_s, name, click) =>
    waitedFor(click, () => [{ className: name, dictName: 'BetaDict', dictIndex: 2 }]),
  );
  vi.mocked(waitForRunToEnd).mockImplementation((_s, click) => waitedFor(click, () => undefined));
});

let selected: ActiveSession = { id: 1 } as ActiveSession;
/** Points the Explorer's session at another one, as the session picker does, without its reload. */
function switchSessionTo(_ctl: ExplorerController, id: number) {
  selected = { id } as ActiveSession;
}

async function controllerOnAlpha() {
  selected = { id: 1 } as ActiveSession;
  const sessionManager = { getSelectedSession: () => selected } as unknown as SessionManager;
  const ctl = new ExplorerController(sessionManager);
  const views = fakeViews();
  ctl.setViews(views as never);
  await ctl.selectDict(ALPHA);
  vi.mocked(getDictionaryListingAsync).mockClear();
  return { ctl, ...views };
}

describe('a dictionary click made while a run holds the session', () => {
  it('selects the dictionary once the run ends, without being clicked again', async () => {
    const { ctl } = await controllerOnAlpha();
    const holding = startRun();

    const click = ctl.selectDictFromTree(BETA);
    await settle();
    expect(ctl.state.dictName).toBe('AlphaDict');
    holding.end();
    await click;

    expect(ctl.state.dictName).toBe('BetaDict');
    expect(ctl.filteredCategoryPaths()).toEqual(['Category2']);
  });

  it("shows the Dictionaries pane's progress bar until the dictionary is selected", async () => {
    const { ctl } = await controllerOnAlpha();
    const { bars, settled } = progressBars();
    const holding = startRun();

    const click = ctl.selectDictFromTree(BETA);
    await settle();
    expect(bars.map((b) => b.viewId)).toEqual(['gemstoneExplorerDicts']);
    expect(await settled(bars[0])).toBe(false);
    holding.end();
    await click;

    expect(await settled(bars[0])).toBe(true);
  });

  it('shows no progress bar when the session is free', async () => {
    const { ctl } = await controllerOnAlpha();
    const { bars } = progressBars();

    await ctl.selectDictFromTree(BETA);

    expect(bars).toEqual([]);
  });

  it("shows no progress bar while only one of Jasper's own short reads holds the session", async () => {
    const { ctl } = await controllerOnAlpha();
    const { bars } = progressBars();
    vi.mocked(runHolds).mockReturnValue(true);
    vi.mocked(queuedReadHolds).mockReturnValue(true);

    await ctl.selectDictFromTree(BETA);

    expect(bars).toEqual([]);
  });

  it('gives way to a later click: only the last dictionary clicked loads', async () => {
    const { ctl } = await controllerOnAlpha();
    const { bars, settled } = progressBars();
    const holding = startRun();

    const first = ctl.selectDictFromTree(BETA);
    await settle();
    const second = ctl.selectDictFromTree(GAMMA);
    await first;
    expect(await settled(bars[0])).toBe(true);
    holding.end();
    await second;

    expect(ctl.state.dictName).toBe('GammaDict');
    const read = vi.mocked(getDictionaryListingAsync).mock.calls.map((c) => c[1]);
    expect(read).toEqual([2, 3]);
  });

  it('is taken back, with its progress bar, when the user clicks back to the selected dictionary', async () => {
    const { ctl } = await controllerOnAlpha();
    const { bars, settled } = progressBars();
    startRun();

    const click = ctl.selectDictFromTree(BETA);
    await settle();
    await ctl.selectDictFromTree(ALPHA);
    await click;

    expect(ctl.state.dictName).toBe('AlphaDict');
    expect(await settled(bars[0])).toBe(true);
  });
});

describe('a class click made while a run holds the session', () => {
  it('selects the class once the run ends, without being clicked again', async () => {
    const { ctl } = await controllerOnAlpha();
    const holding = startRun();

    const click = ctl.selectClassFromTree(new ClassItem('Class1'));
    await settle();
    expect(ctl.state.className).toBeUndefined();
    holding.end();
    await click;

    expect(ctl.state.className).toBe('Class1');
  });

  it("shows the Classes pane's progress bar until the class is selected", async () => {
    const { ctl } = await controllerOnAlpha();
    const { bars, settled } = progressBars();
    const holding = startRun();

    const click = ctl.selectClassFromTree(new ClassItem('Class1'));
    await settle();
    expect(bars.map((b) => b.viewId)).toEqual(['gemstoneExplorerClasses']);
    holding.end();
    await click;

    expect(await settled(bars[0])).toBe(true);
  });
});

describe('a class click taken back while it waits', () => {
  it('is withdrawn, with its progress bar, when the user clicks back to the selected class', async () => {
    const { ctl } = await controllerOnAlpha();
    ctl.selectClass(new ClassItem('Class1'), false);
    const { bars, settled } = progressBars();
    startRun();

    const click = ctl.selectClassFromTree(new ClassItem('Other'));
    await settle();
    await ctl.selectClassFromTree(new ClassItem('Class1'));
    await click;

    expect(ctl.state.className).toBe('Class1');
    expect(await settled(bars[0])).toBe(true);
    expect(getClassHierarchyAsync).not.toHaveBeenCalledWith(
      expect.anything(),
      'Other',
      expect.anything(),
      expect.anything(),
    );
  });
});

describe('a click queued behind another click that waits for a run', () => {
  it("shows its own pane's progress bar while it waits its turn", async () => {
    const { ctl } = await controllerOnAlpha();
    const { bars } = progressBars();
    startRun();

    void ctl.classRow('Class1');
    await settle();
    void ctl.selectDictFromTree(BETA);
    await settle();

    expect(bars.map((b) => b.viewId)).toContain('gemstoneExplorerDicts');
  });
});

describe('a class row expanded while a run holds the session', () => {
  it('fills in once the run ends, without being expanded again', async () => {
    const { ctl } = await controllerOnAlpha();
    const holding = startRun();

    const row = ctl.classRow('Class1');
    await settle();
    holding.end();

    await expect(row).resolves.toEqual(ROW);
  });

  it("shows the Classes pane's progress bar while it waits", async () => {
    const { ctl } = await controllerOnAlpha();
    const { bars, settled } = progressBars();
    const holding = startRun();

    const row = ctl.classRow('Class1');
    await settle();
    expect(bars.map((b) => b.viewId)).toEqual(['gemstoneExplorerClasses']);
    holding.end();
    await row;

    expect(await settled(bars[0])).toBe(true);
  });

  // Every reload of the list now waits for the run too, so only a session switch empties it
  // while the row still waits.
  it('is taken back when the class list is emptied, and is read again when next expanded', async () => {
    const { ctl } = await controllerOnAlpha();
    const holding = startRun();

    const row = ctl.classRow('Class1');
    await settle();
    ctl.reset();
    await row;
    holding.end();
    await settle();

    await expect(ctl.classRow('Class1')).resolves.toEqual(ROW);
    expect(
      vi.mocked(classRowContents).mock.calls.at(0)?.[3]?.withdraw.isCancellationRequested,
    ).toBe(true);
  });
});

describe('a Hierarchy-pane click made while a run holds the session', () => {
  const node = () => new HierarchyItem('Class2', 'BetaDict', 'subclass', -1, false, undefined, 2);

  it('selects the class once the run ends, without being clicked again', async () => {
    const { ctl } = await controllerOnAlpha();
    const holding = startRun();

    const click = ctl.selectHierarchyNode(node());
    await settle();
    expect(ctl.state.className).toBeUndefined();
    holding.end();
    await click;

    expect(ctl.state).toMatchObject({ dictName: 'BetaDict', className: 'Class2' });
  });

  it("shows the Hierarchy pane's progress bar until the class is selected", async () => {
    const { ctl } = await controllerOnAlpha();
    const { bars, settled } = progressBars();
    const holding = startRun();

    const click = ctl.selectHierarchyNode(node());
    await settle();
    expect(bars.map((b) => b.viewId)).toEqual(['gemstoneExplorerClassHierarchy']);
    holding.end();
    await click;

    expect(await settled(bars[0])).toBe(true);
  });
});

describe('a method click made while a run holds the session', () => {
  const method = (selector: string) => {
    const info = { selector, category: 'accessing', overrideBits: 0, sessionBit: 0 };
    return new MethodItem(false, info, info.category);
  };
  async function onClass() {
    const views = await controllerOnAlpha();
    views.ctl.state.className = 'Class1';
    return views;
  }
  const opened = () =>
    vi
      .mocked(workspace.openTextDocument)
      .mock.calls.map((c) => String(c[0]).split('?')[0].split('/').pop());

  it('opens the method once the run ends, without being clicked again', async () => {
    const { ctl } = await onClass();
    const holding = startRun();

    const click = ctl.openClickedMethod(method('size'));
    await settle();
    expect(workspace.openTextDocument).not.toHaveBeenCalled();
    holding.end();

    await expect(click).resolves.toBe(true);
    expect(opened()).toEqual(['size']);
  });

  it('shows the progress bar in the side-by-side list a method was double-clicked in', async () => {
    const { ctl } = await onClass();
    const { bars } = progressBars();
    const holding = startRun();
    const row = new MethodItem(
      true,
      { selector: 'new', category: 'instance creation', overrideBits: 0, sessionBit: 0 },
      'instance creation',
    );
    row.inSideBySidePane = true;

    const click = ctl.openClickedMethod(row, 'keep');
    await settle();
    expect(bars.map((b) => b.viewId)).toEqual(['gemstoneExplorerClassMethods']);
    holding.end();
    await click;
  });

  it('shows an expanded method once the run ends, with the progress bar in its list', async () => {
    const { ctl } = await onClass();
    const { bars } = progressBars();
    await ctl.setSideBySideOpen(true);
    vi.mocked(methodSource).mockImplementation((_s, _c, _m, _sel, _e, _d, click) =>
      waitedFor(click, () => 'size ^0'),
    );
    const holding = startRun();
    const row = method('size');
    row.inSideBySidePane = true;

    const lines = ctl.methodSourceLines(row);
    await settle();
    expect(bars.map((b) => b.viewId)).toEqual(['gemstoneExplorerInstanceMethods']);
    holding.end();

    expect((await lines).map((l) => l.label)).toEqual(['│ size ^0']);
  });

  it("shows the Methods pane's progress bar until the method opens", async () => {
    const { ctl } = await onClass();
    const { bars, settled } = progressBars();
    const holding = startRun();

    const click = ctl.openClickedMethod(method('size'));
    await settle();
    expect(bars.map((b) => b.viewId)).toEqual(['gemstoneExplorerMethods']);
    holding.end();
    await click;

    expect(await settled(bars[0])).toBe(true);
  });

  it('waits once for both of the reports VS Code makes of one click', async () => {
    const { ctl } = await onClass();
    const holding = startRun();

    const reports = [ctl.openClickedMethod(method('size')), ctl.openClickedMethod(method('size'))];
    await settle();
    holding.end();
    await Promise.all(reports);

    expect(waitForRunToEnd).toHaveBeenCalledTimes(1);
    expect(opened()).toEqual(['size']);
  });

  it('gives way to a later method click: only the last method clicked opens', async () => {
    const { ctl } = await onClass();
    const holding = startRun();

    const first = ctl.openClickedMethod(method('size'));
    await settle();
    const second = ctl.openClickedMethod(method('at:'));
    await expect(first).resolves.toBe(false);
    holding.end();

    await expect(second).resolves.toBe(true);
    expect(opened()).toEqual(['at%3A']);
  });

  it('takes back a class click still waiting, without sending its reads, so the method of the class shown opens', async () => {
    const { ctl } = await onClass();
    const holding = startRun();

    const classClick = ctl.selectClassFromTree(new ClassItem('Other'));
    await settle();
    const methodClick = ctl.openClickedMethod(method('size'));
    await settle();
    holding.end();
    await Promise.all([classClick, methodClick]);

    expect(ctl.state.className).toBe('Class1');
    expect(opened()).toEqual(['size']);
    expect(getClassHierarchyAsync).not.toHaveBeenCalled();
  });

  it('gives way to a dictionary click', async () => {
    const { ctl } = await onClass();
    const holding = startRun();

    const methodClick = ctl.openClickedMethod(method('size'));
    await settle();
    const dictClick = ctl.selectDictFromTree(BETA);
    await expect(methodClick).resolves.toBe(false);
    holding.end();
    await dictClick;

    expect(workspace.openTextDocument).not.toHaveBeenCalled();
    expect(ctl.state.dictName).toBe('BetaDict');
  });
});

describe('a class category click made while a run holds the session', () => {
  it('filters the Classes pane at once, since it reads nothing from GemStone', async () => {
    const { ctl } = await controllerOnAlpha();
    const { bars } = progressBars();
    startRun();
    vi.mocked(getDictionaryListingAsync).mockClear();

    ctl.selectClassCategory(new ClassCategoryItem('Category1', 'Category1', false));

    expect(ctl.state.classCategory).toBe('Category1');
    expect(ctl.classNames()).toEqual(['Class1']);
    expect(getDictionaryListingAsync).not.toHaveBeenCalled();
    expect(bars).toEqual([]);
  });
});

describe('a jump in the Actions & Navigation pane made while a run holds the session', () => {
  async function withHistory() {
    const views = await controllerOnAlpha();
    // Method landings: coarser ones next to each other fold into one entry.
    const at = (dictName: string, dictIndex: number, className: string) => ({
      sessionId: 1,
      dictName,
      dictIndex,
      className,
      selector: 'size',
      isMeta: false,
    });
    views.ctl.history.record(at('BetaDict', 2, 'Class2'));
    views.ctl.history.record(at('AlphaDict', 1, 'Class1'));
    const entries = views.ctl.history.entries();
    return {
      ...views,
      beta: entries.findIndex((l) => l.className === 'Class2'),
      count: entries.length,
      cursor: views.ctl.history.currentIndex(),
    };
  }

  it('goes there once the run ends, without being clicked again', async () => {
    const { ctl, beta, count } = await withHistory();
    const holding = startRun();

    const jump = ctl.history.goToIndex(beta);
    await settle();
    expect(ctl.state.dictName).toBe('AlphaDict');
    holding.end();
    await jump;

    expect(ctl.state.dictName).toBe('BetaDict');
    expect(ctl.history.entries()).toHaveLength(count);
  });

  it('keeps the pane marking where the panes are until the jump lands', async () => {
    const { ctl, beta } = await withHistory();
    const setState = vi.fn();
    (ctl as unknown as { navigation: { setState: typeof setState } }).navigation = { setState };
    const holding = startRun();
    const shownAs = () => String(setState.mock.calls.at(-1)?.[0].location);

    const jump = ctl.history.goToIndex(beta);
    await settle();
    expect(shownAs()).toContain('Class1');
    holding.end();
    await jump;

    expect(shownAs()).toContain('Class2');
  });

  it("shows the Actions & Navigation pane's progress bar while it waits", async () => {
    const { ctl, beta } = await withHistory();
    const { bars, settled } = progressBars();
    const holding = startRun();

    const jump = ctl.history.goToIndex(beta);
    await settle();
    expect(bars.map((b) => b.viewId)).toEqual(['gemstoneExplorerNavigation']);
    holding.end();
    await jump;

    expect(await settled(bars[0])).toBe(true);
  });

  it('goes Back once the run ends, as a click on the entry does', async () => {
    const { ctl } = await withHistory();
    const holding = startRun();

    const back = ctl.history.back();
    await settle();
    expect(ctl.state.dictName).toBe('AlphaDict');
    holding.end();
    await back;

    expect(ctl.state.dictName).toBe('BetaDict');
  });

  it('keeps a class category picked while a jump waits in the history, and takes the jump back', async () => {
    const { ctl, beta, count } = await withHistory();
    const holding = startRun();

    const jump = ctl.history.goToIndex(beta);
    await settle();
    ctl.selectClassCategory(new ClassCategoryItem('Category1', 'Category1', false));
    holding.end();
    await jump;

    expect(ctl.state).toMatchObject({ dictName: 'AlphaDict', classCategory: 'Category1' });
    expect(ctl.history.entries().length).toBeGreaterThanOrEqual(count);
    expect(ctl.history.current()).toMatchObject({
      dictName: 'AlphaDict',
      classCategory: 'Category1',
    });
  });

  it('takes back a method click still waiting, so the jump is the last word', async () => {
    const { ctl, beta } = await withHistory();
    ctl.state.className = 'Class1';
    const holding = startRun();
    const info = { selector: 'size', category: 'accessing', overrideBits: 0, sessionBit: 0 };

    const methodClick = ctl.openClickedMethod(new MethodItem(false, info, info.category));
    await settle();
    const jump = ctl.history.goToIndex(beta);
    await settle();
    holding.end();
    await Promise.all([methodClick, jump]);

    expect(workspace.openTextDocument).not.toHaveBeenCalled();
    expect(ctl.state.className).toBe('Class2');
  });

  it('does not land in another session the user switched to while it waited', async () => {
    const views = await withHistory();
    const { ctl, beta, cursor } = views;
    const holding = startRun();

    const jump = ctl.history.goToIndex(beta);
    await settle();
    switchSessionTo(ctl, 2);
    holding.end();
    await jump;

    expect(ctl.state.dictName).toBe('AlphaDict');
    expect(ctl.history.currentIndex()).toBe(cursor);
  });

  it('is taken back when the user clicks the class already selected, meaning to stay', async () => {
    const { ctl, beta } = await withHistory();
    ctl.selectClass(new ClassItem('Class1'), false);
    const holding = startRun();

    const jump = ctl.history.goToIndex(beta);
    await settle();
    await ctl.selectClassFromTree(new ClassItem('Class1'));
    holding.end();
    await jump;

    expect(ctl.state).toMatchObject({ dictName: 'AlphaDict', className: 'Class1' });
  });

  it("warns when the jump's method can't be opened for a reason other than a busy session or a later click", async () => {
    const { ctl, beta } = await withHistory();
    vi.mocked(getClassEnvironments).mockReturnValue([
      { isMeta: false, envId: 0, category: 'accessing', selectors: ['size'] },
    ]);
    vi.mocked(workspace.openTextDocument).mockRejectedValueOnce(
      new Error('the method source is unreadable'),
    );

    await ctl.history.goToIndex(beta);

    expect(logWarning).toHaveBeenCalledWith(
      expect.stringContaining('the method source is unreadable'),
    );
    expect(ctl.history.currentIndex()).toBe(beta);
  });

  it('keeps the entry when the session refuses the jump', async () => {
    const { ctl, beta, count, cursor } = await withHistory();
    vi.mocked(getDictionaryNames).mockImplementation(() => {
      throw new BrowserQueryError('busy', GCI_ERR_OP_IN_PROGRESS);
    });

    await ctl.history.goToIndex(beta);

    expect(ctl.history.entries()).toHaveLength(count);
    expect(ctl.history.currentIndex()).toBe(cursor);
    expect(ctl.state.dictName).toBe('AlphaDict');
  });

  it('is taken back when the user clears the history, so the panes stay where they are', async () => {
    const { ctl, beta } = await withHistory();
    const holding = startRun();

    const jump = ctl.history.goToIndex(beta);
    await settle();
    ctl.clearHistory();
    holding.end();
    await jump;

    expect(ctl.state.dictName).toBe('AlphaDict');
    expect(ctl.history.entries()).toEqual([]);
  });

  it('still goes there when another session logs out while it waits', async () => {
    const { ctl, beta } = await withHistory();
    const holding = startRun();

    const jump = ctl.history.goToIndex(beta);
    await settle();
    ctl.history.dropSession(2);
    holding.end();
    await jump;

    expect(ctl.state.dictName).toBe('BetaDict');
    expect(ctl.history.currentIndex()).toBe(beta);
  });

  it('is taken back when the user picks the entry the panes are on', async () => {
    const { ctl, beta, cursor } = await withHistory();
    const holding = startRun();

    const jump = ctl.history.goToIndex(beta);
    await settle();
    await ctl.history.goToIndex(cursor);
    holding.end();
    await jump;

    expect(ctl.state.dictName).toBe('AlphaDict');
    expect(ctl.history.currentIndex()).toBe(cursor);
  });

  it('is taken back when the user goes to another method tab', async () => {
    const { ctl, beta } = await withHistory();
    const holding = startRun();

    const jump = ctl.history.goToIndex(beta);
    await settle();
    const sync = ctl.syncToEditor(Uri.parse('gemstone://1/AlphaDict/Class1/definition?dict=1'));
    holding.end();
    await jump;
    await sync;

    expect(ctl.state).toMatchObject({ dictName: 'AlphaDict', className: 'Class1' });
  });

  it('leaves Recent Locations marking where the panes are, as the pane does', async () => {
    const { ctl, beta } = await withHistory();
    const holding = startRun();

    const jump = ctl.history.goToIndex(beta);
    await settle();
    void ctl.showHistory();
    const items = window.showQuickPick.mock.calls[0][0] as Array<{
      label: string;
      description: string;
    }>;
    holding.end();
    await jump;

    expect(items.find((i) => i.description.endsWith('— current'))?.label).toContain('Class1');
  });

  it('gives way to a dictionary click, keeping its entry', async () => {
    const { ctl, beta } = await withHistory();
    const holding = startRun();

    const jump = ctl.history.goToIndex(beta);
    await settle();
    const click = ctl.selectDictFromTree(GAMMA);
    await jump;
    holding.end();
    await click;

    expect(ctl.state.dictName).toBe('GammaDict');
    expect(ctl.history.entries().map((l) => l.dictName)).toContain('BetaDict');
  });
});

describe('a jump made while an earlier jump is still landing', () => {
  it('lands where it was sent, the earlier one finishing first leaving the trail in order', async () => {
    const { ctl, klass } = await controllerOnAlpha();
    const at = (dictName: string, dictIndex: number, className: string) => ({
      sessionId: 1,
      dictName,
      dictIndex,
      className,
      selector: 'size',
      isMeta: false,
    });
    ctl.history.record(at('BetaDict', 2, 'Class2'));
    ctl.history.record(at('AlphaDict', 1, 'Class1'));
    ctl.history.record(at('GammaDict', 3, 'Class3'));
    vi.mocked(getClassEnvironments).mockReturnValue([
      { isMeta: false, envId: 0, category: 'accessing', selectors: ['size'] },
    ]);
    let firstOpens!: () => void;
    vi.mocked(workspace.openTextDocument).mockImplementationOnce(
      () => new Promise((resolve) => (firstOpens = () => resolve({}))),
    );
    // The second jump stops on its way, before it opens its method, until the first has landed.
    let secondReveals!: () => void;
    klass.reveal.mockImplementation((item) =>
      item instanceof ClassItem && item.className === 'Class2'
        ? new Promise<void>((resolve) => (secondReveals = resolve))
        : Promise.resolve(),
    );

    const first = ctl.history.back();
    await settle();
    const second = ctl.history.back();
    await settle();
    firstOpens();
    await first;
    secondReveals();
    await second;

    const trail = ctl.history.entries().map((l) => l.className ?? l.dictName);
    expect(trail).toEqual(['AlphaDict', 'Class2', 'Class1', 'Class3']);
    expect(ctl.history.currentIndex()).toBe(1);
  });
});

describe('a jump in the Actions & Navigation pane that goes wrong', () => {
  const at = (dictName: string, dictIndex: number, className: string) => ({
    sessionId: 1,
    dictName,
    dictIndex,
    className,
    selector: 'size',
    isMeta: false,
  });
  async function withHistory() {
    const views = await controllerOnAlpha();
    views.ctl.history.record(at('BetaDict', 2, 'Class2'));
    views.ctl.history.record(at('AlphaDict', 1, 'Class1'));
    const entries = views.ctl.history.entries();
    return {
      ...views,
      beta: entries.findIndex((l) => l.className === 'Class2'),
      count: entries.length,
      cursor: views.ctl.history.currentIndex(),
    };
  }

  it('takes back a class click still waiting, without sending its reads, as any later click does', async () => {
    const { ctl, beta } = await withHistory();
    const holding = startRun();

    const classClick = ctl.selectClassFromTree(new ClassItem('Other'));
    await settle();
    const jump = ctl.history.goToIndex(beta);
    await settle();
    holding.end();
    await Promise.all([classClick, jump]);

    expect(ctl.state).toMatchObject({ dictName: 'BetaDict', className: 'Class2' });
    expect(vi.mocked(getClassHierarchyAsync).mock.calls.map((c) => c[1])).not.toContain('Other');
  });

  it('still lands when another read takes the session just as the run ends', async () => {
    const { ctl, beta } = await withHistory();
    let holds = 2;
    vi.mocked(runHolds).mockImplementation(() => holds > 0);
    vi.mocked(waitForRunToEnd).mockImplementation(async () => {
      holds--;
    });
    vi.mocked(getDictionaryNames).mockImplementation(() => {
      if (holds > 0) throw new BrowserQueryError('busy', GCI_ERR_OP_IN_PROGRESS);
      return ['AlphaDict', 'BetaDict', 'GammaDict'];
    });

    await ctl.history.goToIndex(beta);

    expect(ctl.state.dictName).toBe('BetaDict');
  });

  it('keeps the entry, and says why, when the jump fails for a reason other than a busy session', async () => {
    const { ctl, beta, count, cursor } = await withHistory();
    vi.mocked(getDictionaryNames).mockImplementation(() => {
      throw new BrowserQueryError('the stone answered garbage');
    });

    await ctl.history.goToIndex(beta);

    expect(ctl.history.entries()).toHaveLength(count);
    expect(ctl.history.currentIndex()).toBe(cursor);
    expect(window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('the stone answered garbage'),
    );
  });

  it('still warns, and keeps the entry, when the class cannot be opened because the session is busy', async () => {
    const { ctl, beta, count, cursor } = await withHistory();
    vi.mocked(getDictionaryListingAsync).mockRejectedValue(
      new BrowserQueryError('busy', GCI_ERR_OP_IN_PROGRESS),
    );

    await ctl.history.goToIndex(beta);

    expect(window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't open"),
    );
    expect(ctl.history.entries()).toHaveLength(count);
    expect(ctl.history.currentIndex()).toBe(cursor);
  });

  it('stays on the entry when its class was reached but opening the method was taken back', async () => {
    const { ctl, beta } = await withHistory();
    vi.mocked(getClassEnvironments).mockReturnValue([
      { isMeta: false, envId: 0, category: 'accessing', selectors: ['size'] },
    ]);
    // The run starts once the class is read, so it holds up only the method's opening.
    vi.mocked(getClassHierarchyAsync).mockImplementation((_s, _n, _d, click) =>
      waitedFor(click, () => {
        startRun();
        return [];
      }),
    );

    const jump = ctl.history.goToIndex(beta);
    await settle();
    await settle();
    const click = ctl.selectDictFromTree(GAMMA);
    run?.end();
    await Promise.all([jump, click]);

    expect(ctl.history.currentIndex()).toBe(beta);
    expect(ctl.history.entries()[beta]).toMatchObject({ className: 'Class2', selector: 'size' });
  });
});

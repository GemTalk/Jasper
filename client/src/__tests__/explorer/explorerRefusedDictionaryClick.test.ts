import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', async (orig) => ({
  ...(await orig()),
  getClassesWithCategory: vi.fn(),
  getDictionaryListingAsync: vi.fn(),
  getClassEnvironments: vi.fn(() => []),
  getClassHierarchy: vi.fn(() => []),
  getClassEnvironmentsAsync: vi.fn(),
  getClassHierarchyAsync: vi.fn(),
  getDictionaryNames: vi.fn(),
  ...(await import('./nonBlockingClassReads.js')).nonBlockingClassReads(),
}));
vi.mock('../../gciLog', async (orig) => ({
  ...(await orig()),
  logWarning: vi.fn(),
}));

import { window } from '../../__mocks__/vscode';
import { ExplorerController, ClassItem, ClassCategoryItem, DictItem } from '../../gemstoneExplorer';
import {
  BrowserQueryError,
  getClassesWithCategory,
  getDictionaryListingAsync,
  getClassEnvironmentsAsync,
  getClassHierarchyAsync,
  getDictionaryNames,
} from '../../browserQueries';
import { logWarning } from '../../gciLog';
import { GCI_ERR_OP_IN_PROGRESS } from '../../gciConstants';
import { NbCancelledError } from '../../nbRunner';
import type { SessionManager, ActiveSession } from '../../sessionManager';
import { fakeViews } from '../helpers/explorerContainerFocus';
import { highlightMoveHeldBack, settle } from '../helpers/explorerClicks';
import { SECOND_REPORT_MS } from '../../gemstoneExplorer';

type DictRow = Parameters<ExplorerController['selectDict']>[0];
const dictRow = (dictName: string, dictIndex: number) => ({ dictName, dictIndex }) as DictRow;
const ALPHA = dictRow('AlphaDict', 1);
const BETA = dictRow('BetaDict', 2);
const GAMMA = dictRow('GammaDict', 3);
const DELTA = dictRow('DeltaDict', 4);
const classesOf = (dictIndex: number) => [
  { className: `Class${dictIndex}`, category: `Category${dictIndex}`, hasComment: false },
];
const ivarCountsOf = (dictIndex: number) => new Map([[`Class${dictIndex}`, 1]]);
const listingOf = (dictIndex: number) => ({
  entries: classesOf(dictIndex),
  definedIvarCounts: ivarCountsOf(dictIndex),
  definedClassVarCounts: new Map<string, number>(),
  classVersions: new Map(),
});
const busy = () => new BrowserQueryError('busy', GCI_ERR_OP_IN_PROGRESS);

let sessionBusy = false;

beforeEach(() => {
  vi.clearAllMocks();
  sessionBusy = false;
  vi.mocked(getClassesWithCategory).mockImplementation((_s, d) => classesOf(d as number));
  vi.mocked(getDictionaryNames).mockReturnValue(['AlphaDict', 'BetaDict']);
  vi.mocked(getDictionaryListingAsync).mockImplementation(async (_s, d) => {
    if (sessionBusy) throw busy();
    return listingOf(d as number);
  });
  vi.mocked(getClassEnvironmentsAsync).mockImplementation(async () => {
    if (sessionBusy) throw busy();
    return [];
  });
  vi.mocked(getClassHierarchyAsync).mockImplementation(async () => {
    if (sessionBusy) throw busy();
    return [];
  });
});

// Makes the panes' header update throw, the last step of a click once the new selection
// is in place.
function failTitleUpdates(view: { description: string }) {
  Object.defineProperty(view, 'description', {
    set() {
      throw new Error('title update failed');
    },
  });
}

// Holds back the classes of dictionary `dictIndex` until the test answers them.
function classesHeldBack(dictIndex: number) {
  let answer!: (listing: ReturnType<typeof listingOf>) => void;
  let refuse!: (e: unknown) => void;
  const held = new Promise<ReturnType<typeof listingOf>>((resolve, reject) => {
    answer = resolve;
    refuse = reject;
  });
  const others = vi.mocked(getDictionaryListingAsync).getMockImplementation()!;
  vi.mocked(getDictionaryListingAsync).mockImplementation((s, d) =>
    d === dictIndex ? held : others(s, d),
  );
  return { answer: () => answer(listingOf(dictIndex)), refuse: (e: unknown = busy()) => refuse(e) };
}

// Holds back the methods of `className` until the test answers them.
function methodsHeldBack(className: string) {
  let answer!: () => void;
  const held = new Promise<[]>((resolve) => (answer = () => resolve([])));
  const others = vi.mocked(getClassEnvironmentsAsync).getMockImplementation()!;
  vi.mocked(getClassEnvironmentsAsync).mockImplementation((s, d, name, max) =>
    name === className ? held : others(s, d, name, max),
  );
  return { answer };
}

const classesReadFor = () => vi.mocked(getDictionaryListingAsync).mock.calls.map((c) => c[1]);

async function controllerOnAlpha() {
  const session = { id: 1 } as ActiveSession;
  const sessionManager = { getSelectedSession: () => session } as unknown as SessionManager;
  const ctl = new ExplorerController(sessionManager);
  const views = fakeViews();
  const { dict, klass } = views;
  ctl.setViews(views as never);
  await ctl.selectDict(ALPHA);
  vi.mocked(getDictionaryListingAsync).mockClear();
  dict.reveal.mockClear();
  return { ctl, dict, klass };
}

describe('a dictionary click', () => {
  it('selects the dictionary once its reads answer', async () => {
    const { ctl } = await controllerOnAlpha();

    await ctl.selectDictFromTree(BETA);

    expect(ctl.state.dictName).toBe('BetaDict');
    expect(ctl.filteredCategoryPaths()).toEqual(['Category2']);
    expect(ctl.classHasDefinedVars('Class2')).toBe(true);
  });

  it("shows the class rows' class variables and versions from the same read", async () => {
    const { ctl } = await controllerOnAlpha();
    vi.mocked(getDictionaryListingAsync).mockResolvedValue({
      ...listingOf(2),
      definedIvarCounts: new Map(),
      definedClassVarCounts: new Map([['Class2', 1]]),
      classVersions: new Map([['Class2', { current: 2, total: 3 }]]),
    });

    await ctl.selectDictFromTree(BETA);

    expect(ctl.classHasDefinedVars('Class2')).toBe(true);
    expect(ctl.classVersion('Class2')).toEqual({ current: 2, total: 3 });
  });

  it('reads the dictionary in one round trip, without a call that blocks VS Code', async () => {
    const { ctl } = await controllerOnAlpha();
    vi.mocked(getClassesWithCategory).mockClear();
    vi.mocked(getDictionaryListingAsync).mockClear();

    await ctl.selectDictFromTree(BETA);

    expect(getClassesWithCategory).not.toHaveBeenCalled();
    expect(getDictionaryListingAsync).toHaveBeenCalledTimes(1);
  });
});

describe('a dictionary click while the session is busy', () => {
  it('leaves the previous dictionary and its classes selected', async () => {
    const { ctl } = await controllerOnAlpha();
    sessionBusy = true;

    await ctl.selectDictFromTree(BETA);

    expect(ctl.state.dictName).toBe('AlphaDict');
    expect(ctl.filteredCategoryPaths()).toEqual(['Category1']);
    expect(ctl.classHasDefinedVars('Class1')).toBe(true);
  });

  it('keeps a class category the user created but has not filed a class into', async () => {
    const { ctl } = await controllerOnAlpha();
    vi.mocked(window.showInputBox).mockResolvedValue('Drafts');
    await ctl.newClassCategory();
    sessionBusy = true;

    await ctl.selectDictFromTree(BETA);

    expect(ctl.filteredCategoryPaths()).toContain('Drafts');
  });

  it("keeps the Classes pane's filter", async () => {
    const { ctl } = await controllerOnAlpha();
    (ctl as unknown as { setFilterState: (view: string, p: string) => void }).setFilterState(
      'gemstoneExplorerClasses',
      'Cla',
    );
    sessionBusy = true;

    await ctl.selectDictFromTree(BETA);

    expect(ctl.getFilter('gemstoneExplorerClasses')).toBe('Cla');
  });

  it('moves the highlight back to the previous dictionary', async () => {
    const { ctl, dict } = await controllerOnAlpha();
    sessionBusy = true;

    await ctl.selectDictFromTree(BETA);

    expect(dict.reveal).toHaveBeenCalledTimes(1);
    expect(dict.reveal.mock.calls[0][0]).toMatchObject({ dictName: 'AlphaDict', dictIndex: 1 });
  });

  it('does not log the refusal again', async () => {
    const { ctl } = await controllerOnAlpha();
    sessionBusy = true;

    await ctl.selectDictFromTree(BETA);

    expect(logWarning).not.toHaveBeenCalled();
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a dictionary click refused before VS Code has reported it twice', () => {
  // Frozen so the two reports fall inside the window however slow the runner.
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));

  it('reads the dictionary once', async () => {
    const { ctl } = await controllerOnAlpha();
    sessionBusy = true;

    await ctl.selectDictFromTree(new DictItem('BetaDict', 2));
    await ctl.selectDictFromTree(new DictItem('BetaDict', 2));

    expect(classesReadFor()).toEqual([2]);
  });

  it('moves the highlight back once', async () => {
    const { ctl, dict } = await controllerOnAlpha();
    sessionBusy = true;

    await ctl.selectDictFromTree(new DictItem('BetaDict', 2));
    await ctl.selectDictFromTree(new DictItem('BetaDict', 2));

    expect(dict.reveal).toHaveBeenCalledTimes(1);
  });
});

describe('a dictionary click refused while no dictionary is selected', () => {
  function controllerWithNothingSelected() {
    const session = { id: 1 } as ActiveSession;
    const sessionManager = { getSelectedSession: () => session } as unknown as SessionManager;
    const ctl = new ExplorerController(sessionManager);
    const views = fakeViews();
    ctl.setViews(views as never);
    return { ctl, dict: views.dict };
  }

  it('leaves no dictionary selected', async () => {
    const { ctl } = controllerWithNothingSelected();
    sessionBusy = true;

    await ctl.selectDictFromTree(BETA);

    expect(ctl.state.dictName).toBeUndefined();
    expect(ctl.filteredCategoryPaths()).toEqual([]);
  });

  it('has no other dictionary to move the highlight back to', async () => {
    const { ctl, dict } = controllerWithNothingSelected();
    sessionBusy = true;

    await ctl.selectDictFromTree(BETA);

    expect(dict.reveal).not.toHaveBeenCalled();
  });

  it('selects the dictionary when it is clicked again once the run ends', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { ctl } = controllerWithNothingSelected();
    sessionBusy = true;
    await ctl.selectDictFromTree(BETA);
    sessionBusy = false;
    vi.setSystemTime(Date.now() + SECOND_REPORT_MS + 1);

    await ctl.selectDictFromTree(BETA);

    expect(ctl.state.dictName).toBe('BetaDict');
    expect(ctl.filteredCategoryPaths()).toEqual(['Category2']);
  });
});

describe('a dictionary click that fails once the dictionary is selected', () => {
  it('logs the failure instead of hiding it', async () => {
    const { ctl, dict } = await controllerOnAlpha();
    failTitleUpdates(dict);

    await ctl.selectDictFromTree(BETA);

    expect(logWarning).toHaveBeenCalledWith(expect.stringContaining('title update failed'));
  });

  it('leaves the highlight on the clicked dictionary', async () => {
    const { ctl, dict } = await controllerOnAlpha();
    failTitleUpdates(dict);

    await ctl.selectDictFromTree(BETA);

    expect(dict.reveal).not.toHaveBeenCalled();
  });
});

// The classes and their row details are read together, so an error reading any of them
// fails the whole click rather than listing the classes with blank details.
describe('a dictionary click whose read fails with a GemStone error', () => {
  const readFails = () =>
    vi
      .mocked(getDictionaryListingAsync)
      .mockRejectedValue(new BrowserQueryError('a GemStone error'));

  it('leaves the previous dictionary and its classes selected', async () => {
    const { ctl } = await controllerOnAlpha();
    readFails();

    await ctl.selectDictFromTree(BETA);

    expect(ctl.state.dictName).toBe('AlphaDict');
    expect(ctl.filteredCategoryPaths()).toEqual(['Category1']);
    expect(ctl.classHasDefinedVars('Class1')).toBe(true);
  });

  it('moves the highlight back to the previous dictionary', async () => {
    const { ctl, dict } = await controllerOnAlpha();
    readFails();

    await ctl.selectDictFromTree(BETA);

    expect(dict.reveal).toHaveBeenCalledTimes(1);
    expect(dict.reveal.mock.calls[0][0]).toMatchObject({ dictName: 'AlphaDict', dictIndex: 1 });
  });

  // The query layer logs a GemStone error as it fails.
  it('does not log the error a second time', async () => {
    const { ctl } = await controllerOnAlpha();
    readFails();

    await ctl.selectDictFromTree(BETA);

    expect(logWarning).not.toHaveBeenCalled();
  });
});

describe('a dictionary click cancelled from its progress notification', () => {
  it('leaves the previous dictionary selected, with the highlight back on it, and logs nothing', async () => {
    const { ctl, dict } = await controllerOnAlpha();
    vi.mocked(getDictionaryListingAsync).mockRejectedValue(new NbCancelledError());

    await ctl.selectDictFromTree(BETA);

    expect(ctl.state.dictName).toBe('AlphaDict');
    expect(dict.reveal.mock.calls[0][0]).toMatchObject({ dictName: 'AlphaDict', dictIndex: 1 });
    expect(logWarning).not.toHaveBeenCalled();
  });
});

describe('highlighting the dictionary already selected', () => {
  it('keeps the category chosen under it', async () => {
    const { ctl } = await controllerOnAlpha();
    ctl.state.classCategory = 'Category1';

    await ctl.selectDictFromTree(ALPHA);

    expect(ctl.state.classCategory).toBe('Category1');
  });
});

describe('dictionary clicks made before the previous one answers', () => {
  it('select only the last dictionary clicked', async () => {
    const { ctl } = await controllerOnAlpha();
    const beta = classesHeldBack(2);
    const first = ctl.selectDictFromTree(BETA);
    await settle();
    const second = ctl.selectDictFromTree(GAMMA);

    beta.answer();
    await Promise.all([first, second]);

    expect(ctl.state.dictName).toBe('GammaDict');
    expect(ctl.filteredCategoryPaths()).toEqual(['Category3']);
  });

  it('skip the read of a click replaced before it started', async () => {
    const { ctl } = await controllerOnAlpha();
    const beta = classesHeldBack(2);
    const first = ctl.selectDictFromTree(BETA);
    await settle();
    const later = [ctl.selectDictFromTree(GAMMA), ctl.selectDictFromTree(DELTA)];

    beta.answer();
    await Promise.all([first, ...later]);

    expect(classesReadFor()).toEqual([2, 4]);
  });

  it('keep a jump made while a click waits', async () => {
    const { ctl } = await controllerOnAlpha();
    const beta = classesHeldBack(2);
    const click = ctl.selectDictFromTree(BETA);
    await settle();
    const jump = ctl.selectDict(GAMMA);

    beta.answer();
    await click;
    await jump;

    expect(ctl.state.dictName).toBe('GammaDict');
  });

  // The click read first, so it lands; the refresh, checking after it, finds where it went.
  it('land, then move with their dictionary, when a refresh pressed after them finds the dictionaries shifted', async () => {
    const { ctl } = await controllerOnAlpha();
    const beta = classesHeldBack(BETA.dictIndex);
    const click = ctl.selectDictFromTree(BETA);
    await settle();
    vi.mocked(getDictionaryNames).mockReturnValue(['Other', 'AlphaDict', 'BetaDict']);
    const refreshing = ctl.refreshRetainingSelection();

    beta.answer();
    await click;
    await refreshing;

    expect(ctl.state).toMatchObject({ dictName: 'BetaDict', dictIndex: 3 });
    expect(getDictionaryListingAsync).toHaveBeenLastCalledWith(
      expect.anything(),
      3,
      expect.anything(),
    );
  });

  it('keep a class category chosen while a click waits', async () => {
    const { ctl } = await controllerOnAlpha();
    const beta = classesHeldBack(2);
    const click = ctl.selectDictFromTree(BETA);
    await settle();
    ctl.selectClassCategory(new ClassCategoryItem('Kernel', 'Kernel', false));

    beta.answer();
    await click;

    expect(ctl.state.dictName).toBe('AlphaDict');
    expect(ctl.state.classCategory).toBe('Kernel');
  });

  it('leave the highlight to the later click when the replaced one is refused', async () => {
    const { ctl, dict } = await controllerOnAlpha();
    const beta = classesHeldBack(2);
    const first = ctl.selectDictFromTree(BETA);
    await settle();
    const second = ctl.selectDictFromTree(GAMMA);

    beta.refuse();
    await Promise.all([first, second]);

    expect(ctl.state.dictName).toBe('GammaDict');
    expect(dict.reveal).not.toHaveBeenCalled();
  });
});

describe('a dictionary clicked while a refused click moves the highlight back', () => {
  // Leaves a click on GammaDict reading while a refused click on BetaDict moves the
  // highlight back to AlphaDict.
  async function clickDuringMoveBack() {
    const { ctl, dict } = await controllerOnAlpha();
    const moveBack = highlightMoveHeldBack(dict);
    sessionBusy = true;
    await ctl.selectDictFromTree(BETA);
    sessionBusy = false;
    const gamma = classesHeldBack(3);
    const click = ctl.selectDictFromTree(GAMMA);
    await settle();
    // The move-back's selection event carries the tree's own row, not a test stand-in.
    const moveBackFiresSelection = () => ctl.selectDictFromTree(new DictItem('AlphaDict', 1));
    return { ctl, dict, gamma, moveBack, click, moveBackFiresSelection };
  }

  it('is selected even though the move-back highlights the previous dictionary', async () => {
    const { ctl, gamma, moveBack, click, moveBackFiresSelection } = await clickDuringMoveBack();

    await moveBackFiresSelection();
    gamma.answer();
    moveBack.finish();
    await click;

    expect(ctl.state.dictName).toBe('GammaDict');
  });

  it('highlights the clicked dictionary once it is selected', async () => {
    const { dict, gamma, moveBack, click, moveBackFiresSelection } = await clickDuringMoveBack();

    await moveBackFiresSelection();
    gamma.answer();
    moveBack.finish();
    await click;

    expect(dict.reveal.mock.calls.at(-1)?.[0]).toMatchObject({ dictName: 'GammaDict' });
  });

  it('gives way to a click back to the previous dictionary once the move is done', async () => {
    const { ctl, dict } = await controllerOnAlpha();
    const moveBack = highlightMoveHeldBack(dict);
    sessionBusy = true;
    await ctl.selectDictFromTree(BETA);
    sessionBusy = false;
    moveBack.finish();
    await settle();
    const gamma = classesHeldBack(3);
    const click = ctl.selectDictFromTree(GAMMA);
    await settle();

    await ctl.selectDictFromTree(new DictItem('AlphaDict', 1));
    gamma.answer();
    await click;

    expect(ctl.state.dictName).toBe('AlphaDict');
  });
});

describe('a dictionary click replaced by a class click from the old list', () => {
  it('moves the dictionary highlight back and selects the class under the old dictionary', async () => {
    const { ctl, dict } = await controllerOnAlpha();
    const beta = classesHeldBack(2);
    const dictClick = ctl.selectDictFromTree(BETA);
    await settle();
    const classClick = ctl.selectClassFromTree(new ClassItem('Class1'));

    beta.answer();
    await Promise.all([dictClick, classClick]);

    expect(ctl.state.dictName).toBe('AlphaDict');
    expect(ctl.state.className).toBe('Class1');
    expect(dict.reveal).toHaveBeenCalledTimes(1);
    expect(dict.reveal.mock.calls[0][0]).toMatchObject({ dictName: 'AlphaDict', dictIndex: 1 });
  });
});

describe('a class click replaced by a dictionary click', () => {
  it('moves the class highlight back and selects the new dictionary', async () => {
    const { ctl, klass } = await controllerOnAlpha();
    ctl.selectClass(new ClassItem('Class1'), false);
    klass.reveal.mockClear();
    const other = methodsHeldBack('Other');
    const classClick = ctl.selectClassFromTree(new ClassItem('Other'));
    await settle();
    const dictClick = ctl.selectDictFromTree(BETA);

    other.answer();
    await Promise.all([classClick, dictClick]);

    expect(ctl.state.dictName).toBe('BetaDict');
    expect(klass.reveal).toHaveBeenCalledTimes(1);
    expect(klass.reveal.mock.calls[0][0]).toMatchObject({ className: 'Class1' });
  });
});

describe('a dictionary click whose session the user leaves before it answers', () => {
  it('does not log its failure', async () => {
    const { ctl } = await controllerOnAlpha();
    const beta = classesHeldBack(BETA.dictIndex);
    const click = ctl.selectDictFromTree(BETA);
    await settle();
    vi.spyOn(ctl, 'session').mockReturnValue(undefined);
    ctl.reset();

    beta.refuse(new Error('The GemStone session is logged out.'));
    await click;

    expect(logWarning).not.toHaveBeenCalled();
  });
});

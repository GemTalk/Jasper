import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', async (orig) => ({
  ...(await orig()),
  getClassEnvironments: vi.fn(),
  getClassHierarchy: vi.fn(),
  getClassEnvironmentsAsync: vi.fn(),
  getClassHierarchyAsync: vi.fn(),
  getClassesWithCategory: vi.fn(),
  getDictionaryListingAsync: vi.fn(),
  getDictionaryNames: vi.fn(),
  getDictionaryNamesAsync: vi.fn(),
  getAllClassNames: vi.fn(),
  getClassNameEntriesForAsync: vi.fn(),
}));
vi.mock('../../nbRunner', async (orig) => ({
  ...(await orig<typeof import('../../nbRunner')>()),
  runHolds: vi.fn(() => false),
}));
vi.mock('../../gciLog', async (orig) => ({
  ...(await orig()),
  logWarning: vi.fn(),
}));

import { window, workspace } from '../../__mocks__/vscode';
import {
  ExplorerController,
  ClassItem,
  ClassCategoryItem,
  HierarchyItem,
  MethodItem,
  SECOND_REPORT_MS,
} from '../../gemstoneExplorer';
import {
  BrowserQueryError,
  getClassEnvironments,
  getClassEnvironmentsAsync,
  getClassHierarchy,
  getClassHierarchyAsync,
  getClassesWithCategory,
  getDictionaryListingAsync,
  getDictionaryNames,
  getDictionaryNamesAsync,
  getAllClassNames,
  getClassNameEntriesForAsync,
} from '../../browserQueries';
import { logWarning } from '../../gciLog';
import { GCI_ERR_OP_IN_PROGRESS } from '../../gciConstants';
import type { SessionManager, ActiveSession } from '../../sessionManager';
import { fakeViews } from '../helpers/explorerContainerFocus';
import {
  highlightMoveHeldBack,
  refusedOpen,
  settle,
  unhandledRejections,
} from '../helpers/explorerClicks';
import { runHolds, RUN_IN_PROGRESS_MESSAGE } from '../../nbRunner';

const methodsOf = (className: string) => [
  { isMeta: false, envId: 0, category: `${className} methods`, selectors: ['foo'] },
];
const hierarchyOf = (className: string) => [
  { className, dictName: 'UserGlobals', kind: 'self' as const, binding: 'bound' as const },
];
const busy = () => new BrowserQueryError('busy', GCI_ERR_OP_IN_PROGRESS);
const listingOf = (entries: { className: string; category: string; hasComment: boolean }[]) => ({
  entries,
  definedIvarCounts: new Map<string, number>(),
  definedClassVarCounts: new Map<string, number>(),
  classVersions: new Map(),
});
const gammaNode = () =>
  new HierarchyItem('Gamma', 'UserGlobals', 'ancestor', 0, true, undefined, 1);
// The selected class's own row, as the Hierarchy pane shows it.
const selfRow = (ctl: ExplorerController) =>
  ctl.hierarchyChildren().find((row) => row.role === 'self')!;

let sessionBusy = false;

beforeEach(() => {
  vi.clearAllMocks();
  sessionBusy = false;
  vi.mocked(getClassEnvironments).mockImplementation((_s, _d, className) => methodsOf(className));
  vi.mocked(getClassHierarchy).mockImplementation((_s, className) => hierarchyOf(className));
  vi.mocked(getClassesWithCategory).mockReturnValue([]);
  vi.mocked(getDictionaryNames).mockReturnValue(['UserGlobals']);
  vi.mocked(getClassEnvironmentsAsync).mockImplementation(async (_s, _d, className) => {
    if (sessionBusy) throw busy();
    return methodsOf(className);
  });
  vi.mocked(getClassHierarchyAsync).mockImplementation(async (_s, className) => {
    if (sessionBusy) throw busy();
    return hierarchyOf(className);
  });
  const answerUnlessBusy =
    <T>(answer: () => T) =>
    async () => {
      if (sessionBusy) throw busy();
      return answer();
    };
  vi.mocked(getDictionaryListingAsync).mockImplementation(answerUnlessBusy(() => listingOf([])));
  vi.mocked(getDictionaryNamesAsync).mockImplementation(answerUnlessBusy(() => ['UserGlobals']));
  vi.mocked(getClassNameEntriesForAsync).mockImplementation(answerUnlessBusy(() => []));
});

// Lets time pass beyond the moment one click's two reports arrive in, so a click made
// after it is a click of its own. The clock must be faked with `toFake: ['Date']`.
const nextClickLater = () => vi.setSystemTime(Date.now() + SECOND_REPORT_MS + 1);

afterEach(() => {
  vi.useRealTimers();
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

// Holds back the methods of `className` until the test answers them.
function methodsHeldBack(className: string) {
  let answer!: (lines: ReturnType<typeof methodsOf>) => void;
  let refuse!: (e: unknown) => void;
  const held = new Promise<ReturnType<typeof methodsOf>>((resolve, reject) => {
    answer = resolve;
    refuse = reject;
  });
  const others = vi.mocked(getClassEnvironmentsAsync).getMockImplementation()!;
  vi.mocked(getClassEnvironmentsAsync).mockImplementation((s, d, name, max) =>
    name === className ? held : others(s, d, name, max),
  );
  return { answer: () => answer(methodsOf(className)), refuse: (e: unknown = busy()) => refuse(e) };
}

const methodsReadFor = () => vi.mocked(getClassEnvironmentsAsync).mock.calls.map((c) => c[2]);
const hierarchyReadFor = () => vi.mocked(getClassHierarchyAsync).mock.calls.map((c) => c[1]);

function controllerOnClass(className: string) {
  const session = { id: 1 } as ActiveSession;
  const sessionManager = { getSelectedSession: () => session } as unknown as SessionManager;
  const ctl = new ExplorerController(sessionManager);
  const views = fakeViews();
  const { klass, hierarchy } = views;
  ctl.setViews(views as never);
  ctl.state.dictName = 'UserGlobals';
  ctl.state.dictIndex = 1;
  ctl.selectClass(new ClassItem(className), false);
  klass.reveal.mockClear();
  hierarchy.reveal.mockClear();
  return { ctl, klass, hierarchy };
}

describe('a class click', () => {
  it('selects the class once its reads answer', async () => {
    const { ctl } = controllerOnClass('Alpha');

    await ctl.selectClassFromTree(new ClassItem('Beta'));

    expect(ctl.state.className).toBe('Beta');
    expect(ctl.methodCategories(false).map((c) => c.label)).toContain('Beta methods');
  });

  it('reads the class without a call that blocks VS Code', async () => {
    const { ctl } = controllerOnClass('Alpha');
    vi.mocked(getClassEnvironments).mockClear();
    vi.mocked(getClassHierarchy).mockClear();

    await ctl.selectClassFromTree(new ClassItem('Beta'));

    expect(getClassEnvironments).not.toHaveBeenCalled();
    expect(getClassHierarchy).not.toHaveBeenCalled();
  });

  it('reads the class once when VS Code reports the click twice', async () => {
    const { ctl } = controllerOnClass('Alpha');

    ctl.handleClassClick('Beta');
    await ctl.selectClassFromTree(new ClassItem('Beta'));

    expect(methodsReadFor()).toEqual(['Beta']);
  });
});

describe('a class double-clicked before its click answers', () => {
  it('does not open its definition while the class is still loading', async () => {
    const { ctl } = controllerOnClass('Alpha');
    methodsHeldBack('Beta');

    ctl.handleClassClick('Beta');
    ctl.handleClassClick('Beta');
    await settle();

    expect(workspace.openTextDocument).not.toHaveBeenCalled();
  });

  it('opens its definition once the class is selected', async () => {
    const { ctl } = controllerOnClass('Alpha');
    const beta = methodsHeldBack('Beta');
    const open = vi.mocked(workspace.openTextDocument);
    let selectedWhenOpened: string | undefined;
    open.mockImplementationOnce(() => {
      selectedWhenOpened = ctl.state.className;
      return new Promise(() => {});
    });
    ctl.handleClassClick('Beta');
    ctl.handleClassClick('Beta');
    await settle();

    beta.answer();

    await vi.waitFor(() => expect(open).toHaveBeenCalled());
    expect(selectedWhenOpened).toBe('Beta');
  });

  it('opens its definition on a double-click made while an earlier, dropped click on it was still loading', async () => {
    // Frozen so the pair falls inside the double-click window however slow the runner.
    vi.useFakeTimers({ toFake: ['Date'] });
    const { ctl } = controllerOnClass('Alpha');
    const beta = methodsHeldBack('Beta');
    ctl.handleClassClick('Beta');
    await settle();
    ctl.handleClassClick('Alpha');
    await settle();
    ctl.handleClassClick('Beta');
    await settle();
    beta.answer();
    await vi.waitFor(() => expect(ctl.state.className).toBe('Beta'));

    ctl.handleClassClick('Beta');
    await settle();

    expect(workspace.openTextDocument).toHaveBeenCalled();
  });

  it('does not open its definition when the click is refused', async () => {
    const { ctl } = controllerOnClass('Alpha');
    const beta = methodsHeldBack('Beta');
    ctl.handleClassClick('Beta');
    ctl.handleClassClick('Beta');
    await settle();

    beta.refuse();
    await settle();

    expect(workspace.openTextDocument).not.toHaveBeenCalled();
  });
});

describe('a class click while the session is busy', () => {
  it('leaves the previous class and its methods selected', async () => {
    const { ctl } = controllerOnClass('Alpha');
    sessionBusy = true;

    await ctl.selectClassFromTree(new ClassItem('Beta'));

    expect(ctl.state.className).toBe('Alpha');
    expect(ctl.methodCategories(false).map((c) => c.label)).toContain('Alpha methods');
  });

  it('moves the highlight back to the previous class', async () => {
    const { ctl, klass } = controllerOnClass('Alpha');
    sessionBusy = true;

    await ctl.selectClassFromTree(new ClassItem('Beta'));

    expect(klass.reveal).toHaveBeenCalledTimes(1);
    expect(klass.reveal.mock.calls[0][0]).toMatchObject({ className: 'Alpha' });
  });

  it('lets the same class be clicked again once the session is free', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { ctl } = controllerOnClass('Alpha');
    sessionBusy = true;
    ctl.handleClassClick('Beta');
    await settle();
    sessionBusy = false;
    nextClickLater();

    ctl.handleClassClick('Beta');
    await settle();

    expect(ctl.state.className).toBe('Beta');
    expect(ctl.methodCategories(false).map((c) => c.label)).toContain('Beta methods');
  });

  it('does not open its definition when the class is clicked again once the session is free', async () => {
    // Frozen so the two clicks fall inside the double-click window however slow the runner.
    vi.useFakeTimers({ toFake: ['Date'] });
    const { ctl } = controllerOnClass('Alpha');
    sessionBusy = true;
    ctl.handleClassClick('Beta');
    await settle();
    sessionBusy = false;
    nextClickLater();

    ctl.handleClassClick('Beta');
    await settle();

    expect(ctl.state.className).toBe('Beta');
    expect(workspace.openTextDocument).not.toHaveBeenCalled();
  });

  it("keeps the previous class when only the hierarchy can't be read", async () => {
    const { ctl } = controllerOnClass('Alpha');
    vi.mocked(getClassHierarchyAsync).mockRejectedValue(busy());

    await ctl.selectClassFromTree(new ClassItem('Beta'));

    expect(ctl.state.className).toBe('Alpha');
  });

  it('does not log the refusal again', async () => {
    const { ctl } = controllerOnClass('Alpha');
    sessionBusy = true;

    await ctl.selectClassFromTree(new ClassItem('Beta'));

    expect(logWarning).not.toHaveBeenCalled();
  });
});

// VS Code reports one click twice, as a selection change and through the row's command,
// in no promised order. A busy session refuses the first report's read almost at once, so
// the click is already dropped when the second report arrives.
describe('a class click refused before VS Code has reported it twice', () => {
  // Frozen so the two reports fall inside the window however slow the runner.
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));

  const reportOrders = [
    [
      'selection first',
      async (ctl: ExplorerController) => {
        await ctl.selectClassFromTree(new ClassItem('Beta'));
        ctl.handleClassClick('Beta');
        await settle();
      },
    ],
    [
      'row command first',
      async (ctl: ExplorerController) => {
        ctl.handleClassClick('Beta');
        await settle();
        await ctl.selectClassFromTree(new ClassItem('Beta'));
      },
    ],
  ] as const;

  for (const [order, clickReportedTwice] of reportOrders) {
    it(`reads the class once (${order})`, async () => {
      const { ctl } = controllerOnClass('Alpha');
      sessionBusy = true;

      await clickReportedTwice(ctl);

      expect(methodsReadFor()).toEqual(['Beta']);
    });

    it(`moves the highlight back once (${order})`, async () => {
      const { ctl, klass } = controllerOnClass('Alpha');
      sessionBusy = true;

      await clickReportedTwice(ctl);

      expect(klass.reveal).toHaveBeenCalledTimes(1);
      expect(ctl.state.className).toBe('Alpha');
    });
  }
});

describe('the selected class double-clicked while a run holds the session', () => {
  let rejections: ReturnType<typeof unhandledRejections>;
  beforeEach(() => (rejections = unhandledRejections()));
  afterEach(() => {
    rejections.stop();
    vi.mocked(runHolds).mockReturnValue(false);
  });

  async function doubleClickSelected(openFails: Error) {
    const { ctl } = controllerOnClass('Alpha');
    sessionBusy = true;
    vi.mocked(workspace.openTextDocument).mockRejectedValueOnce(openFails);
    ctl.handleClassClick('Alpha');
    ctl.handleClassClick('Alpha');
    await settle();
    await settle();
  }

  it('drops the refused open without an error nothing handles, or a log line', async () => {
    vi.mocked(runHolds).mockReturnValue(true);
    await doubleClickSelected(refusedOpen(RUN_IN_PROGRESS_MESSAGE));

    expect(workspace.openTextDocument).toHaveBeenCalledTimes(1);
    expect(rejections.seen).toEqual([]);
    expect(logWarning).not.toHaveBeenCalled();
  });

  it('logs any other failure to open the definition', async () => {
    await doubleClickSelected(new Error('the stone went away'));

    expect(rejections.seen).toEqual([]);
    expect(logWarning).toHaveBeenCalledWith(expect.stringContaining('the stone went away'));
  });
});

describe('a class definition opened from its row buttons while a run holds the session', () => {
  let rejections: ReturnType<typeof unhandledRejections>;
  beforeEach(() => (rejections = unhandledRejections()));
  afterEach(() => rejections.stop());

  for (const [button, toSide] of [
    ['Open Definition', false],
    ['Open Definition to the Side', true],
  ] as const) {
    it(`drops the refused open from ${button} without an error nothing handles, or a log line`, async () => {
      const { ctl } = controllerOnClass('Alpha');
      vi.mocked(workspace.openTextDocument).mockRejectedValueOnce(
        refusedOpen(RUN_IN_PROGRESS_MESSAGE),
      );

      ctl.openClickedDefinition(new ClassItem('Alpha'), toSide);
      await settle();
      await settle();

      expect(workspace.openTextDocument).toHaveBeenCalledTimes(1);
      expect(rejections.seen).toEqual([]);
      expect(logWarning).not.toHaveBeenCalled();
    });
  }
});

describe('clicks made before the previous one answers', () => {
  it('select only the last class clicked', async () => {
    const { ctl } = controllerOnClass('Alpha');
    const beta = methodsHeldBack('Beta');
    const first = ctl.selectClassFromTree(new ClassItem('Beta'));
    await settle();
    const second = ctl.selectClassFromTree(new ClassItem('Gamma'));

    beta.answer();
    await Promise.all([first, second]);

    expect(ctl.state.className).toBe('Gamma');
    expect(ctl.methodCategories(false).map((c) => c.label)).toContain('Gamma methods');
  });

  it('skip the reads a replaced click has not started', async () => {
    const { ctl } = controllerOnClass('Alpha');
    const beta = methodsHeldBack('Beta');
    const first = ctl.selectClassFromTree(new ClassItem('Beta'));
    await settle();
    const later = [
      ctl.selectClassFromTree(new ClassItem('Gamma')),
      ctl.selectClassFromTree(new ClassItem('Delta')),
    ];

    beta.answer();
    await Promise.all([first, ...later]);

    expect(methodsReadFor()).toEqual(['Beta', 'Delta']);
    expect(hierarchyReadFor()).toEqual(['Delta']);
  });

  it('keep a jump made while a click waits', async () => {
    const { ctl } = controllerOnClass('Alpha');
    const beta = methodsHeldBack('Beta');
    const click = ctl.selectClassFromTree(new ClassItem('Beta'));
    await settle();
    ctl.selectClass(new ClassItem('Gamma'), false);

    beta.answer();
    await click;

    expect(ctl.state.className).toBe('Gamma');
  });

  it('keep a jump from the Hierarchy pane made while a click waits', async () => {
    const { ctl } = controllerOnClass('Alpha');
    const beta = methodsHeldBack('Beta');
    const click = ctl.selectClassFromTree(new ClassItem('Beta'));
    await settle();
    const jump = ctl.selectHierarchyNode(
      new HierarchyItem('Gamma', 'UserGlobals', 'ancestor', 0, true),
    );
    await settle();

    beta.answer();
    await Promise.all([click, jump]);

    expect(ctl.state.className).toBe('Gamma');
  });

  it('keep a method opened while a click waits', async () => {
    const { ctl } = controllerOnClass('Alpha');
    const beta = methodsHeldBack('Beta');
    const click = ctl.selectClassFromTree(new ClassItem('Beta'));
    await settle();
    const method = { selector: 'foo', category: 'Alpha methods', overrideBits: 0, sessionBit: 0 };
    void ctl.openMethod(new MethodItem(false, method));

    beta.answer();
    await click;

    expect(ctl.state.className).toBe('Alpha');
    expect(ctl.state.selectedSelector).toBe('foo');
  });

  it('keep a class category chosen while a click waits', async () => {
    const { ctl } = controllerOnClass('Alpha');
    const beta = methodsHeldBack('Beta');
    const click = ctl.selectClassFromTree(new ClassItem('Beta'));
    await settle();
    ctl.selectClassCategory(new ClassCategoryItem('Kernel', 'Kernel', false));

    beta.answer();
    await click;

    expect(ctl.state.classCategory).toBe('Kernel');
    expect(ctl.state.className).toBeUndefined();
  });

  // The click waits behind the refresh's reads, and by its turn they have moved the dictionary.
  it('are dropped when a refresh moves the selected dictionary', async () => {
    const { ctl } = controllerOnClass('Alpha');
    let answerNames!: () => void;
    vi.mocked(getDictionaryNamesAsync).mockReturnValueOnce(
      new Promise((resolve) => (answerNames = () => resolve(['Other', 'UserGlobals']))),
    );
    vi.mocked(getDictionaryListingAsync).mockResolvedValue(
      listingOf([{ className: 'Alpha', category: 'Kernel', hasComment: false }]),
    );
    const refreshing = ctl.refreshRetainingSelection();
    const click = ctl.selectClassFromTree(new ClassItem('Beta'));
    await settle();

    answerNames();
    await refreshing;
    await click;

    expect(ctl.state.className).toBe('Alpha');
    expect(methodsReadFor()).not.toContain('Beta');
    expect(hierarchyReadFor()).not.toContain('Beta');
  });

  it('are dropped when the Explorer resets for another session', async () => {
    const { ctl } = controllerOnClass('Alpha');
    const beta = methodsHeldBack('Beta');
    const click = ctl.selectClassFromTree(new ClassItem('Beta'));
    await settle();
    vi.spyOn(ctl, 'session').mockReturnValue(undefined);
    ctl.reset();

    beta.answer();
    await click;

    expect(ctl.state.className).toBeUndefined();
  });

  it('keep the selected class when the user clicks back to it', async () => {
    const { ctl } = controllerOnClass('Alpha');
    const beta = methodsHeldBack('Beta');
    const click = ctl.selectClassFromTree(new ClassItem('Beta'));
    await settle();
    await ctl.selectClassFromTree(new ClassItem('Alpha'));

    beta.answer();
    await click;

    expect(ctl.state.className).toBe('Alpha');
  });

  it('leave the highlight to the later click when the replaced one is refused', async () => {
    const { ctl, klass } = controllerOnClass('Alpha');
    const beta = methodsHeldBack('Beta');
    const first = ctl.selectClassFromTree(new ClassItem('Beta'));
    await settle();
    const second = ctl.selectClassFromTree(new ClassItem('Gamma'));

    beta.refuse();
    await Promise.all([first, second]);

    expect(ctl.state.className).toBe('Gamma');
    expect(klass.reveal).not.toHaveBeenCalled();
  });
});

describe('a class clicked while a refused click moves the highlight back', () => {
  // Leaves a click on Gamma reading while a refused click on Beta moves the highlight
  // back to Alpha.
  async function clickDuringMoveBack() {
    const { ctl, klass } = controllerOnClass('Alpha');
    const moveBack = highlightMoveHeldBack(klass);
    sessionBusy = true;
    await ctl.selectClassFromTree(new ClassItem('Beta'));
    sessionBusy = false;
    const gamma = methodsHeldBack('Gamma');
    const click = ctl.selectClassFromTree(new ClassItem('Gamma'));
    await settle();
    const moveBackFiresSelection = () => ctl.selectClassFromTree(new ClassItem('Alpha'));
    return { ctl, klass, gamma, moveBack, click, moveBackFiresSelection };
  }

  it('is selected even though the move-back highlights the previous class', async () => {
    const { ctl, gamma, moveBack, click, moveBackFiresSelection } = await clickDuringMoveBack();

    await moveBackFiresSelection();
    gamma.answer();
    moveBack.finish();
    await click;

    expect(ctl.state.className).toBe('Gamma');
  });

  it('highlights the clicked class once it is selected', async () => {
    const { klass, gamma, moveBack, click, moveBackFiresSelection } = await clickDuringMoveBack();

    await moveBackFiresSelection();
    gamma.answer();
    moveBack.finish();
    await click;

    expect(klass.reveal.mock.calls.at(-1)?.[0]).toMatchObject({ className: 'Gamma' });
  });

  it('gives way to a click back to the previous class once the move is done', async () => {
    const { ctl, klass } = controllerOnClass('Alpha');
    const moveBack = highlightMoveHeldBack(klass);
    sessionBusy = true;
    await ctl.selectClassFromTree(new ClassItem('Beta'));
    sessionBusy = false;
    moveBack.finish();
    await settle();
    const gamma = methodsHeldBack('Gamma');
    const click = ctl.selectClassFromTree(new ClassItem('Gamma'));
    await settle();

    await ctl.selectClassFromTree(new ClassItem('Alpha'));
    gamma.answer();
    await click;

    expect(ctl.state.className).toBe('Alpha');
  });
});

describe('a class click whose session the user leaves before it answers', () => {
  it('does not log its failure', async () => {
    const { ctl } = controllerOnClass('Alpha');
    const beta = methodsHeldBack('Beta');
    const click = ctl.selectClassFromTree(new ClassItem('Beta'));
    await settle();
    vi.spyOn(ctl, 'session').mockReturnValue(undefined);
    ctl.reset();

    beta.refuse(new Error('The GemStone session is logged out.'));
    await click;

    expect(logWarning).not.toHaveBeenCalled();
  });
});

describe('a class click that fails once the class is selected', () => {
  it('logs the failure instead of hiding it', async () => {
    const { ctl, klass } = controllerOnClass('Alpha');
    failTitleUpdates(klass);

    await ctl.selectClassFromTree(new ClassItem('Beta'));

    expect(logWarning).toHaveBeenCalledWith(expect.stringContaining('title update failed'));
  });

  it('leaves the highlight on the clicked class', async () => {
    const { ctl, klass } = controllerOnClass('Alpha');
    failTitleUpdates(klass);

    await ctl.selectClassFromTree(new ClassItem('Beta'));

    expect(klass.reveal).not.toHaveBeenCalled();
  });
});

describe('a class click whose methods fail to parse', () => {
  it('keeps the previous class and logs the failure', async () => {
    const { ctl } = controllerOnClass('Alpha');
    vi.mocked(getClassEnvironmentsAsync).mockRejectedValue(new TypeError('unexpected reply'));

    await ctl.selectClassFromTree(new ClassItem('Beta'));

    expect(ctl.state.className).toBe('Alpha');
    expect(logWarning).toHaveBeenCalledWith(expect.stringContaining('unexpected reply'));
  });
});

describe('a class click whose hierarchy fails for another reason', () => {
  it('selects the class with an empty hierarchy', async () => {
    const { ctl } = controllerOnClass('Alpha');
    vi.mocked(getClassHierarchyAsync).mockRejectedValue(new BrowserQueryError('no such class'));

    await ctl.selectClassFromTree(new ClassItem('Beta'));

    expect(ctl.state.className).toBe('Beta');
    expect(ctl.hierarchyChildren()).toEqual([]);
  });
});

// While another call holds the session, GemStone refuses every call that blocks VS Code.
function blockingReadsRefused() {
  for (const read of [
    getClassesWithCategory,
    getClassEnvironments,
    getClassHierarchy,
    getDictionaryNames,
    getAllClassNames,
  ])
    vi.mocked(read)
      .mockClear()
      .mockImplementation(() => {
        throw busy();
      });
}

// A class click holds the session while it loads, so every blocking read is refused.
describe('a Hierarchy node clicked while a class click loads', () => {
  async function hierarchyClickDuringClassClick() {
    const { ctl, klass } = controllerOnClass('Alpha');
    blockingReadsRefused();
    const beta = methodsHeldBack('Beta');
    const classClick = ctl.selectClassFromTree(new ClassItem('Beta'));
    await settle();
    const hierarchyClick = ctl.selectHierarchyNode(
      new HierarchyItem('Gamma', 'UserGlobals', 'ancestor', 0, true, undefined, 1),
    );
    await settle();
    return { ctl, klass, beta, classClick, hierarchyClick };
  }

  it("selects the node's class once the class click has finished", async () => {
    const { ctl, beta, classClick, hierarchyClick } = await hierarchyClickDuringClassClick();

    beta.answer();
    await Promise.all([classClick, hierarchyClick]);

    expect(ctl.state.className).toBe('Gamma');
    expect(ctl.methodCategories(false).map((c) => c.label)).toContain('Gamma methods');
  });

  it('shows no busy notice', async () => {
    const { beta, classClick, hierarchyClick } = await hierarchyClickDuringClassClick();

    beta.answer();
    await Promise.all([classClick, hierarchyClick]);

    expect(window.showWarningMessage).not.toHaveBeenCalled();
  });

  it("reads the node's class without a call that blocks VS Code", async () => {
    const { beta, classClick, hierarchyClick } = await hierarchyClickDuringClassClick();

    beta.answer();
    await Promise.all([classClick, hierarchyClick]);

    for (const read of [
      getClassesWithCategory,
      getClassEnvironments,
      getClassHierarchy,
      getDictionaryNames,
      getAllClassNames,
    ])
      expect(read).not.toHaveBeenCalled();
  });

  it('gives way to a class click made after it', async () => {
    const { ctl, beta, classClick, hierarchyClick } = await hierarchyClickDuringClassClick();
    const later = ctl.selectClassFromTree(new ClassItem('Delta'));

    beta.answer();
    await Promise.all([classClick, hierarchyClick, later]);

    expect(ctl.state.className).toBe('Delta');
  });
});

describe('a Hierarchy node clicked while a run holds the session', () => {
  it('leaves the previous class and its methods selected', async () => {
    const { ctl } = controllerOnClass('Alpha');
    sessionBusy = true;

    await ctl.selectHierarchyNode(
      new HierarchyItem('Gamma', 'UserGlobals', 'ancestor', 0, true, undefined, 1),
    );

    expect(ctl.state.className).toBe('Alpha');
    expect(ctl.methodCategories(false).map((c) => c.label)).toContain('Alpha methods');
  });

  it('adds no notice of its own to the busy notice', async () => {
    const { ctl } = controllerOnClass('Alpha');
    sessionBusy = true;
    blockingReadsRefused();

    await ctl.selectHierarchyNode(
      new HierarchyItem('Gamma', 'UserGlobals', 'ancestor', 0, true, undefined, 1),
    );

    expect(window.showWarningMessage).not.toHaveBeenCalled();
    expect(logWarning).not.toHaveBeenCalled();
  });
});

describe('a Hierarchy node clicked again once a run that refused it ends', () => {
  it("selects the node's class", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { ctl } = controllerOnClass('Alpha');
    sessionBusy = true;
    blockingReadsRefused();
    await ctl.selectHierarchyNode(gammaNode());
    sessionBusy = false;
    nextClickLater();

    await ctl.selectHierarchyNode(gammaNode());

    expect(ctl.state.className).toBe('Gamma');
  });
});

describe('a class click and a Hierarchy click made one after the other', () => {
  it('moves the Classes highlight back when a refused Hierarchy click replaces the class click', async () => {
    const { ctl, klass } = controllerOnClass('Alpha');
    sessionBusy = true;
    blockingReadsRefused();

    await Promise.all([
      ctl.selectClassFromTree(new ClassItem('Beta')),
      ctl.selectHierarchyNode(gammaNode()),
    ]);

    expect(klass.reveal.mock.calls.at(-1)?.[0]).toMatchObject({ className: 'Alpha' });
  });

  it('moves the Hierarchy highlight back when a refused class click replaces the Hierarchy click', async () => {
    const { ctl, hierarchy } = controllerOnClass('Alpha');
    sessionBusy = true;
    blockingReadsRefused();

    await Promise.all([
      ctl.selectHierarchyNode(gammaNode()),
      ctl.selectClassFromTree(new ClassItem('Beta')),
    ]);

    expect(hierarchy.reveal.mock.calls.at(-1)?.[0]).toMatchObject({ className: 'Alpha' });
  });

  it('moves the Hierarchy highlight back when the user clicks back to the selected class', async () => {
    const { ctl, hierarchy } = controllerOnClass('Alpha');
    const gamma = methodsHeldBack('Gamma');
    const hierarchyClick = ctl.selectHierarchyNode(gammaNode());
    await settle();

    await ctl.selectClassFromTree(new ClassItem('Alpha'));
    gamma.answer();
    await hierarchyClick;

    expect(ctl.state.className).toBe('Alpha');
    expect(hierarchy.reveal.mock.calls.at(-1)?.[0]).toMatchObject({ className: 'Alpha' });
  });

  it('reads a class clicked while a Hierarchy node of the same name in another dictionary loads', async () => {
    const { ctl } = controllerOnClass('Alpha');
    vi.mocked(getDictionaryNamesAsync).mockResolvedValue(['UserGlobals', 'Globals']);
    const gamma = methodsHeldBack('Gamma');
    const hierarchyClick = ctl.selectHierarchyNode(
      new HierarchyItem('Gamma', 'Globals', 'ancestor', 0, true, undefined, 2),
    );
    await settle();

    const classClick = ctl.selectClassFromTree(new ClassItem('Gamma'));
    gamma.answer();
    await Promise.all([hierarchyClick, classClick]);

    expect(ctl.state).toMatchObject({ dictIndex: 1, className: 'Gamma' });
  });
});

describe("a click back on the selected class's own Hierarchy row", () => {
  it('cancels a Hierarchy click that is still loading', async () => {
    const { ctl } = controllerOnClass('Alpha');
    const gamma = methodsHeldBack('Gamma');
    const hierarchyClick = ctl.selectHierarchyNode(gammaNode());
    await settle();

    await ctl.selectHierarchyNode(selfRow(ctl));
    gamma.answer();
    await hierarchyClick;

    expect(ctl.state.className).toBe('Alpha');
  });

  it('does not cancel a Hierarchy click when the Explorer itself moves the highlight back to that row', async () => {
    const { ctl, hierarchy } = controllerOnClass('Alpha');
    const moveBack = highlightMoveHeldBack(hierarchy);
    sessionBusy = true;
    await ctl.selectHierarchyNode(new HierarchyItem('Beta', 'UserGlobals', 'subclass', -1, false));
    sessionBusy = false;
    const gamma = methodsHeldBack('Gamma');
    const hierarchyClick = ctl.selectHierarchyNode(gammaNode());
    await settle();

    await ctl.selectHierarchyNode(selfRow(ctl));
    gamma.answer();
    moveBack.finish();
    await hierarchyClick;

    expect(ctl.state.className).toBe('Gamma');
  });
});

describe("a Hierarchy node whose class can't be found", () => {
  it('says so, keeps the selected class and moves the Hierarchy highlight back to it', async () => {
    const { ctl, hierarchy } = controllerOnClass('Alpha');

    await ctl.selectHierarchyNode(new HierarchyItem('Ghost', '', 'ancestor', 0, true));

    expect(window.showWarningMessage).toHaveBeenCalledWith("Can't locate class Ghost.");
    expect(ctl.state.className).toBe('Alpha');
    expect(hierarchy.reveal.mock.calls.at(-1)?.[0]).toMatchObject({
      className: 'Alpha',
      role: 'self',
    });
  });
});

describe('a class click dropped long after it was made', () => {
  it('lets the class be clicked again straight away', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { ctl } = controllerOnClass('Alpha');
    const beta = methodsHeldBack('Beta');
    const click = ctl.selectClassFromTree(new ClassItem('Beta'));
    await settle();
    vi.setSystemTime(Date.now() + 1000);
    beta.refuse();
    await click;
    vi.mocked(getClassEnvironmentsAsync).mockImplementation(async (_s, _d, className) =>
      methodsOf(className),
    );

    await ctl.selectClassFromTree(new ClassItem('Beta'));

    expect(ctl.state.className).toBe('Beta');
  });
});

describe('a Hierarchy node whose class is in another dictionary', () => {
  it("selects the class with that dictionary's classes listed", async () => {
    const { ctl } = controllerOnClass('Alpha');
    vi.mocked(getDictionaryNamesAsync).mockResolvedValue(['UserGlobals', 'Globals']);
    vi.mocked(getDictionaryListingAsync).mockImplementation(async (_s, d) =>
      listingOf(d === 2 ? [{ className: 'Object', category: 'Kernel', hasComment: false }] : []),
    );

    await ctl.selectHierarchyNode(
      new HierarchyItem('Object', 'Globals', 'ancestor', 0, true, undefined, 2),
    );

    expect(ctl.state).toMatchObject({ dictName: 'Globals', dictIndex: 2, className: 'Object' });
    expect(ctl.filteredCategoryPaths()).toEqual(['Kernel']);
  });

  it('finds the dictionary by the class when the node does not name one', async () => {
    const { ctl } = controllerOnClass('Alpha');
    vi.mocked(getClassNameEntriesForAsync).mockResolvedValue([
      { dictIndex: 2, dictName: 'Globals', className: 'Object' },
    ]);

    await ctl.selectHierarchyNode(new HierarchyItem('Object', '', 'ancestor', 0, true));

    expect(ctl.state).toMatchObject({ dictName: 'Globals', dictIndex: 2, className: 'Object' });
  });
});

describe('a method row of the selected class clicked while a class click loads', () => {
  it('opens the method without a call that blocks VS Code', async () => {
    const { ctl } = controllerOnClass('Alpha');
    const beta = methodsHeldBack('Beta');
    const click = ctl.selectClassFromTree(new ClassItem('Beta'));
    await settle();
    vi.mocked(getClassEnvironments).mockClear();
    vi.mocked(getClassHierarchy).mockClear();
    vi.mocked(getClassesWithCategory).mockClear();
    const method = { selector: 'foo', category: 'Alpha methods', overrideBits: 0, sessionBit: 0 };

    await ctl.openClickedMethod(new MethodItem(false, method));
    beta.answer();
    await click;

    expect(workspace.openTextDocument).toHaveBeenCalledTimes(1);
    expect(getClassEnvironments).not.toHaveBeenCalled();
    expect(getClassHierarchy).not.toHaveBeenCalled();
    expect(getClassesWithCategory).not.toHaveBeenCalled();
  });
});

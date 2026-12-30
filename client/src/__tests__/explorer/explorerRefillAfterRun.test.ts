/**
 * The GemStone Explorer reads again what a run refused once the session is free, so a pane
 * left empty or bare by a read refused during the run fills itself in without Refresh.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

// Set while a query runs through `quietly`, which refuses without the busy notice.
let inQuiet = false;
const quietReads: string[] = [];

vi.mock('../../browserQueries', async (orig) => ({
  ...(await orig()),
  quietly: vi.fn(<T>(query: () => T): T => {
    const was = inQuiet;
    inQuiet = true;
    try {
      return query();
    } finally {
      inQuiet = was;
    }
  }),
  getDictionaryNames: vi.fn(),
  getClassesWithCategory: vi.fn(),
  getClassEnvironments: vi.fn(),
  getClassHierarchy: vi.fn(),
  classRowContents: vi.fn(),
  getDictionaryListingAsync: vi.fn(),
  getClassEnvironmentsAsync: vi.fn(),
  getClassHierarchyAsync: vi.fn(),
  ...(await import('./nonBlockingClassReads.js')).nonBlockingClassReads(),
}));
vi.mock('../../gciLog', async (orig) => ({
  ...(await orig()),
  logWarning: vi.fn(),
}));

import { EventEmitter } from '../../__mocks__/vscode';
import {
  ExplorerController,
  ClassItem,
  DictItem,
  RUN_HOLDS_DICTIONARIES_MESSAGE,
} from '../../gemstoneExplorer';
import {
  BrowserQueryError,
  getDictionaryNames,
  getClassesWithCategory,
  getClassEnvironments,
  getClassHierarchy,
  classRowContents,
  getDictionaryListingAsync,
  getClassEnvironmentsAsync,
  getClassHierarchyAsync,
} from '../../browserQueries';
import { GCI_ERR_OP_IN_PROGRESS } from '../../gciConstants';
import { RETRY_AFTER_FREE_MS } from '../../retryWhenFree';
import type { SessionManager, ActiveSession } from '../../sessionManager';
import { fakeViews } from '../helpers/explorerContainerFocus';
import { listingOfClassesWithCategory } from './nonBlockingClassReads';

const busy = () => new BrowserQueryError('busy', GCI_ERR_OP_IN_PROGRESS);
const gammaListing = () => ({
  entries: [{ className: 'Gamma', category: 'Other', hasComment: false }],
  definedIvarCounts: new Map([['Gamma', 2]]),
  definedClassVarCounts: new Map<string, number>(),
  classVersions: new Map(),
});

// What the stone holds. A test changes it to show that a read happened after the change.
let dictionaries: string[];
let ivarCounts: Map<string, number>;
let classNames: string[];
let versions: Map<string, { current: number; total: number }>;

// A run holds the session; `detailsBusy` refuses the class listing, which brings the rows'
// details, and `hierarchyBusy` only the hierarchy.
let sessionBusy: boolean;
// Calls the Explorer itself has in flight, which hold the session too.
let callsInFlight: number;
let loggedOut: boolean;
// Whether each dictionary read ran through `quietly`, refused or not.
let dictionaryReadsQuiet: boolean[];
let detailsBusy: boolean;
let hierarchyBusy: boolean;
// The positions UserGlobals's listing was read at, in order.
let listingReads: number[];

const hierarchyOf = (className: string) => [
  {
    className: 'Object',
    dictName: 'Globals',
    kind: 'superclass' as const,
    binding: 'bound' as const,
  },
  { className, dictName: 'UserGlobals', kind: 'self' as const, binding: 'bound' as const },
];

function answerUnless<A extends unknown[], T>(refused: () => boolean, answer: (...a: A) => T) {
  return (...a: A): T => {
    if (sessionBusy || refused()) throw busy();
    return answer(...a);
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  inQuiet = false;
  quietReads.length = 0;
  dictionaries = ['UserGlobals', 'Globals'];
  ivarCounts = new Map([['Alpha', 1]]);
  classNames = ['Alpha', 'Beta'];
  versions = new Map();
  sessionBusy = false;
  callsInFlight = 0;
  loggedOut = false;
  dictionaryReadsQuiet = [];
  detailsBusy = false;
  hierarchyBusy = false;
  listingReads = [];
  const never = () => false;
  const readDictionaries = answerUnless(never, () => [...dictionaries]);
  vi.mocked(getDictionaryNames).mockImplementation(() => {
    dictionaryReadsQuiet.push(inQuiet);
    return readDictionaries();
  });
  vi.mocked(getClassesWithCategory).mockImplementation(
    answerUnless(never, () => {
      if (inQuiet) quietReads.push('class listing');
      return classNames.map((className) => ({ className, category: 'Kernel', hasComment: false }));
    }),
  );
  vi.mocked(getClassEnvironments).mockImplementation(
    answerUnless(never, (_s, _d, className) => {
      if (inQuiet) quietReads.push(`methods of ${className}`);
      return [];
    }),
  );
  vi.mocked(getClassHierarchy).mockImplementation(
    answerUnless(
      () => hierarchyBusy,
      (_s, className) => {
        if (inQuiet) quietReads.push(`hierarchy of ${className}`);
        return hierarchyOf(className);
      },
    ),
  );
  vi.mocked(classRowContents).mockResolvedValue({
    instVarNames: ['a'],
    classVarNames: [],
    ivarsCanMoveDown: false,
  });
  // A Refresh reads UserGlobals, wherever it now is; a click reads another dictionary.
  vi.mocked(getDictionaryListingAsync).mockImplementation(async (s, dict) => {
    if (dictionaries[Number(dict) - 1] !== 'UserGlobals') return gammaListing();
    if (detailsBusy) throw busy();
    listingReads.push(Number(dict));
    return await listingOfClassesWithCategory(s as never, Number(dict), {
      definedIvarCounts: new Map(ivarCounts),
      classVersions: new Map(versions),
    });
  });
  vi.mocked(getClassEnvironmentsAsync).mockImplementation(async () => []);
  vi.mocked(getClassHierarchyAsync).mockImplementation(async (_s, className) =>
    hierarchyOf(className),
  );
});

afterEach(() => {
  vi.useRealTimers();
});

interface Harness {
  ctl: ExplorerController;
  views: ReturnType<typeof fakeViews> & { dict: { message?: string } };
  selectSession(id: number | undefined): void;
  /** The session manager saying session `id` is free, then the wait before a retry. */
  freeUp(id?: number): Promise<void>;
  dictRedraws(): number;
  classRedraws(): number;
  hierarchyRedraws(): number;
}

function explorer(): Harness {
  const freed = new EventEmitter<number>();
  const sessions = new Map<number, ActiveSession>();
  for (const id of [1, 2]) {
    sessions.set(id, {
      id,
      isBusy: () => sessionBusy || callsInFlight > 0,
      isLoggedOut: () => loggedOut,
    } as unknown as ActiveSession);
  }
  let selected: ActiveSession | undefined = sessions.get(1);
  const sessionManager = {
    getSelectedSession: () => selected,
    getSession: (id: number) => sessions.get(id),
    onDidFreeSession: freed.event,
  } as unknown as SessionManager;
  const ctl = new ExplorerController(sessionManager);
  const views = fakeViews() as Harness['views'];
  ctl.setViews(views as never);
  let dictRedraws = 0;
  let classRedraws = 0;
  let hierarchyRedraws = 0;
  ctl.dictProvider.onDidChangeTreeData(() => dictRedraws++);
  ctl.classProvider.onDidChangeTreeData(() => classRedraws++);
  ctl.hierarchyProvider.onDidChangeTreeData(() => hierarchyRedraws++);
  return {
    ctl,
    views,
    selectSession: (id) => (selected = id === undefined ? undefined : sessions.get(id)),
    freeUp: async (id = 1) => {
      freed.fire(id);
      await vi.advanceTimersByTimeAsync(RETRY_AFTER_FREE_MS);
    },
    dictRedraws: () => dictRedraws,
    classRedraws: () => classRedraws,
    hierarchyRedraws: () => hierarchyRedraws,
  };
}

const dictNamesShown = (ctl: ExplorerController) =>
  ctl.dictProvider
    .getChildren()
    .filter((row): row is DictItem => row instanceof DictItem)
    .map((row) => row.dictName);

async function onAlpha(): Promise<Harness> {
  const h = explorer();
  await h.ctl.selectDict({ dictName: 'UserGlobals', dictIndex: 1 });
  h.ctl.selectClass(new ClassItem('Alpha'), false);
  return h;
}

// A class compiled from an editor reloads the Classes pane's listing and its rows' details.
function compileBeta(h: Harness): Promise<void> {
  return h.ctl.onExternalClassCompiled(1, 'Beta', 'UserGlobals', 1);
}

// A class reshaped out of the selected dictionary reloads the rows' details and the hierarchy.
async function reshapeAwayFromSelection(h: Harness): Promise<void> {
  await (
    h.ctl as unknown as { refreshAfterClassReshape(className: string): Promise<void> }
  ).refreshAfterClassReshape('Moved');
}

const hierarchySelf = (ctl: ExplorerController) =>
  ctl
    .hierarchyChildren()
    .flatMap(function walk(item): string[] {
      const kids = ctl.hierarchyChildren(item);
      return [item.role === 'self' ? item.className : '', ...kids.flatMap(walk)];
    })
    .filter(Boolean);

describe('the Dictionaries pane opened while a run holds the session', () => {
  it('lists no dictionaries and says a run is using the session', () => {
    const { ctl, views } = explorer();
    sessionBusy = true;

    expect(dictNamesShown(ctl)).toEqual([]);
    expect(views.dict.message).toBe(RUN_HOLDS_DICTIONARIES_MESSAGE);
  });

  it('says how to stop the run, whether it shows a progress notification or runs in the debugger', () => {
    expect(RUN_HOLDS_DICTIONARIES_MESSAGE).toMatch(/progress notification/);
    expect(RUN_HOLDS_DICTIONARIES_MESSAGE).toMatch(/debugger/);
  });

  // The message in the pane says it; a notice as well would pop up on every redraw.
  it('reads the dictionaries without the busy notice', () => {
    const { ctl } = explorer();
    sessionBusy = true;

    dictNamesShown(ctl);

    expect(dictionaryReadsQuiet).toEqual([true]);
  });

  it('fills in once the run ends, without Refresh', async () => {
    const h = explorer();
    sessionBusy = true;
    dictNamesShown(h.ctl);
    sessionBusy = false;

    await h.freeUp();

    expect(h.dictRedraws()).toBe(1);
    expect(dictNamesShown(h.ctl)).toEqual(['UserGlobals', 'Globals']);
    expect(h.views.dict.message).toBeUndefined();
  });

  it('reads the dictionaries again only once for every redraw refused during the run', async () => {
    const h = explorer();
    sessionBusy = true;
    dictNamesShown(h.ctl);
    dictNamesShown(h.ctl);
    dictNamesShown(h.ctl);
    sessionBusy = false;

    await h.freeUp();

    expect(h.dictRedraws()).toBe(1);
  });

  // A run made of many calls frees the session between them.
  it('waits while the run frees the session only between its calls', async () => {
    const h = explorer();
    sessionBusy = true;
    dictNamesShown(h.ctl);

    await h.freeUp();

    expect(h.dictRedraws()).toBe(0);
    sessionBusy = false;
    await h.freeUp();
    expect(h.dictRedraws()).toBe(1);
  });

  it('waits for the next end of a run when the read after one is refused too', async () => {
    const h = explorer();
    sessionBusy = true;
    dictNamesShown(h.ctl);
    sessionBusy = false;
    await h.freeUp();
    sessionBusy = true;

    expect(dictNamesShown(h.ctl)).toEqual([]);
    expect(h.views.dict.message).toBe(RUN_HOLDS_DICTIONARIES_MESSAGE);

    sessionBusy = false;
    await h.freeUp();
    expect(h.dictRedraws()).toBe(2);
    expect(dictNamesShown(h.ctl)).toEqual(['UserGlobals', 'Globals']);
  });

  it('keeps showing the dictionaries it had when a redraw during a run is refused', () => {
    const { ctl, views } = explorer();
    dictNamesShown(ctl);
    sessionBusy = true;

    expect(dictNamesShown(ctl)).toEqual(['UserGlobals', 'Globals']);
    expect(views.dict.message).toBe(RUN_HOLDS_DICTIONARIES_MESSAGE);
  });

  it("does not show another session's dictionaries while the selected one is busy", () => {
    const h = explorer();
    dictNamesShown(h.ctl);
    h.selectSession(2);
    sessionBusy = true;

    expect(dictNamesShown(h.ctl)).toEqual([]);
  });

  it('does not read again for a session the Explorer no longer shows', async () => {
    const h = explorer();
    sessionBusy = true;
    dictNamesShown(h.ctl);
    h.selectSession(2);
    sessionBusy = false;

    await h.freeUp(1);

    expect(h.dictRedraws()).toBe(0);
  });

  it('reads again for the session it now shows, when that one frees up', async () => {
    const h = explorer();
    sessionBusy = true;
    dictNamesShown(h.ctl);
    h.selectSession(2);
    dictNamesShown(h.ctl);
    sessionBusy = false;

    await h.freeUp(1);
    await h.freeUp(2);

    expect(h.dictRedraws()).toBe(1);
  });

  it('drops the message once no session is selected', () => {
    const h = explorer();
    sessionBusy = true;
    dictNamesShown(h.ctl);
    h.selectSession(undefined);

    dictNamesShown(h.ctl);

    expect(h.views.dict.message).toBeUndefined();
  });
});

describe("the class rows' details reloaded while a run holds the session", () => {
  it("keeps the rows' expand arrows and version tags", async () => {
    versions.set('Alpha', { current: 2, total: 3 });
    const h = await onAlpha();
    detailsBusy = true;

    await compileBeta(h);

    expect(h.ctl.classHasDefinedVars('Alpha')).toBe(true);
    expect(h.ctl.classVersion('Alpha')).toEqual({ current: 2, total: 3 });
  });

  it('reads them again, with the class listing, once the run ends', async () => {
    const h = await onAlpha();
    detailsBusy = true;
    await compileBeta(h);
    await vi.advanceTimersByTimeAsync(0);
    detailsBusy = false;
    ivarCounts.set('Beta', 1);
    listingReads = [];
    const before = h.classRedraws();

    await h.freeUp();

    expect(h.ctl.classHasDefinedVars('Beta')).toBe(true);
    expect(listingReads).toContain(1);
    expect(h.classRedraws()).toBeGreaterThan(before);
  });

  it("reads an expanded class's variables again when it is next expanded", async () => {
    const h = await onAlpha();
    await h.ctl.classRow('Alpha');
    detailsBusy = true;

    await compileBeta(h);
    detailsBusy = false;
    await vi.advanceTimersByTimeAsync(0);
    await h.ctl.classRow('Alpha');

    expect(classRowContents).toHaveBeenCalledTimes(2);
  });

  // A refresh during a run finds the selected dictionary at another place on the symbol list.
  it('keeps the details of a dictionary that only moved on the symbol list', async () => {
    const h = await onAlpha();
    dictionaries = ['Globals', 'UserGlobals'];
    detailsBusy = true;

    await h.ctl.refreshRetainingSelection({ reveal: false });
    await h.ctl.onExternalClassCompiled(1, 'Beta', 'UserGlobals', 2);

    expect(h.ctl.classHasDefinedVars('Alpha')).toBe(true);
  });

  it('shows the details of the dictionary a class is revealed in, not of the one it left', async () => {
    const h = await onAlpha();

    await h.ctl.onExternalClassCompiled(1, 'Gamma', 'Globals', 2);
    await vi.advanceTimersByTimeAsync(0);

    expect(h.ctl.state.dictName).toBe('Globals');
    expect(h.ctl.classHasDefinedVars('Alpha')).toBe(false);
    expect(h.ctl.classHasDefinedVars('Gamma')).toBe(true);
  });

  it('reads them again, with the listing, once a run that refused them during a Refresh ends', async () => {
    const h = await onAlpha();
    detailsBusy = true;
    await h.ctl.refreshRetainingSelection({ reveal: false });
    detailsBusy = false;
    listingReads = [];

    await h.freeUp();

    expect(listingReads).toContain(1);
  });

  it('does not read them again when nothing was refused', async () => {
    const h = await onAlpha();
    await compileBeta(h);
    await vi.advanceTimersByTimeAsync(0);
    listingReads = [];

    await h.freeUp();

    expect(listingReads).toEqual([]);
  });
});

describe('the Hierarchy pane reloaded while a run holds the session', () => {
  it("keeps the selected class's hierarchy", async () => {
    const h = await onAlpha();
    hierarchyBusy = true;

    await reshapeAwayFromSelection(h);

    expect(hierarchySelf(h.ctl)).toEqual(['Alpha']);
  });

  it('reads it again, without the busy notice, once the run ends', async () => {
    const h = await onAlpha();
    hierarchyBusy = true;
    await reshapeAwayFromSelection(h);
    hierarchyBusy = false;
    const before = h.hierarchyRedraws();

    await h.freeUp();

    expect(quietReads).toContain('hierarchy of Alpha');
    expect(h.hierarchyRedraws()).toBe(before + 1);
  });

  it('reads it again, with the whole Refresh, once a run that refused it during a Refresh ends', async () => {
    const h = await onAlpha();
    vi.mocked(getClassHierarchyAsync).mockRejectedValueOnce(busy());
    await h.ctl.refreshRetainingSelection({ reveal: false });
    vi.mocked(getClassHierarchyAsync).mockClear();

    await h.freeUp();

    expect(getClassHierarchyAsync).toHaveBeenCalledWith(
      expect.anything(),
      'Alpha',
      expect.anything(),
      expect.anything(),
    );
  });

  // The reveal reads the hierarchy without blocking, waiting out a run, so the refusal the
  // blocking read would meet never empties the pane.
  it('shows the hierarchy of a class revealed during a run with the class', async () => {
    const h = await onAlpha();
    hierarchyBusy = true;
    await compileBeta(h);
    await vi.advanceTimersByTimeAsync(0);

    expect(h.ctl.state.className).toBe('Beta');
    expect(hierarchySelf(h.ctl)).toEqual(['Beta']);
  });

  it('reads only what was refused', async () => {
    const h = await onAlpha();
    hierarchyBusy = true;
    await reshapeAwayFromSelection(h);
    hierarchyBusy = false;
    listingReads = [];
    vi.mocked(getDictionaryNames).mockClear();

    await h.freeUp();

    expect(listingReads).toEqual([]);
    expect(getDictionaryNames).not.toHaveBeenCalled();
  });
});

describe('a Refresh pressed while a run holds the session', () => {
  const classesShown = async (h: Harness) =>
    (await h.ctl.classProvider.getChildren())
      .filter((row): row is ClassItem => row instanceof ClassItem)
      .map((row) => row.className);

  async function refreshDuringRun(h: Harness): Promise<void> {
    sessionBusy = true;
    await h.ctl.refreshRetainingSelection({ reveal: false });
    sessionBusy = false;
  }

  it('keeps what the panes showed', async () => {
    const h = await onAlpha();
    classNames = ['Alpha', 'Beta', 'Delta'];

    await refreshDuringRun(h);

    expect(await classesShown(h)).toEqual(['Alpha', 'Beta']);
    expect(h.ctl.state.className).toBe('Alpha');
  });

  it('runs again, without the busy notice, once the run ends', async () => {
    const h = await onAlpha();
    await refreshDuringRun(h);

    vi.mocked(getDictionaryListingAsync).mockClear();

    await h.freeUp();

    // Everything is read without blocking, which never gives the busy notice.
    expect(getDictionaryListingAsync).toHaveBeenCalledTimes(1);
    expect(getClassEnvironmentsAsync).toHaveBeenCalled();
    expect(getClassHierarchyAsync).toHaveBeenCalled();
    expect(quietReads).toEqual([]);
  });

  it('shows what changed in the stone during the run once the run ends', async () => {
    const h = await onAlpha();
    await refreshDuringRun(h);
    classNames = ['Alpha', 'Beta', 'Delta'];
    ivarCounts = new Map([['Delta', 3]]);
    const before = h.classRedraws();

    await h.freeUp();

    expect(await classesShown(h)).toEqual(['Alpha', 'Beta', 'Delta']);
    expect(h.ctl.classHasDefinedVars('Delta')).toBe(true);
    expect(h.classRedraws()).toBeGreaterThan(before);
  });

  it('runs again only once, however many times it was pressed during the run', async () => {
    const h = await onAlpha();
    await refreshDuringRun(h);
    await refreshDuringRun(h);
    vi.mocked(getClassesWithCategory).mockClear();

    await h.freeUp();
    await h.freeUp();

    expect(getClassesWithCategory).toHaveBeenCalledTimes(1);
  });

  it('does not run again when a Refresh after the run already read everything', async () => {
    const h = await onAlpha();
    await refreshDuringRun(h);
    await h.ctl.refreshRetainingSelection({ reveal: false });
    vi.mocked(getClassesWithCategory).mockClear();

    await h.freeUp();

    expect(getClassesWithCategory).not.toHaveBeenCalled();
  });

  it('does not run again when nothing was refused', async () => {
    const h = await onAlpha();
    await h.ctl.refreshRetainingSelection({ reveal: false });
    vi.mocked(getClassesWithCategory).mockClear();

    await h.freeUp();

    expect(getClassesWithCategory).not.toHaveBeenCalled();
  });

  it('waits for the next end of a run when the next run refuses it too', async () => {
    const h = await onAlpha();
    await refreshDuringRun(h);
    sessionBusy = true;
    await h.freeUp();
    sessionBusy = false;
    vi.mocked(getClassesWithCategory).mockClear();

    await h.freeUp();

    expect(getClassesWithCategory).toHaveBeenCalledTimes(1);
  });

  it('does not run again for a session that is no longer selected', async () => {
    const h = await onAlpha();
    await refreshDuringRun(h);
    h.selectSession(2);
    vi.mocked(getClassesWithCategory).mockClear();

    await h.freeUp(1);

    expect(getClassesWithCategory).not.toHaveBeenCalled();
  });
});

describe('a click made while the Explorer waits to read again', () => {
  // Holds back the methods of `className`, keeping the session busy until they answer.
  function classClickHeldBack(className: string) {
    let answer!: () => void;
    const held = new Promise<[]>((resolve) => (answer = () => resolve([])));
    vi.mocked(getClassEnvironmentsAsync).mockImplementation(async (_s, _d, name) => {
      if (name !== className) return [];
      callsInFlight++;
      try {
        return await held;
      } finally {
        callsInFlight--;
      }
    });
    return answer;
  }

  function dictClickHeldBack() {
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    vi.mocked(getDictionaryListingAsync).mockImplementation(async () => {
      callsInFlight++;
      try {
        await held;
      } finally {
        callsInFlight--;
      }
      return gammaListing();
    });
    return answer;
  }

  // The click read the clicked class's hierarchy itself, so nothing is left to read again.
  it('keeps the hierarchy of the class clicked, and reads nothing again', async () => {
    const h = await onAlpha();
    hierarchyBusy = true;
    await reshapeAwayFromSelection(h);
    hierarchyBusy = false;
    const answer = classClickHeldBack('Beta');
    const click = h.ctl.selectClassFromTree(new ClassItem('Beta'));

    await h.freeUp();
    answer();
    await click;
    await h.freeUp();

    expect(h.ctl.state.className).toBe('Beta');
    expect(hierarchySelf(h.ctl)).toEqual(['Beta']);
    expect(quietReads).toEqual([]);
  });

  it('keeps the class details of the dictionary clicked, and reads nothing again', async () => {
    const h = await onAlpha();
    detailsBusy = true;
    await compileBeta(h);
    detailsBusy = false;
    const answer = dictClickHeldBack();
    const click = h.ctl.selectDictFromTree(new DictItem('Globals', 2));

    await h.freeUp();
    answer();
    await click;
    await h.freeUp();

    expect(h.ctl.state.dictName).toBe('Globals');
    expect(h.ctl.classHasDefinedVars('Gamma')).toBe(true);
    expect(quietReads).toEqual([]);
  });

  it('still reads again after a click the run refused', async () => {
    const h = await onAlpha();
    hierarchyBusy = true;
    await reshapeAwayFromSelection(h);
    sessionBusy = true;
    vi.mocked(getClassEnvironmentsAsync).mockImplementation(async () => {
      throw busy();
    });
    await h.ctl.selectClassFromTree(new ClassItem('Beta'));
    sessionBusy = false;
    hierarchyBusy = false;

    await h.freeUp();

    expect(h.ctl.state.className).toBe('Alpha');
    expect(quietReads).toContain('hierarchy of Alpha');
  });
});

describe('a session switch while a run holds the session', () => {
  it('selects the default dictionary once the run ends', async () => {
    const h = explorer();
    sessionBusy = true;
    h.ctl.reset();
    expect(h.ctl.state.dictName).toBeUndefined();
    sessionBusy = false;

    await h.freeUp();

    expect(h.ctl.state.dictName).toBe('UserGlobals');
  });

  it('keeps a dictionary the user selected before the run ended', async () => {
    const h = explorer();
    sessionBusy = true;
    h.ctl.reset();
    sessionBusy = false;
    await h.ctl.selectDict({ dictName: 'Globals', dictIndex: 2 });

    await h.freeUp();

    expect(h.ctl.state.dictName).toBe('Globals');
  });
});

describe('what the Explorer forgets', () => {
  it('stops waiting for the end of a run once it is disposed', async () => {
    const h = await onAlpha();
    sessionBusy = true;
    await h.ctl.refreshRetainingSelection({ reveal: false });
    sessionBusy = false;
    h.ctl.dispose();
    vi.mocked(getClassesWithCategory).mockClear();

    await h.freeUp();

    expect(getClassesWithCategory).not.toHaveBeenCalled();
  });

  it('drops what a session refused once that session logs out', async () => {
    const h = await onAlpha();
    hierarchyBusy = true;
    await reshapeAwayFromSelection(h);
    hierarchyBusy = false;
    loggedOut = true;
    await h.freeUp();
    loggedOut = false;
    sessionBusy = true;
    dictNamesShown(h.ctl);
    sessionBusy = false;

    await h.freeUp();

    expect(quietReads).toEqual([]);
    expect(h.dictRedraws()).toBe(1);
  });
});

describe('a Dictionaries pane read that fails for another reason', () => {
  it('reports the failure rather than showing an empty pane, and says nothing about a run', () => {
    const { ctl, views } = explorer();
    vi.mocked(getDictionaryNames).mockImplementation(() => {
      throw new BrowserQueryError('no access to the symbol list');
    });

    expect(() => dictNamesShown(ctl)).toThrow('no access to the symbol list');
    expect(views.dict.message).toBeUndefined();
  });
});

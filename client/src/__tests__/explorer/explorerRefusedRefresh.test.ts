import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', async (orig) => ({
  ...(await orig()),
  getDictionaryNames: vi.fn(),
  getClassesWithCategory: vi.fn(),
  getClassEnvironments: vi.fn(),
  getClassHierarchy: vi.fn(),
  classRowContents: vi.fn(),
  ...(await import('./nonBlockingClassReads.js')).nonBlockingClassReads(),
  ...(await import('./nonBlockingClassReads.js')).nonBlockingClassSelectionReads(),
  getDictionaryListingAsync: vi.fn((s: never, dict: number) =>
    import('./nonBlockingClassReads.js').then((m) =>
      m.listingOfClassesWithCategory(s, dict, { definedIvarCounts: new Map([['Alpha', 1]]) }),
    ),
  ),
}));

import { ExplorerController, ClassItem } from '../../gemstoneExplorer';
import {
  BrowserQueryError,
  getDictionaryNames,
  getClassesWithCategory,
  getClassEnvironments,
  getClassHierarchy,
  getDictionaryListingAsync,
  classRowContents,
} from '../../browserQueries';
import { GCI_ERR_OP_IN_PROGRESS } from '../../gciConstants';
import type { SessionManager, ActiveSession } from '../../sessionManager';

const busy = () => new BrowserQueryError('busy', GCI_ERR_OP_IN_PROGRESS);
let sessionBusy = false;
const unlessBusy =
  <T>(answer: () => T) =>
  () => {
    if (sessionBusy) throw busy();
    return answer();
  };

beforeEach(() => {
  vi.clearAllMocks();
  sessionBusy = false;
  vi.mocked(getDictionaryNames).mockImplementation(unlessBusy(() => ['UserGlobals']));
  vi.mocked(getClassesWithCategory).mockImplementation(
    unlessBusy(() => [{ className: 'Alpha', category: 'Kernel', hasComment: false }]),
  );
  vi.mocked(getClassEnvironments).mockImplementation(unlessBusy(() => []));
  vi.mocked(getClassHierarchy).mockImplementation(
    unlessBusy(() => [
      {
        className: 'Alpha',
        dictName: 'UserGlobals',
        kind: 'self' as const,
        binding: 'bound' as const,
      },
    ]),
  );
  vi.mocked(classRowContents).mockResolvedValue({
    instVarNames: ['a'],
    classVarNames: [],
    ivarsCanMoveDown: false,
  });
});

async function controllerOnAlpha(): Promise<ExplorerController> {
  const session = { id: 1 } as ActiveSession;
  const sessionManager = {
    getSelectedSession: () => session,
    getSession: () => session,
    // A read a run refuses is read again once the session is free; these tests stop at the refusal.
    onDidFreeSession: () => ({ dispose: () => {} }),
  } as unknown as SessionManager;
  const ctl = new ExplorerController(sessionManager);
  await ctl.selectDict({ dictName: 'UserGlobals', dictIndex: 1 });
  ctl.selectClass(new ClassItem('Alpha'), false);
  return ctl;
}

describe('refreshing while the session is busy', () => {
  it('keeps the Hierarchy pane', async () => {
    const ctl = await controllerOnAlpha();
    sessionBusy = true;

    await ctl.refreshRetainingSelection({ reveal: false });

    expect(ctl.hierarchyChildren()).toHaveLength(1);
  });

  it("keeps the class rows' expand arrows", async () => {
    const ctl = await controllerOnAlpha();
    sessionBusy = true;

    await ctl.refreshRetainingSelection({ reveal: false });

    expect(ctl.classHasDefinedVars('Alpha')).toBe(true);
  });

  it("keeps the class rows' expand arrows when only the class listing is refused", async () => {
    const ctl = await controllerOnAlpha();
    vi.mocked(getDictionaryListingAsync).mockRejectedValueOnce(busy());

    await ctl.refreshRetainingSelection({ reveal: false });

    expect(ctl.classHasDefinedVars('Alpha')).toBe(true);
  });

  it("reads an expanded class's variables again the next time it is expanded", async () => {
    const ctl = await controllerOnAlpha();
    await ctl.classRow('Alpha');
    sessionBusy = true;
    await ctl.refreshRetainingSelection({ reveal: false });
    sessionBusy = false;

    await ctl.classRow('Alpha');

    expect(classRowContents).toHaveBeenCalledTimes(2);
  });
});

describe('refreshing when the hierarchy fails for another reason', () => {
  it('empties the Hierarchy pane', async () => {
    const ctl = await controllerOnAlpha();
    vi.mocked(getClassHierarchy).mockImplementation(() => {
      throw new BrowserQueryError('no such class');
    });

    await ctl.refreshRetainingSelection({ reveal: false });

    expect(ctl.hierarchyChildren()).toEqual([]);
  });
});

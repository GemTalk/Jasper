import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', () => ({
  classRowContents: vi.fn(),
  isBusyRefusal: vi.fn(() => false),
  getClassesWithCategory: vi.fn(() => []),
  getDictionaryListingAsync: vi.fn((s: never, dict: number) =>
    import('./nonBlockingClassReads.js').then((m) => m.listingOfClassesWithCategory(s, dict)),
  ),
  getDictionaryNamesAsync: vi.fn(async () => ['UserGlobals']),
}));

import { ExplorerController, ClassItem, VarSideItem } from '../../gemstoneExplorer';
import * as queries from '../../browserQueries';
import { NbCancelledError } from '../../nbRunner';
import type { SessionManager, ActiveSession } from '../../sessionManager';

const CLASS = 'Foo';
const ROW = { instVarNames: ['count'], classVarNames: ['Registry'], ivarsCanMoveDown: true };

async function makeController(): Promise<ExplorerController> {
  const session = {} as ActiveSession;
  const sessionManager = { getSelectedSession: () => session } as unknown as SessionManager;
  const ctl = new ExplorerController(sessionManager);
  await ctl.selectDict({ dictName: 'UserGlobals', dictIndex: 1 });
  return ctl;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('what an expanded class row shows', () => {
  it('asks GemStone once for a class row and the two side rows under it', async () => {
    vi.mocked(queries.classRowContents).mockResolvedValue(ROW);
    const ctl = await makeController();

    await Promise.all([
      ctl.classProvider.getChildren(new ClassItem(CLASS, true)),
      ctl.classProvider.getChildren(new VarSideItem(CLASS, false)),
      ctl.classProvider.getChildren(new VarSideItem(CLASS, true)),
    ]);

    expect(queries.classRowContents).toHaveBeenCalledTimes(1);
  });

  it('remembers a class row once answered', async () => {
    vi.mocked(queries.classRowContents).mockResolvedValue(ROW);
    const ctl = await makeController();
    await ctl.classRow(CLASS);

    const row = await ctl.classRow(CLASS);

    expect(row).toEqual(ROW);
    expect(queries.classRowContents).toHaveBeenCalledTimes(1);
  });

  it('asks again after the class list reloads', async () => {
    vi.mocked(queries.classRowContents).mockResolvedValue(ROW);
    const ctl = await makeController();
    await ctl.classRow(CLASS);
    await ctl.selectDict({ dictName: 'UserGlobals', dictIndex: 1 });

    await ctl.classRow(CLASS);

    expect(queries.classRowContents).toHaveBeenCalledTimes(2);
  });

  it('does not keep an answer that arrives after the class list reloaded', async () => {
    const stale = Promise.withResolvers<typeof ROW>();
    vi.mocked(queries.classRowContents).mockReturnValueOnce(stale.promise).mockResolvedValue(ROW);
    const ctl = await makeController();
    const early = ctl.classRow(CLASS);
    await new Promise((resolve) => setTimeout(resolve, 0));
    // A session switch empties the class list at once; a dictionary selection reads in turn.
    ctl.reset();
    stale.resolve({ instVarNames: ['old'], classVarNames: [], ivarsCanMoveDown: false });
    await early;
    await ctl.selectDict({ dictName: 'UserGlobals', dictIndex: 1 });

    const row = await ctl.classRow(CLASS);

    expect(row).toEqual(ROW);
  });

  it("asks for another class's row only once the one before it answers", async () => {
    const first = Promise.withResolvers<typeof ROW>();
    vi.mocked(queries.classRowContents).mockReturnValueOnce(first.promise).mockResolvedValue(ROW);
    const ctl = await makeController();
    const rows = [ctl.classRow('Foo'), ctl.classRow('Bar')];
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(queries.classRowContents).toHaveBeenCalledTimes(1);

    first.resolve(ROW);
    await Promise.all(rows);

    expect(queries.classRowContents).toHaveBeenCalledTimes(2);
  });

  it('skips a row still waiting its turn when the class list reloads', async () => {
    const first = Promise.withResolvers<typeof ROW>();
    vi.mocked(queries.classRowContents).mockReturnValueOnce(first.promise).mockResolvedValue(ROW);
    const ctl = await makeController();
    const before = [ctl.classRow('Foo'), ctl.classRow('Bar')];
    await new Promise((resolve) => setTimeout(resolve, 0));
    ctl.reset();
    first.resolve(ROW);
    await Promise.all(before);
    await ctl.selectDict({ dictName: 'UserGlobals', dictIndex: 1 });

    await ctl.classRow('Bar');

    expect(vi.mocked(queries.classRowContents).mock.calls.map((call) => call[1])).toEqual([
      'Foo',
      'Bar',
    ]);
  });

  it("answers the next class's row even when the one before it failed", async () => {
    vi.mocked(queries.classRowContents)
      .mockRejectedValueOnce(new Error('compile error'))
      .mockResolvedValue(ROW);
    const ctl = await makeController();

    const [, bar] = await Promise.all([ctl.classRow('Foo'), ctl.classRow('Bar')]);

    expect(bar).toEqual(ROW);
  });

  it.each([
    [true, 'explorerIvar'],
    [false, 'explorerIvarNoSubs'],
  ])(
    'offers pushing an instance variable down only to a class with subclasses (has subclasses: %s)',
    async (ivarsCanMoveDown, contextValue) => {
      vi.mocked(queries.classRowContents).mockResolvedValue({ ...ROW, ivarsCanMoveDown });
      const ctl = await makeController();

      const ivars = await ctl.classProvider.getChildren(new VarSideItem(CLASS, false));

      expect(ivars.map((row) => row.contextValue)).toEqual([contextValue]);
    },
  );

  it('asks again for a row the user cancelled', async () => {
    vi.mocked(queries.classRowContents)
      .mockRejectedValueOnce(new NbCancelledError())
      .mockResolvedValue(ROW);
    const ctl = await makeController();
    await ctl.classRow(CLASS);

    const row = await ctl.classRow(CLASS);

    expect(row).toEqual(ROW);
    expect(queries.classRowContents).toHaveBeenCalledTimes(2);
  });

  it('asks again for a row refused because a run held the session', async () => {
    vi.mocked(queries.isBusyRefusal).mockReturnValueOnce(true);
    vi.mocked(queries.classRowContents)
      .mockRejectedValueOnce(new Error('session busy'))
      .mockResolvedValue(ROW);
    const ctl = await makeController();
    await ctl.classRow(CLASS);

    const row = await ctl.classRow(CLASS);

    expect(row).toEqual(ROW);
    expect(queries.classRowContents).toHaveBeenCalledTimes(2);
  });

  it('remembers a row that failed for any other reason', async () => {
    vi.mocked(queries.classRowContents)
      .mockRejectedValueOnce(new Error('compile error'))
      .mockResolvedValue(ROW);
    const ctl = await makeController();
    await ctl.classRow(CLASS);

    await ctl.classRow(CLASS);

    expect(queries.classRowContents).toHaveBeenCalledTimes(1);
  });
});

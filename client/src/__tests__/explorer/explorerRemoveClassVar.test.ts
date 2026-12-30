import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', () => ({
  canClassBeWritten: vi.fn(() => true),
  classRowContents: vi.fn(),
  isBusyRefusal: vi.fn(() => false),
  BrowserQueryError: class BrowserQueryError extends Error {},
  methodsAccessingClassVarAsync: vi.fn(() => []),
  deleteClassVariable: vi.fn(() => 'ok'),
  getClassesWithCategory: vi.fn(() => []),
  getClassEnvironments: vi.fn(() => []),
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

import { window, __resetConfig, __setConfig } from '../../__mocks__/vscode';
import { BrowserQueryError } from '../../browserQueries';
import { cancelDuringScan, turnComesFree, whileScanning } from './safeDeleteScanControl';
import { whenSessionFreeOrRefused } from '../../nbRunner';
import { ExplorerController } from '../../gemstoneExplorer';
import * as queries from '../../browserQueries';
import type { SessionManager, ActiveSession } from '../../sessionManager';
import type { MethodSearchResult } from '../../queries/methodSearch';

/**
 * The Explorer's Remove Class Variable action — new alongside safe delete, and the
 * counterpart to Add Class Variable. Like adding one it is lightweight: removing a class
 * variable does not reshape the class, so there is no preview panel and no refactoring
 * engine involved. The guard is the same as every other safe delete: a variable no method
 * accesses goes without a question, one that is accessed asks first.
 */

const SESSION = { id: 1 } as ActiveSession;

// `null` means "no session selected" — an explicit `undefined` would take the default.
function makeController(session: ActiveSession | null = SESSION) {
  const selected = session ?? undefined;
  const sessionManager = { getSelectedSession: () => selected } as unknown as SessionManager;
  const ctl = new ExplorerController(sessionManager);
  ctl.state.className = 'Account';
  ctl.state.dictName = 'UserGlobals';
  ctl.state.dictIndex = 1;
  const refresh = vi
    .spyOn(
      ctl as unknown as { refreshAfterClassReshape: () => Promise<boolean> },
      'refreshAfterClassReshape',
    )
    .mockResolvedValue(true);
  const reveal = vi.fn().mockResolvedValue(undefined);
  ctl.setViews({
    dict: {},
    category: {},
    klass: { reveal },
    hierarchy: {},
    method: {},
  } as never);
  return { ctl, refresh, reveal };
}

const varRow = { className: 'Account', classVarName: 'Registry' };

const accessor = (over: Partial<MethodSearchResult> = {}): MethodSearchResult => ({
  dictName: 'UserGlobals',
  className: 'Account',
  isMeta: false,
  selector: 'record',
  category: 'accessing',
  environmentId: 0,
  ...over,
});

const warn = window.showWarningMessage as ReturnType<typeof vi.fn>;
const info = window.showInformationMessage as ReturnType<typeof vi.fn>;
const error = window.showErrorMessage as ReturnType<typeof vi.fn>;
const writable = queries.canClassBeWritten as ReturnType<typeof vi.fn>;
const declared = queries.classRowContents as ReturnType<typeof vi.fn>;
const accessors = queries.methodsAccessingClassVarAsync as ReturnType<typeof vi.fn>;
const remove = queries.deleteClassVariable as ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  __resetConfig();
  writable.mockReturnValue(true);
  declared.mockResolvedValue({
    instVarNames: [],
    classVarNames: ['Registry'],
    ivarsCanMoveDown: false,
  });
  accessors.mockReturnValue([]);
  remove.mockReturnValue('ok');
});

describe('ExplorerController.removeClassVar — nothing accesses the variable', () => {
  it('removes it without asking', async () => {
    const { ctl } = makeController();

    await ctl.removeClassVar(varRow);

    expect(warn).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalledWith(SESSION, 'Account', 'Registry', 1);
  });

  it('announces the removal so it is not silent', async () => {
    const { ctl } = makeController();

    await ctl.removeClassVar(varRow);

    expect(info).toHaveBeenCalledWith(
      expect.stringContaining('Removed class variable Registry from Account'),
    );
  });

  it('refreshes the class panes afterwards', async () => {
    const { ctl, refresh } = makeController();

    await ctl.removeClassVar(varRow);

    expect(refresh).toHaveBeenCalledWith('Account');
  });

  it('lands the selection on the parent row after the variable row goes away', async () => {
    const { ctl, reveal } = makeController();

    await ctl.removeClassVar(varRow);

    expect(reveal).toHaveBeenCalledWith(
      expect.objectContaining({ className: 'Account', isMeta: true }),
      expect.anything(),
    );
  });

  it('falls back to the class when the parent row is no longer in the tree', async () => {
    // Removing the last class variable takes the side node with it, so revealing it rejects.
    const { ctl, reveal } = makeController();
    reveal.mockRejectedValueOnce(new Error('element not found')).mockResolvedValueOnce(undefined);

    await ctl.removeClassVar(varRow);

    expect(reveal).toHaveBeenCalledTimes(2);
    expect(reveal.mock.calls[1][0]).toEqual(expect.objectContaining({ className: 'Account' }));
  });

  it('survives both rows being unrevealable rather than failing the removal', async () => {
    const { ctl, reveal } = makeController();
    reveal.mockRejectedValue(new Error('element not found'));

    await expect(ctl.removeClassVar(varRow)).resolves.toBeUndefined();

    expect(info).toHaveBeenCalled();
  });
});

describe('ExplorerController.removeClassVar — methods still access the variable', () => {
  beforeEach(() => {
    accessors.mockReturnValue([accessor()]);
  });

  it('asks before removing anything', async () => {
    warn.mockResolvedValue(undefined);
    const { ctl } = makeController();

    await ctl.removeClassVar(varRow);

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Remove class variable Registry from Account'),
      expect.objectContaining({ modal: true }),
      expect.anything(),
      expect.anything(),
    );
    expect(remove).not.toHaveBeenCalled();
  });

  it('names the accessing methods in the confirmation', async () => {
    warn.mockResolvedValue(undefined);
    const { ctl } = makeController();

    await ctl.removeClassVar(varRow);

    expect(warn.mock.calls[0][1].detail).toContain('Account >> #record');
  });

  it('removes the variable when the user chooses to remove it anyway', async () => {
    warn.mockResolvedValue('Remove Anyway');
    const { ctl } = makeController();

    await ctl.removeClassVar(varRow);

    expect(remove).toHaveBeenCalledWith(SESSION, 'Account', 'Registry', 1);
  });

  it('does not refresh when the confirmation is dismissed', async () => {
    warn.mockResolvedValue(undefined);
    const { ctl, refresh } = makeController();

    await ctl.removeClassVar(varRow);

    expect(refresh).not.toHaveBeenCalled();
  });

  it('asks rather than removing unasked when the access scan fails', async () => {
    accessors.mockImplementation(() => {
      throw new Error('a SecurityError occurred');
    });
    warn.mockResolvedValue(undefined);
    const { ctl } = makeController();

    await ctl.removeClassVar(varRow);

    expect(warn).toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });
});

describe('ExplorerController.removeClassVar — guards and failures', () => {
  it('does nothing without a selected session', async () => {
    const { ctl } = makeController(null);

    await ctl.removeClassVar(varRow);

    expect(remove).not.toHaveBeenCalled();
  });

  it('refuses a class that cannot be modified in this repository', async () => {
    writable.mockReturnValue(false);
    const { ctl } = makeController();

    await ctl.removeClassVar(varRow);

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('cannot be modified'));
    expect(remove).not.toHaveBeenCalled();
  });

  it('refuses a variable the class inherits rather than declares', async () => {
    declared.mockResolvedValue({
      instVarNames: [],
      classVarNames: ['SomethingElse'],
      ivarsCanMoveDown: false,
    });
    const { ctl } = makeController();

    await ctl.removeClassVar(varRow);

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('is not declared in Account'));
    expect(remove).not.toHaveBeenCalled();
  });

  it('surfaces a failure status and does not refresh', async () => {
    remove.mockReturnValue('no-class');
    const { ctl, refresh } = makeController();

    await ctl.removeClassVar(varRow);

    expect(error).toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('surfaces a raised error and does not refresh', async () => {
    remove.mockImplementation(() => {
      throw new Error('a SecurityError occurred');
    });
    const { ctl, refresh } = makeController();

    await ctl.removeClassVar(varRow);

    expect(error).toHaveBeenCalledWith(expect.stringContaining('a SecurityError'));
    expect(refresh).not.toHaveBeenCalled();
  });

  it('does not announce a removal that failed', async () => {
    remove.mockReturnValue('no-class');
    const { ctl } = makeController();

    await ctl.removeClassVar(varRow);

    expect(info).not.toHaveBeenCalled();
  });
});

// The scan is capped per query, server-side, and the client cannot tell a full page from an
// exact answer — so at the cap the count has to read as a floor. Every delete kind wires the
// cap through from its own scan, and each needs its own test: the wiring is per call site, so
// one kind getting it right says nothing about the other three.
describe('ExplorerController.removeClassVar — reporting a scan that came back full', () => {
  const CAP = 500;
  const fullPage = () =>
    Array.from({ length: CAP }, (_, i) => accessor({ className: `C${i}`, selector: 'usesIt' }));

  it('states the count as a floor and says the list is incomplete', async () => {
    accessors.mockReturnValue(fullPage());
    warn.mockResolvedValue(undefined);
    const { ctl } = makeController();

    await ctl.removeClassVar(varRow);

    const detail = warn.mock.calls[0][1].detail as string;
    expect(detail).toContain(`At least ${CAP} methods still reference it`);
    expect(detail).toContain('not complete');
  });

  it('states a short count plainly, with no hedge', async () => {
    accessors.mockReturnValue([accessor()]);
    warn.mockResolvedValue(undefined);
    const { ctl } = makeController();

    await ctl.removeClassVar(varRow);

    const detail = warn.mock.calls[0][1].detail as string;
    expect(detail).toContain('1 method still references it:');
    expect(detail).not.toContain('At least');
    expect(detail).not.toContain('not complete');
  });
});

// The scan runs without blocking the editor, so the user can cancel it, and can go on working
// in the Explorer while it runs.
describe('ExplorerController.removeClassVar — while the access scan runs', () => {
  it('shows the scan under a notification the user can cancel', async () => {
    const { ctl } = makeController();

    await ctl.removeClassVar(varRow);

    expect(window.withProgress).toHaveBeenCalledWith(
      expect.objectContaining({ cancellable: true }),
      expect.any(Function),
    );
  });

  it('removes nothing and asks nothing when the scan is cancelled', async () => {
    cancelDuringScan(accessors);
    const { ctl, refresh } = makeController();

    await ctl.removeClassVar(varRow);

    expect(remove).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('asks each environment in turn, and no more once the scan is cancelled', async () => {
    __setConfig('gemstone', 'maxEnvironment', 2);
    cancelDuringScan(accessors);
    const { ctl } = makeController();

    await ctl.removeClassVar(varRow);

    expect(accessors).toHaveBeenCalledTimes(1);
    expect(accessors.mock.calls[0][4]).toBe(0);
  });

  it('finds what every environment reports, each keeping its environment', async () => {
    __setConfig('gemstone', 'maxEnvironment', 1);
    vi.mocked(queries.methodsAccessingClassVarAsync).mockImplementation((_s, _c, _v, _d, env = 0) =>
      Promise.resolve([accessor({ selector: `inEnv${env}`, environmentId: env })]),
    );
    warn.mockResolvedValue(undefined);
    const { ctl } = makeController();

    await ctl.removeClassVar(varRow);

    const detail = warn.mock.calls[0][1].detail as string;
    expect(detail).toContain('inEnv0');
    expect(detail).toContain('inEnv1');
  });

  it("hands the notification's Cancel to the query, so Cancel stops the one running", async () => {
    const progressToken = { isCancellationRequested: false, onCancellationRequested: vi.fn() };
    vi.mocked(window.withProgress).mockImplementationOnce((_opts, task) =>
      task({ report: vi.fn() }, progressToken),
    );
    const { ctl } = makeController();

    await ctl.removeClassVar(varRow);

    expect(accessors.mock.calls[0][5]).toBe(progressToken);
  });

  it('says which environment it is searching when there is more than one', async () => {
    __setConfig('gemstone', 'maxEnvironment', 1);
    const report = vi.fn();
    vi.mocked(window.withProgress).mockImplementationOnce((_opts, task) =>
      task(
        { report },
        {
          isCancellationRequested: false,
          onCancellationRequested: vi.fn(),
        },
      ),
    );
    const { ctl } = makeController();

    await ctl.removeClassVar(varRow);

    expect(report.mock.calls.map(([r]) => (r as { message: string }).message)).toEqual([
      'environment 0',
      'environment 1',
    ]);
  });

  it('asks rather than removing unasked when the session refuses the scan as busy', async () => {
    accessors.mockRejectedValue(new BrowserQueryError('The session is busy.'));
    warn.mockResolvedValue(undefined);
    const { ctl } = makeController();

    await ctl.removeClassVar(varRow);

    expect(warn).toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('removes the variable from the dictionary it scanned, even if the Explorer moved on', async () => {
    const { ctl } = makeController();
    whileScanning(accessors, () => {
      ctl.state.dictIndex = 7;
      ctl.state.className = 'Other';
    });

    await ctl.removeClassVar(varRow);

    expect(remove).toHaveBeenCalledWith(SESSION, 'Account', 'Registry', 1);
  });
});

// While the search runs the user can go on working: click elsewhere, or click the trash again.
describe('ExplorerController.removeClassVar — what the user did during the search', () => {
  it('leaves the Explorer on the class the user moved to, instead of jumping back', async () => {
    const { ctl, refresh, reveal } = makeController();
    whileScanning(accessors, () => {
      ctl.state.className = 'Order';
    });

    await ctl.removeClassVar(varRow);

    expect(remove).toHaveBeenCalledWith(SESSION, 'Account', 'Registry', 1);
    expect(refresh).not.toHaveBeenCalled();
    expect(reveal).not.toHaveBeenCalled();
  });

  it('starts removing a second class variable only once the first removal is done', async () => {
    declared.mockResolvedValue({
      instVarNames: [],
      classVarNames: ['Registry', 'Count'],
      ivarsCanMoveDown: false,
    });
    const { ctl } = makeController();
    let finish: (rows: MethodSearchResult[]) => void = () => {};
    vi.mocked(queries.methodsAccessingClassVarAsync).mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    );

    const first = ctl.removeClassVar(varRow);
    await vi.waitFor(() => expect(accessors).toHaveBeenCalledTimes(1));
    const second = ctl.removeClassVar({ className: 'Account', classVarName: 'Count' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(accessors).toHaveBeenCalledTimes(1);
    finish([]);
    await Promise.all([first, second]);

    expect(remove).toHaveBeenCalledTimes(2);
  });

  it('removes a waiting variable on the session it was clicked in, even if the user switched session while it waited', async () => {
    // The other session's Account declares neither, so a check made there would refuse.
    vi.mocked(queries.classRowContents).mockImplementation((s) =>
      Promise.resolve({
        instVarNames: [],
        classVarNames: s === SESSION ? ['Registry', 'Count'] : [],
        ivarsCanMoveDown: false,
      }),
    );
    let selected: ActiveSession = SESSION;
    const ctl = new ExplorerController({
      getSelectedSession: () => selected,
    } as unknown as SessionManager);
    ctl.state.className = 'Account';
    ctl.state.dictName = 'UserGlobals';
    ctl.state.dictIndex = 1;
    vi.spyOn(
      ctl as unknown as { refreshAfterClassReshape: () => Promise<boolean> },
      'refreshAfterClassReshape',
    ).mockResolvedValue(true);
    let finish: (rows: MethodSearchResult[]) => void = () => {};
    vi.mocked(queries.methodsAccessingClassVarAsync).mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    );

    const first = ctl.removeClassVar(varRow);
    await vi.waitFor(() => expect(accessors).toHaveBeenCalledTimes(1));
    const second = ctl.removeClassVar({ className: 'Account', classVarName: 'Count' });
    selected = { id: 2 } as ActiveSession;
    ctl.reset();
    ctl.state.className = 'Account';
    ctl.state.dictIndex = 4;
    finish([]);
    await Promise.all([first, second]);

    expect(remove).toHaveBeenLastCalledWith(SESSION, 'Account', 'Count', 1);
    expect(window.showWarningMessage).not.toHaveBeenCalledWith(
      expect.stringContaining('is not declared'),
    );
  });

  it('removes the variable once, however often its trash is clicked during the search', async () => {
    const { ctl } = makeController();
    let finish: (rows: MethodSearchResult[]) => void = () => {};
    vi.mocked(queries.methodsAccessingClassVarAsync).mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    );

    const first = ctl.removeClassVar(varRow);
    await vi.waitFor(() => expect(accessors).toHaveBeenCalled());
    await ctl.removeClassVar(varRow);
    finish([]);
    await first;

    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('waits for the reads queued during the search before removing', async () => {
    let letWrite: () => void = () => {};
    turnComesFree();
    vi.mocked(whenSessionFreeOrRefused).mockImplementationOnce(
      (_session, write) =>
        new Promise((resolve) => (letWrite = () => resolve({ started: true, value: write() }))),
    );
    const { ctl } = makeController();

    const removal = ctl.removeClassVar(varRow);
    await vi.waitFor(() => expect(whenSessionFreeOrRefused).toHaveBeenCalled());
    expect(remove).not.toHaveBeenCalled();
    letWrite();
    await removal;

    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('checks and removes nothing, and says so, when a run holds the session as its turn comes', async () => {
    vi.mocked(whenSessionFreeOrRefused).mockResolvedValueOnce({ started: false });
    const { ctl } = makeController();

    await ctl.removeClassVar(varRow);

    expect(writable).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(window.showWarningMessage).toHaveBeenCalledWith(
      'The class variable Registry from Account was not removed: a run is still going on this session. Try again once it ends.',
    );
  });

  it('removes nothing, and says so, when those reads keep the session busy', async () => {
    turnComesFree();
    vi.mocked(whenSessionFreeOrRefused).mockResolvedValueOnce({ started: false });
    const { ctl, refresh } = makeController();

    await ctl.removeClassVar(varRow);

    expect(remove).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('was not removed'),
    );
  });

  it('checks and removes in the dictionary it started on, even if the Explorer moved while the class row loaded', async () => {
    const { ctl } = makeController();
    vi.mocked(queries.classRowContents).mockImplementationOnce(() => {
      ctl.state.dictIndex = 7;
      return Promise.resolve({
        instVarNames: [],
        classVarNames: ['Registry'],
        ivarsCanMoveDown: false,
      });
    });

    await ctl.removeClassVar(varRow);

    expect(writable).toHaveBeenCalledWith(SESSION, 'Account', 1);
    expect(accessors.mock.calls[0][3]).toBe(1);
    expect(remove).toHaveBeenCalledWith(SESSION, 'Account', 'Registry', 1);
  });
});

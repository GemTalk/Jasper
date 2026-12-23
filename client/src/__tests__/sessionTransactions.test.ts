import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../gciLog', () => ({ logError: vi.fn(), logInfo: vi.fn() }));

import { logError } from '../gciLog';
import { onDidChangeMethods } from '../methodsChanged';
import {
  createSessionTransactions,
  refreshAroundExport,
  resyncExportFolder,
} from '../sessionTransactions';
import {
  _resetAutoCommitStateForTests,
  getAutoCommitStatus,
  registerSessionAutoCommit,
  setAutoCommitStatus,
} from '../autoCommit/autoCommitState';
import { fakeActiveSession } from './fakeActiveSession';

const session = fakeActiveSession({ id: 3, gci: {}, handle: {}, stoneVersion: '3.7.4' });
const OK = { success: true, err: { number: 0, message: '' } };
const REFUSED = { success: false, err: { number: 0, message: '' } };
const NOT_IN_TRANSACTION = {
  success: false,
  err: { number: 2030, message: 'not in a transaction' },
};

function setUp() {
  const steps: string[] = [];
  const sessionManager = {
    abort: vi.fn((_id: number) => (steps.push('abort'), OK)),
    commit: vi.fn((_id: number) => (steps.push('commit'), OK)),
  };
  const refreshAfterAbort = vi.fn(async () => void steps.push('refresh after abort'));
  const refreshAfterCommit = vi.fn(async () => void steps.push('refresh after commit'));
  const transactions = createSessionTransactions({
    sessionManager,
    refreshAfterAbort,
    refreshAfterCommit,
  });
  return { steps, sessionManager, refreshAfterAbort, refreshAfterCommit, transactions };
}

// The one abort and commit behind every surface: the session row, the Explorer toolbar, the
// Command Palette and an MCP agent all end a transaction, and leave Jasper, the same way.
describe('ending a session transaction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetAutoCommitStateForTests();
  });

  it('an abort that lands refreshes Jasper for the discarded changes', async () => {
    const { steps, sessionManager, transactions } = setUp();

    const result = await transactions.abort(session);

    expect(result).toEqual(OK);
    expect(sessionManager.abort).toHaveBeenCalledWith(3);
    expect(steps).toEqual(['abort', 'refresh after abort']);
  });

  it('a commit that lands refreshes Jasper for the new view', async () => {
    const { steps, sessionManager, transactions } = setUp();

    const result = await transactions.commit(session);

    expect(result).toEqual(OK);
    expect(sessionManager.commit).toHaveBeenCalledWith(3);
    expect(steps).toEqual(['commit', 'refresh after commit']);
  });

  it('an abort that fails refreshes nothing', async () => {
    const { steps, sessionManager, transactions } = setUp();
    sessionManager.abort.mockReturnValue(NOT_IN_TRANSACTION);

    const result = await transactions.abort(session);

    expect(result).toEqual(NOT_IN_TRANSACTION);
    expect(steps).toEqual([]);
  });

  it('a refused commit refreshes nothing', async () => {
    const { steps, sessionManager, transactions } = setUp();
    sessionManager.commit.mockReturnValue(REFUSED);

    const result = await transactions.commit(session);

    expect(result).toEqual(REFUSED);
    expect(steps).toEqual([]);
  });

  it.each([
    ['a commit', 'commit'],
    ['an abort', 'abort'],
  ] as const)(
    '%s that lands tells the senders and implementors counts they may be out of date',
    async (_name, action) => {
      const { transactions } = setUp();
      const methodsChanged = vi.fn();
      const subscription = onDidChangeMethods(methodsChanged);

      await transactions[action](session);
      subscription.dispose();

      expect(methodsChanged).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['a commit', 'commit'],
    ['an abort', 'abort'],
  ] as const)(
    '%s that fails leaves the senders and implementors counts alone',
    async (_name, action) => {
      const { sessionManager, transactions } = setUp();
      sessionManager[action].mockReturnValue(REFUSED);
      const methodsChanged = vi.fn();
      const subscription = onDidChangeMethods(methodsChanged);

      await transactions[action](session);
      subscription.dispose();

      expect(methodsChanged).not.toHaveBeenCalled();
    },
  );

  it('a commit that lands resumes a failed auto-commit', async () => {
    const { transactions } = setUp();
    registerSessionAutoCommit(3, true);
    setAutoCommitStatus(3, 'failed');

    await transactions.commit(session);

    expect(getAutoCommitStatus(3)).toBe('on');
  });

  it('an abort that lands resumes a failed auto-commit', async () => {
    const { transactions } = setUp();
    registerSessionAutoCommit(3, true);
    setAutoCommitStatus(3, 'failed');

    await transactions.abort(session);

    expect(getAutoCommitStatus(3)).toBe('on');
  });

  it('a refused commit leaves a failed auto-commit failed', async () => {
    const { sessionManager, transactions } = setUp();
    sessionManager.commit.mockReturnValue(REFUSED);
    registerSessionAutoCommit(3, true);
    setAutoCommitStatus(3, 'failed');

    await transactions.commit(session);

    expect(getAutoCommitStatus(3)).toBe('failed');
  });

  // The buttons announce success before the refresh, which can take a while (it rewrites the
  // export folder), rather than after it.
  it.each(['abort', 'commit'] as const)(
    'a landed %s is reported before Jasper refreshes',
    async (action) => {
      const { steps, transactions } = setUp();

      await transactions[action](session, () => steps.push('reported'));

      expect(steps).toEqual([action, 'reported', `refresh after ${action}`]);
    },
  );

  it('a failed abort or commit is not reported as landed', async () => {
    const { sessionManager, transactions } = setUp();
    sessionManager.abort.mockReturnValue(NOT_IN_TRANSACTION);
    sessionManager.commit.mockReturnValue(REFUSED);
    const landed = vi.fn();

    await transactions.abort(session, landed);
    await transactions.commit(session, landed);

    expect(landed).not.toHaveBeenCalled();
  });

  // The transaction has already moved and cannot be moved back, so the caller must not be told
  // it failed: the buttons would follow their success toast with a failure one, and an agent
  // would be told its abort did not happen.
  it.each(['abort', 'commit'] as const)(
    'a %s that lands still answers success when the refresh fails, and logs why',
    async (action) => {
      const { refreshAfterAbort, refreshAfterCommit, transactions } = setUp();
      const refresh = action === 'abort' ? refreshAfterAbort : refreshAfterCommit;
      refresh.mockRejectedValueOnce(new Error('export folder is read-only'));

      const result = await transactions[action](session);

      expect(result).toEqual(OK);
      expect(logError).toHaveBeenCalledWith(
        3,
        expect.stringContaining('export folder is read-only'),
      );
    },
  );

  it.each(['abort', 'commit'] as const)(
    'a %s that lands still refreshes, and answers success, when reporting it fails',
    async (action) => {
      const { steps, transactions } = setUp();

      const result = await transactions[action](session, () => {
        throw new Error('no window to show it in');
      });

      expect(result).toEqual(OK);
      expect(steps).toEqual([action, `refresh after ${action}`]);
      expect(logError).toHaveBeenCalledWith(3, expect.stringContaining('no window to show it in'));
    },
  );

  it('a session that has gone is an error, and nothing is refreshed', async () => {
    const { steps, sessionManager, transactions } = setUp();
    sessionManager.abort.mockImplementation(() => {
      throw new Error('Session not found');
    });

    await expect(transactions.abort(session)).rejects.toThrow('Session not found');
    expect(steps).toEqual([]);
  });
});

// The export folder is rewritten first after a commit or abort; the undo list and the open
// editors come after it, so a resync that fails must not stop them.
describe('rewriting the export folder after the view moves', () => {
  beforeEach(() => vi.clearAllMocks());

  it('a resync that fails is logged, and the caller goes on', async () => {
    const exportManager = { refreshSession: vi.fn(() => Promise.reject(new Error('disk full'))) };

    await expect(resyncExportFolder(exportManager, session, true)).resolves.toBeUndefined();

    expect(logError).toHaveBeenCalledWith(3, 'Could not refresh the export folder: disk full');
  });

  it('a caller that waits goes on only once the folder is rewritten', async () => {
    let finish!: () => void;
    const exportManager = {
      refreshSession: vi.fn(() => new Promise<void>((resolve) => (finish = resolve))),
    };
    let done = false;

    const resynced = resyncExportFolder(exportManager, session, true).then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    finish();
    await resynced;

    expect(done).toBe(true);
    expect(exportManager.refreshSession).toHaveBeenCalledWith(session);
  });

  it('a caller that does not wait goes on at once, and a later failure is still logged', async () => {
    let fail!: (e: Error) => void;
    const exportManager = {
      refreshSession: vi.fn(() => new Promise<void>((_resolve, reject) => (fail = reject))),
    };

    await resyncExportFolder(exportManager, session, false);
    fail(new Error('disk full'));
    await new Promise((r) => setTimeout(r, 0));

    expect(logError).toHaveBeenCalledWith(3, 'Could not refresh the export folder: disk full');
  });
});

describe('refreshing the views after the view moves', () => {
  beforeEach(() => vi.mocked(logError).mockClear());

  function exportManagerThatRecords(steps: string[]) {
    let finish!: () => void;
    const exportManager = {
      refreshSession: vi.fn(() => {
        steps.push('export folder');
        return new Promise<void>((resolve) => (finish = resolve));
      }),
    };
    return { exportManager, finish: () => finish() };
  }

  it.each([
    ['a caller that waits for the folder', true],
    ["an agent's abort, which doesn't", false],
  ])(
    'refreshes the views that read the stone before the folder is rewritten (%s)',
    async (_who, wait) => {
      const steps: string[] = [];
      const { exportManager, finish } = exportManagerThatRecords(steps);
      let editorsResynced!: () => void;

      const refreshed = refreshAroundExport(
        exportManager,
        session,
        wait,
        async () => {
          steps.push('stone views started');
          await new Promise<void>((resolve) => (editorsResynced = resolve));
          steps.push('stone views done');
        },
        () => steps.push('mirror views'),
      );
      await vi.waitFor(() => expect(steps).toContain('stone views started'));
      expect(exportManager.refreshSession).not.toHaveBeenCalled();
      editorsResynced();
      await vi.waitFor(() => expect(steps).toContain('export folder'));
      finish();
      await refreshed;

      expect(steps.slice(0, 3)).toEqual([
        'stone views started',
        'stone views done',
        'export folder',
      ]);
    },
  );

  it('refreshes the views built from the folder only once it is rewritten, when the caller waits', async () => {
    const steps: string[] = [];
    const { exportManager, finish } = exportManagerThatRecords(steps);

    const refreshed = refreshAroundExport(
      exportManager,
      session,
      true,
      async () => {},
      () => steps.push('mirror views'),
    );
    await vi.waitFor(() => expect(steps).toContain('export folder'));
    expect(steps).not.toContain('mirror views');
    finish();
    await refreshed;

    expect(steps).toEqual(['export folder', 'mirror views']);
  });

  it('logs a failure refreshing the views built from the folder, rather than throwing it', async () => {
    const exportManager = { refreshSession: vi.fn(() => Promise.resolve()) };

    await expect(
      refreshAroundExport(
        exportManager,
        session,
        true,
        async () => {},
        () => {
          throw new Error('view gone');
        },
      ),
    ).resolves.toBeUndefined();

    expect(logError).toHaveBeenCalledWith(
      3,
      'Could not refresh the views built from the export folder: view gone',
    );
  });
});

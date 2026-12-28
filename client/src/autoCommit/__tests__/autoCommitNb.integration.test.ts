import { describe, it, expect, afterEach, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import { useIntegrationTest } from '../../__tests__/useIntegrationTest';
import { testActiveSession } from '../../__tests__/testActiveSession';
import { GciLibrary } from '../../gciLibrary';
import type { ActiveSession } from '../../sessionManager';
import {
  executeFetchString,
  executeFetchStringNb,
  queuedNbQueryExecutorUsing,
} from '../../browserQueries';
import { setTransactionMode } from '../../queries/transactionMode';
import {
  _resetAutoCommitStateForTests,
  getAutoCommitStatus,
  registerSessionAutoCommit,
} from '../autoCommitState';
import {
  _resetOwedCommitsForTests,
  autoCommitAfterWriteNb,
  setAutoCommitFailureHandler,
} from '../autoCommitRunner';

/**
 * Auto-commit made without blocking, against a live stone: what the commit's own Smalltalk
 * answers in each case, read the way production reads it. The harness forbids commits, so a
 * successful one is left to the unit tests.
 */
describe('auto-commit without blocking (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((ctx) => {
    gci = ctx.gciLibrary;
    handle = ctx.session;
  });

  const session = (): ActiveSession => testActiveSession(gci, handle);
  const committing = (s: ActiveSession) => queuedNbQueryExecutorUsing(s, 'GemStone: Committing…');

  afterEach(() => {
    setTransactionMode((code) => executeFetchString(session(), code), 'autoBegin');
    setAutoCommitFailureHandler(undefined);
    _resetAutoCommitStateForTests();
    _resetOwedCommitsForTests();
  });

  it("reports an error the commit raises as a refusal, in GemStone's words", async () => {
    // The harness disables commits on its sessions, which makes every commit raise error 2249:
    // a real raised error, though never a successful commit (the unit tests cover that).
    const s = session();
    registerSessionAutoCommit(s.id, true);
    const failure = vi.fn();
    setAutoCommitFailureHandler(failure);

    expect(await autoCommitAfterWriteNb(s, 'Inspector value edit', committing(s))).toBe('failed');
    expect(getAutoCommitStatus(s.id)).toBe('failed');
    expect(failure.mock.calls[0].slice(1)).toEqual([
      expect.stringMatching(/integration tests must not commit/),
      'refused',
    ]);
  });

  it('turns auto-commit off when the session is outside a transaction', async () => {
    const s = session();
    setTransactionMode((code) => executeFetchString(s, code), 'manualBegin');
    registerSessionAutoCommit(s.id, true);
    const failure = vi.fn();
    setAutoCommitFailureHandler(failure);

    expect(await autoCommitAfterWriteNb(s, 'Inspector value edit', committing(s))).toBe('failed');
    expect(getAutoCommitStatus(s.id)).toBe('off');
    expect(failure.mock.calls[0][2]).toBe('notInTransaction');
  });

  it('is not made to wait while a run holds the session, so it never commits the run, and tries again once the run ends', async () => {
    const s = session();
    registerSessionAutoCommit(s.id, true);
    const failure = vi.fn();
    setAutoCommitFailureHandler(failure);
    const userRun = executeFetchStringNb(
      s,
      'Execute It',
      "(Delay forSeconds: 1) wait. 'done'",
      undefined,
      true,
    );

    const outcome = await autoCommitAfterWriteNb(s, 'Inspector value edit', committing(s));
    expect(outcome).toBe('deferred');
    expect(getAutoCommitStatus(s.id)).toBe('on');
    expect(failure).not.toHaveBeenCalled();
    await userRun;

    // The retry reaches the stone only now; the harness refuses every commit, so it says so.
    await vi.waitFor(() => expect(failure).toHaveBeenCalled(), { timeout: 5000 });
    expect(failure.mock.calls[0][1]).toMatch(/must not commit/);
    expect(failure.mock.calls[0][2]).toBe('refused');
  });
});

import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import { ActiveSession } from '../activeSession';
import type { GciLibrary } from '../gciLibrary';
import { OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL } from '../gciConstants';
import {
  ensureSessionFree,
  forgetSession,
  isRunning,
  NbSessionBusyError,
  runNbCall,
  stoppedRunHolds,
} from '../nbRunner';
import { testActiveSession } from './testActiveSession';
import { useIntegrationTest } from './useIntegrationTest';
import { forceStopSupport } from './forceStopSupport';

/** The SmallInteger 7, as GemStone answers it. */
const OOP_SEVEN = (7n << 3n) | 2n;

describe('a stopped run holds only its own login (integration)', () => {
  let gci: GciLibrary;
  let harnessHandle: unknown;
  let session: ActiveSession;

  useIntegrationTest(
    (testContext) => {
      gci = testContext.gciLibrary;
      harnessHandle = testContext.session;
      session = testActiveSession(gci, harnessHandle);
    },
    { sessions: 3 },
  );

  const { armedSession, stopAndAbandon, loopUntilFinished } = forceStopSupport(() => session);

  /** Another `ActiveSession` on the login `connection` names, carrying `id`. */
  const wrap = (id: number, connection: object, like: ActiveSession) =>
    new ActiveSession(id, gci, connection, like.login, like.stoneVersion);

  /** A login with a stopped run on it that ignores the stop until the test ends. */
  async function heldLogin(): Promise<ActiveSession> {
    const held = armedSession();
    await stopAndAbandon(held, { loop: loopUntilFinished(held).loop, catching: 'Break' });
    return held;
  }

  /** `(3 + 4)` run through the runner on `on`, answering the result's OOP. */
  function addThroughRunner(on: ActiveSession): Promise<bigint> {
    return runNbCall(
      on,
      () => on.GciTsNbExecute('3 + 4', OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL, 0, 0),
      () => on.GciTsNbResult().result,
      { suppressNotification: true },
    );
  }

  it('gives every wrap of one login the same connection, and another login a different one', () => {
    const own = armedSession();

    expect(session.connection).toBe(harnessHandle);
    expect(testActiveSession(gci, harnessHandle).connection).toBe(session.connection);
    expect(own.connection).not.toBe(session.connection);
  });

  it('lets a call run at once on another login that has the same id', async () => {
    const held = await heldLogin();
    const other = armedSession();
    const sameId = wrap(held.id, other.connection, other);

    expect(stoppedRunHolds(sameId)).toBe(false);
    expect(isRunning(sameId)).toBe(false);
    expect(() => ensureSessionFree(sameId)).not.toThrow();
    await expect(addThroughRunner(sameId)).resolves.toBe(OOP_SEVEN);
    expect(stoppedRunHolds(held)).toBe(true);
  }, 40_000);

  it('refuses a call made through a second wrap of the held login, before it reaches GemStone', async () => {
    const held = await heldLogin();
    const twin = wrap(held.id, held.connection, held);
    const execute = vi.spyOn(twin, 'GciTsNbExecute');

    expect(stoppedRunHolds(twin)).toBe(true);
    expect(() => ensureSessionFree(twin)).toThrow(NbSessionBusyError);
    await expect(addThroughRunner(twin)).rejects.toBeInstanceOf(NbSessionBusyError);
    expect(execute).not.toHaveBeenCalled();
  }, 40_000);

  it('keeps holding the login when another login with the same id is forgotten at its logout', async () => {
    const held = await heldLogin();
    const other = armedSession();

    forgetSession(wrap(held.id, other.connection, other));

    // Through a second wrap, which knows of the run only from the runner: `held`
    // itself also counts the call it started.
    expect(stoppedRunHolds(wrap(held.id, held.connection, held))).toBe(true);
  }, 40_000);
});

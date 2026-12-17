import { describe, it, expect, onTestFinished, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import type { ActiveSession } from '../activeSession';
import {
  GCI_ERR_OP_IN_PROGRESS,
  GS_ERR_HALT,
  OOP_CLASS_UTF8,
  OOP_ILLEGAL,
  OOP_NIL,
} from '../gciConstants';
import { pollNbResultReady, runNbCall } from '../nbRunner';
import { GciLibraryError } from '../gciLibraryError';
import { testActiveSession } from './testActiveSession';
import { useIntegrationTest } from './useIntegrationTest';
import { endGemAfterTest, waitUntilOffTheStone, waitUntilSinceLogin } from './leftoverGem';
import { reportedSerialOf } from './sessionGateClient';

/**
 * Each call below would hand a freed native session to the GCI library if it
 * got that far, which is undefined behavior: the 3.7.x GciTsNbPoll and the
 * 3.6.2 GciTsNbResult crash the process. Passing means the session refused
 * the call before reaching the library.
 */
describe('a logged-out session (integration)', () => {
  let session: ActiveSession;

  useIntegrationTest(
    (testContext) => {
      session = testActiveSession(testContext.gciLibrary, testContext.session);
    },
    { sessions: 4 },
  );

  function transientSession(): ActiveSession {
    const { session: transient, err } = session.transientLogin(session.login);
    if (!transient) throw new Error(`Transient login failed: ${err.message}`);
    return transient;
  }

  function loggedOutSession(): ActiveSession {
    const transient = transientSession();
    transient.logout();
    return transient;
  }

  const loggedOutError = 'The GemStone session is logged out.';

  it('refuses a raw GCI call', () => {
    const loggedOut = loggedOutSession();

    expect(() => loggedOut.GciTsFetchSize(1n)).toThrow(loggedOutError);
  });

  it('refuses to collect a non-blocking result', () => {
    const loggedOut = loggedOutSession();

    expect(() => loggedOut.GciTsNbResult()).toThrow(loggedOutError);
  });

  it('refuses to poll for a non-blocking result', () => {
    const loggedOut = loggedOutSession();

    expect(() => loggedOut.GciTsNbPoll(0)).toThrow(loggedOutError);
  });

  it('refuses to evaluate code', () => {
    const loggedOut = loggedOutSession();

    expect(() => loggedOut.executeAndFetchString('3 + 4')).toThrow(loggedOutError);
  });

  it('refuses calls once a gem the stone already stopped is logged out', async () => {
    const stopped = transientSession();
    endGemAfterTest(() => session, stopped);
    const loggedInAt = Date.now();
    const id = stopped.executeAndFetchString('System session printString');
    const serial = reportedSerialOf(stopped);
    // A gem stopped just after it logs in sometimes misses the stop and stays on the stone,
    // failing this test (#852). It looks like a GemStone 3.6.x bug, never seen on 3.7.x, but the wait
    // applies to every version. Stops sent 250 ms or more after login never got stuck in CI, so stop no sooner
    // than 1 s after login.
    await waitUntilSinceLogin(loggedInAt, 1_000);
    session.executeAndFetchString(`System stopSession: ${id}. 'ok'`);
    // The stone deregisters the stopped gem asynchronously: about half a second on
    // CI, but a loaded runner has taken past 4s. 15s stays inside the test's own 20s:
    // past that, vitest's timeout would fire first and hide the diagnostic the wait throws.
    await waitUntilOffTheStone(session, serial, 15_000);
    // Succeeds, since it doesn't wait for the gem; the session must still refuse
    // every call afterwards.
    stopped.logout();

    expect(() => stopped.GciTsFetchSize(1n)).toThrow(loggedOutError);
  }, 20_000);

  it('refuses a second logout', () => {
    const loggedOut = loggedOutSession();

    expect(() => loggedOut.logout()).toThrow(loggedOutError);
  });

  it('rejects a non-blocking call that is outstanding when the session logs out', async () => {
    const transient = transientSession();
    let started = false;
    const runningCall = runNbCall(
      transient,
      // Shorter than the test's 5s timeout, so a call the logout fails to settle
      // resolves and fails the assertion instead of timing the test out.
      () =>
        transient.GciTsNbExecute(
          '(Delay forSeconds: 3) wait',
          OOP_CLASS_UTF8,
          OOP_ILLEGAL,
          OOP_NIL,
          0,
          0,
        ),
      () => transient.GciTsNbResult(),
      {
        suppressNotification: true,
        onStart: () => {
          started = true;
        },
      },
    );
    // A logout the session refuses leaves it alive, so cleanup can't trust that
    // the logout below took effect.
    onTestFinished(async () => {
      await runningCall.catch(() => {});
      try {
        transient.logout();
      } catch (e) {
        if (!(e instanceof Error && e.message === loggedOutError)) throw e;
      }
    });
    // A logout that lands before the call starts would reject it with the same
    // error, passing without ever covering an outstanding call.
    expect(started).toBe(true);

    transient.logout();

    await expect(runningCall).rejects.toThrow(loggedOutError);
  });
});

describe('logging out never waits for the gem (integration)', () => {
  let session: ActiveSession;

  useIntegrationTest(
    (testContext) => {
      session = testActiveSession(testContext.gciLibrary, testContext.session);
    },
    { sessions: 4 },
  );

  const expectOffTheStone = (serial: string): Promise<void> =>
    waitUntilOffTheStone(session, serial, 30_000);

  function transientWithSerial(): { transient: ActiveSession; serial: string } {
    const { session: transient, err } = session.transientLogin(session.login);
    if (!transient) throw new Error(`Transient login failed: ${err.message}`);
    const serial = reportedSerialOf(transient);
    // Ends a gem the test leaves behind, so a failure can't strand it.
    endGemAfterTest(() => session, transient);
    return { transient, serial };
  }

  it('returns at once while a run that ignores stops is going, and the gem leaves', async () => {
    const { transient, serial } = transientWithSerial();
    const loggedInAt = Date.now();
    const runningCall = runNbCall(
      transient,
      () =>
        transient.GciTsNbExecute(
          '[[true] whileTrue: [nil]] on: Break do: [:e | e resume]',
          OOP_CLASS_UTF8,
          OOP_ILLEGAL,
          OOP_NIL,
          0,
          0,
        ),
      () => transient.GciTsNbResult(),
      { suppressNotification: true },
    );
    runningCall.catch(() => {});
    // A busy gem logged out just after it logs in sometimes never reads the logout and keeps
    // running, failing this test (#963). Logouts sent 1 s after login never got stuck, so log
    // out no sooner than that. The 1 s limit below is timed from the logout, so it still holds.
    await waitUntilSinceLogin(loggedInAt, 1_000);

    const startedAt = Date.now();
    expect(transient.logout()).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(1000);

    await expect(runningCall).rejects.toThrow('The GemStone session is logged out.');
    await expectOffTheStone(serial);
  }, 40_000);

  it('logs out an idle session, and the gem leaves', async () => {
    const { transient, serial } = transientWithSerial();

    expect(transient.logout()).toBe(true);

    await expectOffTheStone(serial);
  }, 40_000);
});

describe('a gem stopped during a non-blocking call (integration)', () => {
  // As endGemAfterTest's: a healthy gem leaves within about 1 s.
  const RESEND_STOP_AFTER_MS = 2_000;
  let session: ActiveSession;

  useIntegrationTest(
    (testContext) => {
      session = testActiveSession(testContext.gciLibrary, testContext.session);
    },
    { sessions: 4 },
  );

  it("ends the call with GemStone's own error instead of waiting for ever", async () => {
    const { session: transient, err } = session.transientLogin(session.login);
    if (!transient) throw new Error(`Transient login failed: ${err.message}`);
    endGemAfterTest(() => session, transient);
    onTestFinished(() => {
      transient.logout();
    });
    const serial = reportedSerialOf(transient);
    const loggedInAt = Date.now();
    let ended = false;
    const runningCall = runNbCall(
      transient,
      () =>
        transient.GciTsNbExecute(
          '(Delay forSeconds: 60) wait',
          OOP_CLASS_UTF8,
          OOP_ILLEGAL,
          OOP_NIL,
          0,
          0,
        ),
      () => {
        const { result, err } = transient.GciTsNbResult();
        if (err.number !== 0) throw GciLibraryError.fromGciError(err);
        return result;
      },
      { suppressNotification: true },
    );
    runningCall.then(
      () => (ended = true),
      () => (ended = true),
    );
    // A stop sent just after login can be missed on 3.6.x; see the stopped-gem test above.
    await waitUntilSinceLogin(loggedInAt, 1_000);

    // The 3.6.2 stone now and then drops a stopSession:, so it is sent again until the call ends.
    // Looked up by serial, so a resend can't stop another login that took over the session id.
    const stop = () =>
      session.executeAndFetchString(
        `| now | now := (System descriptionOfSessionSerialNum: ${serial}) at: 10. ` +
          `now > 0 ifTrue: [System stopSession: now]. 'ok'`,
      );
    stop();
    for (let resendAt = Date.now() + RESEND_STOP_AFTER_MS; !ended;) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      if (!ended && Date.now() >= resendAt) {
        const annotation = process.env.GITHUB_ACTIONS ? '::warning title=Absorbed flake::' : '';
        process.stdout.write(
          `${annotation}[absorbed flake #1002] login ${serial} was still running ${RESEND_STOP_AFTER_MS} ms after it was stopped, possibly a dropped stop; stopped it again\n`,
        );
        stop();
        resendAt = Date.now() + RESEND_STOP_AFTER_MS;
      }
    }

    // Measured on 3.6.2 and 3.7.5: the poll turns ready and the result carries GemStone error 4059. Another
    // release may fail the poll instead; either way the call must end with GemStone's error.
    await expect(runningCall).rejects.toBeInstanceOf(GciLibraryError);
  }, 20_000);
});

describe('whether a session is busy (integration)', () => {
  let session: ActiveSession;

  useIntegrationTest(
    (testContext) => {
      session = testActiveSession(testContext.gciLibrary, testContext.session);
    },
    { sessions: 4 },
  );

  // Logging out with a non-blocking call outstanding frees the session too, so
  // a test can leave one behind.
  function transientSession(): ActiveSession {
    const { session: transient, err } = session.transientLogin(session.login);
    if (!transient) throw new Error(`Transient login failed: ${err.message}`);
    onTestFinished(() => {
      transient.logout();
    });
    return transient;
  }

  function startNonBlocking(on: ActiveSession, code: string): void {
    const { success, err } = on.GciTsNbExecute(code, OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL, 0, 0);
    if (!success) throw new Error(`Non-blocking start failed: ${err.message}`);
  }

  async function resultReady(on: ActiveSession): Promise<void> {
    for (;;) {
      const { result, err } = pollNbResultReady(on);
      if (result === 1) return;
      if (result === -1) throw new Error(`Polling for the result failed: ${err.message}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  function delayOn(on: ActiveSession, milliseconds: number): bigint {
    const { result, err } = on.GciTsExecute(
      `Delay forMilliseconds: ${milliseconds}`,
      OOP_CLASS_UTF8,
      OOP_ILLEGAL,
      OOP_NIL,
      0,
      0,
    );
    if (err.number !== 0) throw new Error(`Could not build the delay: ${err.message}`);
    return result;
  }

  // A logout is refused while a worker owns the session, so the session would
  // leak if a failed assertion skipped waiting for the call. onTestFinished
  // callbacks run last-registered first, so this wait runs before the logout
  // transientSession registered.
  function waitBeforeLogout<T>(call: Promise<T>): Promise<T> {
    onTestFinished(async () => {
      await call;
    });
    return call;
  }

  function startOnWorker(on: ActiveSession): Promise<unknown> {
    return waitBeforeLogout(on.GciTsPerformAsync(delayOn(on, 300), OOP_ILLEGAL, 'wait', [], 0, 0));
  }

  function resumeOnWorker(on: ActiveSession, process: bigint): Promise<unknown> {
    return waitBeforeLogout(on.GciTsContinueWithAsync(process, OOP_ILLEGAL, null, 0));
  }

  function pausedProcess(on: ActiveSession, code: string): bigint {
    const { err } = on.GciTsExecute(
      `self pause. ${code}`,
      OOP_CLASS_UTF8,
      OOP_ILLEGAL,
      OOP_NIL,
      0,
      0,
    );
    if (err.number !== GS_ERR_HALT) throw new Error(`The process did not pause: ${err.message}`);
    return BigInt(err.context);
  }

  it('is free right after login', () => {
    const transient = transientSession();

    expect(transient.isBusy()).toBe(false);
  });

  it('is busy while code it started without waiting is still running', () => {
    const transient = transientSession();

    startNonBlocking(transient, '(Delay forSeconds: 1) wait');

    expect(transient.isBusy()).toBe(true);
  });

  it('is busy while a message it sent without waiting is still running', () => {
    const transient = transientSession();
    const delay = delayOn(transient, 1000);

    const { success, err } = transient.GciTsNbPerform(delay, OOP_ILLEGAL, 'wait', [], 0, 0);

    expect(success, err.message).toBe(true);
    expect(transient.isBusy()).toBe(true);
  });

  it('stays busy after code started without waiting finishes, until its answer is read', async () => {
    const transient = transientSession();
    startNonBlocking(transient, 'true');

    await resultReady(transient);

    expect(transient.isBusy()).toBe(true);
  });

  it('is free once the answer to code started without waiting is read', async () => {
    const transient = transientSession();
    startNonBlocking(transient, 'true');
    await resultReady(transient);

    transient.GciTsNbResult();

    expect(transient.isBusy()).toBe(false);
  });

  it('is free once the error from code started without waiting is read', async () => {
    const transient = transientSession();
    startNonBlocking(transient, '1/0');
    await resultReady(transient);

    const { err } = transient.GciTsNbResult();

    expect(err.number).not.toBe(0);
    expect(transient.isBusy()).toBe(false);
  });

  it('is busy while a message send runs on another thread', () => {
    const transient = transientSession();

    void startOnWorker(transient);

    expect(transient.isBusy()).toBe(true);
  });

  it('is busy while a paused process resumes on another thread', () => {
    const transient = transientSession();
    const process = pausedProcess(transient, '(Delay forMilliseconds: 300) wait');

    void resumeOnWorker(transient, process);

    expect(transient.isBusy()).toBe(true);
  });

  it('is free once a call on another thread finishes', async () => {
    const transient = transientSession();

    await startOnWorker(transient);

    expect(transient.isBusy()).toBe(false);
  });

  // Without the refusal, each of these crashes the process instead of failing:
  // the 3.7.x GciTsNbPoll and the 3.6.2 GciTsNbResult.
  it('refuses to poll for a non-blocking result while a message send runs on another thread', () => {
    const transient = transientSession();
    void startOnWorker(transient);

    const poll = () => transient.GciTsNbPoll(0);

    expect(poll).toThrow('would crash the GCI library');
  });

  it('refuses to collect a non-blocking result while a message send runs on another thread', () => {
    const transient = transientSession();
    void startOnWorker(transient);

    const collect = () => transient.GciTsNbResult();

    expect(collect).toThrow('would crash the GCI library');
  });

  it('refuses to poll for a non-blocking result while a paused process resumes on another thread', () => {
    const transient = transientSession();
    const process = pausedProcess(transient, '(Delay forMilliseconds: 300) wait');
    void resumeOnWorker(transient, process);

    const poll = () => transient.GciTsNbPoll(0);

    expect(poll).toThrow('would crash the GCI library');
  });

  it('refuses to collect a non-blocking result while a paused process resumes on another thread', () => {
    const transient = transientSession();
    const process = pausedProcess(transient, '(Delay forMilliseconds: 300) wait');
    void resumeOnWorker(transient, process);

    const collect = () => transient.GciTsNbResult();

    expect(collect).toThrow('would crash the GCI library');
  });

  // The session turns the send away itself. Sent on to GemStone, it could hold the session for the
  // instant it takes to be refused, which fails this collect or crashes the process (#1089).
  it('collects a non-blocking result after refusing a send on another thread', async () => {
    const transient = transientSession();
    const delay = delayOn(transient, 300);
    startNonBlocking(transient, '3 + 4');
    await resultReady(transient);
    const send = waitBeforeLogout(
      transient.GciTsPerformAsync(delay, OOP_ILLEGAL, 'wait', [], 0, 0),
    );

    const { result, err } = transient.GciTsNbResult();

    expect(err.number, err.message).toBe(0);
    expect(transient.GciTsOopToI64(result).value).toBe(7n);
    expect((await send).err.number).toBe(GCI_ERR_OP_IN_PROGRESS);
  });

  it('polls for a non-blocking result after refusing a send on another thread', async () => {
    const transient = transientSession();
    const delay = delayOn(transient, 300);
    startNonBlocking(transient, '3 + 4');
    await resultReady(transient);
    const send = waitBeforeLogout(
      transient.GciTsPerformAsync(delay, OOP_ILLEGAL, 'wait', [], 0, 0),
    );

    const { result, err } = pollNbResultReady(transient);

    expect(err.number, err.message).toBe(0);
    expect(result).toBe(1);
    expect((await send).err.number).toBe(GCI_ERR_OP_IN_PROGRESS);
  });

  it('polls for and collects a non-blocking result again once a call on another thread finishes', async () => {
    const transient = transientSession();
    await startOnWorker(transient);
    startNonBlocking(transient, '3 + 4');
    await resultReady(transient);

    const { result, err } = transient.GciTsNbResult();

    expect(err.number, err.message).toBe(0);
    expect(transient.GciTsOopToI64(result).value).toBe(7n);
  });
  function freedCount(on: ActiveSession): () => number {
    let count = 0;
    on.onFreed(() => count++);
    return () => count;
  }

  it('tells its listeners once the answer to code started without waiting is read', async () => {
    const transient = transientSession();
    const timesFreed = freedCount(transient);
    startNonBlocking(transient, 'true');
    await resultReady(transient);

    transient.GciTsNbResult();

    expect(timesFreed()).toBe(1);
  });

  it('does not tell its listeners while the answer to code started without waiting is unread', async () => {
    const transient = transientSession();
    const timesFreed = freedCount(transient);

    startNonBlocking(transient, 'true');
    await resultReady(transient);

    expect(timesFreed()).toBe(0);
  });

  it('tells its listeners once it stops waiting for an answer nobody will read', () => {
    const transient = transientSession();
    const timesFreed = freedCount(transient);
    startNonBlocking(transient, '(Delay forMilliseconds: 300) wait');

    transient.forgetUncollectedCall();

    expect(timesFreed()).toBe(1);
  });

  it('tells its listeners once a call on another thread finishes', async () => {
    const transient = transientSession();
    const timesFreed = freedCount(transient);

    await startOnWorker(transient);

    expect(timesFreed()).toBe(1);
  });

  it('does not tell its listeners while another call on another thread is still running', async () => {
    const transient = transientSession();
    const timesFreed = freedCount(transient);
    const shortDelay = delayOn(transient, 0);
    void startOnWorker(transient);
    // Starting the short call only once the long one holds the session fixes which of the two
    // GemStone refuses.
    await vi.waitFor(() => expect(transient.GciTsCallInProgress().result).toBe(1), {
      timeout: 5_000,
    });

    await transient.GciTsPerformAsync(shortDelay, OOP_ILLEGAL, 'wait', [], 0, 0);

    expect(transient.isBusy()).toBe(true);
    expect(timesFreed()).toBe(0);
  });

  it('stops telling a listener that unsubscribed', async () => {
    const transient = transientSession();
    let timesFreed = 0;
    const unsubscribe = transient.onFreed(() => timesFreed++);
    startNonBlocking(transient, 'true');
    await resultReady(transient);

    unsubscribe();
    transient.GciTsNbResult();

    expect(timesFreed).toBe(0);
  });
});

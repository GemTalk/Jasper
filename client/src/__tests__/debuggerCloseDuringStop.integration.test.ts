import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
// PROBE_TRACE (temporary)
vi.mock('../gciLog', async (orig) => {
  const real = await orig<typeof import('../gciLog')>();
  return {
    ...real,
    logInfo: (m: string) => {
      console.error(`${Date.now() % 100000} ${m}`);
      real.logInfo(m);
    },
  };
});

import type { ActiveSession } from '../activeSession';
import { OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL } from '../gciConstants';
import { clearStack } from '../debugger/debugQueries';
import {
  clearInBackground,
  forgetSession,
  holdSessionUntilSettled,
  runNbCall,
  stoppedRunHolds,
  stoppedRunLetGo,
} from '../nbRunner';
import { testActiveSession } from './testActiveSession';
import { useIntegrationTest } from './useIntegrationTest';
import { forceStopSupport } from './forceStopSupport';

/** The SmallInteger 7, as GemStone answers it. */
const OOP_SEVEN = (7n << 3n) | 2n;

/** Blocks the event loop, so no timer (the runner's background polling included) runs meanwhile. */
const blockFor = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

describe('closing a debugger while a second run on its session is still stopping (integration)', () => {
  let session: ActiveSession;

  useIntegrationTest(
    (testContext) => {
      session = testActiveSession(testContext.gciLibrary, testContext.session);
    },
    { sessions: 3 },
  );

  const { armedSession, stopAndAbandon, loopUntilFinished } = forceStopSupport(() => session);

  /** What `key` holds in `own`'s SessionTemps, printed; 'nil' when nothing set it. */
  const marker = (own: ActiveSession, key: string) =>
    own.executeAndFetchString(`(SessionTemps current at: #${key} otherwise: nil) printString`);

  /**
   * Waits until `key` is set in `own`'s SessionTemps. Reads only while the session
   * is free: a read reaching GemStone just as a clear starts on its worker thread
   * gets that clear refused ("call in progress by another C thread").
   */
  const markerSet = (own: ActiveSession, key: string) =>
    vi.waitFor(
      () => {
        expect(own.isBusy()).toBe(false);
        expect(marker(own, key)).toBe('true');
      },
      { timeout: 20_000, interval: 200 },
    );

  /**
   * A login with a paused process, as a debugger holds one, whose clean-up sets
   * #debuggerEnsure; then a second run on it that ignores the stop, stopped and
   * given up on. The second run goes on until `finish`.
   */
  /** A paused process on `own`, as a debugger holds one, whose clean-up runs `cleanUp`. */
  async function pausedProcess(own: ActiveSession, cleanUp: string) {
    const { err } = await runNbCall(
      own,
      () =>
        own.GciTsNbExecute(
          `[nil halt] ensure: [${cleanUp}]`,
          OOP_CLASS_UTF8,
          OOP_ILLEGAL,
          OOP_NIL,
          0,
          0,
        ),
      () => own.GciTsNbResult(),
      { suppressNotification: true },
    );
    return { gsProcess: BigInt(err.context), exception: BigInt(err.exceptionObj) };
  }

  async function debuggerThenSecondRun(around?: (code: string) => string) {
    const own = armedSession();
    const { gsProcess, exception } = await pausedProcess(
      own,
      'SessionTemps current at: #debuggerEnsure put: true',
    );
    const { loop, finish } = loopUntilFinished(own);
    await stopAndAbandon(own, { loop, catching: 'Break', around });
    const clears = vi.spyOn(own, 'GciTsClearStackAsync');
    const clearsOfDebuggerProcess = () =>
      clears.mock.calls.filter(([process]) => process === gsProcess).length;
    return { own, gsProcess, exception, finish, clearsOfDebuggerProcess };
  }

  /** `3 + 4` through the runner, as the user's next run. */
  const nextRun = (own: ActiveSession) =>
    runNbCall(
      own,
      () => own.GciTsNbExecute('3 + 4', OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL, 0, 0),
      () => own.GciTsNbResult().result,
      { suppressNotification: true },
    );

  /** What the Debugger does when it closes. */
  const closeDebugger = (own: ActiveSession, gsProcess: bigint, then?: () => void) =>
    clearStack(own, gsProcess, then, { waitForRun: true });

  it("clears the debugger's process once the second run ends, when closed after the stop's first wait", async () => {
    const { own, gsProcess, finish } = await debuggerThenSecondRun();
    await stoppedRunLetGo(own);
    const then = vi.fn();

    await closeDebugger(own, gsProcess, then);
    expect(then).not.toHaveBeenCalled();
    finish();

    await markerSet(own, 'debuggerEnsure');
    expect(then).toHaveBeenCalledTimes(1);
  }, 60_000);

  it('clears it when closed during the first wait, and the second run stops within it', async () => {
    const { own, gsProcess, finish } = await debuggerThenSecondRun();

    const closed = closeDebugger(own, gsProcess);
    finish();
    await closed;

    await markerSet(own, 'debuggerEnsure');
  }, 60_000);

  it('releases the objects it was handed once the late clear is done, not before', async () => {
    const { own, gsProcess, exception, finish } = await debuggerThenSecondRun();
    await stoppedRunLetGo(own);
    const releases = vi.spyOn(own, 'GciTsReleaseObjs');
    const released = () => releases.mock.calls.some(([oops]) => oops.includes(exception));

    await clearInBackground(own, gsProcess, undefined, [], {
      waitForRun: true,
      release: [exception],
    });
    expect(released()).toBe(false);
    finish();

    await markerSet(own, 'debuggerEnsure');
    expect(released()).toBe(true);
  }, 60_000);

  it('clears it the same way when closed during the first wait, and the second run takes longer to stop', async () => {
    const { own, gsProcess, finish } = await debuggerThenSecondRun();

    const closed = closeDebugger(own, gsProcess);
    await stoppedRunLetGo(own);
    await closed;
    finish();

    await markerSet(own, 'debuggerEnsure');
  }, 60_000);

  for (let k = 0; k < 8; k++)
    it(`lets a run started just as the second run finishes go ahead, and clears the process after it #${k}`, async () => {
      const { own, gsProcess, finish } = await debuggerThenSecondRun();
      const probeClears = vi.spyOn(own, 'GciTsClearStackAsync');
      await stoppedRunLetGo(own);
      await closeDebugger(own, gsProcess);

      // The next run collects the finished second run and starts, in one step, as
      // it does once background polling has stopped.
      finish();
      blockFor(500);
      await expect(nextRun(own)).resolves.toBe(OOP_SEVEN);
      try {
        await markerSet(own, 'debuggerEnsure');
      } finally {
        const answers = await Promise.all(probeClears.mock.results.map((r) => r.value));
        console.error(
          'PROBE clear calls',
          JSON.stringify(probeClears.mock.calls, (_k, v) =>
            typeof v === 'bigint' ? String(v) : v,
          ),
          'answers',
          JSON.stringify(answers, (_k, v) => (typeof v === 'bigint' ? String(v) : v)),
        );
      }
    }, 60_000);

  it("sends the debugger's clear only once", async () => {
    const { own, gsProcess, finish, clearsOfDebuggerProcess } = await debuggerThenSecondRun();
    await stoppedRunLetGo(own);
    await closeDebugger(own, gsProcess);
    finish();
    blockFor(500);
    await nextRun(own);

    await markerSet(own, 'debuggerEnsure');
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(clearsOfDebuggerProcess()).toBe(1);
  }, 60_000);

  it('clears both processes when the second run ends in an error and clears its own', async () => {
    const { own, gsProcess, finish } = await debuggerThenSecondRun(
      (code) => `[${code}. nil halt] ensure: [SessionTemps current at: #secondRunEnsure put: true]`,
    );
    await stoppedRunLetGo(own);
    await closeDebugger(own, gsProcess);
    finish();

    await markerSet(own, 'secondRunEnsure');
    await markerSet(own, 'debuggerEnsure');
  }, 60_000);

  it("lets the debugger's caller go on at once while the second run is still going, and clears the process later", async () => {
    const { own, gsProcess, finish } = await debuggerThenSecondRun();
    await stoppedRunLetGo(own);

    await closeDebugger(own, gsProcess);
    expect(stoppedRunHolds(own)).toBe(true);
    finish();

    await markerSet(own, 'debuggerEnsure');
  }, 60_000);

  it('clears it once a hold on the session ends, even with no call on the session to end it', async () => {
    const own = armedSession();
    const { gsProcess } = await pausedProcess(
      own,
      'SessionTemps current at: #debuggerEnsure put: true',
    );
    let settle = () => {};
    void holdSessionUntilSettled(own, new Promise<void>((resolve) => (settle = resolve)));

    await closeDebugger(own, gsProcess);
    await new Promise((resolve) => setTimeout(resolve, 500));
    settle();

    await markerSet(own, 'debuggerEnsure');
  }, 60_000);

  it("waits for another process's clear that is still running before letting its caller go on", async () => {
    const own = armedSession();
    const slow = await pausedProcess(
      own,
      '(Delay forMilliseconds: 1500) wait. SessionTemps current at: #slowEnsure put: true',
    );
    const { gsProcess } = await pausedProcess(
      own,
      'SessionTemps current at: #debuggerEnsure put: true',
    );
    void clearInBackground(own, slow.gsProcess);

    await closeDebugger(own, gsProcess);

    expect(marker(own, 'slowEnsure')).toBe('true');
    expect(marker(own, 'debuggerEnsure')).toBe('true');
    await expect(nextRun(own)).resolves.toBe(OOP_SEVEN);
  }, 60_000);

  it('gives up at a logout: tells its caller once, and never sends the clear', async () => {
    const { own, gsProcess, finish, clearsOfDebuggerProcess } = await debuggerThenSecondRun();
    await stoppedRunLetGo(own);
    const then = vi.fn();

    await closeDebugger(own, gsProcess, then);
    expect(own.logout()).toBe(true);
    forgetSession(own);
    finish();

    await vi.waitFor(() => expect(then).toHaveBeenCalledTimes(1), { timeout: 5_000 });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(then).toHaveBeenCalledTimes(1);
    expect(clearsOfDebuggerProcess()).toBe(0);
  }, 60_000);
});

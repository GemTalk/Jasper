import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import type { ActiveSession } from '../activeSession';
import { OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL } from '../gciConstants';
import { clearStack } from '../debugger/debugQueries';
import { forgetSession, runNbCall, stoppedRunHolds, stoppedRunLetGo } from '../nbRunner';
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

  /** Waits until `key` is set in `own`'s SessionTemps; reads refused while a clear runs are retried. */
  const markerSet = (own: ActiveSession, key: string) =>
    vi.waitFor(() => expect(marker(own, key)).toBe('true'), { timeout: 20_000, interval: 200 });

  /**
   * A login with a paused process, as a debugger holds one, whose clean-up sets
   * #debuggerEnsure; then a second run on it that ignores the stop, stopped and
   * given up on. The second run goes on until `finish`.
   */
  async function debuggerThenSecondRun(around?: (code: string) => string) {
    const own = armedSession();
    const { err } = await runNbCall(
      own,
      () =>
        own.GciTsNbExecute(
          `[nil halt] ensure: [SessionTemps current at: #debuggerEnsure put: true]`,
          OOP_CLASS_UTF8,
          OOP_ILLEGAL,
          OOP_NIL,
          0,
          0,
        ),
      () => own.GciTsNbResult(),
      { suppressNotification: true },
    );
    const gsProcess = BigInt(err.context);
    const { loop, finish } = loopUntilFinished(own);
    await stopAndAbandon(own, { loop, catching: 'Break', around });
    const clears = vi.spyOn(own, 'GciTsClearStackAsync');
    const clearsOfDebuggerProcess = () =>
      clears.mock.calls.filter(([process]) => process === gsProcess).length;
    return { own, gsProcess, finish, clearsOfDebuggerProcess };
  }

  /** What the Debugger does when it closes. */
  const closeDebugger = (own: ActiveSession, gsProcess: bigint, then?: () => void) =>
    clearStack(own, gsProcess, then, { waitForRun: true });

  it("clears the debugger's process once the second run ends, when closed after the stop's first wait", async () => {
    const { own, gsProcess, finish } = await debuggerThenSecondRun();
    await stoppedRunLetGo(own);

    await closeDebugger(own, gsProcess);
    finish();

    await markerSet(own, 'debuggerEnsure');
  }, 60_000);

  it('clears it the same way when closed during the first wait, and the second run takes longer to stop', async () => {
    const { own, gsProcess, finish } = await debuggerThenSecondRun();

    const closed = closeDebugger(own, gsProcess);
    await stoppedRunLetGo(own);
    await closed;
    finish();

    await markerSet(own, 'debuggerEnsure');
  }, 60_000);

  it('lets a run started just as the second run finishes go ahead, and clears the process after it', async () => {
    const { own, gsProcess, finish } = await debuggerThenSecondRun();
    await stoppedRunLetGo(own);
    await closeDebugger(own, gsProcess);

    // The next run collects the finished second run and starts, in one step, as
    // it does once background polling has stopped.
    finish();
    blockFor(500);
    const next = runNbCall(
      own,
      () => own.GciTsNbExecute('3 + 4', OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL, 0, 0),
      () => own.GciTsNbResult().result,
      { suppressNotification: true },
    );

    await expect(next).resolves.toBe(OOP_SEVEN);
    await markerSet(own, 'debuggerEnsure');
  }, 60_000);

  it("sends the debugger's clear only once", async () => {
    const { own, gsProcess, finish, clearsOfDebuggerProcess } = await debuggerThenSecondRun();
    await stoppedRunLetGo(own);
    await closeDebugger(own, gsProcess);
    finish();
    blockFor(500);
    await runNbCall(
      own,
      () => own.GciTsNbExecute('3 + 4', OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL, 0, 0),
      () => own.GciTsNbResult().result,
      { suppressNotification: true },
    );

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

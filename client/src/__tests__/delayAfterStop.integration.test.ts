import { setTimeout as sleep } from 'node:timers/promises';
import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import type { ActiveSession } from '../activeSession';
import type { GciError } from '../gciLibrary';
import {
  GCI_PERFORM_FLAG_ENABLE_DEBUG,
  GCI_PERFORM_FLAG_INTERPRETED,
  OOP_CLASS_UTF8,
  OOP_ILLEGAL,
  OOP_NIL,
  SOFT_BREAK_ERROR,
} from '../gciConstants';
import { clearInBackground, runNbCall } from '../nbRunner';
import { settleNbResult } from '../transcriptSink';
import { testActiveSession } from './testActiveSession';
import { useIntegrationTest } from './useIntegrationTest';

// Before GemStone 3.7.5 the gem's timer goes wrong 500 ms after a soft break if
// the session is idle by then; a second's idle covers that on any machine.
const IDLE_AFTER_STOP_MS = 1000;

// A timed wait never ends early when it works, only late, so this leaves room for
// a slow machine without letting through the early wake-up, which takes ~0 ms.
const WAITED_IN_FULL_MS = 1800;

describe('timed waits after a run stopped in a Delay (integration)', () => {
  let session: ActiveSession;

  useIntegrationTest((testContext) => {
    session = testActiveSession(testContext.gciLibrary, testContext.session);
  });

  /** Run `code` as Execute It does; `onStart` gets the Cancel button. */
  async function runAsExecuteIt(
    code: string,
    onStart: (cancel: () => void) => void,
  ): Promise<{ result: bigint; err: GciError }> {
    return await runNbCall(
      session,
      () =>
        session.GciTsNbExecute(
          code,
          OOP_CLASS_UTF8,
          OOP_ILLEGAL,
          OOP_NIL,
          GCI_PERFORM_FLAG_ENABLE_DEBUG | GCI_PERFORM_FLAG_INTERPRETED,
          0,
        ),
      async (signal) => await settleNbResult(session, () => {}, signal),
      { suppressNotification: true, onStart },
    );
  }

  /** Run a 20 s Delay as Execute It does and press Cancel; answers the stopped process. */
  async function stopARunWaitingInADelay(): Promise<GciError> {
    let cancel: (() => void) | undefined;
    const run = runAsExecuteIt('(Delay forSeconds: 20) wait. 42', (c) => (cancel = c));
    await sleep(300);
    cancel!();
    const { err } = await run;
    expect(err.number).toBe(SOFT_BREAK_ERROR);
    return err;
  }

  async function clearStopped(stopped: GciError): Promise<void> {
    await clearInBackground(session, stopped.context, undefined, [
      stopped.context,
      stopped.exceptionObj,
    ]);
  }

  /** Clear the stopped run, checking it was stopped in its Delay. */
  async function clear(stopped: GciError): Promise<void> {
    // Checked here, not at the stop, because running code puts the clock right.
    // Stopped anywhere else, the clock never went wrong, and nothing was tested.
    expect(
      session.executeAndFetchString(`(Object _objectForOop: ${stopped.context}) _reportString`),
    ).toContain('Delay');
    await clearStopped(stopped);
  }

  /** Stop a run waiting in a Delay, and clear it at once, as Execute It's Cancel does. */
  async function stopAndClearARunWaitingInADelay(): Promise<void> {
    await clear(await stopARunWaitingInADelay());
  }

  /** Milliseconds the gem spent on `code`, measured by the gem itself. */
  function gemMilliseconds(code: string): number {
    return Number(
      session.executeAndFetchString(
        `| t | t := Time millisecondClockValue. ${code}. (Time millisecondClockValue - t) printString`,
      ),
    );
  }

  /**
   * Run `body` with a process already waiting in a `Delay` of `ms`; `body` gets how
   * long it slept, or undefined while it still waits.
   */
  async function withAProcessWaitingInADelay(
    ms: number,
    body: (slept: () => number | undefined) => Promise<void>,
  ): Promise<void> {
    // Forked at a higher priority and yielded to, so it is waiting before the
    // stopped run starts: the run's soft break then goes to the run, not to it.
    session.executeAndFetchString(
      `SessionTemps current at: #DelayAfterStopForked put: Time millisecondClockValue.
       SessionTemps current at: #DelayAfterStopSlept put: nil.
       SessionTemps current at: #DelayAfterStopProcess put: ([
         (Delay forMilliseconds: ${ms}) wait.
         SessionTemps current at: #DelayAfterStopSlept put: Time millisecondClockValue
           - (SessionTemps current at: #DelayAfterStopForked) ]
             forkAt: Processor activePriority + 1).
       Processor yield. 'forked'`,
    );
    const slept = () => {
      const answer = session.executeAndFetchString(
        '(SessionTemps current at: #DelayAfterStopSlept otherwise: nil) printString',
      );
      return answer === 'nil' ? undefined : Number(answer);
    };
    try {
      await body(slept);
    } finally {
      session.executeAndFetchString(
        `(SessionTemps current at: #DelayAfterStopProcess otherwise: nil)
           ifNotNil: [:p | p terminate].
         SessionTemps current
           removeKey: #DelayAfterStopProcess otherwise: nil;
           removeKey: #DelayAfterStopForked otherwise: nil;
           removeKey: #DelayAfterStopSlept otherwise: nil.
         'cleaned up'`,
      );
    }
  }

  it('a Delay started after the stop waits its full time', async () => {
    await stopAndClearARunWaitingInADelay();
    await sleep(IDLE_AFTER_STOP_MS);

    expect(gemMilliseconds('(Delay forMilliseconds: 2000) wait')).toBeGreaterThanOrEqual(
      WAITED_IN_FULL_MS,
    );
  }, 30_000);

  it('a Semaphore wait with a timeout started after the stop waits its full time', async () => {
    await stopAndClearARunWaitingInADelay();
    await sleep(IDLE_AFTER_STOP_MS);

    expect(gemMilliseconds('Semaphore new waitForMilliseconds: 2000')).toBeGreaterThanOrEqual(
      WAITED_IN_FULL_MS,
    );
  }, 30_000);

  it('a Delay waits its full time even when nothing runs until long after the stop', async () => {
    const stopped = await stopARunWaitingInADelay();
    try {
      await sleep(IDLE_AFTER_STOP_MS);

      expect(gemMilliseconds('(Delay forMilliseconds: 2000) wait')).toBeGreaterThanOrEqual(
        WAITED_IN_FULL_MS,
      );
    } finally {
      await clear(stopped);
    }
  }, 30_000);

  it('a process already waiting in a Delay is not woken early by the stop', async () => {
    await withAProcessWaitingInADelay(8000, async (slept) => {
      await stopAndClearARunWaitingInADelay();
      await sleep(IDLE_AFTER_STOP_MS);
      // Any timed wait looks at the scheduler's clock, which is what wakes it early.
      gemMilliseconds('(Delay forMilliseconds: 100) wait');

      expect(slept()).toBeUndefined();
    });
  }, 30_000);

  it('a process already waiting in a Delay still wakes on time after the stop', async () => {
    await withAProcessWaitingInADelay(3000, async (slept) => {
      await stopAndClearARunWaitingInADelay();
      // Still running when the forked Delay falls due, and waiting itself, so
      // only the gem's timer can wake the forked process on time.
      await runStoppedIfStuck('(Delay forMilliseconds: 4000) wait', 10_000);

      expect(slept()).toBeGreaterThanOrEqual(3000);
      expect(slept()).toBeLessThan(4000);
    });
  }, 30_000);

  it('a process already waiting in a Delay wakes on time while the next run is busy', async () => {
    await withAProcessWaitingInADelay(3000, async (slept) => {
      await stopAndClearARunWaitingInADelay();
      // Busy past the forked Delay's due time without waiting or yielding, so only
      // the gem's timer can wake the forked process on time.
      gemMilliseconds('[Time millisecondClockValue - t < 4000] whileTrue');

      expect(slept()).toBeGreaterThanOrEqual(3000);
      expect(slept()).toBeLessThan(4000);
    });
  }, 30_000);

  /** Run `code` as Execute It does, stopping and clearing it if it is still going after `limitMs`. */
  async function runStoppedIfStuck(code: string, limitMs: number): Promise<void> {
    let cancel: (() => void) | undefined;
    const watchdog = setTimeout(() => cancel?.(), limitMs);
    try {
      const { err } = await runAsExecuteIt(code, (c) => (cancel = c));
      if (err.number !== 0) await clearStopped(err);
    } finally {
      clearTimeout(watchdog);
    }
  }
});

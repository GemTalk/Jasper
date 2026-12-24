import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import type { ActiveSession } from '../activeSession';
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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// On GemStone 3.6.x the gem's timer goes wrong 500 ms after a soft break if the
// session is idle by then; a second's idle covers that on any machine.
const IDLE_AFTER_STOP_MS = 1000;

// A timed wait never ends early when it works, only late, so this leaves room for
// a slow machine without letting through the early wake-up, which takes ~0 ms.
const WAITED_IN_FULL_MS = 1800;

describe('timed waits after a run stopped in a Delay (integration)', () => {
  let session: ActiveSession;

  useIntegrationTest((testContext) => {
    session = testActiveSession(testContext.gciLibrary, testContext.session);
  });

  /** Run a 20 s Delay as Execute It does, press Cancel, and clear the stopped process. */
  async function stopARunWaitingInADelay(): Promise<void> {
    let cancel: (() => void) | undefined;
    const run = runNbCall(
      session,
      () =>
        session.GciTsNbExecute(
          '(Delay forSeconds: 20) wait. 42',
          OOP_CLASS_UTF8,
          OOP_ILLEGAL,
          OOP_NIL,
          GCI_PERFORM_FLAG_ENABLE_DEBUG | GCI_PERFORM_FLAG_INTERPRETED,
          0,
        ),
      async (signal) => await settleNbResult(session, () => {}, signal),
      { suppressNotification: true, onStart: (c) => (cancel = c) },
    );
    await sleep(300);
    cancel!();
    const { err } = await run;
    expect(err.number).toBe(SOFT_BREAK_ERROR);
    await clearInBackground(session, err.context, undefined, [err.context, err.exceptionObj]);
  }

  /** Milliseconds the gem spent on `code`, measured by the gem itself. */
  function gemMilliseconds(code: string): number {
    return Number(
      session.executeAndFetchString(
        `| t | t := Time millisecondClockValue. ${code}. (Time millisecondClockValue - t) printString`,
      ),
    );
  }

  it('a Delay started after the stop waits its full time', async () => {
    await stopARunWaitingInADelay();
    await sleep(IDLE_AFTER_STOP_MS);

    expect(gemMilliseconds('(Delay forMilliseconds: 2000) wait')).toBeGreaterThanOrEqual(
      WAITED_IN_FULL_MS,
    );
  }, 30_000);

  it('a Semaphore wait with a timeout started after the stop waits its full time', async () => {
    await stopARunWaitingInADelay();
    await sleep(IDLE_AFTER_STOP_MS);

    expect(gemMilliseconds('Semaphore new waitForMilliseconds: 2000')).toBeGreaterThanOrEqual(
      WAITED_IN_FULL_MS,
    );
  }, 30_000);

  it('a process already waiting in a Delay is not woken early by the stop', async () => {
    // Forked at a higher priority and yielded to, so it is waiting before the
    // stopped run starts: the run's soft break then goes to the run, not to it.
    session.executeAndFetchString(
      `SessionTemps current at: #DelayAfterStopWoke put: nil.
       SessionTemps current at: #DelayAfterStopProcess put: ([
         (Delay forMilliseconds: 8000) wait.
         SessionTemps current at: #DelayAfterStopWoke put: true ]
           forkAt: Processor activePriority + 1).
       Processor yield. 'forked'`,
    );
    try {
      await stopARunWaitingInADelay();
      await sleep(IDLE_AFTER_STOP_MS);
      // Any timed wait looks at the scheduler's clock, which is what wakes it early.
      gemMilliseconds('(Delay forMilliseconds: 100) wait');

      expect(
        session.executeAndFetchString(
          '(SessionTemps current at: #DelayAfterStopWoke otherwise: nil) printString',
        ),
      ).toBe('nil');
    } finally {
      session.executeAndFetchString(
        `(SessionTemps current at: #DelayAfterStopProcess otherwise: nil)
           ifNotNil: [:p | p terminate].
         SessionTemps current
           removeKey: #DelayAfterStopProcess otherwise: nil;
           removeKey: #DelayAfterStopWoke otherwise: nil.
         'cleaned up'`,
      );
    }
  }, 30_000);
});

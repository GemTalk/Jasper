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
import { answersStopRequest, clearInBackground, runNbCall, stopWaitingDelay } from '../nbRunner';
import { settleNbResult } from '../transcriptSink';
import { testActiveSession } from './testActiveSession';
import { useIntegrationTest } from './useIntegrationTest';

describe('telling a Cancel from a Break the code raises (integration)', () => {
  let session: ActiveSession;

  useIntegrationTest((testContext) => {
    session = testActiveSession(testContext.gciLibrary, testContext.session);
  });

  /** Run `code` as Execute It does, pressing Cancel after `cancelAfterMs` when given. */
  async function runUntilBreak(code: string, cancelAfterMs?: number) {
    let cancel: (() => void) | undefined;
    let cancelledAt = 0;
    const run = runNbCall(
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
      async (signal) => {
        const { err } = await settleNbResult(session, () => {}, signal);
        return { err, stop: answersStopRequest(session, err.number), at: performance.now() };
      },
      { suppressNotification: true, onStart: (c) => (cancel = c) },
    );
    if (cancelAfterMs !== undefined) {
      await new Promise((resolve) => setTimeout(resolve, cancelAfterMs));
      cancelledAt = performance.now();
      cancel!();
    }
    const answer = await run;
    await clearInBackground(session, answer.err.context, undefined, [
      answer.err.context,
      answer.err.exceptionObj,
    ]);
    return { ...answer, answeredAfterMs: answer.at - cancelledAt };
  }

  it('takes the Break that answers a Cancel for the stop, before giving up waiting for it', async () => {
    const startedAt = performance.now();
    const { err, stop, answeredAfterMs } = await runUntilBreak(
      '(Delay forSeconds: 20) wait. 42',
      300,
    );

    expect(err.number).toBe(SOFT_BREAK_ERROR);
    expect(stop).toBe(true);
    expect(answeredAfterMs).toBeLessThan(stopWaitingDelay(startedAt));
  }, 30_000);

  it('does not take a Break the code raises itself for a stop', async () => {
    // The gem answers it with Break's own error number (2706 on 3.6.2), not the stop's.
    const { err, stop } = await runUntilBreak('Break new signal. 42');

    expect(err.number).not.toBe(0);
    expect(err.number).not.toBe(SOFT_BREAK_ERROR);
    expect(stop).toBe(false);
  }, 30_000);
});

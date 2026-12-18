import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
const LOG = process.env.REPRO_LOG ?? '/dev/null';
vi.mock('../gciLog', async (importOriginal) => {
  const real = await importOriginal<typeof import('../gciLog')>();
  const fs = await import('node:fs');
  return {
    ...real,
    logInfo: (m: string) => fs.appendFileSync(LOG, `${real.stamp()} ${m}\n`),
    logError: (id: number, m: string) =>
      fs.appendFileSync(LOG, `${real.stamp()} [Session ${id}] ERROR: ${m}\n`),
  };
});
import { appendFileSync } from 'node:fs';
const note = (m: string) =>
  appendFileSync(LOG, `${new Date().toISOString().slice(11, 23)} TEST ${m}\n`);

import type { ActiveSession } from '../activeSession';
import { OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL } from '../gciConstants';
import { GCI_PERFORM_FLAG_ENABLE_DEBUG, GCI_PERFORM_FLAG_INTERPRETED } from '../gciConstants';
import { clearInBackground, stoppedRunHolds } from '../nbRunner';
import { executeFetchString } from '../browserQueries';
import { testActiveSession } from './testActiveSession';
import { useIntegrationTest } from './useIntegrationTest';
import { forceStopSupport } from './forceStopSupport';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('issue 1119 repro: a session left busy after a stop and a debugger close', () => {
  let session: ActiveSession;

  useIntegrationTest(
    (testContext) => {
      session = testActiveSession(testContext.gciLibrary, testContext.session);
    },
    { sessions: 3 },
  );

  const { armedSession, stopAndAbandon, loopUntilFinished } = forceStopSupport(() => session);

  /** A process paused at a halt, as an open debugger has it, with clean-up taking `seconds`. */
  function pausedProcess(own: ActiveSession, seconds: number): bigint {
    const { err } = own.GciTsExecute(
      `[nil halt] ensure: [(Delay forSeconds: ${seconds}) wait]`,
      OOP_CLASS_UTF8,
      OOP_ILLEGAL,
      OOP_NIL,
      GCI_PERFORM_FLAG_ENABLE_DEBUG | GCI_PERFORM_FLAG_INTERPRETED,
      0,
    );
    expect(err.number).toBe(2709);
    return BigInt(err.context);
  }

  for (const attempt of [1, 2, 3, 4, 5]) {
    it(`frees the session once a stopped run ends and a debugger is closed (attempt ${attempt})`, async () => {
      const own = armedSession();
      const paused = pausedProcess(own, 3);
      const { loop, finish } = loopUntilFinished(own);

      // Stop a run that ignores Stop, until the runner stops waiting for it.
      await stopAndAbandon(own, { loop, catching: 'Break' });
      // Past the runner's 2 s first wait, between two of its background checks, 500 ms apart.
      await sleep(2750);
      // Let it end on the gem. Its answer now waits, unread, for the next background poll.
      finish();
      await sleep(20);
      // Close the debugger: clear the paused process, as closing a debugger does.
      const t0 = Date.now();
      await clearInBackground(own, paused, undefined, [], { waitForRun: true });
      note(`[attempt ${attempt}] clear took ${Date.now() - t0} ms`);

      // Give the background poll plenty of time to collect the stopped run.
      await sleep(3000);
      const busy = own.isBusy();
      const holds = stoppedRunHolds(own);
      let evaluate: string;
      try {
        evaluate = executeFetchString(own, '(3 + 4) printString');
      } catch (e) {
        evaluate = `REFUSED: ${e instanceof Error ? e.message : String(e)}`;
      }
      note(`[attempt ${attempt}] isBusy=${busy} stoppedRunHolds=${holds} evaluate=${evaluate}`);
      expect(evaluate).toBe('7');
    }, 60_000);
  }
});

// Throwaway CI probe for issue #1102 (branch eric/wip/issue1102-delay-probe). Not for merge.
// Always passes; each case prints one PROBE1102 line to stderr with its measurements.
import { writeSync } from 'node:fs';
import { describe, it, vi } from 'vitest';
vi.mock('vscode', () => import('../__mocks__/vscode.js'));
import type { GciLibrary } from '../gciLibrary';
import {
  GCI_PERFORM_FLAG_ENABLE_DEBUG,
  GCI_PERFORM_FLAG_INTERPRETED,
  OOP_CLASS_UTF8,
  OOP_ILLEGAL,
  OOP_NIL,
} from '../gciConstants';
import { useIntegrationTest } from './useIntegrationTest';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FLAGS = GCI_PERFORM_FLAG_ENABLE_DEBUG | GCI_PERFORM_FLAG_INTERPRETED;
const timedDelay = (ms: number) =>
  `| t | t := Time millisecondClockValue. (Delay forMilliseconds: ${ms}) wait. (Time millisecondClockValue - t) printString`;
const SEMA_2S = `| t r | t := Time millisecondClockValue. r := Semaphore new waitForMilliseconds: 2000. (Time millisecondClockValue - t) printString`;
const PRIM_SETTLE = `| s q w | s := ProcessorScheduler scheduler. w := s _enterCritical. q := s instVarAt: (s class allInstVarNames indexOf: #delayQueue). s _timeoutNow: q size. s _updateTimerThread: -1 priority: 15. q isEmpty ifFalse: [s _updateTimerThread: (q at: 1) _signalTime priority: (q at: 1) priority]. w == 0 ifTrue: [s _exitCritical]. 'settled'`;
const BG_FORK = `| p | SessionTemps current at: #BG1102 put: nil. p := [ | t | t := Time millisecondClockValue. (Delay forMilliseconds: 6000) wait. SessionTemps current at: #BG1102 put: (Time millisecondClockValue - t)] forkAt: Processor activePriority + 1. Processor yield. 'forked'`;
const BG_WOKE = `(SessionTemps current at: #BG1102 otherwise: nil) printString`;

describe('probe #1102: timed waits after a stopped Delay (integration)', () => {
  let gci: GciLibrary;
  let session: unknown;
  useIntegrationTest((t) => {
    gci = t.gciLibrary;
    session = t.session;
  });
  const sh = (c: string) => gci.executeAndFetchString(session, c);

  async function stopDelay() {
    gci.GciTsNbExecute(
      session,
      '(Delay forSeconds: 20) wait. 42',
      OOP_CLASS_UTF8,
      OOP_ILLEGAL,
      OOP_NIL,
      FLAGS,
      0,
    );
    await sleep(300);
    gci.GciTsBreak(session, false);
    const r = gci.GciTsNbResult(session);
    gci.GciTsClearStack(session, BigInt(r.err.context));
    return r.err.number;
  }

  function report(name: string, data: Record<string, unknown>) {
    const version = sh('System gemVersionReport at: #gsRelease');
    writeSync(
      2,
      `PROBE1102 ${JSON.stringify({ name, version, platform: process.platform, ...data })}\n`,
    );
  }

  it('reports the next Delay after a stop and idle, with no settle', async () => {
    const err = await stopDelay();
    await sleep(1000);
    report('raw-delay', { err, first: sh(timedDelay(2000)), second: sh(timedDelay(2000)) });
  }, 60_000);

  it('reports the next Semaphore timeout after a stop and idle, with no settle', async () => {
    const err = await stopDelay();
    await sleep(1000);
    report('raw-semaphore', { err, first: sh(SEMA_2S) });
  }, 60_000);

  it('reports the next Delay with the settle run at once after the stop', async () => {
    const err = await stopDelay();
    sh(PRIM_SETTLE);
    await sleep(1000);
    report('settle-early', { err, first: sh(timedDelay(2000)), second: sh(timedDelay(2000)) });
  }, 60_000);

  it('reports the next Delay with the settle run after the idle', async () => {
    const err = await stopDelay();
    await sleep(1000);
    sh(PRIM_SETTLE);
    report('settle-late', { err, first: sh(timedDelay(2000)), second: sh(timedDelay(2000)) });
  }, 60_000);

  it('reports when a forked process waiting 6 s wakes, after a stop, with no settle', async () => {
    sh(BG_FORK);
    const err = await stopDelay();
    await sleep(1000);
    const next = sh(timedDelay(100));
    const wokeSoon = sh(BG_WOKE);
    sh(timedDelay(6000));
    report('raw-background', { err, next, wokeSoon, wokeFinally: sh(BG_WOKE) });
  }, 60_000);

  it('reports when a forked process waiting 6 s wakes, after a stop, with the settle', async () => {
    sh(BG_FORK);
    const err = await stopDelay();
    await sleep(1000);
    sh(PRIM_SETTLE);
    const next = sh(timedDelay(100));
    const wokeSoon = sh(BG_WOKE);
    sh(timedDelay(6000));
    report('settle-background', { err, next, wokeSoon, wokeFinally: sh(BG_WOKE) });
  }, 60_000);
});

import { describe, it, vi } from 'vitest';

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

import type { ActiveSession } from '../activeSession';
import {
  GCI_PERFORM_FLAG_ENABLE_DEBUG,
  GCI_PERFORM_FLAG_INTERPRETED,
  OOP_CLASS_UTF8,
  OOP_ILLEGAL,
  OOP_NIL,
} from '../gciConstants';
import {
  NbCancelledError,
  NbSessionBusyError,
  clearInBackground,
  isRunning,
  pollNbToCompletion,
  whenSessionFree,
  stoppedRunHolds,
} from '../nbRunner';
import {
  installTranscriptSink,
  settleNbResult,
  startClientForwarderMode,
  tryEndClientForwarderMode,
} from '../transcriptSink';
import { executeFetchString, executeFetchStringAsync } from '../browserQueries';
import { testActiveSession } from './testActiveSession';
import { useIntegrationTest } from './useIntegrationTest';
import { forceStopSupport } from './forceStopSupport';

const FLAGS = GCI_PERFORM_FLAG_ENABLE_DEBUG | GCI_PERFORM_FLAG_INTERPRETED;

// Imitates macOS bunching an app's timers while it isn't in front: every timer fires only at the
// next multiple of TIMER_QUANTUM_MS, so timers due close together still fire in order.
const quantum = Number(process.env.TIMER_QUANTUM_MS ?? 0);
if (quantum > 0) {
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((fn: (...a: unknown[]) => void, ms = 0, ...args: unknown[]) => {
    const due = Date.now() + Math.max(0, Number(ms));
    const at = Math.ceil(due / quantum) * quantum;
    return realSetTimeout(fn, at - Date.now(), ...args);
  }) as typeof globalThis.setTimeout;
}
const STUCK_AFTER_MS = Number(process.env.STUCK_AFTER_MS ?? 40_000);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const ITERATIONS = Number(process.env.STRESS_ITERATIONS ?? 30);
let seed = Number(process.env.STRESS_SEED ?? Date.now() % 1_000_000);
const firstSeed = seed;
const rand = (): number => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
const note = (m: string) =>
  appendFileSync(LOG, `${new Date().toISOString().slice(11, 23)} TEST ${m}\n`);

type Outcome =
  | { kind: 'ok' }
  | { kind: 'error'; number: number; context: bigint }
  | { kind: 'cancelled' }
  | { kind: 'refused'; message: string }
  | { kind: 'threw'; message: string };

function counts(own: ActiveSession): string {
  const s = own as unknown as {
    hasUncollectedNonBlockingCall: boolean;
    workerCallsInProgress: number;
  };
  return `uncollected=${s.hasUncollectedNonBlockingCall} workers=${s.workerCallsInProgress} running=${isRunning(own)}`;
}

describe('issue 1119 stress: Transcript loops stopped and debugged, as the customer did', () => {
  let session: ActiveSession;
  useIntegrationTest(
    (t) => {
      session = testActiveSession(t.gciLibrary, t.session);
    },
    { sessions: 3 },
  );
  const { armedSession } = forceStopSupport(() => session);

  /** Runs `code` the way Execute It does: forwarding the Transcript, settling through its writes. */
  async function execute(
    own: ActiveSession,
    code: string,
    stopAfterMs?: number,
    presses = 1,
  ): Promise<Outcome> {
    let cancel: (() => void) | undefined;
    if (stopAfterMs !== undefined) {
      setTimeout(() => {
        for (let i = 0; i < presses; i++) setTimeout(() => cancel?.(), i * 150);
      }, stopAfterMs);
    }
    // As codeExecutor's runExecution, started inside whenSessionFree.
    const runExecution = async (): Promise<Outcome> => {
      startClientForwarderMode(own, code);
      try {
        const started = own.GciTsNbExecute(code, OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL, FLAGS, 0);
        if (!started.success) return { kind: 'refused', message: `start: ${started.err.number}` };
        const { err } = await pollNbToCompletion(
          own,
          (signal) => settleNbResult(own, () => {}, signal, FLAGS),
          {
            suppressNotification: true,
            disposableProcess: true,
            onStart: (c) => (cancel = c),
            onAbandonedCollected: () => void tryEndClientForwarderMode(own),
          },
        );
        if (err.number === 0) return { kind: 'ok' };
        return { kind: 'error', number: err.number, context: BigInt(err.context) };
      } finally {
        tryEndClientForwarderMode(own);
      }
    };
    try {
      return await whenSessionFree(own, runExecution);
    } catch (e) {
      if (e instanceof NbCancelledError) return { kind: 'cancelled' };
      if (e instanceof NbSessionBusyError) return { kind: 'refused', message: e.message };
      return { kind: 'threw', message: e instanceof Error ? e.message : String(e) };
    }
  }

  /** What the user sees trying an evaluate or a browser read now. */
  async function tryOthers(own: ActiveSession, label: string): Promise<void> {
    const outcome = await execute(own, '(3 + 4) printString');
    let read: string;
    try {
      read = executeFetchString(own, '(3 + 4) printString');
    } catch (e) {
      read = `refused: ${e instanceof Error ? e.message.slice(0, 50) : String(e)}`;
    }
    note(`  ${label}: evaluate=${outcome.kind} read=${read}`);
  }

  it('never leaves the session busy once nothing runs', async () => {
    note(`seed ${firstSeed}, ${ITERATIONS} iterations, timer quantum ${quantum} ms`);
    const own = armedSession();
    installTranscriptSink(own);
    let openDebugger: bigint | undefined;
    const closes: Promise<void>[] = [];
    const closeDebugger = (why: string): void => {
      if (openDebugger === undefined) return;
      const process = openDebugger;
      openDebugger = undefined;
      note(`  close debugger (${why}) ${counts(own)}`);
      closes.push(clearInBackground(own, process, undefined, [], { waitForRun: true }));
    };

    for (let i = 1; i <= ITERATIONS; i++) {
      const steps = 5 + Math.floor(rand() * 30);
      const mnu = rand() < 0.25;
      const code =
        `1 to: ${steps} do: [:i | Transcript show: i printString; cr. ` +
        `(Delay forMilliseconds: 100) wait]. ${mnu ? 'nil foo. ' : ''}#done`;
      const stopAt = rand() < 0.6 ? Math.floor(rand() * steps * 110) : undefined;
      const presses = rand() < 0.3 ? 2 : 1;
      note(
        `#${i} ${steps} steps${mnu ? ' +MNU' : ''} stopAt=${stopAt ?? '-'} presses=${presses} ${counts(own)}`,
      );

      const run = execute(own, code, stopAt, presses);
      if (rand() < 0.5) {
        const at = Math.floor(rand() * 1500);
        setTimeout(() => void tryOthers(own, `during run at ${at}ms`), at);
      }
      for (let r = 0; r < 3; r++) {
        if (rand() < 0.4) {
          const at = Math.floor(rand() * 2500);
          setTimeout(() => {
            executeFetchStringAsync(own, `'read ' , ${r} printString`).then(
              () => note(`  background read at ${at}ms: ok`),
              (e) =>
                note(
                  `  background read at ${at}ms: ${e instanceof Error ? e.message.slice(0, 40) : e}`,
                ),
            );
          }, at);
        }
      }
      if (openDebugger !== undefined && rand() < 0.5) {
        const at = Math.floor(rand() * 1500);
        setTimeout(() => closeDebugger(`during run at ${at}ms`), at);
      }
      const outcome = await run;
      note(
        `  outcome ${JSON.stringify(outcome, (_k, v) => (typeof v === 'bigint' ? String(v) : v))} ${counts(own)}`,
      );
      if (outcome.kind === 'error' && outcome.context !== OOP_NIL && outcome.context !== 0n) {
        closeDebugger('a new debugger opens');
        openDebugger = outcome.context;
        if (rand() < 0.5) {
          await sleep(Math.floor(rand() * 1000));
          closeDebugger('soon after it opened');
        }
      }

      // Nothing the user started is running now, except a debugger left open.
      const deadline = Date.now() + STUCK_AFTER_MS;
      while (Date.now() < deadline && (stoppedRunHolds(own) || own.isBusy())) await sleep(250);
      if (own.isBusy() || stoppedRunHolds(own)) {
        note(`  STUCK after #${i}: ${counts(own)} holds=${stoppedRunHolds(own)}`);
        await tryOthers(own, 'stuck');
        throw new Error(
          `Session left busy after iteration ${i} (seed ${firstSeed}): ${counts(own)}`,
        );
      }
      if (rand() < 0.3) await tryOthers(own, 'idle');
    }
    closeDebugger('end');
    await Promise.all(closes);
    note('done: never stuck');
  }, 3_600_000);
});

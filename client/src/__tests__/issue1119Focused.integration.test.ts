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
  pollNbToCompletion,
  whenSessionFree,
} from '../nbRunner';
import {
  installTranscriptSink,
  settleNbResult,
  startClientForwarderMode,
  tryEndClientForwarderMode,
} from '../transcriptSink';
import { executeFetchString } from '../browserQueries';
import { testActiveSession } from './testActiveSession';
import { useIntegrationTest } from './useIntegrationTest';
import { forceStopSupport } from './forceStopSupport';

const FLAGS = GCI_PERFORM_FLAG_ENABLE_DEBUG | GCI_PERFORM_FLAG_INTERPRETED;
const note = (m: string) =>
  appendFileSync(LOG, `${new Date().toISOString().slice(11, 23)} TEST ${m}\n`);
const loop = (steps: number) =>
  `1 to: ${steps} do: [:i | Transcript show: i printString; cr. (Delay forMilliseconds: ${process.env.STEP_MS ?? 100}) wait]. #done`;

type Outcome = { kind: string; number?: number; context?: string };

describe('issue 1119 focused: a quick stop while an earlier stopped run is still in a debugger', () => {
  let session: ActiveSession;
  useIntegrationTest(
    (t) => {
      session = testActiveSession(t.gciLibrary, t.session);
    },
    { sessions: 3 },
  );
  const { armedSession } = forceStopSupport(() => session);

  /** Runs `code` as Execute It does; `stopAfterMs` 0 stops it as soon as it starts. */
  async function execute(own: ActiveSession, code: string, stopAfterMs?: number): Promise<Outcome> {
    const runExecution = async (): Promise<Outcome> => {
      startClientForwarderMode(own, code);
      try {
        const started = own.GciTsNbExecute(code, OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL, FLAGS, 0);
        if (!started.success) return { kind: 'refused', number: started.err.number };
        const { err } = await pollNbToCompletion(
          own,
          (signal) => settleNbResult(own, () => {}, signal, FLAGS),
          {
            suppressNotification: true,
            disposableProcess: true,
            onStart: (cancel) => {
              if (stopAfterMs === 0) cancel();
              else if (stopAfterMs !== undefined) setTimeout(cancel, stopAfterMs);
            },
            onAbandonedCollected: () => void tryEndClientForwarderMode(own),
          },
        );
        if (err.number === 0) return { kind: 'ok' };
        return { kind: 'error', number: err.number, context: String(err.context) };
      } finally {
        tryEndClientForwarderMode(own);
      }
    };
    try {
      return await whenSessionFree(own, runExecution);
    } catch (e) {
      if (e instanceof NbCancelledError) return { kind: 'cancelled' };
      if (e instanceof NbSessionBusyError) return { kind: 'busy' };
      return { kind: 'threw', context: e instanceof Error ? e.message : String(e) };
    }
  }

  const cases: { debuggerOpen: boolean; quickStopMs: number; attempt: number }[] = [];
  for (const debuggerOpen of [true, false])
    for (const quickStopMs of (process.env.STOP_DELAYS ?? '0,20,50,100').split(',').map(Number))
      for (const attempt of [1, 2, 3]) cases.push({ debuggerOpen, quickStopMs, attempt });

  it.each(cases)(
    'debugger open=$debuggerOpen, second stop at $quickStopMs ms (attempt $attempt)',
    async ({ debuggerOpen, quickStopMs, attempt }) => {
      const label = `open=${debuggerOpen} stop=${quickStopMs}ms #${attempt}`;
      const own = armedSession();
      installTranscriptSink(own);

      const first = await execute(own, loop(30), 800);
      if (!debuggerOpen && first.context)
        await clearInBackground(own, BigInt(first.context), undefined, [], { waitForRun: true });

      const second = await execute(own, loop(30), quickStopMs);
      const sameProcess = first.context !== undefined && first.context === second.context;

      // Close whatever debuggers are open, as the user would. CLEAR_MODE: both (each debugger clears
      // its process, so a shared one twice), once (each distinct process once), none.
      const mode = process.env.CLEAR_MODE ?? 'both';
      const opened = [
        ...(debuggerOpen && first.context ? [first.context] : []),
        ...(second.context ? [second.context] : []),
      ].filter((p) => p !== String(OOP_NIL));
      const toClear = mode === 'none' ? [] : mode === 'once' ? [...new Set(opened)] : opened;
      for (const p of toClear) {
        await clearInBackground(own, BigInt(p), undefined, [], { waitForRun: true });
      }

      // Log every resume the third run makes, to see which one GemStone refuses.
      const realContinue = own.GciTsContinueWithAsync.bind(own);
      own.GciTsContinueWithAsync = async (...args: Parameters<typeof realContinue>) => {
        const answer = await realContinue(...args);
        note(`  ${label} third-run resume of ${String(args[0])}: err=${answer.err.number}`);
        return answer;
      };
      const third = await execute(own, loop(5));
      let plain: string;
      try {
        plain = executeFetchString(own, '(3 + 4) printString');
      } catch (e) {
        plain = `refused: ${e instanceof Error ? e.message.slice(0, 40) : String(e)}`;
      }
      const busy = own.isBusy();
      note(
        `${label} clear=${process.env.CLEAR_MODE ?? 'both'}: first=${JSON.stringify(first)} second=${JSON.stringify(second)} sameProcess=${sameProcess} ` +
          `cleared=${toClear.length} third=${JSON.stringify(third)} plain=${plain} busy=${busy}`,
      );
      expect({ third: third.kind, busy }).toEqual({ third: 'ok', busy: false });
    },
    60_000,
  );
});

import { expect, onTestFinished } from 'vitest';
import type { ActiveSession } from '../activeSession';
import { OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL } from '../gciConstants';
import { armForceStop } from '../forceStop';
import { NbCancelledError, runNbCall, stoppedRunHolds } from '../nbRunner';
import { endGemAfterTest } from './leftoverGem';

// Shared counters are seen by every session at once, with no commit, so a run can
// tell the test it has started and be told to end. Files run in parallel, so each
// session gets counters of its own, picked by its GemStone session number; a token
// of the run's own tells its value apart from a stale one. A stone has 1900
// counters by default (SHR_PAGE_CACHE_NUM_SHARED_COUNTERS);
// logoutDuringCall.integration.test.ts uses 998 and 999.
const IN_HANDLER_BASE = 1000;
const COUNTERS_PER_KIND = (1900 - IN_HANDLER_BASE) / 2;
const FINISH_BASE = IN_HANDLER_BASE + COUNTERS_PER_KIND;
const newToken = () => 1 + Math.floor(Math.random() * 2 ** 29);

/** `own`'s shared counter of the kind starting at `base`. */
function counterOf(own: ActiveSession, base: number): number {
  const [session, onStone] = own
    .executeAndFetchString(`System session printString, ' ', System numSharedCounters printString`)
    .split(' ')
    .map(Number);
  const counter = base + session;
  if (session >= COUNTERS_PER_KIND || counter >= onStone) {
    throw new Error(
      `Session ${session} has no shared counter of its own: it would need counter ${counter}, ` +
        `and the stone has ${onStone} (each kind gets ${COUNTERS_PER_KIND}, from the default 1900).`,
    );
  }
  return counter;
}

/** A run that resumes every stop. */
export const ignoresBreak = { loop: '[true] whileTrue: [nil]', catching: 'Break' } as const;
/** A run that resumes every exception, Force Stop's signal included. */
export const ignoresEverything = {
  loop: '[true] whileTrue: [nil]',
  catching: 'Exception',
} as const;

/** What the Force Stop stone tests share, for the session `getSession` answers. */
export function forceStopSupport(getSession: () => ActiveSession) {
  const sharedCounter = (index: number) =>
    Number(getSession().executeAndFetchString(`(System sharedCounter: ${index}) printString`));

  /**
   * A loop for a run that goes on until the test calls `finish`, however long a
   * stop takes to reach it; `finish` is also called when the test ends.
   */
  function loopUntilFinished(own: ActiveSession): { loop: string; finish: () => void } {
    const counter = counterOf(own, FINISH_BASE);
    const token = newToken();
    const finish = () =>
      void getSession().executeAndFetchString(
        `System sharedCounter: ${counter} setValue: ${token}. ''`,
      );
    onTestFinished(finish);
    return { loop: `[(System sharedCounter: ${counter}) = ${token}] whileFalse: [nil]`, finish };
  }

  /** A session of its own, armed as a login arms it; its gem is ended whatever the test does. */
  function armedSession(): ActiveSession {
    const from = getSession();
    const { session: own, err } = from.transientLogin(from.login);
    if (!own) throw new Error(`Login failed: ${err.message}`);
    endGemAfterTest(getSession, own);
    armForceStop(own);
    return own;
  }

  const deps = {
    loginTransient: (from: ActiveSession) => {
      const { session: sender, err } = from.transientLogin(from.login);
      if (!sender) throw new Error(`Login failed: ${err.message}`);
      return { session: sender, logout: () => void sender.logout() };
    },
  };

  /**
   * Start `loop` inside a handler that resumes every `catching`, press stop once
   * the handler is in place, and wait until the runner gives up waiting for it.
   * A stop pressed as the run starts can reach the gem before `on:do:` has set
   * the handler up, and the run then ends with the raw Break (#916, #1002).
   * `around` wraps the run's code, to give it more to do once the loop ends.
   */
  async function stopAndAbandon(
    own: ActiveSession,
    {
      loop,
      catching,
      around = (code) => code,
    }: { loop: string; catching: 'Break' | 'Exception'; around?: (code: string) => string },
  ): Promise<void> {
    const counter = counterOf(own, IN_HANDLER_BASE);
    const token = newToken();
    const code = around(
      `[System sharedCounter: ${counter} setValue: ${token}. ${loop}] on: ${catching} do: [:e | e resume]`,
    );
    let cancel: (() => void) | undefined;
    const run = runNbCall(
      own,
      () => own.GciTsNbExecute(code, OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL, 0, 0),
      () => own.GciTsNbResult(),
      { suppressNotification: true, disposableProcess: true, onStart: (c) => (cancel = c) },
    );
    let ended = false;
    run.then(
      () => (ended = true),
      () => (ended = true),
    );
    const deadline = Date.now() + 20_000;
    while (sharedCounter(counter) !== token) {
      if (ended) {
        const answer = await run.then(
          (r) => JSON.stringify(r, (_k, v) => (typeof v === 'bigint' ? String(v) : v)),
          (e) => String(e),
        );
        throw new Error(`The run ended before its handler was in place: ${answer}`);
      }
      if (Date.now() >= deadline)
        throw new Error('The run had not reached its handler after 20 s.');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    cancel!();
    await expect(run).rejects.toBeInstanceOf(NbCancelledError);
    expect(stoppedRunHolds(own)).toBe(true);
  }

  /** Waits for `run` to end either way a stop ends it: given up on, or answered. */
  async function settled(run: Promise<unknown>): Promise<void> {
    await run.then(
      () => {},
      (e) => {
        if (!(e instanceof NbCancelledError)) throw e;
      },
    );
  }

  const armed = (own: ActiveSession) =>
    own.executeAndFetchString('System signaledGemStoneSessionErrorStatus printString');

  return { armedSession, deps, stopAndAbandon, loopUntilFinished, settled, armed };
}

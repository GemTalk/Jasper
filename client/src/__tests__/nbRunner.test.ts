import { describe, it, expect, vi, afterEach, beforeEach, onTestFinished } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../gciLog', async (orig) => ({ ...(await orig()), logInfo: vi.fn() }));

import * as vscode from 'vscode';
import { logInfo } from '../gciLog';
import {
  STOP_CALLS_WAIT_MS,
  holdSessionUntilSettled,
  clearHolds,
  clearInBackground,
  isRunning,
  discardStoppedProcess,
  keepProcessesWhere,
  NbRunOptions,
  runNbCall,
  pollNbResultReady,
  NbCancelledError,
  NbSessionBusyError,
  ensureSessionFree,
  STOP_WAITING_AFTER_MS,
  EARLIEST_STOP_WAITING_MS,
  NOTICE_GRACE_MS,
  setStillRunningHandler,
  setStoppedRunCollectedHandler,
  setRunInProgressHandler,
  cancelRunOn,
  stoppedRunHolds,
  LATE_COLLECT_INTERVAL_MS,
  LATE_COLLECT_LIMIT_MS,
  whenSessionFree,
  whenSessionFreeOrRefused,
  forgetSession,
  stopCallsOn,
  stoppedRunCleared,
  sayStillRunningUnlessItEnds,
  sayWhatHolds,
  stopOnCancel,
  stoppedRunLetGo,
  whenNoStoppedRunHolds,
  READ_WAIT_MS,
  queuedReadHolds,
} from '../nbRunner';
import { GCI_ERR_OP_IN_PROGRESS, OOP_ILLEGAL, OOP_NIL } from '../gciConstants';
import { GciLibraryError, SESSION_BUSY_MESSAGE } from '../gciLibraryError';
import type { ActiveSession } from '../activeSession';
import { fakeActiveSession } from './fakeActiveSession';
import { sameObject } from './support/sameObject';

const noErr = { number: 0 } as const;

/** A little fake time for a stopped call to settle and its drain to begin. */
const SETTLE_MS = 400;

// The runner tracks an abandoned call per login, and a call that outlives the
// drain's budget stays tracked, so each fake session gets a handle of its own.
let nextSessionId = 1;

/**
 * Fake session, with its mock library and handle, whose gci returns a
 * scripted sequence of poll results. Each pollNbResultReady consumes the next
 * entry (1 = ready, 0 = pending, -1 = error).
 */
function makeSession(pollResults: { result: number; err?: unknown }[]) {
  let i = 0;
  const gci = {
    isAvailable: (name: string) => name === 'GciTsNbPoll',
    GciTsNbPoll: vi.fn(() => {
      const r = pollResults[Math.min(i, pollResults.length - 1)];
      i++;
      return { result: r.result, err: r.err ?? noErr };
    }),
    GciTsBreak: vi.fn((_session: unknown, _hard: boolean) => ({ result: 0, err: noErr })),
    GciTsSocket: vi.fn(() => ({ fd: 3, err: noErr })),
    GciTsNbExecute: vi.fn(() => ({ success: true, err: noErr })),
    GciTsNbResult: vi.fn(() => ({ result: 0, err: noErr })),
    GciTsClearStackAsync: vi.fn(() => ({ success: true, err: noErr })),
    GciTsReleaseObjs: vi.fn(() => ({ success: true, err: noErr })),
    logout: vi.fn(() => ({ sessionFreed: true })),
  };
  const handle = { h: 1 };
  return { session: fakeActiveSession({ id: nextSessionId++, handle, gci }), gci, handle };
}

describe('runNbCall', () => {
  it('rejects if the start call fails (no polling)', async () => {
    const { session } = makeSession([{ result: 1 }]);
    const onReady = vi.fn();
    await expect(
      runNbCall(
        session,
        () => ({ success: false, err: { number: 5, message: 'boom' } as never }),
        onReady,
      ),
    ).rejects.toThrow('boom');
    expect(onReady).not.toHaveBeenCalled();
  });

  it('rejects a start GemStone refuses as busy with an error that says so and keeps its number', async () => {
    const { session } = makeSession([{ result: 1 }]);

    const refused = runNbCall(
      session,
      () => ({
        success: false,
        err: { number: GCI_ERR_OP_IN_PROGRESS, message: 'operation in progress' } as never,
      }),
      vi.fn(),
    );

    await expect(refused).rejects.toBeInstanceOf(GciLibraryError);
    await expect(refused).rejects.toMatchObject({
      number: GCI_ERR_OP_IN_PROGRESS,
      message: SESSION_BUSY_MESSAGE,
    });
  });

  it('calls onReady and resolves with its value once the poll reports ready', async () => {
    const { session } = makeSession([{ result: 1 }]); // ready on first poll
    const result = await runNbCall(
      session,
      () => ({ success: true, err: noErr as never }),
      () => 'the-result',
    );
    expect(result).toBe('the-result');
  });

  it('rejects when polling reports an error (-1)', async () => {
    // Fake timers: the drain retries a poll error after the run has rejected, and
    // on real timers that retry would fire inside whichever test runs next.
    vi.useFakeTimers();
    try {
      const { session } = makeSession([{ result: -1, err: { number: 7, message: 'pollbad' } }]);
      await expect(
        runNbCall(
          session,
          () => ({ success: true, err: noErr as never }),
          () => 'unused',
        ),
      ).rejects.toThrow('pollbad');
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('keeps polling while pending, then resolves when ready', async () => {
    const { session, gci } = makeSession([{ result: 0 }, { result: 0 }, { result: 1 }]);
    const result = await runNbCall(
      session,
      () => ({ success: true, err: noErr as never }),
      () => 42,
    );
    expect(result).toBe(42);
    expect(gci.GciTsNbPoll).toHaveBeenCalledTimes(3);
  });

  it('propagates an error thrown by onReady (e.g. a fetch failure)', async () => {
    const { session } = makeSession([{ result: 1 }]);
    await expect(
      runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => {
          throw new Error('fetch failed');
        },
      ),
    ).rejects.toThrow('fetch failed');
  });
});

describe('pollNbResultReady', () => {
  it('uses GciTsNbPoll when available', () => {
    const { session, gci } = makeSession([{ result: 1 }]);
    expect(pollNbResultReady(session).result).toBe(1);
    expect(gci.GciTsNbPoll).toHaveBeenCalled();
  });

  it('falls back to the session socket when GciTsNbPoll is unavailable', () => {
    const gci = {
      isAvailable: () => false, // GciTsNbPoll absent (pre-3.7)
      GciTsSocket: vi.fn(() => ({ fd: -1, err: { number: 0 } })), // bad fd → -1
    };
    const session = fakeActiveSession({ id: 1, handle: { h: 1 }, gci });
    expect(pollNbResultReady(session).result).toBe(-1);
    expect(gci.GciTsSocket).toHaveBeenCalled();
  });
});

describe('runNbCall — cancellation', () => {
  // Drive the progress/cancel path: override withProgress to capture the
  // cancellation handler the loop registers, and use fake timers to cross the
  // ~2s progress threshold without real waiting.
  it('first cancel soft-breaks + reports progress; second stops waiting and rejects NbCancelledError', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci, handle } = makeSession([{ result: 0 }]); // always pending → loop keeps polling
      const reportSpy = vi.fn();
      let cancelHandler: (() => void) | undefined;
      vi.mocked(vscode.window.withProgress).mockImplementation((_opts: unknown, task: unknown) => {
        const token = {
          onCancellationRequested: (cb: () => void) => {
            cancelHandler = cb;
            return { dispose() {} };
          },
        };
        return (task as (p: unknown, t: unknown) => Promise<unknown>)({ report: reportSpy }, token);
      });

      const p = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'unused',
      );
      p.catch(() => {});
      // Advance past PROGRESS_THRESHOLD_MS (2000) so the progress block runs and
      // registers the cancellation handler.
      await vi.advanceTimersByTimeAsync(3000);
      expect(cancelHandler).toBeTypeOf('function');

      cancelHandler!(); // first cancel → soft break + acknowledgement
      expect(gci.GciTsBreak).toHaveBeenCalledWith(sameObject(handle), false);
      expect(reportSpy).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringMatching(/break/i) }),
      );

      cancelHandler!(); // second cancel → stop waiting now, with the soft break again
      await expect(p).rejects.toBeInstanceOf(NbCancelledError);
      expect(gci.GciTsBreak.mock.calls.map(([, hard]) => hard)).toEqual([false, false]);

      await vi.advanceTimersByTimeAsync(3000); // let the drain finish
      vi.clearAllTimers();
    } finally {
      vi.useRealTimers();
      vi.mocked(vscode.window.withProgress).mockReset();
    }
  });

  // The in-panel Cancel button drives cancellation through opts.onStart, which
  // works even before the ~2s notification would appear (no toast involved).
  it('hands out an external cancel via onStart that soft-breaks, then stops waiting', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci, handle } = makeSession([{ result: 0 }]); // always pending → never settles on its own
      let cancel: (() => void) | undefined;
      const p = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'unused',
        {
          onStart: (c) => {
            cancel = c;
          },
        },
      );
      p.catch(() => {});

      expect(cancel).toBeTypeOf('function');

      cancel!(); // first → soft break
      expect(gci.GciTsBreak).toHaveBeenCalledWith(sameObject(handle), false);

      cancel!(); // second → stop waiting now
      await expect(p).rejects.toBeInstanceOf(NbCancelledError);
      expect(gci.GciTsBreak).not.toHaveBeenCalledWith(handle, true);

      // Let the background drain finish; tearing the timers down mid-drain would
      // leave the session marked as still draining for every later call.
      await vi.advanceTimersByTimeAsync(3000);
      vi.clearAllTimers();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('runNbCall — one press is enough', () => {
  /** A call that never answers on its own, with its canceller. */
  function stoppableCall() {
    const { session, gci, handle } = makeSession([{ result: 0 }]);
    let cancel: (() => void) | undefined;
    const p = runNbCall(
      session,
      () => ({ success: true, err: noErr as never }),
      () => 'unused',
      {
        suppressNotification: true,
        onStart: (c) => {
          cancel = c;
        },
      },
    );
    // Rejects inside a timer tick, a turn before `expect(p).rejects` would attach
    // a handler, which Node reports as an unhandled rejection.
    p.catch(() => {});
    return { p, cancel: () => cancel!(), gci, handle };
  }

  it('stops waiting by itself if the call is still going after the soft break', async () => {
    vi.useFakeTimers();
    try {
      const { p, cancel, gci, handle } = stoppableCall();
      await vi.advanceTimersByTimeAsync(EARLIEST_STOP_WAITING_MS);
      const settled = vi.fn();
      p.then(settled, settled);

      cancel();
      expect(gci.GciTsBreak).toHaveBeenCalledWith(sameObject(handle), false);

      await vi.advanceTimersByTimeAsync(STOP_WAITING_AFTER_MS - 50);
      expect(settled).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(100);
      await expect(p).rejects.toBeInstanceOf(NbCancelledError);

      await vi.advanceTimersByTimeAsync(3000); // let the drain finish
      vi.clearAllTimers();
    } finally {
      vi.useRealTimers();
    }
  });

  it('never sends a hard break, however long the call goes on', async () => {
    // Sent after a soft break, a hard break arrives as another soft one, and where
    // it lands as a hard one it skips the code's own cleanup (measured on 3.6.2
    // and 3.7.5). Stopping waiting is what gives the user the editor back.
    vi.useFakeTimers();
    try {
      const { p, cancel, gci, handle } = stoppableCall();
      cancel();
      await vi.advanceTimersByTimeAsync(LATE_COLLECT_LIMIT_MS);
      await expect(p).rejects.toBeInstanceOf(NbCancelledError);
      expect(gci.GciTsBreak).not.toHaveBeenCalledWith(handle, true);
      // The press, once more as the runner stops waiting, and a few times while
      // the call is collected in the background; never without end.
      expect(gci.GciTsBreak.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(gci.GciTsBreak.mock.calls.length).toBeLessThanOrEqual(7);
      vi.clearAllTimers();
    } finally {
      vi.useRealTimers();
    }
  });

  // A soft break that reaches the gem before it has started the call is lost,
  // and the call runs on (measured on 3.6.8 and 3.7.5).
  it('sends the soft break again when it stops waiting on a call still going', async () => {
    vi.useFakeTimers();
    try {
      const { p, cancel, gci, handle } = stoppableCall();
      cancel();
      expect(gci.GciTsBreak).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(EARLIEST_STOP_WAITING_MS + 100);
      await expect(p).rejects.toBeInstanceOf(NbCancelledError);

      expect(gci.GciTsBreak.mock.calls).toEqual([
        [sameObject(handle), false],
        [sameObject(handle), false],
      ]);
      vi.clearAllTimers();
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends it again from the background once the gem has had time to start, after two quick presses', async () => {
    // Two presses at once send both soft breaks before the gem may have started
    // the call, and both are then lost.
    vi.useFakeTimers();
    try {
      const { p, cancel, gci } = stoppableCall();
      cancel();
      cancel();
      await expect(p).rejects.toBeInstanceOf(NbCancelledError);
      const atOnce = gci.GciTsBreak.mock.calls.length;

      // Past the drain's 2s budget, then 2s of background collection.
      await vi.advanceTimersByTimeAsync(2000 + 4 * LATE_COLLECT_INTERVAL_MS + 100);
      expect(gci.GciTsBreak.mock.calls.length).toBe(atOnce + 1);

      // Once the gem lets go, no more.
      gci.GciTsNbPoll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(10 * LATE_COLLECT_INTERVAL_MS);
      expect(gci.GciTsBreak.mock.calls.length).toBe(atOnce + 1);
      expect(gci.GciTsBreak.mock.calls.every(([, hard]) => hard === false)).toBe(true);
      vi.clearAllTimers();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not send it again to a call the first soft break stopped', async () => {
    vi.useFakeTimers();
    try {
      const { p, cancel, gci } = stoppableCall();
      p.catch(() => {});
      cancel();
      gci.GciTsNbPoll.mockReturnValue({ result: 1, err: noErr });

      await vi.advanceTimersByTimeAsync(EARLIEST_STOP_WAITING_MS + 100);

      expect(gci.GciTsBreak).toHaveBeenCalledTimes(1);
      vi.clearAllTimers();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does nothing at a press after the call has ended', async () => {
    vi.useFakeTimers();
    try {
      const { p, cancel, gci } = stoppableCall();
      gci.GciTsNbPoll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(100);
      await expect(p).resolves.toBe('unused');

      cancel();
      cancel();
      await vi.advanceTimersByTimeAsync(EARLIEST_STOP_WAITING_MS + NOTICE_GRACE_MS);

      expect(gci.GciTsBreak).not.toHaveBeenCalled();
      expect(vscode.window.setStatusBarMessage).not.toHaveBeenCalledWith(
        expect.stringContaining('Stopping…'),
        expect.anything(),
      );
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("waits until the call's early window is over before it stops waiting", async () => {
    // A break sent in a call's first ~2s does not land until ~2s in, so a press at
    // the very start must not count its wait from the press.
    vi.useFakeTimers();
    try {
      const { p, cancel } = stoppableCall();
      const settled = vi.fn();
      p.then(settled, settled);
      cancel();

      await vi.advanceTimersByTimeAsync(EARLIEST_STOP_WAITING_MS - 50);
      expect(settled).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(100);
      await expect(p).rejects.toBeInstanceOf(NbCancelledError);

      await vi.advanceTimersByTimeAsync(3000);
      vi.clearAllTimers();
    } finally {
      vi.useRealTimers();
    }
  });

  it('measures the wait by elapsed time, not the wall clock', async () => {
    // An NTP step or a resumed VM moves the wall clock with no real time passing;
    // setSystemTime moves the faked Date and leaves performance.now where it was.
    vi.useFakeTimers();
    try {
      const { p, cancel } = stoppableCall();
      const settled = vi.fn();
      p.then(settled, settled);
      vi.setSystemTime(Date.now() + 60_000);
      cancel();

      await vi.advanceTimersByTimeAsync(EARLIEST_STOP_WAITING_MS - 50);
      expect(settled).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(100);
      await expect(p).rejects.toBeInstanceOf(NbCancelledError);
      await vi.advanceTimersByTimeAsync(3000);
      vi.clearAllTimers();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the answer the gem gave the soft break, rather than stopping waiting', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci, handle } = makeSession([{ result: 0 }, { result: 0 }, { result: 1 }]);
      let cancel: (() => void) | undefined;
      const p = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'answered the break',
        {
          suppressNotification: true,
          onStart: (c) => {
            cancel = c;
          },
        },
      );
      cancel!();
      await vi.advanceTimersByTimeAsync(EARLIEST_STOP_WAITING_MS + STOP_WAITING_AFTER_MS);
      await expect(p).resolves.toBe('answered the break');
      expect(gci.GciTsBreak).toHaveBeenCalledTimes(1);
      expect(gci.GciTsBreak).toHaveBeenCalledWith(sameObject(handle), false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('telling the user a stopped run is still running', () => {
  /** A run that never answers, its canceller, and a recording still-running handler. */
  function setup(answers = [{ result: 0 }]) {
    const { session, gci } = makeSession(answers);
    const told = vi.fn();
    setStillRunningHandler(told);
    let cancel: (() => void) | undefined;
    const run = runNbCall(
      session,
      () => ({ success: true, err: noErr as never }),
      () => 'answered',
      { suppressNotification: true, onStart: (c) => (cancel = c) },
    );
    run.catch(() => {});
    return { session, gci, told, run, cancel: () => cancel!() };
  }

  afterEach(() => setStillRunningHandler(undefined));

  it('tells once, when it stops waiting for a run the user stopped', async () => {
    vi.useFakeTimers();
    try {
      const { session, told, run, cancel } = setup();
      cancel();
      await vi.advanceTimersByTimeAsync(EARLIEST_STOP_WAITING_MS + NOTICE_GRACE_MS + 100);

      await expect(run).rejects.toBeInstanceOf(NbCancelledError);
      expect(told).toHaveBeenCalledTimes(1);
      expect(told).toHaveBeenCalledWith(session);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  // A double-click on Cancel stops waiting at once, before the gem has had time to answer.
  it('tells nothing when the gem answers just after a second press', async () => {
    vi.useFakeTimers();
    try {
      const { told, run, cancel } = setup([{ result: 0 }, { result: 0 }, { result: 1 }]);
      cancel();
      cancel();
      await expect(run).rejects.toBeInstanceOf(NbCancelledError);

      await vi.advanceTimersByTimeAsync(NOTICE_GRACE_MS + 100);

      expect(told).not.toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('tells nothing when the gem answers the stop', async () => {
    vi.useFakeTimers();
    try {
      const { told, run, cancel } = setup([{ result: 0 }, { result: 1 }]);
      cancel();
      await vi.advanceTimersByTimeAsync(EARLIEST_STOP_WAITING_MS + 100);

      await expect(run).resolves.toBe('answered');
      expect(told).not.toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('tells nothing, and shows no "Stopping…", for a run stopped by a logout', async () => {
    vi.useFakeTimers();
    try {
      const { session, told, run } = setup();
      void stopCallsOn(session);
      await vi.advanceTimersByTimeAsync(SETTLE_MS);

      await expect(run).rejects.toBeInstanceOf(NbCancelledError);
      expect(told).not.toHaveBeenCalled();
      expect(vscode.window.setStatusBarMessage).not.toHaveBeenCalled();
    } finally {
      await vi.runAllTimersAsync();
      vi.useRealTimers();
    }
  });

  it('still stops waiting when "Stopping…" cannot be shown', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(vscode.window.setStatusBarMessage).mockImplementationOnce(() => {
        throw new Error('no status bar');
      });
      const { told, run, cancel } = setup();
      cancel();
      await vi.advanceTimersByTimeAsync(EARLIEST_STOP_WAITING_MS + NOTICE_GRACE_MS + 100);

      await expect(run).rejects.toBeInstanceOf(NbCancelledError);
      expect(told).toHaveBeenCalledTimes(1);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('shows "Stopping…" from the first press until the run ends', async () => {
    vi.useFakeTimers();
    try {
      const { cancel } = setup([{ result: 0 }, { result: 1 }]);
      cancel();

      expect(vscode.window.setStatusBarMessage).toHaveBeenCalledWith(
        expect.stringContaining('Stopping…'),
        expect.any(Promise),
      );
      const statusCalls = (vscode.window.setStatusBarMessage as unknown as ReturnType<typeof vi.fn>)
        .mock.calls;
      const hideWhen = statusCalls[0][1] as Promise<void>;
      let hidden = false;
      void hideWhen.then(() => (hidden = true));
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      expect(hidden).toBe(true);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

describe('runNbCall — notification suppression', () => {
  it('does NOT show the 2s notification when suppressNotification is set', async () => {
    vi.useFakeTimers();
    vi.mocked(vscode.window.withProgress).mockClear();
    try {
      const { session } = makeSession([{ result: 0 }]); // pending forever
      const p = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'x',
        { suppressNotification: true },
      );
      p.catch(() => {}); // we abandon the call; swallow the (never-fired) rejection

      await vi.advanceTimersByTimeAsync(3000); // well past the 2s threshold

      expect(vscode.window.withProgress).not.toHaveBeenCalled();
      vi.clearAllTimers();
    } finally {
      vi.useRealTimers();
      vi.mocked(vscode.window.withProgress).mockReset();
    }
  });

  it('shows the 2s notification when suppressNotification is not set', async () => {
    vi.useFakeTimers();
    vi.mocked(vscode.window.withProgress).mockImplementation(() => new Promise<never>(() => {}));
    try {
      const { session } = makeSession([{ result: 0 }]);
      const p = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'x',
        { title: 'GemStone: working…' },
      );
      p.catch(() => {});

      await vi.advanceTimersByTimeAsync(3000);

      expect(vscode.window.withProgress).toHaveBeenCalled();
      vi.clearAllTimers();
    } finally {
      vi.useRealTimers();
      vi.mocked(vscode.window.withProgress).mockReset();
    }
  });

  it('shows the notification for a slow onReady, not only for slow polling', async () => {
    // The threshold used to be counted inside the poll loop, and that loop stops
    // the moment the call first reports ready. A Transcript write makes the call
    // ready within milliseconds and then streams output from inside onReady for
    // as long as the user's code runs, so such a run got no notification however
    // long it lasted -- and the Cancel on this notification is the only way to
    // stop a run (#646). Ready at once, onReady never settles.
    vi.useFakeTimers();
    vi.mocked(vscode.window.withProgress).mockImplementation(() => new Promise<never>(() => {}));
    try {
      const { session } = makeSession([{ result: 1 }]);
      const p = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => new Promise<string>(() => {}),
        { title: 'GemStone: working…' },
      );
      p.catch(() => {});

      await vi.advanceTimersByTimeAsync(3000);

      expect(vscode.window.withProgress).toHaveBeenCalled();
      vi.clearAllTimers();
    } finally {
      vi.useRealTimers();
      vi.mocked(vscode.window.withProgress).mockReset();
    }
  });

  it('never shows the notification for a call that finished before the threshold', async () => {
    // The other half of moving to a wall-clock timer: it is armed at the start of
    // every call, so it has to be disarmed when the call settles or a fast
    // operation would flash a notification seconds after it was done.
    vi.useFakeTimers();
    vi.mocked(vscode.window.withProgress).mockImplementation(() => new Promise<never>(() => {}));
    try {
      const { session } = makeSession([{ result: 1 }]);
      await runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'done quickly',
        { title: 'GemStone: working…' },
      );

      await vi.advanceTimersByTimeAsync(3000);

      expect(vscode.window.withProgress).not.toHaveBeenCalled();
      vi.clearAllTimers();
    } finally {
      vi.useRealTimers();
      vi.mocked(vscode.window.withProgress).mockReset();
    }
  });
});

describe('after the runner stops waiting', () => {
  it('collects the abandoned result, so the session is usable again', async () => {
    // Giving up on a call does not end it: until the result is taken, the session
    // reports a call in progress and refuses the next one — which reads as the
    // NEXT run silently doing nothing.
    vi.useFakeTimers();
    try {
      // Never ready on its own, so only the break can settle this call.
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      let cancel: (() => void) | undefined;
      const p = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'unreachable',
        {
          suppressNotification: true,
          onStart: (c) => {
            cancel = c;
          },
        },
      );
      p.catch(() => {});

      cancel!(); // soft
      cancel!(); // stop waiting
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      await expect(p).rejects.toBeInstanceOf(NbCancelledError);
      expect(gci.GciTsNbResult).not.toHaveBeenCalled();

      // The drain polls in the background until the abandoned result is ready.
      poll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(500);
      expect(gci.GciTsNbResult).toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('clears the process the break stopped when the caller declared it disposable', async () => {
    // A process stopped inside a Transcript write still holds the session's
    // Transcript semaphore, and every later write fails until it is cleared --
    // measured on 3.6.2 and 3.7.5. Nobody else will clear it: the caller has
    // already been handed NbCancelledError.
    vi.useFakeTimers();
    try {
      const { session, gci, handle } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      (gci.GciTsNbResult as ReturnType<typeof vi.fn>).mockReturnValue({
        result: 1n,
        err: { number: 6003, context: 0x4242n },
      });
      let cancel: (() => void) | undefined;
      const p = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'unreachable',
        {
          suppressNotification: true,
          disposableProcess: true,
          onStart: (c) => {
            cancel = c;
          },
        },
      );
      p.catch(() => {});
      cancel!();
      cancel!();
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      await expect(p).rejects.toBeInstanceOf(NbCancelledError);

      poll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(500);

      expect(gci.GciTsClearStackAsync).toHaveBeenCalledWith(sameObject(handle), 0x4242n);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('unexports a disposable process and its exception once the process is cleared', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci, handle } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      (gci.GciTsNbResult as ReturnType<typeof vi.fn>).mockReturnValue({
        result: 1n,
        err: { number: 6003, context: 0x4242n, exceptionObj: 0x4343n },
      });
      let cancel: (() => void) | undefined;
      const p = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'unreachable',
        {
          suppressNotification: true,
          disposableProcess: true,
          onStart: (c) => {
            cancel = c;
          },
        },
      );
      p.catch(() => {});
      cancel!();
      cancel!();
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      await expect(p).rejects.toBeInstanceOf(NbCancelledError);

      poll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(500);

      expect(gci.GciTsReleaseObjs).toHaveBeenCalledWith(handle, [0x4242n, 0x4343n]);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  /** A disposable call that answers 0x5151 just as the runner stops waiting for it. */
  async function collectedAfterStoppingWaiting(options: NbRunOptions) {
    const made = makeSession([{ result: 0 }]);
    const poll = made.gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
    poll.mockReturnValue({ result: 0, err: noErr });
    (made.gci.GciTsNbResult as ReturnType<typeof vi.fn>).mockReturnValue({
      result: 0x5151n,
      err: noErr,
    });
    let cancel: (() => void) | undefined;
    const p = runNbCall(
      made.session,
      () => ({ success: true, err: noErr as never }),
      () => 'unreachable',
      {
        ...options,
        suppressNotification: true,
        disposableProcess: true,
        onStart: (c) => {
          cancel = c;
        },
      },
    );
    p.catch(() => {});
    cancel!();
    cancel!();
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    await expect(p).rejects.toBeInstanceOf(NbCancelledError);
    poll.mockReturnValue({ result: 1, err: noErr });
    await vi.advanceTimersByTimeAsync(500);
    return made;
  }

  it('unexports the result of a call that finished as the runner stopped waiting, when the call owns it', async () => {
    vi.useFakeTimers();
    try {
      const { gci, handle } = await collectedAfterStoppingWaiting({ disposableResult: true });

      expect(gci.GciTsReleaseObjs).toHaveBeenCalledWith(handle, [0x5151n]);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('keeps the result of a call that finished as the runner stopped waiting exported, unless the call owns it', async () => {
    // The debugger's in-frame evaluation: `self` answers an object the panel may
    // already hold exported, and unexporting it would unexport it for the panel.
    vi.useFakeTimers();
    try {
      const { gci } = await collectedAfterStoppingWaiting({});

      expect(gci.GciTsReleaseObjs).not.toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('leaves the stopped process alone when the caller did not declare it disposable', async () => {
    // What a debugger step is: the message is performed ON the process the panel
    // is showing, so the process a break stops is the user's stack, not the
    // call's own litter. Clearing it would unwind that stack to nothing while
    // the panel still says "Step cancelled." and offers to step again. Same
    // drain, same break -- only the caller's declaration differs.
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      (gci.GciTsNbResult as ReturnType<typeof vi.fn>).mockReturnValue({
        result: 1n,
        err: { number: 6003, context: 0x4242n },
      });
      let cancel: (() => void) | undefined;
      const p = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'unreachable',
        {
          suppressNotification: true,
          onStart: (c) => {
            cancel = c;
          },
        },
      );
      p.catch(() => {});
      cancel!();
      cancel!();
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      await expect(p).rejects.toBeInstanceOf(NbCancelledError);

      poll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(500);

      // Still drained -- the session has to go back to idle either way, or the
      // next step is refused as "an operation is in progress".
      expect(gci.GciTsNbResult).toHaveBeenCalled();
      expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();
      expect(gci.GciTsReleaseObjs).not.toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('runs onAbandonedCollected once the abandoned result is collected, not before', async () => {
    // Execute It ends clientForwarder mode here: its own `finally` ran while
    // the call was still being collected, and GemStone refused it.
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      const collected = vi.fn(() => {
        expect(gci.GciTsNbResult).toHaveBeenCalled();
      });
      let cancel: (() => void) | undefined;
      const p = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'unreachable',
        {
          suppressNotification: true,
          onStart: (c) => {
            cancel = c;
          },
          onAbandonedCollected: collected,
        },
      );
      p.catch(() => {});
      cancel!();
      cancel!();
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      await expect(p).rejects.toBeInstanceOf(NbCancelledError);
      expect(collected).not.toHaveBeenCalled();

      poll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(500);
      expect(collected).toHaveBeenCalledTimes(1);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('does not run onAbandonedCollected while the stopped call is uncollected', async () => {
    // The session is still busy (or gone): an end call there would only be refused.
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      (gci.GciTsNbPoll as ReturnType<typeof vi.fn>).mockReturnValue({
        result: 0,
        err: noErr,
      });
      const collected = vi.fn();
      let cancel: (() => void) | undefined;
      const p = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'unreachable',
        {
          suppressNotification: true,
          onStart: (c) => {
            cancel = c;
          },
          onAbandonedCollected: collected,
        },
      );
      p.catch(() => {});
      cancel!();
      cancel!();
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      await expect(p).rejects.toBeInstanceOf(NbCancelledError);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(collected).not.toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('stops polling in the background for a session that never answers', async () => {
    // Better a bounded background poll than one that outlives the window.
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      (gci.GciTsNbPoll as ReturnType<typeof vi.fn>).mockReturnValue({
        result: 0,
        err: noErr,
      });
      let cancel: (() => void) | undefined;
      const p = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'unreachable',
        {
          suppressNotification: true,
          onStart: (c) => {
            cancel = c;
          },
        },
      );
      p.catch(() => {});
      cancel!();
      cancel!();
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      await expect(p).rejects.toBeInstanceOf(NbCancelledError);

      await vi.advanceTimersByTimeAsync(LATE_COLLECT_LIMIT_MS + 60_000);

      expect(gci.GciTsNbResult).not.toHaveBeenCalled();
      // Silently stopping leaves a session that refuses every call with no
      // trace of why.
      expect(vi.mocked(logInfo)).toHaveBeenCalledWith(
        expect.stringContaining('Stopped polling for a cancelled call'),
      );
      const pollsAfterStopping = (gci.GciTsNbPoll as ReturnType<typeof vi.fn>).mock.calls.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect((gci.GciTsNbPoll as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
        pollsAfterStopping,
      );
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

/**
 * Start a run on `session`, stop it with a soft break and then a second press
 * that stops waiting, answering once the run has rejected. `poll` stays pending throughout, so the stopped call
 * is still uncollected when this returns.
 */
async function stopRun(
  session: ReturnType<typeof makeSession>['session'],
  opts: { disposableProcess?: boolean; onAbandonedCollected?: () => void } = {},
): Promise<void> {
  let cancel: (() => void) | undefined;
  const p = runNbCall(
    session,
    () => session.GciTsNbExecute('nil', OOP_ILLEGAL, OOP_ILLEGAL, OOP_NIL, 0, 0),
    () => 'unreachable',
    {
      suppressNotification: true,
      onStart: (c) => {
        cancel = c;
      },
      ...opts,
    },
  );
  p.catch(() => {});
  cancel!();
  cancel!();
  await vi.advanceTimersByTimeAsync(SETTLE_MS);
  await expect(p).rejects.toBeInstanceOf(NbCancelledError);
}

/** Fake time past the drain's own budget (40 polls, 50ms apart). */
const PAST_DRAIN_BUDGET_MS = 3000;

describe('a stopped call the gem takes longer than the drain budget to finish', () => {
  // The gem goes on working after a break until it reaches a point where it can
  // stop: a slow ensure: block, a slow tearDown, or just a loaded machine. Until
  // its result is collected, GemStone refuses every call on the session.

  it('is collected once the gem answers, so the session is usable again', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      await stopRun(session);
      await vi.advanceTimersByTimeAsync(PAST_DRAIN_BUDGET_MS);
      expect(gci.GciTsNbResult).not.toHaveBeenCalled();

      poll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(1000);
      expect(gci.GciTsNbResult).toHaveBeenCalledTimes(1);

      // Nothing left to collect: the next run starts at once.
      const start = vi.fn(() => ({ success: true, err: noErr as never }));
      await expect(
        runNbCall(session, start, () => 'next', { suppressNotification: true }),
      ).resolves.toBe('next');
      expect(start).toHaveBeenCalledTimes(1);
      expect(gci.GciTsNbResult).toHaveBeenCalledTimes(1);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('refuses a new run with a message that says why, without starting it', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      (gci.GciTsNbPoll as ReturnType<typeof vi.fn>).mockReturnValue({ result: 0, err: noErr });
      await stopRun(session);
      await vi.advanceTimersByTimeAsync(PAST_DRAIN_BUDGET_MS);

      const start = vi.fn(() => ({ success: true, err: noErr as never }));
      const next = runNbCall(session, start, () => 'never', { suppressNotification: true });

      await expect(next).rejects.toBeInstanceOf(NbSessionBusyError);
      await expect(next).rejects.toThrow(/still finishing/);
      expect(start).not.toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('still counts the session as held when collecting the call starts clearing its process', async () => {
    // Force Stop polls this and turns signals back on once it says free; the
    // clear's worker thread would refuse that call.
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      await stopRun(session, { disposableProcess: true });
      await vi.advanceTimersByTimeAsync(PAST_DRAIN_BUDGET_MS);

      poll.mockReturnValue({ result: 1, err: noErr });
      vi.mocked(gci.GciTsNbResult).mockReturnValue({
        result: 0,
        err: { ...noErr, number: 6010, context: 0x4242n } as never,
      });
      gci.GciTsClearStackAsync.mockReturnValueOnce(new Promise(() => {}) as never);

      expect(stoppedRunHolds(session)).toBe(true);
      expect(gci.GciTsClearStackAsync).toHaveBeenCalledWith(expect.anything(), 0x4242n);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("keeps an open Debugger's process when a stopped call's late answer names it", async () => {
    vi.useFakeTimers();
    keepProcessesWhere((_id, process) => process === 0x4242n);
    try {
      const { session, gci, handle } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      await stopRun(session, { disposableProcess: true });
      await vi.advanceTimersByTimeAsync(PAST_DRAIN_BUDGET_MS);

      poll.mockReturnValue({ result: 1, err: noErr });
      vi.mocked(gci.GciTsNbResult).mockReturnValue({
        result: 0,
        err: { ...noErr, number: 6003, context: 0x4242n, exceptionObj: 0x4343n } as never,
      });
      await vi.waitFor(() => expect(stoppedRunHolds(session)).toBe(false));

      expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();
      expect(gci.GciTsReleaseObjs).toHaveBeenCalledWith(handle, [0x4343n]);
    } finally {
      keepProcessesWhere(() => false);
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('collects the result when the next run starts, if it is ready by then', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      await stopRun(session);
      await vi.advanceTimersByTimeAsync(PAST_DRAIN_BUDGET_MS);

      // Ready, but the background poll has not been round to see it yet.
      poll.mockReturnValue({ result: 1, err: noErr });
      const order: string[] = [];
      vi.mocked(gci.GciTsNbResult).mockImplementation(() => {
        order.push('collect');
        return { result: 0, err: noErr };
      });
      const run = runNbCall(
        session,
        () => {
          order.push('start');
          return { success: true, err: noErr as never };
        },
        () => 'next',
        { suppressNotification: true },
      );

      await expect(run).resolves.toBe('next');
      expect(order.slice(0, 2)).toEqual(['collect', 'start']);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('finishes the stopped call the same way a prompt collection does', async () => {
    // Clearing the process gives back the Transcript semaphore it may hold, and
    // onAbandonedCollected is where Execute It ends clientForwarder mode.
    vi.useFakeTimers();
    try {
      const { session, gci, handle } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      vi.mocked(gci.GciTsNbResult).mockReturnValue({
        result: 1n,
        err: { number: 6003, context: 0x4242n },
      } as never);
      const collected = vi.fn();
      await stopRun(session, { disposableProcess: true, onAbandonedCollected: collected });
      await vi.advanceTimersByTimeAsync(PAST_DRAIN_BUDGET_MS);
      expect(collected).not.toHaveBeenCalled();

      poll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(1000);

      expect(gci.GciTsClearStackAsync).toHaveBeenCalledWith(sameObject(handle), 0x4242n);
      expect(collected).toHaveBeenCalledTimes(1);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('still collects on demand after the background poll has stopped', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      await stopRun(session);
      await vi.advanceTimersByTimeAsync(LATE_COLLECT_LIMIT_MS + 60_000);

      poll.mockReturnValue({ result: 1, err: noErr });
      await expect(
        runNbCall(
          session,
          () => ({ success: true, err: noErr as never }),
          () => 'next',
          { suppressNotification: true },
        ),
      ).resolves.toBe('next');
      expect(gci.GciTsNbResult).toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('is collected when the calls on its session are stopped, without waiting for the next poll', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      await stopRun(session);
      await vi.advanceTimersByTimeAsync(PAST_DRAIN_BUDGET_MS);
      poll.mockReturnValue({ result: 1, err: noErr });

      await stopCallsOn(session);

      expect(gci.GciTsNbResult).toHaveBeenCalledTimes(1);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('stops polling once the session is logged out', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      await stopRun(session);
      await vi.advanceTimersByTimeAsync(PAST_DRAIN_BUDGET_MS);

      session.logout();
      const pollsAtLogout = poll.mock.calls.length;
      await vi.advanceTimersByTimeAsync(60_000);

      expect(poll.mock.calls.length).toBe(pollsAtLogout);
      // A logged-out session says so, not that it is still busy.
      await expect(
        runNbCall(
          session,
          () => session.GciTsNbExecute('3 + 4', 0n, 0n, 0n, 0, 0),
          () => 'never',
          { suppressNotification: true },
        ),
      ).rejects.toThrow('The GemStone session is logged out.');
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

describe('a session whose stopped call is still being drained', () => {
  // The drain's 2s after the runner stops waiting: the stopped call is still on the session,
  // and a call from the main thread is refused, or, while a worker owns the
  // session, can kill the process.

  /** Stop a call, and stay short of the drain's budget. */
  async function stopAndStayInTheDrain(session: ReturnType<typeof makeSession>['session']) {
    let cancel: (() => void) | undefined;
    const p = runNbCall(
      session,
      () => ({ success: true, err: noErr as never }),
      () => 'x',
      {
        suppressNotification: true,
        onStart: (c) => {
          cancel = c;
        },
      },
    );
    p.catch(() => {});
    cancel!();
    cancel!();
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    await expect(p).rejects.toBeInstanceOf(NbCancelledError);
  }

  it('refuses a call that cannot wait, with a message that says why', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      (gci.GciTsNbPoll as ReturnType<typeof vi.fn>).mockReturnValue({ result: 0, err: noErr });
      await stopAndStayInTheDrain(session);

      expect(() => ensureSessionFree(session)).toThrow(/still finishing/);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('holds a call that can wait until the drain is over', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      await stopAndStayInTheDrain(session);
      const start = vi.fn(() => 'started');
      const wait = whenSessionFree(session, start);
      expect(start).not.toHaveBeenCalled();

      poll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(100);

      await expect(wait).resolves.toBe('started');
      expect(gci.GciTsNbResult).toHaveBeenCalledTimes(1);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('neither holds up nor is released by a call on another session', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      (gci.GciTsNbPoll as ReturnType<typeof vi.fn>).mockReturnValue({ result: 0, err: noErr });
      const other = makeSession([{ result: 1 }]).session;
      await stopAndStayInTheDrain(session);
      const start = vi.fn(() => 'started');

      const answer = whenSessionFree(other, start);
      const run = runNbCall(
        other,
        () => ({ success: true, err: noErr as never }),
        () => 'done',
        {
          suppressNotification: true,
        },
      );
      await vi.advanceTimersByTimeAsync(100);

      expect(answer).toBe('started');
      await expect(run).resolves.toBe('done');
      expect(() => ensureSessionFree(session)).toThrow(/still finishing/);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('starts a call at once, before answering, when there is nothing to wait for', () => {
    const { session } = makeSession([{ result: 0 }]);
    const start = vi.fn(() => 'started');

    const answer = whenSessionFree(session, start);

    expect(answer).toBe('started');
  });

  it('frees the session within the drain when its polls keep failing', async () => {
    // A broken connection, say: not a gem still finishing, so nothing should be
    // held up for the drain's whole budget, nor refused as busy.
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      await stopAndStayInTheDrain(session);
      poll.mockReturnValue({ result: -1, err: { number: 9, message: 'poll err' } });

      await vi.advanceTimersByTimeAsync(500);

      expect(() => ensureSessionFree(session)).not.toThrow();
      const pollsAfterGivingUp = poll.mock.calls.length;
      await vi.advanceTimersByTimeAsync(5000);
      expect(poll.mock.calls.length).toBe(pollsAfterGivingUp);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('stops polling once the session is forgotten', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      await stopAndStayInTheDrain(session);

      session.logout();
      forgetSession(session);
      const pollsAtLogout = poll.mock.calls.length;
      await vi.advanceTimersByTimeAsync(60_000);

      expect(poll.mock.calls.length).toBe(pollsAtLogout);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  describe('a run stopped while it waits for the drain', () => {
    // Its code and its stop would otherwise reach the gem in the same instant, and
    // a stop that early can be ignored (#851).
    async function waitingRun() {
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.clearAllTimers();
        vi.useRealTimers();
      });
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      await stopAndStayInTheDrain(session);
      const stop = new AbortController();
      const start = vi.fn(() => ({ success: true, err: noErr as never }));
      const onStart = vi.fn();
      const run = runNbCall(session, start, () => 'ran', {
        suppressNotification: true,
        stopWhileWaitingForSession: stop.signal,
        onStart,
      });
      run.catch(() => {});
      await vi.advanceTimersByTimeAsync(0);
      expect(start).not.toHaveBeenCalled();
      const breaksBefore = gci.GciTsBreak.mock.calls.length;
      const drainEnds = async () => {
        poll.mockReturnValue({ result: 1, err: noErr });
        await vi.advanceTimersByTimeAsync(100);
      };
      return { session, gci, stop, start, onStart, run, breaksBefore, drainEnds };
    }

    it('is never started, so no stop is sent for it', async () => {
      const { gci, stop, start, onStart, run, breaksBefore, drainEnds } = await waitingRun();

      stop.abort();
      await drainEnds();

      await expect(run).rejects.toBeInstanceOf(NbCancelledError);
      expect(start).not.toHaveBeenCalled();
      expect(onStart).not.toHaveBeenCalled();
      expect(gci.GciTsBreak).toHaveBeenCalledTimes(breaksBefore);
    });

    it('leaves the session free for the next run', async () => {
      const { session, stop, run, drainEnds } = await waitingRun();

      stop.abort();
      await drainEnds();
      await expect(run).rejects.toBeInstanceOf(NbCancelledError);

      expect(() => ensureSessionFree(session)).not.toThrow();
      await expect(
        runNbCall(
          session,
          () => ({ success: true, err: noErr as never }),
          () => 'next',
          {
            suppressNotification: true,
          },
        ),
      ).resolves.toBe('next');
    });

    it('starts as usual once the drain ends, when nobody stopped it', async () => {
      const { start, onStart, run, drainEnds } = await waitingRun();

      await drainEnds();

      await expect(run).resolves.toBe('ran');
      expect(start).toHaveBeenCalledTimes(1);
      expect(onStart).toHaveBeenCalledTimes(1);
    });

    it('says it was stopped only once the drain has ended, so what follows finds the session free', async () => {
      const { session, stop, run, drainEnds } = await waitingRun();
      let settled = false;
      run.finally(() => (settled = true)).catch(() => {});

      stop.abort();
      await vi.advanceTimersByTimeAsync(100);
      expect(settled).toBe(false);

      await drainEnds();
      await expect(run).rejects.toBeInstanceOf(NbCancelledError);
      expect(() => ensureSessionFree(session)).not.toThrow();
    });
  });

  it('never starts a run stopped before it was asked for', async () => {
    const { session, gci } = makeSession([{ result: 1 }]);
    const stop = new AbortController();
    stop.abort();
    const start = vi.fn(() => ({ success: true, err: noErr as never }));

    await expect(
      runNbCall(session, start, () => 'ran', {
        suppressNotification: true,
        stopWhileWaitingForSession: stop.signal,
      }),
    ).rejects.toBeInstanceOf(NbCancelledError);

    expect(start).not.toHaveBeenCalled();
    expect(gci.GciTsBreak).not.toHaveBeenCalled();
  });

  it('never calls start for a wait stopped before the drain ended', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      await stopAndStayInTheDrain(session);
      const stop = new AbortController();
      const start = vi.fn(() => 'started');

      const wait = whenSessionFree(session, start, stop.signal);
      (wait as Promise<unknown>).catch(() => {});
      stop.abort();
      poll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(100);

      await expect(wait).rejects.toBeInstanceOf(NbCancelledError);
      expect(start).not.toHaveBeenCalled();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('starts only one of two runs waiting on the same drain', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      await stopAndStayInTheDrain(session);
      const starts = vi.fn(() => ({ success: true, err: noErr as never }));
      const first = runNbCall(session, starts, () => 'first', { suppressNotification: true });
      const second = runNbCall(session, starts, () => 'second', { suppressNotification: true });
      first.catch(() => {});
      second.catch(() => {});

      poll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(100);

      await expect(second).rejects.toThrow(/still in progress/);
      await expect(first).resolves.toBe('first');
      expect(starts).toHaveBeenCalledTimes(1);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

describe('waiting until no stopped run holds the session', () => {
  /** Watch a wait, so a test can see whether it has settled yet. */
  function watch(wait: Promise<void>): { settled: () => boolean } {
    let settled = false;
    void wait.then(() => (settled = true));
    return { settled: () => settled };
  }

  it('lasts past the background polling limit, and ends once the stopped call finishes', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      await stopRun(session);
      const wait = watch(whenNoStoppedRunHolds(session));

      await vi.advanceTimersByTimeAsync(LATE_COLLECT_LIMIT_MS + 60_000);
      expect(wait.settled()).toBe(false);

      poll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(1000);
      expect(wait.settled()).toBe(true);
      expect(gci.GciTsNbResult).toHaveBeenCalledTimes(1);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('ends once collecting the stopped call gives up', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      await stopRun(session);
      const wait = watch(whenNoStoppedRunHolds(session));

      poll.mockReturnValue({ result: -1, err: { number: 9, message: 'poll err' } });
      await vi.advanceTimersByTimeAsync(5000);

      expect(wait.settled()).toBe(true);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("waits out the clear of a stopped call's own process, not just its collection", async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      await stopRun(session, { disposableProcess: true });
      const wait = watch(whenNoStoppedRunHolds(session));
      let finishClear: () => void = () => {};
      gci.GciTsClearStackAsync.mockReturnValueOnce(
        new Promise(
          (resolve) => (finishClear = () => resolve({ success: true, err: noErr })),
        ) as never,
      );
      vi.mocked(gci.GciTsNbResult).mockReturnValue({
        result: 0,
        err: { ...noErr, number: 6010, context: 0x4242n } as never,
      });

      poll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(1000);
      expect(gci.GciTsClearStackAsync).toHaveBeenCalled();
      expect(wait.settled()).toBe(false);

      finishClear();
      await vi.advanceTimersByTimeAsync(1000);
      expect(wait.settled()).toBe(true);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('ends when the session logs out, while the stopped call never finishes', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      (gci.GciTsNbPoll as ReturnType<typeof vi.fn>).mockReturnValue({ result: 0, err: noErr });
      await stopRun(session);
      const wait = watch(whenNoStoppedRunHolds(session));
      await vi.advanceTimersByTimeAsync(LATE_COLLECT_LIMIT_MS + 60_000);
      expect(wait.settled()).toBe(false);

      session.logout();
      forgetSession(session);
      await vi.advanceTimersByTimeAsync(1000);

      expect(wait.settled()).toBe(true);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('ends at once when its stop fires, while the stopped call goes on', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      (gci.GciTsNbPoll as ReturnType<typeof vi.fn>).mockReturnValue({ result: 0, err: noErr });
      await stopRun(session);
      const stop = new AbortController();
      const wait = watch(whenNoStoppedRunHolds(session, stop.signal));

      stop.abort();
      await vi.advanceTimersByTimeAsync(0);

      expect(wait.settled()).toBe(true);
      expect(stoppedRunHolds(session)).toBe(true);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

describe('a stopped call whose collection hits a poll error', () => {
  it('goes on collecting after one error, so the session is not left refusing every call', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      await stopRun(session);
      await vi.advanceTimersByTimeAsync(PAST_DRAIN_BUDGET_MS);
      poll.mockReturnValueOnce({ result: -1, err: { number: 9, message: 'poll err' } });
      await vi.advanceTimersByTimeAsync(LATE_COLLECT_INTERVAL_MS);

      expect(() => ensureSessionFree(session)).toThrow(/still finishing/);

      poll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(LATE_COLLECT_INTERVAL_MS);
      expect(gci.GciTsNbResult).toHaveBeenCalledTimes(1);
      expect(() => ensureSessionFree(session)).not.toThrow();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('gives up, and says so, after several errors in a row', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      await stopRun(session);
      await vi.advanceTimersByTimeAsync(PAST_DRAIN_BUDGET_MS);
      vi.mocked(logInfo).mockClear();

      poll.mockReturnValue({ result: -1, err: { number: 9, message: 'poll err' } });
      await vi.advanceTimersByTimeAsync(5 * LATE_COLLECT_INTERVAL_MS);
      const pollsAfterGivingUp = poll.mock.calls.length;
      await vi.advanceTimersByTimeAsync(10 * LATE_COLLECT_INTERVAL_MS);

      expect(poll.mock.calls.length).toBe(pollsAfterGivingUp);
      expect(vi.mocked(logInfo).mock.calls.flat().join('\n')).toMatch(/Gave up collecting/);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('stops calling the session busy once it gives up while draining', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      await stopRun(session);

      poll.mockReturnValue({ result: -1, err: { number: 9, message: 'poll err' } });
      await vi.advanceTimersByTimeAsync(PAST_DRAIN_BUDGET_MS);

      expect(gci.GciTsNbResult).not.toHaveBeenCalled();
      expect(session.isBusy()).toBe(false);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('stops calling the session busy once it gives up collecting in the background', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      await stopRun(session);
      await vi.advanceTimersByTimeAsync(PAST_DRAIN_BUDGET_MS);

      poll.mockReturnValue({ result: -1, err: { number: 9, message: 'poll err' } });
      await vi.advanceTimersByTimeAsync(5 * LATE_COLLECT_INTERVAL_MS);

      expect(gci.GciTsNbResult).not.toHaveBeenCalled();
      expect(session.isBusy()).toBe(false);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

describe('a clean-up started while something else holds the session', () => {
  // Closing the debugger within the drain of a step the user cancelled, say.
  it('waits for a drain still collecting a stopped call, which keeps collecting', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      let cancel: (() => void) | undefined;
      const run = runNbCall(
        session,
        () => session.GciTsNbExecute('x', OOP_ILLEGAL, OOP_ILLEGAL, OOP_NIL, 0, 0),
        () => 'x',
        { suppressNotification: true, onStart: (c) => (cancel = c) },
      );
      run.catch(() => {});
      cancel!();
      cancel!();
      await vi.advanceTimersByTimeAsync(100);

      const clearing = clearInBackground(session, 0x4242n);
      await vi.advanceTimersByTimeAsync(500);

      expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();
      const pollsWhileClearWaits = poll.mock.calls.length;
      await vi.advanceTimersByTimeAsync(200);
      expect(poll.mock.calls.length).toBeGreaterThan(pollsWhileClearWaits);
      expect(stoppedRunHolds(session)).toBe(true);

      poll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(100);
      await clearing;
      expect(gci.GciTsNbResult).toHaveBeenCalledTimes(1);
      expect(gci.GciTsClearStackAsync).toHaveBeenCalledWith(expect.anything(), 0x4242n);
      expect(stoppedRunHolds(session)).toBe(false);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('waits for a worker not back yet, holding the session meanwhile', async () => {
    const { session, gci } = makeSession([]);
    let finish: (v: unknown) => void = () => {};
    Object.assign(gci, {
      GciTsContinueWithAsync: vi.fn(() => new Promise((resolve) => (finish = resolve))),
    });
    const resumed = session.GciTsContinueWithAsync(0x4141n, OOP_NIL, null, 0);
    void holdSessionUntilSettled(session, resumed);

    const clearing = clearInBackground(session, 0x4242n);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();
    expect(stoppedRunHolds(session)).toBe(true);
    finish({ result: OOP_NIL, err: noErr });
    await clearing;
    expect(gci.GciTsClearStackAsync).toHaveBeenCalledWith(expect.anything(), 0x4242n);
    expect(stoppedRunHolds(session)).toBe(false);
  });
});

// Closing a debugger while an Execute It in another editor is still running: GemStone
// refuses a clear while that run holds the session.
describe('a clean-up asked for while a run holds the session', () => {
  const WAIT = { waitForRun: true } as const;

  /**
   * A run on `session` whose call goes on until `finish` is called. `afterResult`
   * runs once the result is collected, still inside the run, as `onReady` work does.
   */
  function startRun(
    session: ReturnType<typeof makeSession>['session'],
    gci: ReturnType<typeof makeSession>['gci'],
    afterResult: () => unknown = () => undefined,
    opts: NbRunOptions = {},
  ) {
    const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
    poll.mockReturnValue({ result: 0, err: noErr });
    let cancel: (() => void) | undefined;
    const run = runNbCall(
      session,
      () => session.GciTsNbExecute('x', OOP_ILLEGAL, OOP_ILLEGAL, OOP_NIL, 0, 0),
      async () => {
        session.GciTsNbResult();
        await afterResult();
        return 'x';
      },
      { suppressNotification: true, onStart: (c) => (cancel = c), ...opts },
    );
    return {
      run,
      finish: () => poll.mockReturnValue({ result: 1, err: noErr }),
      cancel: () => cancel!(),
    };
  }

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('waits for the run to end without holding the session, then clears once', async () => {
    vi.useFakeTimers();
    const { session, gci } = makeSession([]);
    const { run, finish } = startRun(session, gci);
    const then = vi.fn();

    const clearing = clearInBackground(session, 0x4242n, then, [], WAIT);
    await vi.advanceTimersByTimeAsync(2000);

    expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();
    expect(clearHolds(session)).toBe(false);
    expect(then).not.toHaveBeenCalled();

    finish();
    await vi.advanceTimersByTimeAsync(2000);
    await run;
    await clearing;

    expect(gci.GciTsClearStackAsync).toHaveBeenCalledTimes(1);
    expect(gci.GciTsClearStackAsync).toHaveBeenCalledWith(expect.anything(), 0x4242n);
    expect(then).toHaveBeenCalledTimes(1);
    expect(clearHolds(session)).toBe(false);
  });

  // An Execute It auto-commits as soon as its result is back.
  it("lets the run's caller make its next call before the clear", async () => {
    vi.useFakeTimers();
    const { session, gci } = makeSession([]);
    const { run, finish } = startRun(session, gci);
    const order: string[] = [];
    gci.GciTsClearStackAsync.mockImplementation(() => {
      order.push('clear');
      return { success: true, err: noErr };
    });
    const followUp = run.then(() => order.push('caller'));

    const clearing = clearInBackground(session, 0x4242n, undefined, [], WAIT);
    finish();
    await vi.advanceTimersByTimeAsync(2000);
    await followUp;
    await clearing;

    expect(order).toEqual(['caller', 'clear']);
  });

  it('waits again for a run that starts before the clear does', async () => {
    vi.useFakeTimers();
    const { session, gci } = makeSession([]);
    const first = startRun(session, gci);
    const clearing = clearInBackground(session, 0x4242n, undefined, [], WAIT);
    // Straight from the first run's end, as a caller chaining runs would.
    const second = first.run.then(() => startRun(session, gci));

    first.finish();
    await vi.advanceTimersByTimeAsync(2000);
    const { run: secondRun, finish: finishSecond } = await second;

    expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();

    finishSecond();
    await vi.advanceTimersByTimeAsync(2000);
    await secondRun;
    await clearing;

    expect(gci.GciTsClearStackAsync).toHaveBeenCalledTimes(1);
  });

  // Cancel on a slow Execute It whose ensure: blocks take a while, then close the
  // debugger at once: the run is stopped, and still finishing.
  it('waits for a run the user has stopped that is still finishing', async () => {
    vi.useFakeTimers();
    const { session, gci } = makeSession([]);
    const { run, finish, cancel } = startRun(session, gci);
    run.catch(() => {});
    cancel();
    await vi.advanceTimersByTimeAsync(100);
    expect(stoppedRunHolds(session)).toBe(true);

    const clearing = clearInBackground(session, 0x4242n, undefined, [], WAIT);
    await vi.advanceTimersByTimeAsync(500);

    expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();

    finish();
    await vi.advanceTimersByTimeAsync(2000);
    await clearing;

    expect(gci.GciTsClearStackAsync).toHaveBeenCalledTimes(1);
    expect(gci.GciTsClearStackAsync).toHaveBeenCalledWith(expect.anything(), 0x4242n);
  });

  // The breakpoint-rules loop hands control back between its calls, with none out.
  it("waits through a gap between the run's own calls, when nothing is out", async () => {
    vi.useFakeTimers();
    const { session, gci } = makeSession([]);
    let endGap: () => void = () => {};
    const gap = new Promise<void>((resolve) => (endGap = resolve));
    const { run, finish } = startRun(session, gci, () => gap);
    finish();
    await vi.advanceTimersByTimeAsync(500);
    expect(session.isBusy()).toBe(false);

    const clearing = clearInBackground(session, 0x4242n, undefined, [], WAIT);
    await vi.advanceTimersByTimeAsync(2000);

    expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();

    endGap();
    await vi.advanceTimersByTimeAsync(2000);
    await run;
    await clearing;

    expect(gci.GciTsClearStackAsync).toHaveBeenCalledTimes(1);
  });

  // A notebook cell, the Transcript catch-up and the breakpoint-rules loop clear their
  // own run's process from inside it; waiting for the run would wait on themselves.
  it('clears at once for a run clearing its own process, which then ends', async () => {
    vi.useFakeTimers();
    const { session, gci } = makeSession([]);
    const { run, finish } = startRun(session, gci, () => clearInBackground(session, 0x4343n));
    finish();
    await vi.advanceTimersByTimeAsync(500);

    await expect(run).resolves.toBe('x');
    expect(gci.GciTsClearStackAsync).toHaveBeenCalledWith(expect.anything(), 0x4343n);
  });

  it('gives up at logout, still telling its caller it is done', async () => {
    vi.useFakeTimers();
    const { session, gci } = makeSession([]);
    const { run } = startRun(session, gci);
    run.catch(() => {});
    const then = vi.fn();
    const clearing = clearInBackground(session, 0x4242n, then, [], WAIT);

    session.logout();
    forgetSession(session);
    await vi.advanceTimersByTimeAsync(2000);
    await clearing;

    expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();
    expect(then).toHaveBeenCalledTimes(1);
  });
});

describe('stoppedRunCleared', () => {
  it('settles at once when nothing is being cleared', async () => {
    const { session } = makeSession([]);

    await expect(stoppedRunCleared(session)).resolves.toBeUndefined();
  });

  it('settles only once the clean-up has let go of the session', async () => {
    const { session, gci } = makeSession([]);
    let finish: (v: unknown) => void = () => {};
    gci.GciTsClearStackAsync.mockReturnValueOnce(
      new Promise((resolve) => (finish = resolve)) as never,
    );
    void clearInBackground(session, 0x4242n);
    let cleared = false;
    void stoppedRunCleared(session).then(() => (cleared = true));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(cleared).toBe(false);
    expect(clearHolds(session)).toBe(true);
    finish({ success: true, err: noErr });
    await stoppedRunCleared(session);
    expect(cleared).toBe(true);
    expect(clearHolds(session)).toBe(false);
  });

  it('settles when the hold on the session gives up, even if the clean-up never ends', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([]);
      gci.GciTsClearStackAsync.mockReturnValueOnce(new Promise(() => {}) as never);
      void clearInBackground(session, 0x4242n);
      let cleared = false;
      void stoppedRunCleared(session).then(() => (cleared = true));

      await vi.advanceTimersByTimeAsync(29_000);
      expect(cleared).toBe(false);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(cleared).toBe(true);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

describe('telling the user a stopped run is still cleaning up', () => {
  // A stopped SUnit run waits for its clean-up, which runs the test's tearDown.
  async function noticeFor(clearMs: number): Promise<ReturnType<typeof vi.fn>> {
    vi.useFakeTimers();
    const told = vi.fn();
    setStillRunningHandler(told);
    try {
      const { session, gci } = makeSession([]);
      gci.GciTsClearStackAsync.mockReturnValueOnce(
        new Promise((resolve) =>
          setTimeout(() => resolve({ success: true, err: noErr }), clearMs),
        ) as never,
      );
      void clearInBackground(session, 0x4242n);
      sayStillRunningUnlessItEnds(session);
      await vi.advanceTimersByTimeAsync(NOTICE_GRACE_MS + clearMs + 100);
      return told;
    } finally {
      setStillRunningHandler(undefined);
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  }

  it('says so when the clean-up outlasts the grace, as a slow tearDown does', async () => {
    expect(await noticeFor(NOTICE_GRACE_MS * 4)).toHaveBeenCalledTimes(1);
  });

  it('says nothing when the clean-up ends within the grace', async () => {
    expect(await noticeFor(30)).not.toHaveBeenCalled();
  });

  it('says nothing once called off, even while a stopped run still holds the session', async () => {
    vi.useFakeTimers();
    const told = vi.fn();
    setStillRunningHandler(told);
    try {
      const { session, gci } = makeSession([]);
      gci.GciTsClearStackAsync.mockReturnValueOnce(
        new Promise((resolve) =>
          setTimeout(() => resolve({ success: true, err: noErr }), NOTICE_GRACE_MS * 4),
        ) as never,
      );
      void clearInBackground(session, 0x4242n);
      const callOff = sayStillRunningUnlessItEnds(session);
      await vi.advanceTimersByTimeAsync(NOTICE_GRACE_MS / 2);
      callOff();
      await vi.advanceTimersByTimeAsync(NOTICE_GRACE_MS * 4 + 100);

      expect(told).not.toHaveBeenCalled();
    } finally {
      setStillRunningHandler(undefined);
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

describe('a stopped call that outlives its hold on the session', () => {
  it('still counts as holding the session while its worker has not returned', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([]);
      let finish: (v: unknown) => void = () => {};
      Object.assign(gci, {
        GciTsContinueWithAsync: vi.fn(() => new Promise((resolve) => (finish = resolve))),
      });
      const resumed = session.GciTsContinueWithAsync(0x4242n, OOP_NIL, null, 0);
      void holdSessionUntilSettled(session, resumed);

      await vi.advanceTimersByTimeAsync(31_000);

      // Force Stop, the notice and logout all ask this.
      expect(stoppedRunHolds(session)).toBe(true);
      finish({ result: OOP_NIL, err: noErr });
      await resumed;
      expect(stoppedRunHolds(session)).toBe(false);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

describe('forgetSession', () => {
  it('stops polling for a logged-out session, and leaves nothing behind for its login', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      await stopRun(session);
      await vi.advanceTimersByTimeAsync(PAST_DRAIN_BUDGET_MS);

      session.logout();
      forgetSession(session);
      const pollsAtLogout = poll.mock.calls.length;
      await vi.advanceTimersByTimeAsync(10 * LATE_COLLECT_INTERVAL_MS);

      expect(poll.mock.calls.length).toBe(pollsAtLogout);
      expect(() => ensureSessionFree(session)).not.toThrow();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("forgets a clean-up that never ends, which then leaves a later login's own alone", async () => {
    const { session, gci } = makeSession([]);
    let finishOld: (v: unknown) => void = () => {};
    let finishNew: (v: unknown) => void = () => {};
    gci.GciTsClearStackAsync.mockReturnValueOnce(
      new Promise((resolve) => (finishOld = resolve)) as never,
    ).mockReturnValueOnce(new Promise((resolve) => (finishNew = resolve)) as never);
    const old = clearInBackground(session, 0x4242n);

    forgetSession(session);

    expect(clearHolds(session)).toBe(false);
    // A clear begun after the forget is its own.
    const later = clearInBackground(session, 0x4343n);
    finishOld({ success: true, err: noErr });
    await old;
    expect(clearHolds(session)).toBe(true);
    finishNew({ success: true, err: noErr });
    await later;
    expect(clearHolds(session)).toBe(false);
  });
});

describe('what a run leaves on a login', () => {
  // Two ActiveSession objects can wrap one login, and two logins can carry the
  // same id: the runner keeps a run's hold on the login, whichever wraps it.

  /** A second login, carrying `on`'s id. */
  function sameIdAs(on: ActiveSession) {
    const other = makeSession([{ result: 1 }]);
    other.session.id = on.id;
    return other;
  }

  /** Another wrap of the login `of` made, as a caller that builds its own would. */
  function twinOf(of: ReturnType<typeof makeSession>) {
    return fakeActiveSession({ id: of.session.id, handle: of.handle, gci: of.gci });
  }

  function runReady(on: ActiveSession) {
    const start = vi.fn(() => ({ success: true, err: noErr as never }));
    return { start, run: runNbCall(on, start, () => 'ran', { suppressNotification: true }) };
  }

  /** A run on `of` the gem never answers, stopped and given up on past the drain's budget. */
  async function stoppedPastBudget(of: ReturnType<typeof makeSession>) {
    (of.gci.GciTsNbPoll as ReturnType<typeof vi.fn>).mockReturnValue({ result: 0, err: noErr });
    await stopRun(of.session);
    await vi.advanceTimersByTimeAsync(PAST_DRAIN_BUDGET_MS);
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('never holds up a call on another login with the same id while a run is going', async () => {
    const held = makeSession([{ result: 0 }]);
    (held.gci.GciTsNbPoll as ReturnType<typeof vi.fn>).mockReturnValue({ result: 0, err: noErr });
    runNbCall(
      held.session,
      held.session.GciTsNbExecute.bind(held.session, 'nil', 0n, 0n, 0n, 0, 0),
      () => 'x',
      {
        suppressNotification: true,
      },
    ).catch(() => {});
    const other = sameIdAs(held.session).session;

    expect(isRunning(other)).toBe(false);
    const { start, run } = runReady(other);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    await expect(run).resolves.toBe('ran');
    expect(start).toHaveBeenCalledTimes(1);
    forgetSession(held.session);
  });

  it('never holds up a call on another login with the same id while a stopped call drains', async () => {
    const held = makeSession([{ result: 0 }]);
    (held.gci.GciTsNbPoll as ReturnType<typeof vi.fn>).mockReturnValue({ result: 0, err: noErr });
    await stopRun(held.session);
    const other = sameIdAs(held.session).session;

    expect(stoppedRunHolds(held.session)).toBe(true);
    expect(stoppedRunHolds(other)).toBe(false);
    const { start, run } = runReady(other);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    await expect(run).resolves.toBe('ran');
    expect(start).toHaveBeenCalledTimes(1);
    forgetSession(held.session);
  });

  it('never refuses a call on another login with the same id once a stopped call outlives the drain', async () => {
    const held = makeSession([{ result: 0 }]);
    await stoppedPastBudget(held);
    const other = sameIdAs(held.session).session;

    expect(stoppedRunHolds(held.session)).toBe(true);
    expect(stoppedRunHolds(other)).toBe(false);
    const { start, run } = runReady(other);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    await expect(run).resolves.toBe('ran');
    expect(start).toHaveBeenCalledTimes(1);
    forgetSession(held.session);
  });

  it("never counts another login with the same id as held by a stopped run's clean-up", () => {
    const held = makeSession([]);
    held.gci.GciTsClearStackAsync.mockReturnValueOnce(new Promise(() => {}) as never);
    void clearInBackground(held.session, 0x4242n);

    expect(clearHolds(held.session)).toBe(true);
    expect(clearHolds(sameIdAs(held.session).session)).toBe(false);
    forgetSession(held.session);
  });

  it('refuses a run through another wrap of the login a run is going on', async () => {
    const held = makeSession([{ result: 0 }]);
    (held.gci.GciTsNbPoll as ReturnType<typeof vi.fn>).mockReturnValue({ result: 0, err: noErr });
    runNbCall(
      held.session,
      held.session.GciTsNbExecute.bind(held.session, 'nil', 0n, 0n, 0n, 0, 0),
      () => 'x',
      {
        suppressNotification: true,
      },
    ).catch(() => {});
    const twin = twinOf(held);

    expect(isRunning(twin)).toBe(true);
    const { start, run } = runReady(twin);
    await expect(run).rejects.toBeInstanceOf(NbSessionBusyError);
    expect(start).not.toHaveBeenCalled();
    forgetSession(held.session);
  });

  it('refuses a run through another wrap of the login a stopped call still holds', async () => {
    const held = makeSession([{ result: 0 }]);
    await stoppedPastBudget(held);
    const twin = twinOf(held);

    expect(stoppedRunHolds(twin)).toBe(true);
    const { start, run } = runReady(twin);
    await expect(run).rejects.toBeInstanceOf(NbSessionBusyError);
    expect(start).not.toHaveBeenCalled();
    forgetSession(held.session);
  });

  it("counts another wrap of the login as held by a stopped run's clean-up", () => {
    const held = makeSession([]);
    held.gci.GciTsClearStackAsync.mockReturnValueOnce(new Promise(() => {}) as never);
    void clearInBackground(held.session, 0x4242n);

    expect(clearHolds(twinOf(held))).toBe(true);
    forgetSession(held.session);
  });

  it('keeps holding a login when another login with the same id logs out', async () => {
    const held = makeSession([{ result: 0 }]);
    await stoppedPastBudget(held);
    const polls = (held.gci.GciTsNbPoll as ReturnType<typeof vi.fn>).mock.calls.length;

    forgetSession(sameIdAs(held.session).session);
    await vi.advanceTimersByTimeAsync(2 * LATE_COLLECT_INTERVAL_MS);

    expect(stoppedRunHolds(twinOf(held))).toBe(true);
    expect((held.gci.GciTsNbPoll as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(
      polls,
    );
    forgetSession(held.session);
  });
});

describe("onStart's stopRequested", () => {
  it('answers whether a stop has been asked for on the call, from whichever control', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      (gci.GciTsNbPoll as ReturnType<typeof vi.fn>).mockReturnValue({ result: 0, err: noErr });
      let cancel: (() => void) | undefined;
      let stopRequested: (() => boolean) | undefined;
      const p = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'x',
        {
          suppressNotification: true,
          onStart: (c, requested) => {
            cancel = c;
            stopRequested = requested;
          },
        },
      );
      p.catch(() => {});
      expect(stopRequested!()).toBe(false);

      cancel!();

      expect(stopRequested!()).toBe(true);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

describe('ensureSessionFree', () => {
  // For callers that start a call without runNbCall (Execute It, notebook cells)
  // and must check before their own first GCI call.

  it('does nothing on a session with no call on it', () => {
    const { session, gci } = makeSession([{ result: 0 }]);
    expect(() => ensureSessionFree(session)).not.toThrow();
    expect(gci.GciTsNbPoll).not.toHaveBeenCalled();
  });

  it('throws NbSessionBusyError while the stopped call is still finishing', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      (gci.GciTsNbPoll as ReturnType<typeof vi.fn>).mockReturnValue({ result: 0, err: noErr });
      await stopRun(session);
      await vi.advanceTimersByTimeAsync(PAST_DRAIN_BUDGET_MS);

      expect(() => ensureSessionFree(session)).toThrow(NbSessionBusyError);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('refuses while another call is still running, and says it is in progress', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      const running = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'done',
        {
          suppressNotification: true,
        },
      );

      expect(() => ensureSessionFree(session)).toThrow(/still in progress/);

      poll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(1000);
      await expect(running).resolves.toBe('done');
      expect(() => ensureSessionFree(session)).not.toThrow();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('says a call stopped with a soft break is still finishing, while the gem goes on with it', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      (gci.GciTsNbPoll as ReturnType<typeof vi.fn>).mockReturnValue({ result: 0, err: noErr });
      let cancel: (() => void) | undefined;
      const running = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'done',
        {
          suppressNotification: true,
          onStart: (c) => {
            cancel = c;
          },
        },
      );
      running.catch(() => {});
      cancel!();

      const next = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'next',
      );

      await expect(next).rejects.toBeInstanceOf(NbSessionBusyError);
      await expect(next).rejects.toThrow(/still finishing/);
      expect(gci.GciTsBreak).toHaveBeenCalledTimes(1);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('tells the user, each time, that a stopped call still holds the session', async () => {
    vi.useFakeTimers();
    const told = vi.fn();
    setStillRunningHandler(told);
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      (gci.GciTsNbPoll as ReturnType<typeof vi.fn>).mockReturnValue({ result: 0, err: noErr });
      await stopRun(session);
      await vi.advanceTimersByTimeAsync(PAST_DRAIN_BUDGET_MS);
      told.mockClear();

      let refusal: unknown;
      try {
        ensureSessionFree(session);
      } catch (e) {
        refusal = e;
      }
      expect(() => ensureSessionFree(session)).toThrow(NbSessionBusyError);

      expect(String(refusal)).toMatch(/Force Stop/);
      expect(told).toHaveBeenCalledTimes(2);
      expect(told).toHaveBeenCalledWith(session);
    } finally {
      setStillRunningHandler(undefined);
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('offers to stop a call nobody stopped, and the stop is its own Cancel', async () => {
    vi.useFakeTimers();
    const told = vi.fn();
    setRunInProgressHandler(told);
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      (gci.GciTsNbPoll as ReturnType<typeof vi.fn>).mockReturnValue({ result: 0, err: noErr });
      const running = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'done',
        { suppressNotification: true },
      );
      running.catch(() => {});

      expect(() => ensureSessionFree(session)).toThrow(NbSessionBusyError);
      expect(told).toHaveBeenCalledWith(session);

      expect(cancelRunOn(session)).toBe(true);
      expect(gci.GciTsBreak).toHaveBeenCalledWith(expect.anything(), false);
      expect(stoppedRunHolds(session)).toBe(true);
    } finally {
      setRunInProgressHandler(undefined);
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('has nothing to stop on a session with no run', () => {
    const { session, gci } = makeSession([{ result: 0 }]);

    expect(cancelRunOn(session)).toBe(false);
    expect(gci.GciTsBreak).not.toHaveBeenCalled();
  });

  it('offers no Force Stop for a call nobody stopped', async () => {
    vi.useFakeTimers();
    const told = vi.fn();
    setStillRunningHandler(told);
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      (gci.GciTsNbPoll as ReturnType<typeof vi.fn>).mockReturnValue({ result: 0, err: noErr });
      const running = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'done',
        { suppressNotification: true },
      );
      running.catch(() => {});

      expect(() => ensureSessionFree(session)).toThrow(/Another run is still in progress/);
      expect(stoppedRunHolds(session)).toBe(false);
      expect(told).not.toHaveBeenCalled();
    } finally {
      setStillRunningHandler(undefined);
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('says once a stopped call is collected, so the session can be re-armed', async () => {
    vi.useFakeTimers();
    const collected = vi.fn();
    setStoppedRunCollectedHandler(collected);
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      await stopRun(session);
      await vi.advanceTimersByTimeAsync(PAST_DRAIN_BUDGET_MS);
      expect(stoppedRunHolds(session)).toBe(true);
      expect(collected).not.toHaveBeenCalled();

      poll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(LATE_COLLECT_INTERVAL_MS);

      expect(collected).toHaveBeenCalledTimes(1);
      expect(collected).toHaveBeenCalledWith(session);
      expect(stoppedRunHolds(session)).toBe(false);
    } finally {
      setStoppedRunCollectedHandler(undefined);
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('collects a stopped call whose result is ready, and then lets the caller go ahead', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      await stopRun(session);
      await vi.advanceTimersByTimeAsync(PAST_DRAIN_BUDGET_MS);

      poll.mockReturnValue({ result: 1, err: noErr });
      expect(() => ensureSessionFree(session)).not.toThrow();
      expect(gci.GciTsNbResult).toHaveBeenCalledTimes(1);
      expect(() => ensureSessionFree(session)).not.toThrow();
      expect(gci.GciTsNbResult).toHaveBeenCalledTimes(1);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

describe('saying what holds a busy session', () => {
  const offeredStop = vi.fn();
  const offeredForceStop = vi.fn();

  afterEach(() => {
    setRunInProgressHandler(undefined);
    setStillRunningHandler(undefined);
    offeredStop.mockClear();
    offeredForceStop.mockClear();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  function listen(): void {
    setRunInProgressHandler(offeredStop);
    setStillRunningHandler(offeredForceStop);
  }

  it('offers to stop a run still going', () => {
    vi.useFakeTimers();
    const { session, gci } = makeSession([{ result: 0 }]);
    gci.GciTsNbPoll.mockReturnValue({ result: 0, err: noErr });
    runNbCall(
      session,
      () => ({ success: true, err: noErr as never }),
      () => 'done',
      { suppressNotification: true },
    ).catch(() => {});
    listen();

    expect(sayWhatHolds(session)).toBe(true);

    expect(offeredStop).toHaveBeenCalledWith(session);
    expect(offeredForceStop).not.toHaveBeenCalled();
  });

  it('offers Force Stop for a stopped run still finishing', async () => {
    vi.useFakeTimers();
    const { session, gci } = makeSession([{ result: 0 }]);
    gci.GciTsNbPoll.mockReturnValue({ result: 0, err: noErr });
    await stopRun(session);
    await vi.advanceTimersByTimeAsync(PAST_DRAIN_BUDGET_MS);
    listen();

    expect(sayWhatHolds(session)).toBe(true);

    expect(offeredForceStop).toHaveBeenCalledWith(session);
    expect(offeredStop).not.toHaveBeenCalled();
  });

  it('says nothing, and answers false, when no run holds the session', () => {
    const { session } = makeSession([{ result: 0 }]);
    listen();

    expect(sayWhatHolds(session)).toBe(false);

    expect(offeredStop).not.toHaveBeenCalled();
    expect(offeredForceStop).not.toHaveBeenCalled();
  });
});

describe('stopping while the result is being read', () => {
  // By the time onReady runs, the non-blocking call has been collected, and a
  // Transcript-writing run may have handed the session to a koffi worker
  // thread for GciTsContinueWith. Polling it from the main thread then kills
  // the process outright -- GciTsNbPoll on 3.7.5, GciTsNbResult on 3.6.2, both
  // measured against live stones -- so once it stops waiting the runner may
  // touch the session with nothing but the break until onReady's work is done.

  // The calls that must never overlap a worker thread's call on the session.
  const MAIN_THREAD_ONLY_CALLS = ['GciTsNbPoll', 'GciTsSocket', 'GciTsNbResult'];
  const gciCallCount = (gci: object, name: string) =>
    (gci as unknown as Record<string, ReturnType<typeof vi.fn>>)[name].mock.calls.length;

  /** A run whose onReady is still working when both cancels land. */
  async function stopDuringOnReady(onAbandonedCollected?: () => void) {
    const { session, gci, handle } = makeSession([{ result: 1 }]);
    let finishOnReady: () => void = () => {};
    let signal: AbortSignal | undefined;
    let cancel: (() => void) | undefined;
    let callsWhenReadBegan: number[] = [];
    const run = runNbCall(
      session,
      () => ({ success: true, err: noErr as never }),
      (s) => {
        signal = s;
        callsWhenReadBegan = MAIN_THREAD_ONLY_CALLS.map((name) => gciCallCount(gci, name));
        return new Promise<string>((resolve) => {
          finishOnReady = () => resolve('discarded');
        });
      },
      {
        suppressNotification: true,
        onStart: (c) => {
          cancel = c;
        },
        onAbandonedCollected,
      },
    );
    // Claimed now: the run rejects before `expect(run).rejects` would attach a
    // handler.
    run.catch(() => {});
    cancel!();
    cancel!();
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    return { session, gci, handle, run, finishOnReady, signal: () => signal, callsWhenReadBegan };
  }

  it('touches the session with nothing but the break until the read finishes', async () => {
    vi.useFakeTimers();
    try {
      const { run, finishOnReady, callsWhenReadBegan, gci, handle } = await stopDuringOnReady();

      await expect(run).rejects.toBeInstanceOf(NbCancelledError);
      await vi.advanceTimersByTimeAsync(3_000);

      expect(MAIN_THREAD_ONLY_CALLS.map((name) => gciCallCount(gci, name))).toEqual(
        callsWhenReadBegan,
      );
      expect(gci.GciTsBreak).toHaveBeenCalledWith(sameObject(handle), false);
      finishOnReady();
    } finally {
      // Run out, not cleared: the session's hold must lift, or every later
      // test in this file waits on it.
      await vi.runAllTimersAsync();
      vi.useRealTimers();
    }
  });

  it('runs onAbandonedCollected once the read finishes, not before', async () => {
    vi.useFakeTimers();
    try {
      const collected = vi.fn();
      const { run, finishOnReady } = await stopDuringOnReady(collected);
      await expect(run).rejects.toBeInstanceOf(NbCancelledError);
      await vi.advanceTimersByTimeAsync(100);
      expect(collected).not.toHaveBeenCalled();

      finishOnReady();
      await vi.advanceTimersByTimeAsync(0);

      expect(collected).toHaveBeenCalledTimes(1);
    } finally {
      // Run out, not cleared: the session's hold must lift, or every later
      // test in this file waits on it.
      await vi.runAllTimersAsync();
      vi.useRealTimers();
    }
  });

  it('tells the read that its run was abandoned', async () => {
    vi.useFakeTimers();
    try {
      const { signal, finishOnReady } = await stopDuringOnReady();

      expect(signal()?.aborted).toBe(true);
      finishOnReady();
    } finally {
      // Run out, not cleared: the session's hold must lift, or every later
      // test in this file waits on it.
      await vi.runAllTimersAsync();
      vi.useRealTimers();
    }
  });

  it('holds the next call on the session until the read finishes', async () => {
    vi.useFakeTimers();
    try {
      const { session, finishOnReady } = await stopDuringOnReady();
      const start = vi.fn(() => ({ success: true, err: noErr as never }));

      const next = runNbCall(session, start, () => 'next', { suppressNotification: true });
      await vi.advanceTimersByTimeAsync(100);
      const startedWhileReading = start.mock.calls.length;
      finishOnReady();

      await expect(next).resolves.toBe('next');
      expect(startedWhileReading).toBe(0);
      expect(start).toHaveBeenCalledTimes(1);
    } finally {
      // Run out, not cleared: the session's hold must lift, or every later
      // test in this file waits on it.
      await vi.runAllTimersAsync();
      vi.useRealTimers();
    }
  });

  it('waits out a worker that is slow to hand the session back, not only a fast one', async () => {
    // A soft-broken GciTsContinueWith normally returns within milliseconds, but
    // a loaded machine has taken seconds. Starting the next call before the
    // worker is done gets it refused by GemStone -- "session has call in
    // progress by another C thread" -- which reads as the run after a stop
    // failing for no reason at all. Seen on a CI runner against the drain's
    // 2s budget, which this wait used to borrow.
    vi.useFakeTimers();
    try {
      const { session, finishOnReady } = await stopDuringOnReady();
      const start = vi.fn(() => ({ success: true, err: noErr as never }));

      const next = runNbCall(session, start, () => 'next', { suppressNotification: true });
      await vi.advanceTimersByTimeAsync(3_000);
      const startedWhileReading = start.mock.calls.length;
      finishOnReady();

      await expect(next).resolves.toBe('next');
      expect(startedWhileReading).toBe(0);
      expect(start).toHaveBeenCalledTimes(1);
    } finally {
      // Run out, not cleared: the session's hold must lift, or every later
      // test in this file waits on it.
      await vi.runAllTimersAsync();
      vi.useRealTimers();
    }
  });

  it('stops holding the session for a read that never finishes, and leaves no timer behind', async () => {
    // A worker that never comes back means a session that is gone anyway, and
    // GemStone refuses a new call cleanly while one is still in progress on
    // another thread. So the wait is bounded, rather than a promise that
    // outlives the window.
    vi.useFakeTimers();
    try {
      const { session } = await stopDuringOnReady();
      const start = vi.fn(() => ({ success: true, err: noErr as never }));

      const next = runNbCall(session, start, () => 'next', { suppressNotification: true });
      await vi.advanceTimersByTimeAsync(60_000);

      await expect(next).resolves.toBe('next');
      expect(start).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      // Run out, not cleared: the session's hold must lift, or every later
      // test in this file waits on it.
      await vi.runAllTimersAsync();
      vi.useRealTimers();
    }
  });

  it('leaves no timer behind once the read finishes', async () => {
    vi.useFakeTimers();
    try {
      const { run, finishOnReady } = await stopDuringOnReady();
      await expect(run).rejects.toBeInstanceOf(NbCancelledError);

      finishOnReady();
      // Past the notice's own short wait.
      await vi.advanceTimersByTimeAsync(NOTICE_GRACE_MS);

      expect(vi.getTimerCount()).toBe(0);
    } finally {
      // Run out, not cleared: the session's hold must lift, or every later
      // test in this file waits on it.
      await vi.runAllTimersAsync();
      vi.useRealTimers();
    }
  });
});

describe('a session that goes away mid-call', () => {
  it("rejects with GemStone's number when the poll reports the connection lost", async () => {
    const { session } = makeSession([
      { result: -1, err: { number: 4137, message: 'socket read EOF' } },
    ]);

    const run = runNbCall(
      session,
      () => ({ success: true, err: noErr as never }),
      () => 'never',
      {
        suppressNotification: true,
      },
    );

    await expect(run).rejects.toBeInstanceOf(GciLibraryError);
    await expect(run).rejects.toMatchObject({ number: 4137, message: 'socket read EOF' });
  });

  it('settles when the session is logged out while the call is outstanding', async () => {
    const { session } = makeSession([{ result: 0 }]);
    const run = runNbCall(
      session,
      () => ({ success: true, err: noErr as never }),
      () => 'never',
      { suppressNotification: true },
    );

    session.logout();

    await expect(run).rejects.toThrow('The GemStone session is logged out.');
  });

  it('rejects rather than throws when the session is already logged out', async () => {
    const { session } = makeSession([]);
    session.logout();

    const run = () =>
      runNbCall(
        session,
        () => session.GciTsNbExecute('3 + 4', 0n, 0n, 0n, 0, 0),
        () => 'never',
        { suppressNotification: true },
      );

    await expect(run()).rejects.toThrow('The GemStone session is logged out.');
  });

  it('settles a cancel that arrives after the session was logged out', async () => {
    const { session } = makeSession([{ result: 0 }]);
    let cancel: (() => void) | undefined;
    const run = runNbCall(
      session,
      () => ({ success: true, err: noErr as never }),
      () => 'never',
      { suppressNotification: true, onStart: (c) => (cancel = c) },
    );
    session.logout();

    cancel!();

    await expect(run).rejects.toThrow('The GemStone session is logged out.');
  });

  it('settles when it stops waiting after the session was logged out', async () => {
    vi.useFakeTimers();
    try {
      const { session } = makeSession([{ result: 0 }]);
      let cancel: (() => void) | undefined;
      const run = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'never',
        { suppressNotification: true, onStart: (c) => (cancel = c) },
      );
      const outcome = run.then(
        () => 'resolved',
        (e: Error) => e.message,
      );
      cancel!();
      session.logout();

      await vi.advanceTimersByTimeAsync(EARLIEST_STOP_WAITING_MS + STOP_WAITING_AFTER_MS);

      expect(await outcome).toBe('The GemStone session is logged out.');
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

describe('stopping the calls on a session', () => {
  const newSession = () => makeSession([{ result: 0 }]);

  /** A run that never answers on its own, so only a break can settle it. */
  function pendingRun(session: ReturnType<typeof makeSession>['session']) {
    const run = runNbCall(
      session,
      () => ({ success: true, err: noErr as never }),
      () => 'unreachable',
      { suppressNotification: true },
    );
    // Claimed now: it rejects before `expect` would attach a handler.
    run.catch(() => {});
    return run;
  }

  it('waits at most a couple of seconds for a stopped run that keeps the session', async () => {
    // A logout behind clean-up that ignores the stop goes on to Force Stop and
    // ending the gem, instead of sitting out the 30s a new call would wait.
    vi.useFakeTimers();
    try {
      const { session } = newSession();
      void holdSessionUntilSettled(session, new Promise(() => {}));
      let stopped = false;

      void stopCallsOn(session).then(() => (stopped = true));
      await vi.advanceTimersByTimeAsync(STOP_CALLS_WAIT_MS - 100);
      expect(stopped).toBe(false);
      await vi.advanceTimersByTimeAsync(200);

      expect(stopped).toBe(true);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('sends soft breaks only, and stops waiting, never a hard break', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci, handle } = newSession();
      const run = pendingRun(session);

      void stopCallsOn(session);
      await vi.advanceTimersByTimeAsync(SETTLE_MS);

      expect(gci.GciTsBreak.mock.calls.map(([h, hard]) => [h === handle, hard])).toEqual([
        [true, false],
        [true, false],
      ]);
      await expect(run).rejects.toBeInstanceOf(NbCancelledError);
    } finally {
      await vi.runAllTimersAsync();
      vi.useRealTimers();
    }
  });

  it('resolves only once the stopped call has been collected', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = newSession();
      void pendingRun(session);
      let stopped = false;

      void stopCallsOn(session).then(() => (stopped = true));
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      const stoppedBeforeCollection = stopped;
      gci.GciTsNbPoll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(500);

      expect(stoppedBeforeCollection).toBe(false);
      expect(gci.GciTsNbResult).toHaveBeenCalled();
      expect(stopped).toBe(true);
    } finally {
      await vi.runAllTimersAsync();
      vi.useRealTimers();
    }
  });

  it('sends no hard break to a run the soft break settles', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = newSession();
      const run = pendingRun(session);
      gci.GciTsBreak.mockImplementationOnce(() => {
        gci.GciTsNbPoll.mockReturnValue({ result: 1, err: noErr });
        return { result: 0, err: noErr };
      });

      const stop = stopCallsOn(session);
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      await stop;

      const hard = gci.GciTsBreak.mock.calls.map(([, isHard]) => isHard);
      expect(hard.length).toBeGreaterThan(0);
      expect(hard.every((h) => h === false)).toBe(true);
      await expect(run).rejects.toBeInstanceOf(NbCancelledError);
    } finally {
      await vi.runAllTimersAsync();
      vi.useRealTimers();
    }
  });

  it('reports a run whose answer is an error as cancelled', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = newSession();
      const run = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => {
          throw new Error('a Break occurred (error 6003), A soft break was received.');
        },
        { suppressNotification: true },
      );
      run.catch(() => {});
      gci.GciTsBreak.mockImplementationOnce(() => {
        gci.GciTsNbPoll.mockReturnValue({ result: 1, err: noErr });
        return { result: 0, err: noErr };
      });

      const stop = stopCallsOn(session);
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      await stop;

      await expect(run).rejects.toBeInstanceOf(NbCancelledError);
    } finally {
      await vi.runAllTimersAsync();
      vi.useRealTimers();
    }
  });

  /** A run whose answer to the soft break is a Break error carrying a live process. */
  function runAnsweringBreak(
    session: ReturnType<typeof makeSession>['session'],
    gci: ReturnType<typeof makeSession>['gci'],
    disposableProcess: boolean,
  ) {
    const run = runNbCall(
      session,
      () => ({ success: true, err: noErr as never }),
      () =>
        Promise.reject(
          Object.assign(new Error('a Break occurred (error 6003)'), { context: 0x4242n }),
        ),
      { suppressNotification: true, disposableProcess },
    );
    run.catch(() => {});
    gci.GciTsBreak.mockImplementationOnce(() => {
      gci.GciTsNbPoll.mockReturnValue({ result: 1, err: noErr });
      return { result: 0, err: noErr };
    });
    // The same answer, for when the runner has already stopped waiting and the
    // drain collects it.
    gci.GciTsNbResult.mockReturnValue({
      result: 1n,
      err: { number: 6003, context: 0x4242n },
    } as never);
    return run;
  }

  it('clears the process a disposable run was suspended in by the soft break', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci, handle } = newSession();
      void runAnsweringBreak(session, gci, true);

      const stop = stopCallsOn(session);
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      await stop;

      expect(gci.GciTsClearStackAsync).toHaveBeenCalledWith(sameObject(handle), 0x4242n);
    } finally {
      await vi.runAllTimersAsync();
      vi.useRealTimers();
    }
  });

  it('leaves the process alone when the run did not declare it disposable', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = newSession();
      void runAnsweringBreak(session, gci, false);

      const stop = stopCallsOn(session);
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      await stop;

      expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();
    } finally {
      await vi.runAllTimersAsync();
      vi.useRealTimers();
    }
  });

  it('leaves the runs on other sessions alone', async () => {
    vi.useFakeTimers();
    try {
      const { session } = newSession();
      const other = newSession();
      void pendingRun(session);
      const otherRun = pendingRun(other.session);

      void stopCallsOn(session);
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      other.gci.GciTsNbPoll.mockReturnValue({ result: 1, err: noErr });
      // Past the longest poll interval, so its next poll finds the result.
      await vi.advanceTimersByTimeAsync(1000);

      expect(other.gci.GciTsBreak).not.toHaveBeenCalled();
      await expect(otherRun).resolves.toBe('unreachable');
    } finally {
      await vi.runAllTimersAsync();
      vi.useRealTimers();
    }
  });

  it('resolves at once on a session with no calls running', async () => {
    const { session, gci } = newSession();

    await stopCallsOn(session);

    expect(gci.GciTsBreak).not.toHaveBeenCalled();
  });
});

describe('discarding a process the user stopped', () => {
  /** A call whose result is ready on the first poll, with `err` as its error. */
  function readyWith(err: object) {
    const made = makeSession([{ result: 1 }]);
    (made.gci.GciTsNbPoll as ReturnType<typeof vi.fn>).mockReturnValue({ result: 1, err: noErr });
    (made.gci.GciTsNbResult as ReturnType<typeof vi.fn>).mockReturnValue({ result: 1n, err });
    return made;
  }

  it("clears and unexports the process when the gem answers the user's cancel", async () => {
    vi.useFakeTimers();
    try {
      const { session, gci, handle } = readyWith({
        number: 6003,
        context: 0x4242n,
        exceptionObj: 0x4343n,
      });
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      const run = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => discardStoppedProcess(session, session.GciTsNbResult().err),
        { suppressNotification: true, disposableProcess: true, onStart: (cancel) => cancel() },
      );

      poll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(500);

      await expect(run).resolves.toBe(true);
      expect(gci.GciTsClearStackAsync).toHaveBeenCalledWith(sameObject(handle), 0x4242n);
      expect(gci.GciTsReleaseObjs).toHaveBeenCalledWith(handle, [0x4242n, 0x4343n]);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("unexports the exception but keeps the process when the gem answers the cancel with an open Debugger's", async () => {
    vi.useFakeTimers();
    keepProcessesWhere((_id, process) => process === 0x4242n);
    try {
      const { session, gci, handle } = readyWith({
        number: 6003,
        context: 0x4242n,
        exceptionObj: 0x4343n,
      });
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      const run = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => discardStoppedProcess(session, session.GciTsNbResult().err),
        { suppressNotification: true, disposableProcess: true, onStart: (cancel) => cancel() },
      );

      poll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(500);

      await expect(run).resolves.toBe(true);
      expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();
      expect(gci.GciTsReleaseObjs).toHaveBeenCalledWith(handle, [0x4343n]);
    } finally {
      keepProcessesWhere(() => false);
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('leaves a process alone when nobody asked to stop its call', async () => {
    const { session, gci } = readyWith({ number: 6003, context: 0x4242n, exceptionObj: 0x4343n });

    const discarded = await runNbCall(
      session,
      () => ({ success: true, err: noErr as never }),
      () => discardStoppedProcess(session, session.GciTsNbResult().err),
      { suppressNotification: true, disposableProcess: true },
    );

    expect(discarded).toBe(false);
    expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();
  });

  it('leaves alone a stopped process its call did not declare disposable', async () => {
    const { session, gci } = readyWith({ number: 6003, context: 0x4242n, exceptionObj: 0x4343n });

    const discarded = await runNbCall(
      session,
      () => ({ success: true, err: noErr as never }),
      () => discardStoppedProcess(session, session.GciTsNbResult().err),
      { suppressNotification: true, onStart: (cancel) => cancel() },
    );

    expect(discarded).toBe(false);
    expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();
  });

  it('leaves a process alone when its call stopped on an error of its own', async () => {
    const { session, gci } = readyWith({ number: 2010, context: 0x4242n, exceptionObj: 0x4343n });

    const discarded = await runNbCall(
      session,
      () => ({ success: true, err: noErr as never }),
      () => discardStoppedProcess(session, session.GciTsNbResult().err),
      { suppressNotification: true, disposableProcess: true, onStart: (cancel) => cancel() },
    );

    expect(discarded).toBe(false);
    expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();
  });
});

describe('clearing a stopped run in the background', () => {
  it('unexports what it is handed only once the clear is back', async () => {
    const { session, gci, handle } = makeSession([]);
    let finish: (v: unknown) => void = () => {};
    gci.GciTsClearStackAsync.mockReturnValueOnce(
      new Promise((resolve) => (finish = resolve)) as never,
    );

    const clearing = clearInBackground(session, 0x4242n, undefined, [0x4242n, 0x4343n]);

    expect(gci.GciTsReleaseObjs).not.toHaveBeenCalled();

    finish({ success: true, err: noErr });
    await clearing;

    expect(gci.GciTsReleaseObjs).toHaveBeenCalledWith(handle, [0x4242n, 0x4343n]);
  });

  it('unexports what it is handed even when the clear fails', async () => {
    const { session, gci, handle } = makeSession([]);
    gci.GciTsClearStackAsync.mockRejectedValueOnce(new Error('worker gone'));

    await clearInBackground(session, 0x4242n, undefined, [0x4242n, 0x4343n]);

    expect(gci.GciTsReleaseObjs).toHaveBeenCalledWith(handle, [0x4242n, 0x4343n]);
  });

  it('unexports what its options name as well as what it is handed', async () => {
    const { session, gci, handle } = makeSession([]);

    await clearInBackground(session, 0x4242n, undefined, [0x4242n], { release: [0x4343n] });

    expect(gci.GciTsReleaseObjs).toHaveBeenCalledWith(handle, [0x4242n, 0x4343n]);
  });

  it('leaves the process exported unless told to unexport it', async () => {
    const { session, gci } = makeSession([]);

    await clearInBackground(session, 0x4242n);

    expect(gci.GciTsClearStackAsync).toHaveBeenCalled();
    expect(gci.GciTsReleaseObjs).not.toHaveBeenCalled();
  });

  it('holds the session until the clear is done, then runs `then`', async () => {
    const { session, gci } = makeSession([]);
    let finish: (v: unknown) => void = () => {};
    gci.GciTsClearStackAsync.mockReturnValueOnce(
      new Promise((resolve) => (finish = resolve)) as never,
    );
    const then = vi.fn();
    const told = vi.fn();
    setStillRunningHandler(told);
    try {
      const clearing = clearInBackground(session, 0x4242n, then);

      expect(gci.GciTsClearStackAsync).toHaveBeenCalledWith(expect.anything(), 0x4242n);
      expect(() => ensureSessionFree(session)).toThrow(NbSessionBusyError);
      expect(told).toHaveBeenCalledWith(session);
      expect(then).not.toHaveBeenCalled();
      // The clear runs on a worker thread, which GemStone counts as a call in progress.
      expect(session.isBusy()).toBe(true);

      finish({ success: true, err: noErr });
      await clearing;
      expect(then).toHaveBeenCalledTimes(1);
      expect(() => ensureSessionFree(session)).not.toThrow();
      expect(session.isBusy()).toBe(false);
    } finally {
      setStillRunningHandler(undefined);
    }
  });

  it('refuses a call that would wait for the clean-up, telling the user', async () => {
    const { session, gci } = makeSession([]);
    let finish: (v: unknown) => void = () => {};
    gci.GciTsClearStackAsync.mockReturnValueOnce(
      new Promise((resolve) => (finish = resolve)) as never,
    );
    const told = vi.fn();
    setStillRunningHandler(told);
    try {
      const clearing = clearInBackground(session, 0x4242n);
      const start = vi.fn();

      expect(() => whenSessionFree(session, start)).toThrow(NbSessionBusyError);
      // Closing a debugger starts a clear too, with no stop pressed.
      expect(() => whenSessionFree(session, start)).toThrow(/a previous run is still cleaning up/i);
      expect(start).not.toHaveBeenCalled();
      expect(told).toHaveBeenCalledWith(session);

      finish({ success: true, err: noErr });
      await clearing;
    } finally {
      setStillRunningHandler(undefined);
    }
  });

  it('refuses a call already waiting on a drain once the drain starts a clean-up', async () => {
    vi.useFakeTimers();
    const told = vi.fn();
    setStillRunningHandler(told);
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      let finish: (v: unknown) => void = () => {};
      gci.GciTsClearStackAsync.mockReturnValueOnce(
        new Promise((resolve) => (finish = resolve)) as never,
      );
      let cancel: (() => void) | undefined;
      const run = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'x',
        {
          suppressNotification: true,
          onStart: (c) => (cancel = c),
          onAbandonedCollected: () => void clearInBackground(session, 0x4242n),
        },
      );
      run.catch(() => {});
      cancel!();
      cancel!();
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      const start = vi.fn();
      const waiting = whenSessionFree(session, start);
      const outcome = Promise.resolve(waiting).then(
        () => 'started',
        (e) => e,
      );
      told.mockClear();

      poll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(200);

      expect(gci.GciTsClearStackAsync).toHaveBeenCalled();
      await expect(outcome).resolves.toBeInstanceOf(NbSessionBusyError);
      expect(start).not.toHaveBeenCalled();
      expect(told).toHaveBeenCalledWith(session);
      finish({ success: true, err: noErr });
    } finally {
      setStillRunningHandler(undefined);
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('waits through a drain and the clean-up it hands over to, for a caller that will not be refused', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const poll = gci.GciTsNbPoll as ReturnType<typeof vi.fn>;
      poll.mockReturnValue({ result: 0, err: noErr });
      let finish: (v: unknown) => void = () => {};
      gci.GciTsClearStackAsync.mockReturnValueOnce(
        new Promise((resolve) => (finish = resolve)) as never,
      );
      let cancel: (() => void) | undefined;
      const run = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'x',
        {
          suppressNotification: true,
          onStart: (c) => (cancel = c),
          onAbandonedCollected: () => void clearInBackground(session, 0x4242n),
        },
      );
      run.catch(() => {});
      cancel!();
      cancel!();
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      let letGo = false;
      const waiting = stoppedRunLetGo(session).then(() => (letGo = true));

      poll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(200);
      expect(gci.GciTsClearStackAsync).toHaveBeenCalled();
      expect(letGo).toBe(false);

      finish({ success: true, err: noErr });
      await waiting;
      const start = vi.fn(() => 'started');
      expect(whenSessionFree(session, start)).toBe('started');
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('lets go at once when no stopped run holds the session', async () => {
    const { session } = makeSession([]);

    await expect(stoppedRunLetGo(session)).resolves.toBeUndefined();
  });

  it('lets go of the session, logging it, when the clear itself fails in any way', async () => {
    // Including an answer it cannot read: nothing may be left rejecting unhandled.
    const { session, gci } = makeSession([]);
    gci.GciTsClearStackAsync.mockReturnValueOnce(undefined as never);
    const then = vi.fn();

    await clearInBackground(session, 0x4242n, then);

    expect(then).toHaveBeenCalledTimes(1);
    expect(clearHolds(session)).toBe(false);
    expect(() => ensureSessionFree(session)).not.toThrow();
    expect(vi.mocked(logInfo)).toHaveBeenCalledWith(
      expect.stringContaining("Could not clear a stopped run's process"),
    );
  });

  it('keeps the session held by a clear that the first collection of a stopped call starts', async () => {
    // The call answered just as the runner stopped waiting, so the drain's very
    // first poll collects it and starts the clear; the clear's hold must outlast
    // the drain, or the next call meets the clear still running.
    const { session, gci } = makeSession([{ result: 0 }]);
    gci.GciTsNbResult.mockReturnValue({
      result: 0n,
      err: { ...noErr, number: 6003, context: 0x4242n },
    } as never);
    let finish: (v: unknown) => void = () => {};
    gci.GciTsClearStackAsync.mockReturnValueOnce(
      new Promise((resolve) => (finish = resolve)) as never,
    );
    let cancel: (() => void) | undefined;
    const run = runNbCall(
      session,
      () => ({ success: true, err: noErr as never }),
      () => 'unused',
      { suppressNotification: true, disposableProcess: true, onStart: (c) => (cancel = c) },
    );
    run.catch(() => {});
    cancel!();
    gci.GciTsNbPoll.mockReturnValue({ result: 1, err: noErr });
    cancel!(); // stop waiting now: the drain's first poll finds the answer
    await expect(run).rejects.toBeInstanceOf(NbCancelledError);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(gci.GciTsClearStackAsync).toHaveBeenCalledWith(expect.anything(), 0x4242n);
    expect(stoppedRunHolds(session)).toBe(true);

    finish({ success: true, err: noErr });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stoppedRunHolds(session)).toBe(false);
  });

  it('runs `then` at once, holding nothing, when there is no process', async () => {
    const { session, gci } = makeSession([]);
    const then = vi.fn();

    await clearInBackground(session, OOP_NIL, then);

    expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();
    expect(then).toHaveBeenCalledTimes(1);
    expect(() => ensureSessionFree(session)).not.toThrow();
  });
});

describe('a call a VS Code cancellation token can stop', () => {
  /** A call that never answers on its own, stoppable by `source`'s token. */
  function callStoppedBy(source: vscode.CancellationTokenSource) {
    const { session, gci, handle } = makeSession([{ result: 0 }]);
    const stop = stopOnCancel(source.token);
    const start = vi.fn(() => ({ success: true, err: noErr as never }));
    let settled = false;
    const run = runNbCall(session, start, () => 'answer', {
      suppressNotification: true,
      onStart: stop.onStart,
      stopWhileWaitingForSession: stop.stopWhileWaitingForSession,
    }).finally(() => {
      settled = true;
      stop.dispose();
    });
    run.catch(() => {});
    return { session, gci, handle, start, run, settled: () => settled };
  }

  /** Let a stopped call give up and its drain finish, so no later test finds the session held. */
  async function letItGo(): Promise<void> {
    await vi.advanceTimersByTimeAsync(STOP_WAITING_AFTER_MS + 3000);
    vi.clearAllTimers();
  }

  it('sends the running call one soft break when the token is cancelled', async () => {
    vi.useFakeTimers();
    try {
      const source = new vscode.CancellationTokenSource();
      const { gci, handle, run } = callStoppedBy(source);

      source.cancel();

      expect(gci.GciTsBreak).toHaveBeenCalledTimes(1);
      expect(gci.GciTsBreak).toHaveBeenCalledWith(sameObject(handle), false);
      await letItGo();
      await expect(run).rejects.toBeInstanceOf(NbCancelledError);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never sends a call whose token was cancelled before it started', async () => {
    const source = new vscode.CancellationTokenSource();
    source.cancel();

    const { gci, start, run } = callStoppedBy(source);

    await expect(run).rejects.toBeInstanceOf(NbCancelledError);
    expect(start).not.toHaveBeenCalled();
    expect(gci.GciTsBreak).not.toHaveBeenCalled();
  });

  it('sends nothing for a cancel that comes after the call has answered', async () => {
    const source = new vscode.CancellationTokenSource();
    const { session, gci } = makeSession([{ result: 1 }]);
    const stop = stopOnCancel(source.token);
    await runNbCall(
      session,
      () => ({ success: true, err: noErr as never }),
      () => 'answer',
      { onStart: stop.onStart, stopWhileWaitingForSession: stop.stopWhileWaitingForSession },
    );
    stop.dispose();
    const next = runNbCall(
      session,
      () => ({ success: true, err: noErr as never }),
      () => 'next',
      { suppressNotification: true },
    );

    source.cancel();

    expect(gci.GciTsBreak).not.toHaveBeenCalled();
    await expect(next).resolves.toBe('next');
  });

  it('does not stop waiting early when the call was already being stopped another way', async () => {
    vi.useFakeTimers();
    try {
      const source = new vscode.CancellationTokenSource();
      const { session, gci, settled } = callStoppedBy(source);
      cancelRunOn(session);

      source.cancel();
      await vi.advanceTimersByTimeAsync(0);

      // A second press would have given up on the call at once.
      expect(gci.GciTsBreak).toHaveBeenCalledTimes(1);
      expect(settled()).toBe(false);
      await letItGo();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the GCI log names every non-blocking run, from its start to its end', () => {
  const logged = (): string => vi.mocked(logInfo).mock.calls.flat().join('\n');

  it('logs when a run starts, when the gem answers it and when it ends, by its label', async () => {
    vi.mocked(logInfo).mockClear();
    const { session } = makeSession([{ result: 0 }, { result: 1 }]);

    await runNbCall(
      session,
      () => ({ success: true, err: noErr as never }),
      () => 'done',
      { label: 'classDefinition(RsrTestCase)' },
    );

    const log = logged();
    expect(log).toMatch(/Run \d+ started: classDefinition\(RsrTestCase\)/);
    expect(log).toMatch(/Run \d+ answered by the gem after \d+ ms/);
    expect(log).toMatch(/Run \d+ ended after \d+ ms: ok/);
  });

  it('logs a run that fails with why it failed', async () => {
    vi.mocked(logInfo).mockClear();
    const { session } = makeSession([{ result: 1 }]);

    await runNbCall(
      session,
      () => ({ success: true, err: noErr as never }),
      () => {
        throw new Error('fetch failed');
      },
      { label: 'methodSource' },
    ).catch(() => {});

    expect(logged()).toMatch(/Run \d+ ended after \d+ ms: failed: fetch failed/);
  });

  it('a run the gem has not answered is logged as started and never as answered', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(logInfo).mockClear();
      const { session } = makeSession([{ result: 0 }]);

      const p = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'unused',
        { label: 'slowQuery', suppressNotification: true },
      );
      p.catch(() => {});
      await vi.advanceTimersByTimeAsync(5_000);

      expect(logged()).toMatch(/Run \d+ started: slowQuery/);
      expect(logged()).not.toMatch(/answered by the gem/);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

describe('a call that finds a short read holding the session', () => {
  function startRead(session: ActiveSession, gci: { GciTsNbPoll: ReturnType<typeof vi.fn> }) {
    gci.GciTsNbPoll.mockReturnValue({ result: 0, err: noErr });
    const read = runNbCall(
      session,
      () => ({ success: true, err: noErr as never }),
      () => 'read',
      { suppressNotification: true, queuedRead: true },
    );
    read.catch(() => {});
    return read;
  }

  it('waits for the read to end, then starts, without saying a run is going', async () => {
    vi.useFakeTimers();
    const notice = vi.fn();
    setRunInProgressHandler(notice);
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const read = startRead(session, gci);

      const next = whenSessionFree(session, () => 'started');
      gci.GciTsNbPoll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(100);

      await expect(read).resolves.toBe('read');
      await expect(next).resolves.toBe('started');
      expect(notice).not.toHaveBeenCalled();
    } finally {
      setRunInProgressHandler(undefined);
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('is refused, with the notice that offers Stop, when the read is still going after the wait', async () => {
    // A read that long is work the user should see and be able to stop, not wait behind.
    vi.useFakeTimers();
    const notice = vi.fn();
    setRunInProgressHandler(notice);
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      void startRead(session, gci);

      const next = Promise.resolve(whenSessionFree(session, () => 'started'));
      next.catch(() => {});
      await vi.advanceTimersByTimeAsync(READ_WAIT_MS + 50);

      await expect(next).rejects.toBeInstanceOf(NbSessionBusyError);
      expect(notice).toHaveBeenCalledTimes(1);
    } finally {
      setRunInProgressHandler(undefined);
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('is still refused at once while a run that is not a short read holds the session', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      gci.GciTsNbPoll.mockReturnValue({ result: 0, err: noErr });
      runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'run',
        { suppressNotification: true },
      ).catch(() => {});

      expect(() => whenSessionFree(session, () => 'started')).toThrow(NbSessionBusyError);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('answers what the call returned once the read ends, when asked to wait or give up', async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const read = startRead(session, gci);

      const next = whenSessionFreeOrRefused(session, () => 'started');
      gci.GciTsNbPoll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(100);

      await expect(read).resolves.toBe('read');
      await expect(next).resolves.toEqual({ started: true, value: 'started' });
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("waits out a read of Jasper's own however long it takes, when asked to wait or give up", async () => {
    vi.useFakeTimers();
    const notice = vi.fn();
    setRunInProgressHandler(notice);
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const read = startRead(session, gci);
      const start = vi.fn(() => 'started');

      const next = whenSessionFreeOrRefused(session, start);
      await vi.advanceTimersByTimeAsync(READ_WAIT_MS * 10);
      expect(start).not.toHaveBeenCalled();
      gci.GciTsNbPoll.mockReturnValue({ result: 1, err: noErr });
      // The read's polls are far apart by now.
      await vi.advanceTimersByTimeAsync(READ_WAIT_MS * 10);

      await expect(read).resolves.toBe('read');
      await expect(next).resolves.toEqual({ started: true, value: 'started' });
      expect(notice).not.toHaveBeenCalled();
    } finally {
      setRunInProgressHandler(undefined);
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("stops waiting for a read of Jasper's own, without starting, once told to stop", async () => {
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      const read = startRead(session, gci);
      const start = vi.fn(() => 'started');
      const stop = new AbortController();

      const next = whenSessionFreeOrRefused(session, start, stop.signal);
      const outcome = next.then(
        () => 'started',
        (e: unknown) => e,
      );
      await vi.advanceTimersByTimeAsync(READ_WAIT_MS * 2);
      stop.abort();
      await vi.advanceTimersByTimeAsync(READ_WAIT_MS);

      expect(await outcome).toBeInstanceOf(NbCancelledError);
      expect(start).not.toHaveBeenCalled();
      gci.GciTsNbPoll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(READ_WAIT_MS * 10);
      await expect(read).resolves.toBe('read');
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('answers that it never started, and offers Stop, when asked to wait or give up and a run holds the session', async () => {
    vi.useFakeTimers();
    const notice = vi.fn();
    setRunInProgressHandler(notice);
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      gci.GciTsNbPoll.mockReturnValue({ result: 0, err: noErr });
      runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'run',
        { suppressNotification: true },
      ).catch(() => {});
      const start = vi.fn(() => 'started');

      await expect(whenSessionFreeOrRefused(session, start)).resolves.toEqual({ started: false });
      expect(start).not.toHaveBeenCalled();
      expect(notice).toHaveBeenCalledTimes(1);
    } finally {
      setRunInProgressHandler(undefined);
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('passes on a failure of the call itself, when asked to wait or give up', async () => {
    const { session } = makeSession([]);

    await expect(
      whenSessionFreeOrRefused(session, () => {
        throw new Error('class not found');
      }),
    ).rejects.toThrow('class not found');
  });

  it('still waits for the read after a long wait for a stopped run to clean up', async () => {
    // A stopped Execute It cleans up for a second, an abort queues document reloads behind
    // it, and the user presses Execute It again: the reload starts first.
    vi.useFakeTimers();
    const notice = vi.fn();
    setRunInProgressHandler(notice);
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      gci.GciTsNbPoll.mockReturnValue({ result: 0, err: noErr });
      let cancel: (() => void) | undefined;
      runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'stopped',
        { suppressNotification: true, onStart: (c) => (cancel = c) },
      ).catch(() => {});
      cancel!();
      cancel!();
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      const read = runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'read',
        { suppressNotification: true, queuedRead: true },
      );
      read.catch(() => {});
      const next = Promise.resolve(whenSessionFree(session, () => 'started'));
      next.catch(() => {});

      await vi.advanceTimersByTimeAsync(READ_WAIT_MS + 300);
      // The clean-up ends; the read starts and is still going.
      gci.GciTsNbPoll.mockReturnValueOnce({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(100);
      expect(queuedReadHolds(session)).toBe(true);

      gci.GciTsNbPoll.mockReturnValue({ result: 1, err: noErr });
      await vi.advanceTimersByTimeAsync(100);

      await expect(read).resolves.toBe('read');
      await expect(next).resolves.toBe('started');
      expect(notice).not.toHaveBeenCalled();
    } finally {
      setRunInProgressHandler(undefined);
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('is not waited for once the user has stopped it', async () => {
    // A stopped read is finishing, not reading: the "still finishing" notice applies.
    vi.useFakeTimers();
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      gci.GciTsNbPoll.mockReturnValue({ result: 0, err: noErr });
      let cancel: (() => void) | undefined;
      runNbCall(
        session,
        () => ({ success: true, err: noErr as never }),
        () => 'read',
        { suppressNotification: true, queuedRead: true, onStart: (c) => (cancel = c) },
      ).catch(() => {});
      cancel!();

      expect(queuedReadHolds(session)).toBe(false);
      expect(() => whenSessionFree(session, () => 'started')).toThrow(NbSessionBusyError);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('is not called a run to stop when a blocking call is refused by it', async () => {
    vi.useFakeTimers();
    const notice = vi.fn();
    setRunInProgressHandler(notice);
    try {
      const { session, gci } = makeSession([{ result: 0 }]);
      void startRead(session, gci);

      expect(sayWhatHolds(session)).toBe(false);
      expect(queuedReadHolds(session)).toBe(true);
      expect(notice).not.toHaveBeenCalled();
    } finally {
      setRunInProgressHandler(undefined);
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});

describe('an edit that finds a run holding the session', () => {
  function startRun(session: ActiveSession, gci: { GciTsNbPoll: ReturnType<typeof vi.fn> }) {
    gci.GciTsNbPoll.mockReturnValue({ result: 0, err: noErr });
    let cancel: (() => void) | undefined;
    const run = runNbCall(
      session,
      () => session.GciTsNbExecute('run', OOP_ILLEGAL, OOP_ILLEGAL, OOP_NIL, 0, 0),
      () => {
        session.GciTsNbResult();
        return 'run';
      },
      { suppressNotification: true, onStart: (c) => (cancel = c) },
    );
    run.catch(() => {});
    return { run, cancel: () => cancel!() };
  }

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    setRunInProgressHandler(undefined);
    setStillRunningHandler(undefined);
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('waits for the run to end however long it takes, then starts, without saying a run is going', async () => {
    const notice = vi.fn();
    setRunInProgressHandler(notice);
    const { session, gci } = makeSession([{ result: 0 }]);
    const { run } = startRun(session, gci);
    const start = vi.fn(() => 'edited');

    const edit = Promise.resolve(whenSessionFree(session, start, undefined, { waitForRun: true }));
    // Far past READ_WAIT_MS and the stop-waiting budgets, the bounded waits.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(start).not.toHaveBeenCalled();

    gci.GciTsNbPoll.mockReturnValue({ result: 1, err: noErr });
    // A long run is polled less often.
    await vi.advanceTimersByTimeAsync(1000);

    await expect(run).resolves.toBe('run');
    await expect(edit).resolves.toBe('edited');
    expect(notice).not.toHaveBeenCalled();
  });

  it('says once that it is waiting, so the user can see it and cancel it', async () => {
    const { session, gci } = makeSession([{ result: 0 }]);
    startRun(session, gci);
    const onWaitForRun = vi.fn();

    void Promise.resolve(
      whenSessionFree(session, () => 'edited', undefined, { waitForRun: true, onWaitForRun }),
    ).catch(() => {});
    await vi.advanceTimersByTimeAsync(1000);

    expect(onWaitForRun).toHaveBeenCalledTimes(1);
  });

  it("waits for one of Jasper's own short reads without saying it waits for a run", async () => {
    const { session, gci } = makeSession([{ result: 0 }]);
    gci.GciTsNbPoll.mockReturnValue({ result: 0, err: noErr });
    const read = runNbCall(
      session,
      () => session.GciTsNbExecute('read', OOP_ILLEGAL, OOP_ILLEGAL, OOP_NIL, 0, 0),
      () => {
        session.GciTsNbResult();
        return 'read';
      },
      { suppressNotification: true, queuedRead: true },
    );
    const onWaitForRun = vi.fn();

    const edit = Promise.resolve(
      whenSessionFree(session, () => 'edited', undefined, { waitForRun: true, onWaitForRun }),
    );
    await vi.advanceTimersByTimeAsync(100);
    gci.GciTsNbPoll.mockReturnValue({ result: 1, err: noErr });
    await vi.advanceTimersByTimeAsync(1000);

    await expect(read).resolves.toBe('read');
    await expect(edit).resolves.toBe('edited');
    expect(onWaitForRun).not.toHaveBeenCalled();
  });

  it("says it is waiting once a read of Jasper's own holds the session past a short read's time", async () => {
    const { session, gci } = makeSession([{ result: 0 }]);
    gci.GciTsNbPoll.mockReturnValue({ result: 0, err: noErr });
    const read = runNbCall(
      session,
      () => session.GciTsNbExecute('scan', OOP_ILLEGAL, OOP_ILLEGAL, OOP_NIL, 0, 0),
      () => {
        session.GciTsNbResult();
        return 'scan';
      },
      { suppressNotification: true, queuedRead: true },
    );
    read.catch(() => {});
    const onWaitForRun = vi.fn();

    void Promise.resolve(
      whenSessionFree(session, () => 'edited', undefined, { waitForRun: true, onWaitForRun }),
    ).catch(() => {});
    await vi.advanceTimersByTimeAsync(READ_WAIT_MS - 100);
    expect(onWaitForRun).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);

    expect(onWaitForRun).toHaveBeenCalledTimes(1);
  });

  it('starts at once, in the same tick, and says nothing about waiting, when nothing holds the session', () => {
    const { session } = makeSession([{ result: 1 }]);
    const onWaitForRun = vi.fn();

    expect(
      whenSessionFree(session, () => 'edited', undefined, { waitForRun: true, onWaitForRun }),
    ).toBe('edited');
    expect(onWaitForRun).not.toHaveBeenCalled();
  });

  it('is never sent when its stop came before it, even on a free session', () => {
    const { session } = makeSession([{ result: 1 }]);
    const start = vi.fn(() => 'edited');
    const stop = new AbortController();
    stop.abort();

    expect(() => whenSessionFree(session, start, stop.signal, { waitForRun: true })).toThrow(
      NbCancelledError,
    );
    expect(start).not.toHaveBeenCalled();
  });

  it('is taken out of the queue at once by its stop, and never sent', async () => {
    const { session, gci } = makeSession([{ result: 0 }]);
    startRun(session, gci);
    const start = vi.fn(() => 'edited');
    const stop = new AbortController();

    const edit = Promise.resolve(
      whenSessionFree(session, start, stop.signal, { waitForRun: true }),
    );
    edit.catch(() => {});
    await vi.advanceTimersByTimeAsync(100);
    stop.abort();
    await vi.advanceTimersByTimeAsync(0);

    await expect(edit).rejects.toBeInstanceOf(NbCancelledError);
    expect(start).not.toHaveBeenCalled();
    expect(isRunning(session)).toBe(true);
  });

  it('waits for a run the user stopped to finish, without the "still finishing" notice', async () => {
    const stillRunning = vi.fn();
    setStillRunningHandler(stillRunning);
    const { session, gci } = makeSession([{ result: 0 }]);
    const { cancel } = startRun(session, gci);
    cancel();
    const start = vi.fn(() => 'edited');

    const edit = Promise.resolve(whenSessionFree(session, start, undefined, { waitForRun: true }));
    edit.catch(() => {});
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(start).not.toHaveBeenCalled();

    gci.GciTsNbPoll.mockReturnValue({ result: 1, err: noErr });
    await vi.advanceTimersByTimeAsync(STOP_WAITING_AFTER_MS + EARLIEST_STOP_WAITING_MS);

    await expect(edit).resolves.toBe('edited');
    expect(stillRunning).not.toHaveBeenCalled();
  });

  it('waits for a call the runner is not polling, until the session frees up', async () => {
    const { session } = makeSession([{ result: 1 }]);
    session.GciTsNbExecute('elsewhere', OOP_ILLEGAL, OOP_ILLEGAL, OOP_NIL, 0, 0);
    const start = vi.fn(() => 'edited');

    const edit = Promise.resolve(whenSessionFree(session, start, undefined, { waitForRun: true }));
    edit.catch(() => {});
    await vi.advanceTimersByTimeAsync(1000);
    expect(start).not.toHaveBeenCalled();

    session.GciTsNbResult();
    // At once: the session freeing wakes it, without waiting for the next look.
    await vi.advanceTimersByTimeAsync(0);

    expect(start).toHaveBeenCalledTimes(1);
    await expect(edit).resolves.toBe('edited');
  });

  it('is still taken out of the queue by a stop that lands as the session frees up', async () => {
    const { session } = makeSession([{ result: 1 }]);
    session.GciTsNbExecute('elsewhere', OOP_ILLEGAL, OOP_ILLEGAL, OOP_NIL, 0, 0);
    const start = vi.fn(() => 'edited');
    const stop = new AbortController();

    const edit = Promise.resolve(
      whenSessionFree(session, start, stop.signal, { waitForRun: true }),
    );
    edit.catch(() => {});
    await vi.advanceTimersByTimeAsync(50);
    session.GciTsNbResult();
    stop.abort();
    await vi.advanceTimersByTimeAsync(0);

    await expect(edit).rejects.toBeInstanceOf(NbCancelledError);
    expect(start).not.toHaveBeenCalled();
  });

  it('reaches runNbCall through its options', async () => {
    const { session, gci } = makeSession([{ result: 0 }]);
    startRun(session, gci);
    const onWaitForRun = vi.fn();

    const edit = runNbCall(
      session,
      () => session.GciTsNbExecute('edit', OOP_ILLEGAL, OOP_ILLEGAL, OOP_NIL, 0, 0),
      () => {
        session.GciTsNbResult();
        return 'edited';
      },
      { suppressNotification: true, waitForRun: true, onWaitForRun },
    );
    await vi.advanceTimersByTimeAsync(500);
    expect(onWaitForRun).toHaveBeenCalledTimes(1);

    gci.GciTsNbPoll.mockReturnValue({ result: 1, err: noErr });
    await vi.advanceTimersByTimeAsync(500);

    await expect(edit).resolves.toBe('edited');
  });
});

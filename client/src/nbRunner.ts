import * as vscode from 'vscode';
import { ActiveSession } from './sessionManager';
import { GciError } from './gciLibrary';
import { pollReadable } from './socketPoll';
import { logError, logInfo } from './gciLog';
import { GciLibraryError } from './gciLibraryError';
import { OOP_ILLEGAL, OOP_NIL, SOFT_BREAK_ERROR } from './gciConstants';
import { pinCount } from './exportSetPinCounts';
import { SYMBOLS } from './symbolGuide/symbolGuide';

/**
 * Shared non-blocking GCI call runner.
 *
 * GemStone's blocking GCI calls (GciTsPerform / GciTsContinueWith) run
 * synchronously on the extension-host main thread, so a slow/looping/re-halting
 * server operation freezes the *entire* VS Code extension host — not just a
 * webview (see the Enhanced Debugger freeze, 2026-06-22). The non-blocking GCI
 * API (GciTsNb…) avoids that: start the call, then poll the session socket for
 * the result on a timer, yielding to the event loop between polls.
 *
 * This is the single implementation of that poll loop, shared by `codeExecutor`
 * (Execute/Display It, via `pollNbToCompletion`) and the debugger's step/trim
 * (via `runNbCall`) so the cancel/break/backoff/progress behaviour can't drift
 * between the two. It does NOT cover Resume: GemStone 3.7.x has no
 * GciTsNbContinue, so the debugger's Resume runs on a worker thread instead
 * (`resumeOnWorker` in debugger/conditionalBreakpoints).
 */

// Poll cadence: start tight (steps usually finish in a few ms), then back off so
// a genuinely long operation doesn't busy-spin.
const BACKOFF_INTERVALS = [10, 10, 20, 40, 80, 160, 320, 500];
const MAX_INTERVAL = 500;
// Only surface a progress UI once an operation is clearly slow, so the common
// fast step never flashes a notification.
const PROGRESS_THRESHOLD_MS = 2000;

/**
 * Thrown when the user stopped a non-blocking GemStone call and the runner gave up
 * waiting for it. The gem may still be finishing it; see {@link STOP_WAITING_AFTER_MS}.
 */
export class NbCancelledError extends Error {
  constructor(message = 'GemStone operation cancelled') {
    super(message);
    this.name = 'NbCancelledError';
  }
}

/**
 * Thrown instead of starting a call on a session that still has one running: a
 * stopped call the gem is still finishing, or a call still being polled. GemStone
 * would refuse the start anyway, with a message that names a GCI condition
 * rather than anything the user did.
 */
export class NbSessionBusyError extends Error {
  constructor(
    message = 'The stopped run is still finishing on the server, so this session cannot start ' +
      'another one yet. Try again in a moment, or use Force Stop.',
  ) {
    super(message);
    this.name = 'NbSessionBusyError';
  }
}

/**
 * Whether a started non-blocking call's result is ready: 1 = ready, 0 = pending,
 * -1 = error. Uses GciTsNbPoll when available (3.7+); otherwise polls the session
 * socket directly (GciTsSocket + native poll), exactly as the GciTsNbResult docs
 * prescribe for older servers.
 */
export function pollNbResultReady(session: ActiveSession): { result: number; err: GciError } {
  if (session.isAvailable('GciTsNbPoll')) {
    // eslint-disable-next-line no-restricted-syntax -- guarded by isAvailable above; the else branch below is the 3.6.x path (GciTsSocket + a native poll)
    return session.GciTsNbPoll(0);
  }
  const { fd, err } = session.GciTsSocket();
  if (err.number !== 0 || fd < 0) {
    return { result: -1, err };
  }
  const ready = pollReadable(fd, 0);
  return {
    result: ready,
    err:
      ready === -1
        ? ({ number: -1, message: 'Failed to poll the GemStone session socket' } as GciError)
        : err,
  };
}

export interface NbRunOptions {
  /** Progress-notification title shown only if the call runs past ~2s. */
  title?: string;
  /** What the GCI log calls this run; the title when omitted. */
  label?: string;
  /**
   * Skip the ~2s notification toast entirely. The debugger uses this because its
   * in-panel busy overlay (with its own Cancel) already covers these ops — the
   * toast would be a redundant second cancel UI. Editor Execute/Display It leaves
   * this off, so it keeps the toast (it has no panel overlay to fall back on).
   */
  suppressNotification?: boolean;
  /**
   * Called when polling begins, handed a `cancel` fn; a halted Smalltalk cell
   * calls it again with its debugger's close. Invoking it stops the
   * call exactly as the progress notification's Cancel does: a soft break, and the
   * runner stops waiting if the call is still going (see
   * {@link STOP_WAITING_AFTER_MS}). Lets a caller drive cancellation from its own UI
   * (e.g. the debugger's in-panel Cancel button) instead of only the notification
   * toast. The fn is a no-op once the call has settled.
   *
   * Also handed `stopRequested`, which answers whether a stop has been asked for
   * on this call by anyone, the notification's Cancel included: a caller whose
   * call answers a soft break as an ordinary result can tell it from a real one.
   */
  onStart?: (cancel: () => void, stopRequested: () => boolean) => void;
  /**
   * A stop asked for before the call has started, while it waits for the session
   * ({@link whenSessionFree}). The call is then never sent, and the run rejects
   * with `NbCancelledError` once the session is free. Starting it and stopping
   * it at once would send the soft break before the gem had begun the call,
   * where it can be ignored ([#851](https://github.com/GemTalk/Jasper/issues/851)).
   * Once the call has started, this does nothing: stop it with `onStart`'s cancel.
   */
  stopWhileWaitingForSession?: AbortSignal;
  /**
   * Whether the process this call stops is the call's own, to be thrown away
   * with it. True for anything that starts a fresh execution: abandoned inside
   * a Transcript write it holds the session's Transcript semaphore, and
   * clearing its stack is what gives the semaphore back
   * ([#646](https://github.com/GemTalk/Jasper/issues/646)).
   *
   * Off by default, because the two debugger ops that perform a message ON a
   * GsProcess — step and restart-frame's trim — stop the very process the panel
   * is showing. Clearing that unwinds the user's stack to nothing while the
   * panel still says "Step cancelled." and offers to step it again.
   */
  disposableProcess?: boolean;
  /**
   * Whether the call's result is a new object only this call holds, such as a
   * String the code built, so a result the runner collects after it stopped
   * waiting is unexported. Only with `disposableProcess`.
   *
   * Off by default, because code that answers an existing object (Execute It,
   * the debugger's in-frame evaluation) may answer one a panel already holds
   * exported, and the export set doesn't count exports: unexporting it would
   * unexport it for that panel too.
   */
  disposableResult?: boolean;
  /**
   * Called once a call the runner stopped waiting for has been collected and the
   * session is idle again, before any call waiting on the session starts, and
   * before a disposable process is cleared. Execute It and notebook cells end
   * clientForwarder mode here: their own `finally` runs while the call is still
   * being collected, when GemStone refuses it (see transcriptSink.ts), and on
   * 3.7.5 a clean-up that writes to the Transcript while the mode is on stops at
   * that write. Not called if collection gives up, and not until something next
   * looks at the session if the gem outlasts {@link LATE_COLLECT_LIMIT_MS}: to act
   * once the session is free, wait with {@link whenNoStoppedRunHolds}. Anything it
   * throws is logged.
   */
  onAbandonedCollected?: () => void;
  /**
   * Whether this is a read other reads queue behind (a document opening, say). A call
   * that finds one holding the session waits for it, up to {@link READ_WAIT_MS}, rather
   * than being refused as if a run were going.
   */
  queuedRead?: boolean;
  /**
   * Whether this call waits for whatever holds the session, a user's run included, for as
   * long as it takes, instead of being refused: an edit, which must never be dropped
   * (category B in the design doc's Contention categories). Stop the wait with
   * {@link NbRunOptions.stopWhileWaitingForSession}, which rejects at once.
   */
  waitForRun?: boolean;
  /**
   * With `waitForRun`: called once, when the call finds something other than a queued read
   * holding the session, or a queued read holding it past {@link READ_WAIT_MS}, so a wait behind
   * one of Jasper's own short reads says nothing.
   */
  onWaitForRun?: () => void;
}

/** How often a call waiting for a run looks again, should nothing it listens for wake it. */
const WAIT_FOR_RUN_RECHECK_MS = 100;

/**
 * How long a call waits for a queued read holding the session before it is refused. A
 * document read takes about 10 ms; a read still going after this is long work, such as
 * a repository scan, that the user should see and be able to stop, not wait behind.
 */
export const READ_WAIT_MS = 500;

/**
 * How long a soft break gets before the runner stops waiting for the call, so one
 * press of any stop control gives the user back the editor. A gem answers a soft
 * break within ~20ms unless the code it runs resumes the Break, or it is busy in
 * an operation that answers breaks only when it ends (`markForCollection`, say);
 * the call is then collected in the background, and the session says it is still
 * finishing.
 *
 * Never a hard break. Sent after a soft break, a hard break arrives as another
 * soft one, so it stops nothing the soft break didn't; and where it does land as a
 * hard break, no handler can catch it, which skips the code's own cleanup
 * (measured on 3.6.2 and 3.7.5).
 *
 * The soft break is sent again as the runner stops waiting, and a few times more
 * while the call is collected in the background: one that reaches the gem before
 * it has started the call is lost (see {@link resendSoftBreak}).
 *
 * Never earlier than {@link EARLIEST_STOP_WAITING_MS} into the call either: a break
 * sent in a call's first ~2s does not land until ~2s in, so measuring only from
 * the soft break would give up before it had a chance.
 *
 * Exported so the tests step by them instead of repeating them.
 */
export const STOP_WAITING_AFTER_MS = 1500;
export const EARLIEST_STOP_WAITING_MS = 2500;

/**
 * How long after a stop's soft break to stop waiting for a call that began at
 * `startedAt` (a `performance.now()`, not `Date.now()`: this asks how much time
 * has passed, which the wall clock can't answer once anything moves it).
 */
export function stopWaitingDelay(startedAt: number): number {
  return Math.max(
    STOP_WAITING_AFTER_MS,
    EARLIEST_STOP_WAITING_MS - (performance.now() - startedAt),
  );
}

/**
 * How long the "still running" notice waits after Jasper stops waiting: a gem
 * can answer the stop a moment later, as after a double-click on Cancel.
 */
export const NOTICE_GRACE_MS = 500;

/**
 * {@link sayStillRunning}, unless the stopped run lets go of the session within {@link NOTICE_GRACE_MS}.
 * The check is of whatever run holds the session when the grace ends, so a caller that sees its own
 * run let go first calls the returned function, lest a later run's stop be reported early.
 */
export function sayStillRunningUnlessItEnds(session: ActiveSession): () => void {
  const timer = setTimeout(() => {
    if (stoppedRunHolds(session)) sayStillRunning(session);
  }, NOTICE_GRACE_MS);
  return () => clearTimeout(timer);
}

let stillRunningHandler: ((session: ActiveSession) => void) | undefined;
let runInProgressHandler: ((session: ActiveSession) => void) | undefined;
let stoppedRunCollectedHandler: ((session: ActiveSession) => void) | undefined;

/**
 * Say what to do when a call the user stopped keeps the session busy: when the
 * runner stops waiting for it, and each time it refuses a new call. Not called for
 * {@link stopCallsOn}'s stops: their caller is already logging out.
 */
export function setStillRunningHandler(handler: typeof stillRunningHandler): void {
  stillRunningHandler = handler;
}

/** Say what to do when a run nobody has stopped refuses a new call on its session. */
export function setRunInProgressHandler(handler: typeof runInProgressHandler): void {
  runInProgressHandler = handler;
}

/** Tell the user, through the {@link setRunInProgressHandler} handler, that a run holds the session. */
export function sayRunInProgress(session: ActiveSession): void {
  try {
    runInProgressHandler?.(session);
  } catch (e) {
    logInfo(
      `[Session ${session.id}] Could not say a run is in progress: ` +
        (e instanceof Error ? e.message : String(e)),
    );
  }
}

/**
 * Stop the run on `session` as its own Cancel would. Answers false when there is
 * no run being polled to stop.
 */
export function cancelRunOn(session: ActiveSession): boolean {
  const running = live.get(session.connection);
  running?.cancel();
  return running !== undefined;
}

/** Say what to do once a call the runner stopped waiting for is collected. */
export function setStoppedRunCollectedHandler(handler: typeof stoppedRunCollectedHandler): void {
  stoppedRunCollectedHandler = handler;
}

/** Tell the user, through the {@link setStillRunningHandler} handler, that a stopped run holds the session. */
export function sayStillRunning(session: ActiveSession): void {
  try {
    stillRunningHandler?.(session);
  } catch (e) {
    logInfo(
      `[Session ${session.id}] Could not say the stopped run is still running: ` +
        (e instanceof Error ? e.message : String(e)),
    );
  }
}

/**
 * How long the next call waits for a stopped call's result to be collected,
 * and how often it is polled meanwhile: 2s, which a gem that stops at once
 * answers well within.
 */
const DRAIN_ATTEMPTS = 40;
const DRAIN_INTERVAL_MS = 50;

/**
 * How often, and for how long, a stopped call that outlives the drain is still
 * polled for in the background. A gem can go on working long after a break —
 * through a slow ensure: block or tearDown, or on a loaded machine — and the
 * session refuses every call until the result is collected, so collecting it is
 * what frees the session. Bounded, so a gem that never answers is not polled for
 * the life of the window; past the bound, the next run still collects it (see
 * {@link ensureSessionFree}).
 *
 * Exported so the tests can step by them instead of repeating them.
 */
export const LATE_COLLECT_INTERVAL_MS = 500;
export const LATE_COLLECT_LIMIT_MS = 5 * 60_000;

/**
 * How many poll errors in a row it takes to give up on collecting a stopped
 * call. One can be transient, and giving up leaves the session refusing every
 * call until logout.
 */
const COLLECT_FAILURES_TO_GIVE_UP = 3;

/**
 * While a stopped call is collected in the background, its soft break is sent
 * again every this many polls (2s), at most {@link LATE_BREAKS} times.
 */
const LATE_BREAK_EVERY_TICKS = 4;
const LATE_BREAKS = 5;

/**
 * Sessions still busy with a call we gave up on: its result is still being
 * collected ({@link drainAbandonedCall}), or its `onReady` is still resuming it
 * on a worker thread ({@link awaitAbandonedRead}). The next call on that
 * session waits for it ({@link whenSessionFree}): either takes as long as the gem
 * takes to notice the break, and a run started in the meantime would be refused
 * outright — which, from the user's side, is pressing stop and then having the
 * next run do nothing. While a worker may own the session, a call from the main
 * thread can also kill the process; see {@link awaitAbandonedRead}.
 *
 * Keyed by the session's connection, not by the ActiveSession object: callers
 * build those freely and two of them can stand for the same logged-in session,
 * which is the thing that actually has one call outstanding at a time. Not by
 * id either, which another login could share.
 */
const draining = new WeakMap<object, Promise<void>>();

/**
 * Connections forgotten at a logout, so work begun before one can tell. Not
 * `draining`: a clear takes that over from a drain while the drain still collects.
 */
const loggedOut = new WeakSet<object>();

/**
 * Sessions whose stopped call outlived the drain and is not collected yet, keyed
 * like {@link draining}. `collect` tries to collect the call now, answering
 * whether the session has nothing left to wait for; `forget` stops polling for it.
 */
const uncollected = new WeakMap<object, { collect: () => boolean; forget: () => void }>();

/** What one attempt to collect a stopped call found. */
type CollectState = 'collected' | 'pending' | 'failed' | 'gone';

/**
 * Sessions with a call still being polled ({@link pollNbToCompletion}), keyed
 * like {@link draining}. `stopRequested` answers whether the user has asked that
 * call to stop: a soft break the gem handles can leave it running for a long
 * while yet, through a tearDown or an ensure: block. `stop` sends the call the
 * escalation that stops it, answering the call's own promise.
 */
const live = new WeakMap<object, TrackedRun>();

/**
 * Stop the call in flight on `session`, if any, and wait until the session is
 * free.
 *
 * The call gets the soft break its Cancel sends, and the runner stops waiting
 * for it at once; what is left of it is then waited out for at most
 * {@link STOP_CALLS_WAIT_MS}, so a logout behind clean-up that ignores the stop
 * moves on to Force Stop and ending the gem instead of sitting there. A session
 * still busy past that refuses its next call cleanly rather than crashing.
 *
 * A call stopped here rejects with `NbCancelledError`, however it ended. The
 * gem's own answer to the soft break is a Break error with a live context,
 * which a caller would offer to debug on a session that is about to go.
 */
export async function stopCallsOn(session: ActiveSession): Promise<void> {
  await live
    .get(session.connection)
    ?.stop()
    .catch(() => {});
  const holding = draining.get(session.connection);
  if (holding) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      holding,
      new Promise<void>((resolve) => (timer = setTimeout(resolve, STOP_CALLS_WAIT_MS))),
    ]);
    clearTimeout(timer);
  }
  uncollected.get(session.connection)?.collect();
}

/**
 * How long {@link stopCallsOn} waits for a stopped call to let go of the session:
 * the drain's own budget, rather than the 30s a call waits for one that ignores
 * the stop.
 */
export const STOP_CALLS_WAIT_MS = 2000;

/**
 * Collect and discard the result of a call we gave up on, so the session goes
 * back to idle.
 *
 * Giving up on a call does not end it: until something reads its result the
 * session reports a call in progress and refuses the next one. The result itself is thrown away. The promise settles once the
 * result is collected, or after the drain's 2s budget, so the next call waits
 * no longer than that. A result that is not in by then is collected later, in
 * the background or by the next call (see {@link collectLate}).
 *
 * The process the result names is cleared, then unexported with its exception
 * (and the result itself, if `NbRunOptions.disposableResult`), only when the
 * caller declared it disposable (see
 * `NbRunOptions.disposableProcess`), and never while an open Debugger owns it
 * (see {@link keepProcessesWhere}): clearing is what releases
 * the Transcript semaphore a suspended writer holds, and is destructive to a
 * process the user is debugging. This code cannot tell the two apart — the
 * caller that chose the receiver can.
 *
 * Only for a call whose result has not been read yet. Once `onReady` has read
 * it, see {@link awaitAbandonedRead}.
 */
function drainAbandonedCall(
  session: ActiveSession,
  disposableProcess: boolean,
  disposableResult: boolean,
  onCollected?: () => void,
): Promise<void> {
  const existing = draining.get(session.connection);
  if (existing) return existing;

  const startedAt = Date.now();
  // A poll error can be transient, so it is retried like a pending poll (see
  // COLLECT_FAILURES_TO_GIVE_UP); a throw means the session is gone (logged
  // out), and there is nothing left to collect.
  const tryCollect = (): { state: CollectState; reason?: string } => {
    try {
      const { result, err } = pollNbResultReady(session);
      if (result === 1) {
        const collected = session.GciTsNbResult();
        const { err } = collected;
        if (disposableProcess) {
          runHook(session, onCollected);
          const process = processToClear(session, err?.context);
          void clearInBackground(session, process, undefined, [
            disposableResult ? collected.result : undefined,
            process,
            err?.exceptionObj,
          ]);
        } else {
          runCollectedHook(session, onCollected);
        }
        return { state: 'collected' };
      }
      if (result === -1) {
        return {
          state: 'failed',
          reason: `poll error ${err?.number ?? ''} ${err?.message ?? ''}`.trim(),
        };
      }
      return { state: 'pending' };
    } catch (e) {
      return { state: 'gone', reason: e instanceof Error ? e.message : String(e) };
    }
  };
  let failuresInARow = 0;
  let start: () => void = () => {};
  const loggedOutBefore = loggedOut.has(session.connection);
  const done: Promise<void> = new Promise<void>((resolve) => {
    const attempt = (n: number): void => {
      // Forgotten on logout (forgetSession): stop, rather than poll a session
      // nobody is keeping any more.
      if (n > 0 && loggedOut.has(session.connection) !== loggedOutBefore) {
        resolve();
        return;
      }
      const { state, reason } = tryCollect();
      if (state === 'collected' || state === 'gone') {
        resolve();
        return;
      }
      failuresInARow = state === 'failed' ? failuresInARow + 1 : 0;
      if (failuresInARow >= COLLECT_FAILURES_TO_GIVE_UP) {
        // Persistent, not transient (a broken connection, say): hold nobody up
        // with a session that will never answer, and don't call it busy.
        session.forgetUncollectedCall();
        logInfo(
          `[Session ${session.id}] Gave up collecting a cancelled call after ` +
            `${Date.now() - startedAt}ms (${reason ?? state}).`,
        );
        resolve();
        return;
      }
      if (n >= DRAIN_ATTEMPTS) {
        collectLate(session, tryCollect, startedAt);
        resolve();
        return;
      }
      setTimeout(() => attempt(n + 1), DRAIN_INTERVAL_MS);
    };
    start = () => attempt(0);
  }).finally(() => {
    if (draining.get(session.connection) === done) draining.delete(session.connection);
  });

  // Held before the first attempt, which can collect the call at once and hand
  // the session to the clear of its process: set after, this hold would replace
  // the clear's, and then drop it while the clear still runs.
  draining.set(session.connection, done);
  start();
  return done;
}

/**
 * Go on collecting a stopped call the drain's budget ran out on: in the
 * background, so the session frees itself — for Execute It, a blocking query or
 * an Explorer refresh as much as for the next run — once the gem answers, and on
 * demand, through {@link uncollected}, so the next call need not wait for the
 * next poll.
 */
function collectLate(
  session: ActiveSession,
  tryCollect: () => { state: CollectState; reason?: string },
  startedAt: number,
): void {
  logInfo(
    `[Session ${session.id}] A cancelled call is still running on the server after ` +
      `${Date.now() - startedAt}ms; collecting it in the background. ` +
      'The session refuses new calls until it finishes.',
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failuresInARow = 0;
  const forget = (): void => {
    clearTimeout(timer);
    if (uncollected.get(session.connection) === entry) uncollected.delete(session.connection);
  };
  const settled = (): boolean => {
    const { state, reason } = tryCollect();
    if (state === 'pending') {
      failuresInARow = 0;
      return false;
    }
    if (state === 'failed' && ++failuresInARow < COLLECT_FAILURES_TO_GIVE_UP) return false;
    forget();
    if (state === 'collected') {
      logInfo(
        `[Session ${session.id}] Collected a cancelled call after ` +
          `${Date.now() - startedAt}ms; the session is free again.`,
      );
    } else {
      // Nothing left to wait for: the caller's own call reports the session as
      // it is. Said, because a session left busy has nothing else to show why.
      // A gone session is logged out, which already ends its busy count.
      if (state === 'failed') session.forgetUncollectedCall();
      logInfo(
        `[Session ${session.id}] Gave up collecting a cancelled call after ` +
          `${Date.now() - startedAt}ms (${reason ?? state}).`,
      );
    }
    return true;
  };
  const entry = { collect: settled, forget };
  const tick = (n: number): void => {
    if (settled()) return;
    // The stop's soft breaks may all have reached the gem before it started the
    // call (see resendSoftBreak): two quick presses send both at once. By now it
    // has started.
    if (n % LATE_BREAK_EVERY_TICKS === 0 && n / LATE_BREAK_EVERY_TICKS <= LATE_BREAKS) {
      resendSoftBreak(session);
    }
    if (n * LATE_COLLECT_INTERVAL_MS >= LATE_COLLECT_LIMIT_MS) {
      logInfo(
        `[Session ${session.id}] Stopped polling for a cancelled call after ` +
          `${Date.now() - startedAt}ms; the next run on this session collects it if it has finished.`,
      );
      return;
    }
    timer = setTimeout(() => tick(n + 1), LATE_COLLECT_INTERVAL_MS);
  };
  uncollected.set(session.connection, entry);
  timer = setTimeout(() => tick(1), LATE_COLLECT_INTERVAL_MS);
}

/** Why a call was refused while a run nobody has stopped holds its session. */
export const RUN_IN_PROGRESS_MESSAGE =
  'Another run is still in progress on this session. Wait for it to finish, or stop it, ' +
  'before starting another.';

/**
 * Make sure the session has no call left on it before starting another: collect
 * a stopped call whose result is in, or throw {@link NbSessionBusyError} while
 * the gem is still finishing one, while one is still being drained, or while
 * another call is still being polled. For a caller that cannot wait; one that
 * can uses {@link whenSessionFree}, which waits out the drain first.
 */
export function ensureSessionFree(session: ActiveSession): void {
  const running = live.get(session.connection);
  if (running && !running.stopRequested()) {
    sayRunInProgress(session);
    throw new NbSessionBusyError(RUN_IN_PROGRESS_MESSAGE);
  }
  if (stoppedRunHolds(session)) {
    sayStillRunning(session);
    throw clearHolds(session)
      ? new NbSessionBusyError(
          'A previous run is still cleaning up on the server, so this session cannot start ' +
            'another one yet. Try again in a moment, or use Force Stop.',
        )
      : new NbSessionBusyError();
  }
}

/**
 * Tell the user what holds a session that refused a call: a stopped run still
 * finishing (Force Stop), or a run still going (Stop). Says nothing, and answers
 * false, when the runner knows of neither, or when a queued read holds it: that is
 * Jasper's own reading, nothing for the user to stop.
 */
export function sayWhatHolds(session: ActiveSession): boolean {
  if (abandonedRunHolds(session)) sayStillRunning(session);
  else if (queuedReadHolds(session)) return false;
  else if (isRunning(session)) sayRunInProgress(session);
  else return false;
  return true;
}

/**
 * Whether a run the user stopped still holds the session, collecting it first if
 * its result is in.
 */
export function stoppedRunHolds(session: ActiveSession): boolean {
  return live.get(session.connection)?.stopRequested() === true || abandonedRunHolds(session);
}

/** Like {@link stoppedRunHolds}, for a run the runner has already stopped waiting for. */
export function abandonedRunHolds(session: ActiveSession): boolean {
  if (draining.has(session.connection)) return true;
  const pending = uncollected.get(session.connection);
  if (pending !== undefined && !pending.collect()) return true;
  // Collecting the call may just have started clearing its process.
  if (draining.has(session.connection)) return true;
  // A call nothing runs any more that GemStone still counts: a worker that has
  // outlived its hold (ABANDONED_READ_WAIT_MS), say.
  return !live.has(session.connection) && stillBusy(session);
}

/** Whether GemStone would refuse a call on `session`; false once it is logged out. */
function stillBusy(session: ActiveSession): boolean {
  try {
    return session.isBusy();
  } catch {
    return false;
  }
}

/**
 * Start a call once the session is free: `start` runs as soon as nothing is
 * left on the session ({@link ensureSessionFree}), after waiting out a stopped
 * call still being drained, or a queued read for up to {@link READ_WAIT_MS}.
 * Throws or rejects with {@link NbSessionBusyError}
 * otherwise. Every caller that starts a call goes through this, before its first
 * GCI call, since anything that call runs first would be refused too, or, while a
 * worker owns the session, could kill the process.
 *
 * The check and `start` run in one synchronous step, and `start` must claim the
 * session before it returns (a {@link pollNbToCompletion} does). Two callers can
 * wait on the same drain, and only a check made right before the start sees the
 * other's call. With nothing to wait for, `start` runs before this returns, so a
 * call with nothing before it still begins in the same tick (see
 * {@link runNbCall}). The wait is bounded by the drain's own budget, or by
 * ABANDONED_READ_WAIT_MS, and for queued reads by READ_WAIT_MS, or not at all with `wait.waitOutReads`.
 *
 * Once `stop` has fired, `start` never runs: when the session is free, this
 * rejects with {@link NbCancelledError} instead (see {@link NbRunOptions.stopWhileWaitingForSession}).
 * Not sooner, so whatever the caller does next still finds the session free.
 *
 * With `wait.waitForRun`, none of that is refused: see {@link NbRunOptions.waitForRun}.
 */
export function whenSessionFree<T>(
  session: ActiveSession,
  start: () => T,
  stop?: AbortSignal,
  wait: Pick<NbRunOptions, 'waitForRun' | 'onWaitForRun'> & { waitOutReads?: boolean } = {},
): T | Promise<Awaited<T>> {
  if (wait.waitForRun) return whenSessionFreeAfterAnyRun(session, start, stop, wait.onWaitForRun);
  // Clean-up takes as long as the user's ensure: blocks do, too long to wait out
  // without a word: refused with the notice instead.
  const drainToWaitFor = (): Promise<unknown> | undefined =>
    clearHolds(session) ? undefined : draining.get(session.connection);
  if (!drainToWaitFor() && !queuedReadHolds(session)) {
    ensureSessionFree(session);
    if (stop?.aborted) throw new NbCancelledError();
    return start();
  }
  return (async (): Promise<Awaited<T>> => {
    // Started at the first read found holding the session, so a long drain wait before it
    // doesn't use up the read's wait.
    let readDeadline: number | undefined;
    for (;;) {
      if (stop?.aborted) throw new NbCancelledError();
      // A drain's collected hook can start a clear: refused, as above.
      const pending = drainToWaitFor();
      if (pending) {
        await pending;
        continue;
      }
      if (!queuedReadHolds(session)) break;
      readDeadline ??= performance.now() + (wait.waitOutReads ? Infinity : READ_WAIT_MS);
      const readTimeLeft = readDeadline - performance.now();
      if (readTimeLeft <= 0) break;
      // Another read queued behind this one may start first; the loop waits for it too.
      await runEndsWithin(session, Math.min(readTimeLeft, READ_WAIT_MS));
    }
    ensureSessionFree(session);
    if (stop?.aborted) throw new NbCancelledError();
    return await start();
  })();
}

/**
 * {@link whenSessionFree} for a caller that gives up quietly when refused, and that waits out
 * Jasper's own queued reads however long they take: a step the user has confirmed, or one whose
 * wait is shown with Cancel. The wait is an await, so VS Code stays responsive. `started` is false
 * when anything else holds the session, and the refusal has already told the user what. `stop`
 * ends the wait between polls with {@link NbCancelledError}. Any other failure, the call's own
 * included, still rejects.
 */
export async function whenSessionFreeOrRefused<T>(
  session: ActiveSession,
  start: () => T,
  stop?: AbortSignal,
): Promise<{ started: true; value: Awaited<T> } | { started: false }> {
  try {
    return {
      started: true,
      value: await whenSessionFree(session, start, stop, { waitOutReads: true }),
    };
  } catch (e: unknown) {
    if (e instanceof NbSessionBusyError) return { started: false };
    throw e;
  }
}

/**
 * {@link whenSessionFree} for a call that waits out any run, stopped or not, however long it
 * takes, and is never refused for it. A stop while it waits rejects at once: the call is taken
 * out of the queue, and the run it waited for goes on.
 */
function whenSessionFreeAfterAnyRun<T>(
  session: ActiveSession,
  start: () => T,
  stop: AbortSignal | undefined,
  onWait: (() => void) | undefined,
): T | Promise<Awaited<T>> {
  const held = (): boolean => runHolds(session);
  if (!held()) {
    if (stop?.aborted) throw new NbCancelledError();
    return start();
  }
  // Not for one of Jasper's own queued reads while it is short (READ_WAIT_MS): no run the user
  // would wait on. One going longer is long work, a repository scan say, worth a Cancel.
  let toldWaiting = false;
  let readSince: number | undefined;
  const tellWaitingOnce = (): void => {
    if (toldWaiting) return;
    if (queuedReadHolds(session)) {
      readSince ??= performance.now();
      if (performance.now() - readSince < READ_WAIT_MS) return;
    }
    toldWaiting = true;
    onWait?.();
  };
  return (async (): Promise<Awaited<T>> => {
    await lookWhileHeld(session, held, stop, tellWaitingOnce);
    if (stop?.aborted) throw new NbCancelledError();
    ensureSessionFree(session);
    return await start();
  })();
}

/**
 * Look at the session every `everyMs` until `held` answers false or `stop` fires, calling `onLook`
 * before each wait. A stopped call's collection moves on only when asked, so it looks again now
 * and then.
 */
async function lookWhileHeld(
  session: ActiveSession,
  held: () => boolean,
  stop?: AbortSignal,
  onLook?: () => void,
  everyMs = WAIT_FOR_RUN_RECHECK_MS,
): Promise<void> {
  while (held()) {
    onLook?.();
    if (stop?.aborted) return;
    await runEndsWithin(session, everyMs, stop);
  }
}

/** Whether a call holds the session: one still being polled, or a stopped one still finishing. */
export function runHolds(session: ActiveSession): boolean {
  return isRunning(session) || abandonedRunHolds(session);
}

/** Whether a call is still being polled on the session. */
export function isRunning(session: ActiveSession): boolean {
  return live.has(session.connection);
}

/** Whether a queued read, not stopped, is what holds the session; see `NbRunOptions.queuedRead`. */
export function queuedReadHolds(session: ActiveSession): boolean {
  const run = live.get(session.connection);
  return run?.queuedRead === true && !run.stopRequested();
}

/** Settles when the session's run ends, the session frees up, `stop` fires, or after `ms`. */
function runEndsWithin(session: ActiveSession, ms: number, stop?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const cleanUps: Array<() => void> = [];
    const wake = (): void => {
      for (const cleanUp of cleanUps) cleanUp();
      resolve();
    };
    const timer = setTimeout(wake, ms);
    cleanUps.push(() => clearTimeout(timer));
    cleanUps.push(whenRunEnds(session.connection, wake));
    try {
      cleanUps.push(session.onFreed(wake));
    } catch {
      // Logged out: the next look finds nothing holding it.
    }
    if (stop) {
      stop.addEventListener('abort', wake);
      cleanUps.push(() => stop.removeEventListener('abort', wake));
    }
  });
}

/** What {@link trackRun} needs to stop a run, shaped like the runner's own. */
export interface TrackedRun {
  stopRequested: () => boolean;
  /** What the run's own Cancel does. */
  cancel: () => void;
  /** Stop it and stop waiting at once, for a logout; settles when it has. */
  stop: () => Promise<unknown>;
  /** Whether its process is its own to throw away; see `NbRunOptions.disposableProcess`. */
  disposableProcess?: boolean;
  /** See `NbRunOptions.queuedRead`. */
  queuedRead?: boolean;
}

/** Called once each, when the session's run leaves {@link live} or the session logs out. */
const runEndListeners = new WeakMap<object, Array<() => void>>();

/** Answers a function that stops listening. */
function whenRunEnds(connection: object, listener: () => void): () => void {
  runEndListeners.set(connection, [...(runEndListeners.get(connection) ?? []), listener]);
  return () => {
    const rest = (runEndListeners.get(connection) ?? []).filter((l) => l !== listener);
    if (rest.length > 0) runEndListeners.set(connection, rest);
    else runEndListeners.delete(connection);
  };
}

function endRun(connection: object, run?: TrackedRun): void {
  if (run !== undefined && live.get(connection) !== run) return;
  live.delete(connection);
  const listeners = runEndListeners.get(connection) ?? [];
  runEndListeners.delete(connection);
  for (const listener of listeners) listener();
}

/**
 * Count a run the runner is not polling (one resumed on a worker thread) as the
 * session's run, so other calls are refused with a way to stop it. Answers the
 * function that stops counting it, or undefined when the session already has a
 * run: the one this is part of, whose stop covers it.
 */
export function trackRun(session: ActiveSession, run: TrackedRun): (() => void) | undefined {
  if (live.has(session.connection)) return undefined;
  live.set(session.connection, run);
  return () => endRun(session.connection, run);
}

/** What {@link stopControl} needs from the run it stops. */
export interface StopHooks {
  /** Whether a call is running for a press to break; a press with none does nothing. */
  callRunning: () => boolean;
  /**
   * Give up on the call: send the soft break again (see {@link resendSoftBreak}),
   * hold the session until the call lets go of it, and reject the run. Answers
   * whether there was a call to give up on. Runs from a timer, so must not throw.
   */
  giveUp: () => boolean;
  /** After a first press has sent its soft break, or tried to. */
  onFirstPress?: () => void;
  /**
   * A soft break that could not be sent. Left out, it is logged and the press
   * goes on as if it had been sent. If it throws, the press ends before it
   * counts as pressed or starts the give-up timer, so the caller must settle the run.
   */
  onBreakError?: (e: unknown) => void;
}

/** How a run is stopped: see {@link stopControl}. */
export interface StopControl {
  /** A press of the run's Cancel. */
  press: () => void;
  /** A logout's stop: a press if there has been none, then give up at once, without the notice. */
  stop: () => void;
  /** Whether a first press has gone through. */
  pressed: () => boolean;
  /** Whether {@link StopControl.stop} has been called. */
  byLogout: () => boolean;
  /** Drop the pending give-up, once the run has ended. */
  dispose: () => void;
}

/**
 * Stop a run that began at `startedAt`. The first press sends a soft break and
 * gives up after {@link stopWaitingDelay}; a second gives up at once. Giving up
 * after a press says, after {@link NOTICE_GRACE_MS}, that the run still holds the
 * session, except at a logout.
 */
export function stopControl(
  session: ActiveSession,
  startedAt: number,
  hooks: StopHooks,
): StopControl {
  let pressed = false;
  let byLogout = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const giveUp = (): void => {
    clearTimeout(timer);
    timer = undefined;
    if (hooks.giveUp() && !byLogout) sayStillRunningUnlessItEnds(session);
  };

  const press = (): void => {
    if (!hooks.callRunning()) return;
    if (pressed) {
      giveUp();
      return;
    }
    try {
      sendSoftBreak(session, '');
    } catch (e) {
      if (hooks.onBreakError) hooks.onBreakError(e);
      else logError(session.id, `Could not send a soft break: ${errorText(e)}`);
    }
    pressed = true;
    hooks.onFirstPress?.();
    timer = setTimeout(giveUp, stopWaitingDelay(startedAt));
  };

  return {
    press,
    stop: () => {
      byLogout = true;
      if (!pressed) press();
      giveUp();
    },
    pressed: () => pressed,
    byLogout: () => byLogout,
    dispose: () => clearTimeout(timer),
  };
}

/**
 * Hold the session for `work` its caller has stopped waiting for, until it
 * settles: the way the runner holds it for a call it gave up on (see
 * awaitAbandonedRead), so the next call waits or is refused instead of reaching
 * a session a worker thread still owns.
 */
export function holdSessionUntilSettled(
  session: ActiveSession,
  work: Promise<unknown>,
  onSettled?: () => void,
): Promise<void> {
  return awaitAbandonedRead(session, work, onSettled);
}

/**
 * Forget everything kept for a session that has logged out, stopping what still
 * polls it.
 */
export function forgetSession(session: ActiveSession): void {
  const { connection } = session;
  uncollected.get(connection)?.forget();
  draining.delete(connection);
  clearing.delete(connection);
  loggedOut.add(connection);
  endRun(connection);
}

/**
 * How long the next call on a session waits for an abandoned `onReady` to
 * finish. Only a backstop for one that never finishes at all: the wait ends the
 * moment `onReady`'s promise settles, which after a soft break is usually
 * within milliseconds, so a generous bound costs nothing in the ordinary case.
 *
 * Generous because the alternative to waiting is worse than waiting. Give up
 * while a koffi worker still owns the session and the call we start next is
 * refused by GemStone outright — the user presses stop, and their next run
 * fails with "session has call in progress by another C thread". This was the
 * drain's own budget (2s) until a loaded CI runner took over that to hand a
 * session back where a quiet machine takes 25ms. The drain bounds a different
 * thing — polling a gem that may never answer — so it keeps its own number.
 */
const ABANDONED_READ_WAIT_MS = 30_000;

/**
 * Hold the session for an `onReady` whose run the runner stopped waiting for,
 * until that `onReady` finishes.
 *
 * There is nothing left to drain: `onReady` has already read the non-blocking
 * result. But it may be resuming the run on a koffi worker thread (the
 * Transcript settle loop does), and while it is, a poll of the session from
 * the main thread would kill the process — GciTsNbPoll on 3.7.5, GciTsNbResult
 * on 3.6.2, both measured. The session now refuses such a poll with an error
 * instead (see `ActiveSession.handleUnlessAWorkerOwnsIt`). So nothing here
 * touches the session; `onReady`'s own
 * promise is the only signal that it is free, and clearing whatever the break
 * stopped is left to `onReady`, which is told the run was given up on through its
 * signal.
 *
 * Bounded, so a worker that never returns cannot hold the session forever.
 * Past the bound a new call is refused cleanly by GemStone itself ("call in
 * progress by another C thread"), never crashed.
 */
function awaitAbandonedRead(
  session: ActiveSession,
  read: Promise<unknown>,
  onCollected?: () => void,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done: Promise<void> = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      logInfo(
        `[Session ${session.id}] Stopped waiting for a cancelled run to hand the session back.`,
      );
      resolve();
    }, ABANDONED_READ_WAIT_MS);
    const collected = (): void => {
      runCollectedHook(session, onCollected);
      resolve();
    };
    read.then(collected, collected);
  }).finally(() => {
    clearTimeout(timer);
    if (draining.get(session.connection) === done) draining.delete(session.connection);
  });
  draining.set(session.connection, done);
  return done;
}

/**
 * Run a caller's `onAbandonedCollected`, then the {@link setStoppedRunCollectedHandler}
 * handler; the caller is long gone, so only log a throw.
 */
function runCollectedHook(session: ActiveSession, hook: (() => void) | undefined): void {
  runHook(session, hook);
  if (stoppedRunCollectedHandler) runHook(session, () => stoppedRunCollectedHandler?.(session));
}

/** Run one clean-up hook of a cancelled run's, logging a throw. */
function runHook(session: ActiveSession, hook: (() => void) | undefined): void {
  try {
    hook?.();
  } catch (e) {
    logInfo(
      `[Session ${session.id}] Cleanup after a cancelled run failed: ` +
        (e instanceof Error ? e.message : String(e)),
    );
  }
}

/** Sessions a {@link clearInBackground} is still clearing a process on, by its own token. */
const clearing = new WeakMap<object, symbol>();

/**
 * Settles once the stopped run's clean-up holding the session, if any, lets go of
 * it: when the clear ends, or after ABANDONED_READ_WAIT_MS, as the hold itself does.
 */
export function stoppedRunCleared(session: ActiveSession): Promise<void> {
  return (clearHolds(session) && draining.get(session.connection)) || Promise.resolve();
}

/**
 * Settles once a stopped run has let go of the session: its background collection and then the
 * clean-up that collection hands over to, each bounded as it is. {@link stoppedRunCleared} waits
 * for the clean-up alone, and {@link whenSessionFree} refuses a call at the hand-over.
 */
export async function stoppedRunLetGo(session: ActiveSession): Promise<void> {
  for (
    let pending = draining.get(session.connection);
    pending;
    pending = draining.get(session.connection)
  ) {
    await pending;
  }
}

/**
 * Settles once no stopped run holds the session, however long its gem takes. Unlike
 * {@link stoppedRunLetGo} it goes on past {@link LATE_COLLECT_LIMIT_MS}: each look collects a
 * call that has finished since, as the next run's own check would, and looks no more often than
 * background collection polls. `stop` ends the wait at once.
 */
export async function whenNoStoppedRunHolds(
  session: ActiveSession,
  stop?: AbortSignal,
): Promise<void> {
  await lookWhileHeld(
    session,
    () => !stop?.aborted && stoppedRunHolds(session),
    stop,
    undefined,
    LATE_COLLECT_INTERVAL_MS,
  );
}

/** Whether the session is held by a stopped run's clean-up rather than by a run. */
export function clearHolds(session: ActiveSession): boolean {
  return clearing.has(session.connection);
}

/**
 * Send a stop's soft break again, for a call that is still going when the runner
 * stops waiting, and now and then while it is collected in the background
 * (see collectLate). A soft break that reaches the gem before it has started the call
 * is lost, and the call runs on (measured on 3.6.8 and 3.7.5, with the gem held
 * back while the call and the break were sent). Sending it again usually recovers
 * the stop, but not always: a gem fresh from login has ignored every re-send until
 * the call ended (#851). A soft break the gem already has is harmless to repeat,
 * since repeated ones never escalate. Best-effort: logged, never thrown.
 */
export function resendSoftBreak(session: ActiveSession): void {
  try {
    sendSoftBreak(session, ' again');
  } catch (e) {
    logInfo(`[Session ${session.id}] Could not send the soft break again: ${errorText(e)}`);
  }
}

/**
 * Send a soft break and log it: a break that the gem ignores is indistinguishable,
 * from the outside, from a break that was never sent, and the difference is the
 * whole diagnosis when a stop button appears to do nothing.
 */
function sendSoftBreak(session: ActiveSession, again: '' | ' again'): void {
  const { success, err } = session.GciTsBreak(false);
  logInfo(
    `[Session ${session.id}] Soft break sent${again}: success=${success}` +
      (err?.number ? ` err=${err.number} ${err.message ?? ''}` : ''),
  );
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Answers whether something else (an open Debugger) holds `process`; see {@link keepProcessesWhere}. */
let processKept: (sessionId: number, process: bigint) => boolean = () => false;

/**
 * Name the processes a stopped run's answer must never clear. GemStone can answer a run
 * with a process an open Debugger shows (issue #1127); clearing it would unwind that
 * Debugger's stack. Set by the Debugger, which this module must not import.
 */
export function keepProcessesWhere(kept: (sessionId: number, process: bigint) => boolean): void {
  processKept = kept;
}

/**
 * `context`, unless it is a process something else holds: then nothing to clear. Every
 * clear of a process a run's answer names asks this first; a Debugger clearing its own
 * process doesn't, which is why the check is not inside {@link clearInBackground}.
 */
export function processToClear(session: ActiveSession, context: unknown): unknown {
  if (!isProcess(context) || !processKept(session.id, BigInt(context))) return context;
  logInfo(`[Session ${session.id}] Kept process ${context}: an open Debugger owns it.`);
  return undefined;
}

/** Whether a GCI error's `context` names a process. */
function isProcess(context: unknown): context is bigint | number {
  if (typeof context !== 'bigint' && typeof context !== 'number') return false;
  const oop = BigInt(context);
  return oop !== OOP_NIL && oop !== 0n;
}

/**
 * Clear a stopped run's paused process on a worker thread. Clearing runs the
 * process's `ensure:` blocks inside the call, so on the main thread a slow one
 * froze VS Code, for good if it never ended. Until it is done the session is
 * held as for a stopped run: the next call waits or is refused with the Force
 * Stop notice, and clean-up that hangs takes the same way out as a run that
 * ignores the stop. `then` runs once the
 * session is free. Best-effort: a failure is logged, never thrown.
 *
 * A clear that succeeds unexports what failed runs stopped in the process left
 * behind, the process included (see `keepLeftBehind` in activeSession.ts).
 * `release` names more oops to unexport once the clear is back, or at once when
 * there is no process to clear, such as the stopped run's result. Nothing else
 * by default: the PureExportSet doesn't count exports, so releasing an object
 * the debugger still shows would unexport it for the debugger too. Not before
 * the clear is back either: the main thread can't call into the session while
 * the worker has it.
 *
 * GemStone refuses a clear while a run holds the session, such as an Execute It
 * in another editor when a debugger is closed, or one the user stopped that is
 * still finishing. With `waitForRun`, the clear waits for that run to let go of
 * the session. It doesn't hold the session meanwhile, and gives up at logout,
 * which ends the process anyway. For a stopped run the promise settles at once:
 * a notebook cell whose debugger is closing waits on it. Only for a caller
 * outside any run: one clearing its own run's process would wait on itself.
 */
export function clearInBackground(
  session: ActiveSession,
  context: unknown,
  then?: () => void,
  release: readonly unknown[] = [],
  opts: ClearOptions = {},
): Promise<void> {
  release = [...release, ...(opts.release ?? [])];
  if (!isProcess(context)) {
    releaseExports(session, release);
    runCollectedHook(session, then);
    return Promise.resolve();
  }
  const gsProcess = BigInt(context);
  if (opts.waitForRun && live.has(session.connection)) {
    return clearOnceRunEnds(session, gsProcess, then, release, opts);
  }
  if (opts.waitForRun && stoppedRunHoldsForClear(session)) {
    void clearOnceStoppedRunLetsGo(session, gsProcess, then, release, opts);
    return Promise.resolve();
  }
  const failed = (why: string): void =>
    logInfo(`[Session ${session.id}] Could not clear a stopped run's process: ${why}`);
  const mine = Symbol('clear');
  clearing.set(session.connection, mine);
  // A call still in progress goes first: a drain still collecting a stopped
  // call, or a worker not back yet. The clear's hold takes over from theirs at
  // once, so nothing else starts in between. Only then: a read that clears its
  // own process runs inside the hold kept for it, and waiting on that would
  // wait on itself.
  const before = stillBusy(session) ? draining.get(session.connection) : undefined;
  // Never rejects: whatever goes wrong is logged, and the session let go.
  const cleared = (async (): Promise<void> => {
    try {
      if (before) await before;
      const { err } = await session.GciTsClearStackAsync(gsProcess);
      if (err.number !== 0) failed(err.message || `GemStone error ${err.number}`);
    } catch (e) {
      failed(e instanceof Error ? e.message : String(e));
    } finally {
      releaseExports(session, release);
      // Only its own: a logout forgets it, and a later clear may have taken over.
      if (clearing.get(session.connection) === mine) clearing.delete(session.connection);
    }
  })();
  return awaitAbandonedRead(session, cleared, then);
}

/** How a stopped run's process is cleared. */
export interface ClearOptions {
  /** Wait for a run, stopped or not, to let go of the session: the caller is the user throwing a paused run away, outside any run. */
  waitForRun?: boolean;
  /** More objects to unexport once it is cleared, such as the exception the run stopped on. */
  release?: readonly unknown[];
}

/**
 * How long a clear waiting for a run lets the run's caller go on once it ends.
 * An Execute It's commit needs no wait: it runs before any timer does. This is a
 * margin for a caller whose next call follows other awaited work, which a clear
 * started by then would refuse.
 */
const CLEAR_AFTER_RUN_MS = 200;

function clearOnceRunEnds(
  session: ActiveSession,
  gsProcess: bigint,
  then: (() => void) | undefined,
  release: readonly unknown[],
  opts: ClearOptions,
): Promise<void> {
  logInfo(
    `[Session ${session.id}] Will clear a stopped run's process once the run in progress ends`,
  );
  const loggedOutBefore = loggedOut.has(session.connection);
  return new Promise<void>((resolve) => {
    whenRunEnds(session.connection, () =>
      setTimeout(() => {
        if (loggedOut.has(session.connection) === loggedOutBefore) {
          resolve(clearInBackground(session, gsProcess, then, release, { ...opts, release: [] }));
        } else {
          runHook(session, then);
          resolve();
        }
      }, CLEAR_AFTER_RUN_MS),
    );
  });
}

/**
 * Whether a stopped run still holds the session, rather than another clear: one
 * already running is waited for as a clear always was, through its hold.
 */
function stoppedRunHoldsForClear(session: ActiveSession): boolean {
  return abandonedRunHolds(session) && !clearHolds(session);
}

/**
 * Clear once a stopped run lets go of the session, then look again: by then a
 * new run may hold it, or the stopped run's own clear. Gives up at logout, which
 * ends the process anyway.
 */
async function clearOnceStoppedRunLetsGo(
  session: ActiveSession,
  gsProcess: bigint,
  then: (() => void) | undefined,
  release: readonly unknown[],
  opts: ClearOptions,
): Promise<void> {
  logInfo(
    `[Session ${session.id}] Will clear a stopped run's process once the stopped run lets go of the session`,
  );
  const loggedOutBefore = loggedOut.has(session.connection);
  const loggedOutSince = (): boolean => loggedOut.has(session.connection) !== loggedOutBefore;
  // runEndsWithin wakes this on a later microtask, after the call that freed the
  // session: the next run collects a stopped one and starts in one step, and a
  // clear sent in between would get that run refused. Each look polls the gem,
  // and nobody waits on this one, so it looks no more often than collectLate.
  while (!loggedOutSince() && stoppedRunHoldsForClear(session)) {
    await runEndsWithin(session, LATE_COLLECT_INTERVAL_MS);
  }
  if (loggedOutSince()) runHook(session, then);
  else await clearInBackground(session, gsProcess, then, release, { ...opts, release: [] });
}

/** Unexport what a stopped run left behind. Best-effort: a failure is logged, never thrown. */
export function releaseExports(session: ActiveSession, oops: readonly unknown[]): void {
  const exported = exportedOops(session, oops);
  if (exported.length === 0) return;
  try {
    const { success, err } = session.GciTsReleaseObjs(exported);
    if (!success) throw new Error(err.message || `GemStone error ${err.number}`);
  } catch (e) {
    logReleaseFailure(session, e);
  }
}

/**
 * {@link releaseExports} on a worker thread, for a caller that must not hold
 * the extension host. Never rejects. Await it before the session's next call:
 * GemStone refuses a call made while this one is still running.
 */
export async function releaseExportsAsync(
  session: ActiveSession,
  oops: readonly unknown[],
): Promise<void> {
  const exported = exportedOops(session, oops);
  if (exported.length === 0) return;
  try {
    const { success, err } = await session.GciTsReleaseObjsAsync(exported);
    if (!success) throw new Error(err.message || `GemStone error ${err.number}`);
  } catch (e) {
    logReleaseFailure(session, e);
  }
}

/** The real objects in `oops`, less any an Inspector or the Debugger has pinned. */
function exportedOops(session: ActiveSession, oops: readonly unknown[]): bigint[] {
  return oops
    .filter((oop): oop is bigint | number => typeof oop === 'bigint' || typeof oop === 'number')
    .map(BigInt)
    .filter((oop) => oop !== OOP_NIL && oop !== OOP_ILLEGAL && oop !== 0n)
    .filter((oop) => pinCount(session.id, oop) === 0);
}

function logReleaseFailure(session: ActiveSession, e: unknown): void {
  logInfo(
    `[Session ${session.id}] Could not release a run's objects: ` +
      (e instanceof Error ? e.message : String(e)),
  );
}

/**
 * Whether an error numbered `errorNumber` is the gem's answer to a stop the user
 * asked for on the session's run in progress. The number alone doesn't say who
 * sent the break; only one this run's Cancel asked for is the user's stop.
 */
export function answersStopRequest(session: ActiveSession, errorNumber: number): boolean {
  return errorNumber === SOFT_BREAK_ERROR && live.get(session.connection)?.stopRequested() === true;
}

/**
 * For an `onReady` whose call the runner stopped with a soft break: whether
 * `err` is the gem's answer to that break, and if so, clear the call's process
 * and unexport it with its exception; a process an open Debugger owns is kept
 * (see {@link keepProcessesWhere}). A call that didn't declare its process
 * disposable (see `NbRunOptions.disposableProcess`) gets `false`, and so does an
 * `onReady` the runner stopped waiting for, since the runner has already given
 * up on it.
 *
 * The break leaves the process suspended and, with the Break, in the export set
 * until logout. GemStone's clear terminates it but doesn't unexport it; the
 * session's clear does, and both are also named here, so they go even if the
 * clear fails. Not awaited: the clear holds the session until it
 * is done, and awaiting it would keep the runner's stop-waiting timer armed
 * through it.
 */
export function discardStoppedProcess(session: ActiveSession, err: GciError): boolean {
  if (
    !answersStopRequest(session, err.number) ||
    live.get(session.connection)?.disposableProcess !== true
  ) {
    return false;
  }
  const process = processToClear(session, err.context);
  void clearInBackground(session, process, undefined, [process, err.exceptionObj]);
  return true;
}

/**
 * Poll an ALREADY-STARTED non-blocking GemStone call to completion without
 * blocking the extension host.
 *
 * @param onReady reads the result once polling reports it's ready (typically
 *                `GciTsNbResult`) and returns the caller's value; may throw to
 *                signal failure. May be async: when it returns a promise (e.g.
 *                the transcript-forwarding settle loop, which chains async
 *                GciTsContinueWith calls), the run only settles when that
 *                promise does — so the progress notification and its Cancel
 *                keep working for the whole run, including the part of it
 *                spent inside `onReady`. Its `signal` aborts when the runner
 *                stops waiting: the run has been rejected by then, so an async
 *                `onReady` that is still working owns the cleanup of whatever
 *                the break stopped. The session stays held for the
 *                next call until `onReady` finishes (see
 *                {@link awaitAbandonedRead}).
 *
 * If the call outlives `PROGRESS_THRESHOLD_MS` — measured from the start of the
 * call, not from the start of `onReady`, and in real time rather than in poll
 * intervals — a cancellable progress notification appears. One cancel, from it or
 * from `onStart`'s canceller, is enough: it sends a soft break, and if the call
 * is still going after {@link STOP_WAITING_AFTER_MS} the runner stops waiting and
 * rejects with `NbCancelledError`. A second cancel stops waiting at once. If the
 * gem answers the soft break first, the run reports whatever it answered (a
 * `Break` error, typically) instead of rejecting. How fast the gem gets to a soft
 * break varies, so both endings are normal and a caller cannot pick which it gets.
 */
export function pollNbToCompletion<T>(
  session: ActiveSession,
  onReady: (signal: AbortSignal) => T | Promise<T>,
  opts: NbRunOptions = {},
): Promise<T> {
  const runId = ++lastRunId;
  const runStartedAt = performance.now();
  logInfo(
    `[Session ${session.id}] Run ${runId} started: ${opts.label ?? opts.title ?? 'untitled'}`,
  );
  const run = new Promise<T>((resolve, reject) => {
    let settled = false;
    let pollIndex = 0;
    let progressShown = false;
    let progressTimer: ReturnType<typeof setTimeout> | null = null;
    const startedAt = performance.now();
    let progressResolve: (() => void) | null = null;
    const abandoned = new AbortController();
    // onReady's work, once it has begun: from then on the non-blocking result
    // is already read and the session may belong to a worker thread.
    let reading: Promise<T> | null = null;
    const liveEntry = {
      stopRequested: (): boolean => stopping.pressed(),
      disposableProcess: opts.disposableProcess === true,
      queuedRead: opts.queuedRead === true,
      // What the run's own Cancel does.
      cancel: (): void => requestCancel(),
      stop: (): Promise<T> => {
        settleOnThrow(() => stopping.stop())();
        return run;
      },
    };

    const finishProgress = (): void => {
      if (progressResolve) {
        progressResolve();
        progressResolve = null;
      }
    };
    // Ends the "Stopping…" status-bar message the first cancel shows.
    let stoppingDone: (() => void) | null = null;
    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      stoppingDone?.();
      endRun(session.connection, liveEntry);
      if (stopping.byLogout()) fn = () => reject(new NbCancelledError());
      if (progressTimer) {
        clearTimeout(progressTimer);
        progressTimer = null;
      }
      stopping.dispose();
      finishProgress();
      fn();
    };
    // Every session call throws once the session is logged out, and the
    // callbacks below run from timers and cancel callbacks, where an escaped
    // throw would leave the run unsettled for good. Each one goes through this.
    const settleOnThrow = (callback: () => void) => (): void => {
      try {
        callback();
      } catch (e) {
        settle(() => reject(e));
      }
    };

    // Lets the notification's Cancel report progress text; null until/unless the
    // ~2s notification is showing (an external cancel can fire before then).
    let progressReport: ((value: { message?: string }) => void) | null = null;

    // Shared by the notification's Cancel and any external canceller handed out via
    // opts.onStart.
    const stopping = stopControl(session, startedAt, {
      callRunning: () => {
        if (settled) {
          logInfo(`[Session ${session.id}] Break requested, but the call had already settled.`);
        }
        return !settled;
      },
      // Settles the run: see settleOnThrow.
      onBreakError: (e) => {
        throw e;
      },
      onFirstPress: () => {
        progressReport?.({ message: 'Soft break sent — waiting for the gem to stop…' });
        if (stopping.byLogout()) return;
        // Best-effort: a failure here must not keep the stop-waiting timer unset.
        try {
          vscode.window.setStatusBarMessage(
            `$(${SYMBOLS.statusWorking.icon}) Stopping…`,
            new Promise<void>((done) => (stoppingDone = done)),
          );
        } catch (e) {
          logInfo(`[Session ${session.id}] Could not show "Stopping…": ${String(e)}`);
        }
      },
      giveUp: () => {
        if (settled) return false;
        let gaveUp = false;
        settleOnThrow(() => {
          resendSoftBreak(session);
          abandoned.abort();
          logInfo(
            `[Session ${session.id}] Stopped waiting for the call; the gem may still be finishing it.`,
          );
          if (reading) {
            // Nothing to drain, and the session must not be touched — see
            // awaitAbandonedRead.
            void awaitAbandonedRead(session, reading, opts.onAbandonedCollected);
          } else {
            // The session counts the call as in progress until its result is collected.
            // Drain it, or the very next call on this session is refused with "session
            // is busy" — which reads as the next run silently doing nothing.
            void drainAbandonedCall(
              session,
              opts.disposableProcess === true,
              opts.disposableResult === true,
              opts.onAbandonedCollected,
            );
          }
          settle(() => reject(new NbCancelledError()));
          gaveUp = true;
        })();
        return gaveUp;
      },
    });
    const requestCancel = settleOnThrow(() => stopping.press());
    // Published only now: liveEntry reaches stopping and requestCancel.
    live.set(session.connection, liveEntry);
    if (opts.onStart) opts.onStart(requestCancel, () => stopping.pressed());

    const doPoll = settleOnThrow(() => {
      if (settled) return;
      const { result: pollResult, err: pollErr } = pollNbResultReady(session);

      if (pollResult === 1) {
        // Don't settle until onReady's (possibly async) work finishes — a
        // transcript-forwarding settle loop may keep the server running well
        // past this first ready signal, and Cancel must stay live throughout.
        logInfo(
          `[Session ${session.id}] Run ${runId} answered by the gem after ` +
            `${Math.round(performance.now() - startedAt)} ms`,
        );
        reading = Promise.resolve(onReady(abandoned.signal));
        reading.then(
          (value) => settle(() => resolve(value)),
          (e) => settle(() => reject(e)),
        );
        return;
      }
      if (pollResult === -1) {
        // Abandoning the call without collecting its result leaves the session
        // reporting a call in progress, and every later call on it refused. A
        // break that the gem turns into a poll error takes this path, so the
        // drain belongs here as much as on the stop-waiting path.
        void drainAbandonedCall(
          session,
          opts.disposableProcess === true,
          opts.disposableResult === true,
          opts.onAbandonedCollected,
        );
        settle(() =>
          reject(
            GciLibraryError.fromGciError({
              number: pollErr.number,
              message: pollErr.message || `GemStone poll error ${pollErr.number}`,
            }),
          ),
        );
        return;
      }

      // A gem that dies mid-call needs no check of its own: the poll turns ready within
      // a second and GciTsNbResult carries GemStone's error (measured on 3.6.2 and 3.7.5).
      // A connection that goes silent without closing is still not noticed here. The removed
      // GciTsCallInProgress check couldn't catch it either: it reads the client's own state and
      // never asks the gem.
      const interval =
        pollIndex < BACKOFF_INTERVALS.length ? BACKOFF_INTERVALS[pollIndex] : MAX_INTERVAL;
      pollIndex++;

      setTimeout(doPoll, interval);
    });

    // On a wall-clock timer from the start of the call, NOT from inside the poll
    // loop above. The loop stops the moment the call first reports ready and
    // hands over to `onReady`, so a run whose `onReady` does the waiting used to
    // get no notification at all however long it ran — and the Cancel on this
    // notification is the only way to stop a run, so such a run could not be
    // stopped. A Transcript write is exactly that shape: the first forwarder
    // send makes the call ready within milliseconds, then the settle loop
    // streams output for as long as the user's code runs
    // ([#646](https://github.com/GemTalk/Jasper/issues/646)). A timer also
    // measures real elapsed time: the old accounting summed the poll intervals
    // it INTENDED to wait, so under load its "2 seconds" ran long.
    if (!opts.suppressNotification) {
      progressTimer = setTimeout(() => {
        progressTimer = null;
        if (settled || progressShown) return;
        progressShown = true;
        void vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: opts.title ?? 'GemStone: working…',
            cancellable: true,
          },
          (progress, token) => {
            progressReport = (value) => progress.report(value);
            token.onCancellationRequested(requestCancel);
            return new Promise<void>((res) => {
              progressResolve = res;
            });
          },
        );
      }, PROGRESS_THRESHOLD_MS);
    }

    doPoll();
  });
  const ended = (outcome: string): void =>
    logInfo(
      `[Session ${session.id}] Run ${runId} ended after ` +
        `${Math.round(performance.now() - runStartedAt)} ms: ${outcome}`,
    );
  run.then(
    () => ended('ok'),
    (e: unknown) =>
      ended(
        e instanceof NbCancelledError
          ? 'stopped'
          : `failed: ${e instanceof Error ? e.message : String(e)}`,
      ),
  );
  return run;
}

/** Numbers the runs in the GCI log, so a run's start can be matched with its end. */
let lastRunId = 0;

/**
 * Start a non-blocking GemStone call and poll it to completion.
 *
 * @param start issues the `GciTsNb…` call; returns `{ success, err }`. A failed
 *              start rejects without polling, with a {@link GciLibraryError}
 *              that carries GemStone's error number.
 * @param onReady see {@link pollNbToCompletion}.
 */
export async function runNbCall<T>(
  session: ActiveSession,
  start: () => { success: boolean; err: GciError },
  onReady: (signal: AbortSignal) => T | Promise<T>,
  opts: NbRunOptions = {},
): Promise<T> {
  // A call we gave up on may still be being collected; starting now would be
  // refused as "an operation is in progress". whenSessionFree waits for it, and
  // only ever defers when there IS something to wait for: the call (and with it
  // opts.onStart, which hands out the canceller) still begins synchronously in
  // the ordinary case, so a stop pressed the moment a run starts still has
  // something to press. GciTsCallInProgress is no help here: it can answer
  // "idle" while the abandoned Nb result is still uncollected.
  return await whenSessionFree(
    session,
    () => beginNbCall(session, start, onReady, opts),
    opts.stopWhileWaitingForSession,
    opts,
  );
}

/** What {@link stopOnCancel} gives one call: pass the first two into its {@link NbRunOptions}. */
export interface StopOnCancel {
  onStart: NonNullable<NbRunOptions['onStart']>;
  stopWhileWaitingForSession: AbortSignal;
  /** Call once the call has settled, so a later cancel can't reach the session's next call. */
  dispose: () => void;
}

/**
 * Lets a VS Code cancellation token stop one call. Cancelled before the call starts, it is never
 * sent; cancelled while it runs, it gets one soft break, as from the notice's Cancel. Nothing is
 * sent if a stop was already asked for, because a second press stops waiting at once.
 */
export function stopOnCancel(token: vscode.CancellationToken): StopOnCancel {
  const beforeStart = new AbortController();
  let stopCall: (() => void) | undefined;
  const listener = token.onCancellationRequested(() => {
    beforeStart.abort();
    stopCall?.();
  });
  if (token.isCancellationRequested) beforeStart.abort();
  return {
    stopWhileWaitingForSession: beforeStart.signal,
    onStart: (cancel, stopRequested) => {
      stopCall = () => {
        if (!stopRequested()) cancel();
      };
    },
    dispose: () => {
      stopCall = undefined;
      listener.dispose();
    },
  };
}

function beginNbCall<T>(
  session: ActiveSession,
  start: () => { success: boolean; err: GciError },
  onReady: (signal: AbortSignal) => T | Promise<T>,
  opts: NbRunOptions,
): Promise<T> {
  const { success, err } = start();
  if (!success) {
    // Carries the number, so a caller can tell GemStone's busy refusal from a failure.
    return Promise.reject(
      GciLibraryError.fromGciError({
        number: err.number,
        message: err.message || `GemStone error ${err.number}`,
      }),
    );
  }
  return pollNbToCompletion(session, onReady, opts);
}

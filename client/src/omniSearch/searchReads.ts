/**
 * How GemStone Search reads the stone while a user's run may hold the session: every read waits the
 * run out, showing the session's Search pages their progress bar, and is taken back the moment
 * Search moves on; the Source and regex searches share one queue per session. Issue #824.
 */
import * as vscode from 'vscode';
import type { ActiveSession } from '../sessionManager';
import {
  executeFetchStringAsync,
  queuedNbQueryExecutorUsing,
  waitForRunToEnd,
} from '../browserQueries';
import { NbCancelledError, runHolds, stoppedRunHolds } from '../nbRunner';
import { NbQueryExecutor } from '../queries/types';
import { NEVER_CANCELLED, OmniCancel, OmniStoppedError } from './omniTypes';

/** How long a new regex search waits for the one it replaced to let go of the session. Past it the
 *  search starts anyway, and nbRunner refuses it as busy with its usual notice (which offers Stop). */
export const REGEX_STOP_WAIT_MS = 20_000;

/** Wait, up to REGEX_STOP_WAIT_MS, for a stopped run to let go of the session, or until `cancelled`
 *  answers true: a search stopped while it waits has nothing to wait for. */
export async function stoneLetsGo(
  session: ActiveSession,
  cancelled: () => boolean = () => false,
): Promise<void> {
  for (const since = Date.now(); stoppedRunHolds(session) && !cancelled();) {
    if (Date.now() - since > REGEX_STOP_WAIT_MS) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const SEARCHING_SOURCE = 'GemStone Search: searching method source…';

/** A search over method source started on a session's queue: its answer, and how to stop it. */
export interface QueuedSearch<T> {
  /** Rejects with NbCancelledError once stopped. */
  result: Promise<T>;
  /** Stops the search, there and on the stone; settles once the stone has let go of the session. */
  cancel(): Promise<void>;
}

export type SearchQueue = <T>(
  search: (execute: NbQueryExecutor) => Promise<T>,
  stillWanted?: () => boolean,
) => QueuedSearch<T>;

// One queue per session, shared by the regex and the plain Source search, and by Search's two hosts.
const searchQueues = new WeakMap<ActiveSession, SearchQueue>();
// Settles once the last search put on a session's queue has finished, or, stopped, once the stone
// has let go of the session; Search's other reads wait for it. Removed once settled.
const searchQueueTails = new WeakMap<ActiveSession, Promise<unknown>>();
// Who follows a session's searches waiting for a user's run: Search's hosts, for the page's bar.
const waitingListeners = new WeakMap<ActiveSession, Set<(waiting: boolean) => void>>();

/** Follow `session`'s Search reads waiting for a user's run: the listener hears true
 *  when one starts to wait and false when the wait ends. Answers a function that stops following. */
export function searchWaitingFor(
  session: ActiveSession,
): (listener: (waiting: boolean) => void) => () => void {
  return (listener) => {
    let listeners = waitingListeners.get(session);
    if (!listeners) waitingListeners.set(session, (listeners = new Set()));
    listeners.add(listener);
    if ((waitingCounts.get(session) ?? 0) > 0) listener(true);
    return () => listeners.delete(listener);
  };
}

// How many of a session's Search reads are waiting for a run right now. Several can at once (a
// search and its preview; a search taken back as the next one starts waiting), so the bar is on
// while any waits, and goes off only when the last one stops.
const waitingCounts = new WeakMap<ActiveSession, number>();

function sayWaiting(session: ActiveSession, waiting: boolean): void {
  const before = waitingCounts.get(session) ?? 0;
  const after = Math.max(0, before + (waiting ? 1 : -1));
  waitingCounts.set(session, after);
  if ((before === 0) === (after === 0)) return;
  for (const listener of waitingListeners.get(session) ?? []) listener(after > 0);
}

/**
 * How every GemStone Search query reads the stone: it waits out a user's run, with the progress bar
 * (sayWaiting), is taken back the moment Search moves on (`token`), and then reads without blocking
 * VS Code, behind the session's other reads. So no tab refuses a search during a run.
 */
export function searchReadsFor(
  session: ActiveSession,
  token: OmniCancel = NEVER_CANCELLED,
  { ifFree = false }: { ifFree?: boolean } = {},
): NbQueryExecutor {
  return async (code) => {
    // Search's own Source or regex search holds the session like a run would; it is not one, so
    // wait for it (and for the stone to let go of one just stopped) with no bar.
    await searchQueueTails.get(session);
    if (ifFree && runHolds(session)) throw new NbCancelledError();
    const withdraw = new vscode.CancellationTokenSource();
    const stopListening = token.onCancelled?.(() => withdraw.cancel());
    let waitedAgain = false;
    try {
      await waitForRunShowingBar(session, withdraw.token);
      if (token.isCancelled) throw new NbCancelledError();
      // A run can take the session before the read's turn comes: that is waited out too, unless
      // the read only wanted a free session.
      const read = queuedNbQueryExecutorUsing(
        session,
        'GemStone Search: reading…',
        undefined,
        ifFree
          ? undefined
          : {
              withdraw: withdraw.token,
              onWaitForRun: () => {
                waitedAgain = true;
                sayWaiting(session, true);
              },
            },
      );
      return await read(code);
    } catch (e: unknown) {
      // Cancel on the read's own progress notice, rather than Search moving on.
      if (e instanceof NbCancelledError && !token.isCancelled) throw new OmniStoppedError();
      throw e;
    } finally {
      stopListening?.();
      withdraw.dispose();
      if (waitedAgain) sayWaiting(session, false);
    }
  };
}

/** Waits out a user's run holding the session, sending nothing; while it waits, the session's
 *  Search pages show their progress bar. Rejects with NbCancelledError once `withdraw` fires. */
async function waitForRunShowingBar(
  session: ActiveSession,
  withdraw: vscode.CancellationToken,
  { untilFree = false }: { untilFree?: boolean } = {},
): Promise<void> {
  let waited = false;
  try {
    await waitForRunToEnd(
      session,
      {
        withdraw,
        onWaitForRun: () => {
          waited = true;
          sayWaiting(session, true);
        },
      },
      { untilFree },
    );
  } finally {
    if (waited) sayWaiting(session, false);
  }
}

/**
 * The queue GemStone Search's searches over method source run through, without blocking VS Code. A
 * search that runs past ~2s shows the usual progress notification with Cancel.
 *
 * Each search waits for the one before it to finish stopping: stopping it doesn't free the session
 * until the stone has answered the soft break, so a search started at once was refused as busy by
 * the one it had just replaced. Then it waits until the session is free, sending nothing meanwhile,
 * so a search typed during a run, or during one of Search's own slower reads, answers once that ends
 * rather than being refused.
 */
export function searchQueueFor(session: ActiveSession): SearchQueue {
  let queue = searchQueues.get(session);
  if (queue) return queue;
  let previous: Promise<unknown> = Promise.resolve();
  queue = <T>(search: (execute: NbQueryExecutor) => Promise<T>, stillWanted = () => true) => {
    let cancelled = false;
    let cancelThisCall: (() => void) | undefined;
    const withdraw = new vscode.CancellationTokenSource();
    const prior = previous;
    const stopped = () => cancelled || !stillWanted();
    const result = (async (): Promise<T> => {
      await prior.catch(() => undefined);
      await stoneLetsGo(session, stopped);
      if (stopped()) throw new NbCancelledError();
      // Until the session is free, Search's own slower reads included: the search's call gives up on
      // a busy session after half a second. Look again, in case a run took it as the wait ended.
      while (runHolds(session)) {
        await waitForRunShowingBar(session, withdraw.token, { untilFree: true });
        if (stopped()) throw new NbCancelledError();
      }
      return await search((code) =>
        executeFetchStringAsync(session, code, SEARCHING_SOURCE, (cancel) => {
          cancelThisCall = cancel;
          if (cancelled) cancel();
        }),
      );
    })();
    previous = result;
    const letGo = result
      .catch(() => undefined)
      .then(async () => {
        if (cancelled) await stoneLetsGo(session);
        if (searchQueueTails.get(session) === letGo) searchQueueTails.delete(session);
      });
    searchQueueTails.set(session, letGo);
    void result.finally(() => withdraw.dispose()).catch(() => undefined);
    return {
      result,
      cancel: async () => {
        cancelled = true;
        withdraw.cancel();
        cancelThisCall?.();
        await result.catch(() => undefined);
        await stoneLetsGo(session);
      },
    };
  };
  searchQueues.set(session, queue);
  return queue;
}

/** A token for a read only the latest of which is still wanted: `takeBack` cancels it. */
export function takeBackable(): { token: OmniCancel; takeBack: () => void } {
  const listeners = new Set<() => void>();
  let cancelled = false;
  return {
    token: {
      get isCancelled() {
        return cancelled;
      },
      onCancelled(listener) {
        if (cancelled) listener();
        else listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    takeBack() {
      cancelled = true;
      for (const listener of listeners) listener();
    },
  };
}

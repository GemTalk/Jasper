/**
 * The committing half of auto-commit (issue #254): {@link autoCommitAfterWrite} commits a
 * write that has landed, and the deferred forms ({@link holdAutoCommit} and the regions built
 * on it) hold commits back across an operation that is only correct as a whole. Every write
 * passes through here, so {@link onWriteLanded} also tells listeners one landed. Free of
 * `vscode`, so the failure prompt is a registered handler; see docs/explanation/auto-commit.md.
 */
import { ActiveSession } from '../sessionManager';
import type { NbQueryExecutor } from '../queries/types';
import { ERR_NOT_IN_TRANSACTION } from '../queries/transactionMode';
import { GCI_ERR_OP_IN_PROGRESS } from '../gciConstants';
import { logInfo, logWarning } from '../gciLog';
import { announceMethodsChanged } from '../methodsChanged';
import {
  clearAutoCommitPending,
  getAutoCommitStatus,
  hasAutoCommitPending,
  isAutoCommitArmed,
  isAutoCommitSuspended,
  markAutoCommitPending,
  markAutoCommitRegionFailed,
  resumeAutoCommit,
  setAutoCommitStatus,
  suspendAutoCommit,
  takeAutoCommitRegionFailed,
} from './autoCommitState';

/** What a write did about auto-commit. The Inspector's status line reports it. */
export type AutoCommitOutcome =
  /** Auto-commit is off or already failed on this session — nothing was attempted. */
  | 'skipped'
  /**
   * The commit is owed: to a deferred region, which commits when it closes, or, refused for a busy
   * session, to a retry once the session frees.
   */
  | 'deferred'
  | 'committed'
  | 'failed';

/**
 * Why a commit failed. `notInTransaction` (error 2030) means the session left Auto-Begin, so
 * no retry or abort will help and auto-commit turns off rather than going to `failed`.
 * `threw` is a commit that never got an answer: a dead or stopped session, not a conflict, or one
 * refused for a busy session too many times in a row.
 */
export type AutoCommitFailureKind = 'refused' | 'notInTransaction' | 'threw';

/** How the user is told a commit failed. Installed once, at activation. */
export type AutoCommitFailureHandler = (
  session: ActiveSession,
  reason: string,
  kind: AutoCommitFailureKind,
) => void;

let failureHandler: AutoCommitFailureHandler | undefined;

const writeListeners = new Set<(session: ActiveSession) => void>();

/**
 * Call `listener` after every write that passes through {@link autoCommitAfterWrite} or
 * {@link runRawWritesWithAutoCommit}, armed or not, and wherever {@link announceWriteLanded}
 * says code that raised may have written first. It is called synchronously, inside the write
 * path, so it must not make GCI calls itself.
 *
 * @returns A function that stops calling `listener`.
 */
export function onWriteLanded(listener: (session: ActiveSession) => void): () => void {
  writeListeners.add(listener);
  return () => writeListeners.delete(listener);
}

/**
 * Tell the {@link onWriteLanded} listeners that `session` may hold new uncommitted changes.
 * Called on its own where code raised and so commits nothing, but may have written before it
 * raised.
 */
export function announceWriteLanded(session: ActiveSession): void {
  for (const listener of writeListeners) {
    try {
      listener(session);
    } catch {
      /* a listener that throws must not fail the write */
    }
  }
}

/** What a landed auto-commit owes the rest of the workbench. Installed once, at activation. */
export type AutoCommitCommittedHandler = (session: ActiveSession) => void;

let committedHandler: AutoCommitCommittedHandler | undefined;

/**
 * Install what runs after each auto-commit lands. A commit moves the session's view, so the
 * caches a manual Commit drops (the ClassOrganizer, GemStone Search's corpora) are stale too.
 */
export function setAutoCommitCommittedHandler(
  handler: AutoCommitCommittedHandler | undefined,
): void {
  committedHandler = handler;
}

/**
 * Install the failure prompt. Left unset in tests and in any context with no workbench,
 * where a failure still flips the status and logs — it just goes unannounced.
 */
export function setAutoCommitFailureHandler(handler: AutoCommitFailureHandler | undefined): void {
  failureHandler = handler;
}

function reportFailure(
  session: ActiveSession,
  reason: string,
  kind: AutoCommitFailureKind = 'refused',
): void {
  setAutoCommitStatus(session.id, kind === 'notInTransaction' ? 'off' : 'failed');
  logWarning(`[autoCommit] session ${session.id}: commit failed — ${reason}`);
  try {
    failureHandler?.(session, reason, kind);
  } catch {
    /* a prompt that throws must not fail the edit that triggered the commit */
  }
}

/**
 * Commit the session's transaction and read the result. Every failure lands here, whether
 * the stone refused the commit or the call itself threw — a dead session throws rather
 * than answering, and both mean the same thing to the user: the work is not saved.
 */
function commitNow(session: ActiveSession, what: string): AutoCommitOutcome {
  try {
    const { success, err } = session.GciTsCommit();
    if (success) return commitLanded(session, what);
    return commitFailed(
      session,
      err.message || `error ${err.number}`,
      err.number === ERR_NOT_IN_TRANSACTION ? 'notInTransaction' : 'refused',
    );
  } catch (e: unknown) {
    return commitFailed(session, e instanceof Error ? e.message : String(e), 'threw');
  }
}

/**
 * {@link commitNow} without blocking, through `execute`. An error the commit raises comes back as
 * its answer, so the not-in-transaction error is told from the rest as GciTsCommit's is.
 */
async function commitNowNb(
  session: ActiveSession,
  what: string,
  execute: NbQueryExecutor,
): Promise<AutoCommitOutcome> {
  let answer: string;
  try {
    answer = await execute(`| tab |
tab := String with: Character tab.
[System commitTransaction ifTrue: ['committed'] ifFalse: ['refused']]
  on: Error
  do: [:e | 'error', tab, e number printString, tab, e messageText asString]`);
  } catch (e: unknown) {
    if (refusedAsBusy(e)) return oweCommit(session, what, execute);
    return commitFailed(session, e instanceof Error ? e.message : String(e), 'threw');
  }
  if (answer === 'committed') return commitLanded(session, what);
  if (answer.startsWith('error\t')) {
    const [, number, ...message] = answer.split('\t');
    return commitFailed(
      session,
      message.join('\t'),
      Number(number) === ERR_NOT_IN_TRANSACTION ? 'notInTransaction' : 'refused',
    );
  }
  return commitFailed(session, 'the stone refused the commit', 'refused');
}

/**
 * A commit refused because another call held the session, so it never reached the stone: not a
 * failure. It is owed, and tried again once the session frees, unless a commit lands first.
 */
interface OwedCommit {
  session: ActiveSession;
  what: string;
  execute: NbQueryExecutor;
  /** Refusals in a row; at {@link MAX_BUSY_REFUSALS} the commit counts as failed. */
  refusals: number;
  stopWaiting?: () => void;
}

const owedCommits = new Map<number, OwedCommit>();

/**
 * A session something keeps taking back as soon as it frees would otherwise owe its commit for
 * ever, unannounced.
 */
const MAX_BUSY_REFUSALS = 3;

/** Whether `e` is GemStone's, or the runner's, refusal of a call while another holds the session. */
function refusedAsBusy(e: unknown): boolean {
  if (e instanceof Error && e.name === 'NbSessionBusyError') return true;
  return (e as { gciErrorNumber?: unknown } | null)?.gciErrorNumber === GCI_ERR_OP_IN_PROGRESS;
}

function oweCommit(
  session: ActiveSession,
  what: string,
  execute: NbQueryExecutor,
): AutoCommitOutcome {
  const known = owedCommits.get(session.id);
  const owed = known?.session === session ? known : { session, what, execute, refusals: 0 };
  if (owed !== known) dropOwedCommit(session.id);
  owed.refusals++;
  if (owed.refusals >= MAX_BUSY_REFUSALS) {
    dropOwedCommit(session.id);
    return commitFailed(
      session,
      `the session stayed busy through ${MAX_BUSY_REFUSALS} tries, so the change is not committed`,
      'threw',
    );
  }
  owedCommits.set(session.id, owed);
  retryWhenFree(owed);
  return 'deferred';
}

/** Wait for the session to free, then commit what is owed. Only a free starts a try, never a timer. */
function retryWhenFree(owed: OwedCommit): void {
  if (owed.stopWaiting) return;
  const { session } = owed;
  try {
    owed.stopWaiting = session.onFreedLater(() => {
      owed.stopWaiting = undefined;
      if (owedCommits.get(session.id) !== owed || session.isLoggedOut()) return;
      // Taken again before this ran: no try, so no refusal and no notice; wait for the next free.
      if (session.isBusy()) retryWhenFree(owed);
      else void retryOwedCommit(owed);
    });
  } catch {
    // Logged out, and the changes with it.
    owedCommits.delete(session.id);
  }
}

async function retryOwedCommit(owed: OwedCommit): Promise<void> {
  const { session } = owed;
  if (!isAutoCommitArmed(session.id)) {
    dropOwedCommit(session.id);
    return;
  }
  if (isAutoCommitSuspended(session.id)) {
    // A halted run holds commits back: the region commits what it owes when it closes.
    markAutoCommitPending(session.id);
    dropOwedCommit(session.id);
    return;
  }
  await commitNowNb(session, owed.what, owed.execute);
}

function dropOwedCommit(sessionId: number): void {
  owedCommits.get(sessionId)?.stopWaiting?.();
  owedCommits.delete(sessionId);
}

/** Forget every owed commit. Tests only. */
export function _resetOwedCommitsForTests(): void {
  for (const id of [...owedCommits.keys()]) dropOwedCommit(id);
}

function commitLanded(session: ActiveSession, what: string): AutoCommitOutcome {
  // It took in whatever was owed.
  dropOwedCommit(session.id);
  logInfo(`[autoCommit] session ${session.id}: committed (${what})`);
  // The session now sees others' committed methods, as after a manual Commit.
  announceMethodsChanged();
  try {
    committedHandler?.(session);
  } catch {
    /* a stale cache must not fail the edit that triggered the commit */
  }
  return 'committed';
}

function commitFailed(
  session: ActiveSession,
  reason: string,
  kind: AutoCommitFailureKind,
): AutoCommitOutcome {
  dropOwedCommit(session.id);
  reportFailure(session, reason, kind);
  return 'failed';
}

/** What auto-commit does about a write that has landed, short of committing it. */
function beforeCommit(session: ActiveSession): 'skipped' | 'deferred' | 'commit' {
  announceWriteLanded(session);
  if (!isAutoCommitArmed(session.id)) return 'skipped';
  if (isAutoCommitSuspended(session.id)) {
    markAutoCommitPending(session.id);
    return 'deferred';
  }
  return 'commit';
}

/**
 * Commit the session's transaction if auto-commit is armed on it. Called from the write
 * path after a mutation has landed — never before, so a mutation that threw commits
 * nothing.
 *
 * Cheap on the overwhelmingly common path: a session that never armed auto-commit costs
 * one map lookup and no round trip. `what` names the action in the commit's log line.
 */
export function autoCommitAfterWrite(session: ActiveSession, what: string): AutoCommitOutcome {
  const next = beforeCommit(session);
  return next === 'commit' ? commitNow(session, what) : next;
}

/**
 * {@link autoCommitAfterWrite} for a write made without blocking: the commit doesn't block
 * either. `execute` runs it; bind one that refuses while a run holds the session, since a commit
 * that waited for the run would commit the run's changes too.
 */
export async function autoCommitAfterWriteNb(
  session: ActiveSession,
  what: string,
  execute: NbQueryExecutor,
): Promise<AutoCommitOutcome> {
  const next = beforeCommit(session);
  return next === 'commit' ? await commitNowNb(session, what, execute) : next;
}

/**
 * Close one level of deferral: on the outermost one, commit what the region owes. Answers
 * whether a FAILED region left owed changes uncommitted.
 *
 * A region that FAILED commits nothing, deliberately: its caller may be about to abort as a
 * rollback, and a commit on the way out would leave that abort rewinding to a repository that
 * already held the half-applied change. An inner failure is remembered, so an outer region
 * that succeeds (a second debugger's run finishing) does not commit it after all.
 */
function settleDeferred(session: ActiveSession, succeeded: boolean, what: string): boolean {
  if (!resumeAutoCommit(session.id)) {
    // An inner level. (Also a session logged out mid-region, which is no longer suspended.)
    if (succeeded || !isAutoCommitSuspended(session.id)) return false;
    markAutoCommitRegionFailed(session.id);
    return hasAutoCommitPending(session.id);
  }
  const ok = !takeAutoCommitRegionFailed(session.id) && succeeded;
  const owed = hasAutoCommitPending(session.id);
  clearAutoCommitPending(session.id);
  if (!owed) return false;
  if (ok && isAutoCommitArmed(session.id)) {
    commitNow(session, what);
    return false;
  }
  if (!ok) {
    logWarning(
      `[autoCommit] session ${session.id}: the ${what} failed, so its changes were ` +
        'left uncommitted for the caller to abort or retry',
    );
  }
  return !ok;
}

/**
 * Hold commits back until the returned function is called, then commit once what was written
 * meanwhile, or nothing if it is called with `false`. Safe to call more than once; answers
 * whether closing as failed left owed changes uncommitted. For a pause that spans events
 * rather than one call, such as a debugger holding a halted run; the region forms below are
 * built on it.
 */
export function holdAutoCommit(
  session: ActiveSession,
  what: string,
): (succeeded: boolean) => boolean {
  if (getAutoCommitStatus(session.id) !== 'on') return () => false;
  suspendAutoCommit(session.id);
  let open = true;
  return (succeeded) => {
    if (!open) return false;
    open = false;
    return settleDeferred(session, succeeded, what);
  };
}

/** The part both region forms share: a hold, closed by whether the answer was accepted. */
function openRegion<T>(session: ActiveSession, what: string, succeeded: (answer: T) => boolean) {
  const release = holdAutoCommit(session, what);
  let ok = false;
  return {
    landed(answer: T): T {
      ok = succeeded(answer);
      return answer;
    },
    close(): void {
      release(ok);
    },
  };
}

/**
 * Run an operation that must commit as one unit, or not at all: one commit when it finishes
 * and `succeeded` accepts its answer, none when it throws or is rejected. Nests: an inner
 * region borrows the outer one's commit, logged under the outer `what`.
 */
export async function runWithAutoCommitDeferred<T>(
  session: ActiveSession,
  what: string,
  run: () => T | Promise<T>,
  succeeded: (answer: T) => boolean = () => true,
): Promise<T> {
  const region = openRegion(session, what, succeeded);
  try {
    return region.landed(await run());
  } finally {
    region.close();
  }
}

/**
 * {@link runWithAutoCommitDeferred} for a synchronous operation, so the commit lands before
 * the caller reports the result rather than a tick after it.
 */
export function runWithAutoCommitDeferredSync<T>(
  session: ActiveSession,
  what: string,
  run: () => T,
  succeeded: (answer: T) => boolean = () => true,
): T {
  const region = openRegion(session, what, succeeded);
  try {
    return region.landed(run());
  } finally {
    region.close();
  }
}

/**
 * {@link runWithAutoCommitDeferredSync} for writes through a raw query executor, which bypass
 * `browserQueries`' `writing` and so never say they wrote: the region owes a commit whenever
 * `run` returns.
 */
export function runRawWritesWithAutoCommit<T>(
  session: ActiveSession,
  what: string,
  run: () => T,
  succeeded: (answer: T) => boolean = () => true,
): T {
  return runWithAutoCommitDeferredSync(
    session,
    what,
    () => {
      let answer: T;
      try {
        answer = run();
      } finally {
        // Ops before a failing one have landed.
        announceWriteLanded(session);
      }
      if (isAutoCommitSuspended(session.id)) markAutoCommitPending(session.id);
      return answer;
    },
    succeeded,
  );
}

/**
 * A commit or abort that succeeded has settled the transaction the auto-commit failure was
 * stuck on, so auto-commit resumes. Called wherever a commit or abort runs outside auto-commit:
 * the Commit and Abort commands, the inst-var panel's Abort, and MCP's commit and abort tools.
 */
export function autoCommitTransactionSettled(sessionId: number): void {
  if (getAutoCommitStatus(sessionId) !== 'failed') return;
  setAutoCommitStatus(sessionId, 'on');
  logInfo(`[autoCommit] session ${sessionId}: transaction settled, auto-commit resumed`);
}

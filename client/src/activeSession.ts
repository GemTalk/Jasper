// Must stay free of `vscode` so the server-plugin scripts in `client/bin/`,
// which run under `tsx` outside the extension host with only a minimal
// `vscode` stub (see `install-server-plugin.mjs`), can import it.

import {
  CLIENT_FORWARDER_SEND_ERR,
  GCI_ERR_OP_IN_PROGRESS,
  OOP_ILLEGAL,
  OOP_NIL,
  SOFT_BREAK_ERROR,
  isObjectOop,
  toBigInt,
} from './gciConstants';
import type { GciError, GciLibrary } from './gciLibrary';
import { GciLibraryError, SESSION_BUSY_MESSAGE } from './gciLibraryError';
import type { GciOptionalFunctionName } from './gciLibrary/optionalFunctions';
import { breakUpsetsDelayTimer, SETTLE_DELAY_TIMER } from './delayTimerAfterBreak';
import { GemStoneLogin, gemNrsFor, stoneNrsFor } from './loginTypes';
import { isGemAutoAbort, type TransactionMode } from './queries/transactionMode';
import { pinCount } from './exportSetPinCounts';
import { isBookmarkedObject } from './bookmarks/bookmarkedObjects';
import { objectsErrorExported } from './gciErrorObjects';

const loggedOut = (): never => {
  throw GciLibraryError.withMessage('The GemStone session is logged out.');
};

/** GemStone's refusal of a call on a session that has one outstanding, given without asking it. */
const refusedAsInProgress = (): GciError => ({
  category: OOP_NIL,
  context: OOP_NIL,
  exceptionObj: OOP_NIL,
  args: [],
  number: GCI_ERR_OP_IN_PROGRESS,
  argCount: 0,
  fatal: 0,
  message: SESSION_BUSY_MESSAGE,
  reason: '',
});

/** The empty `err` of a clear that was skipped because the process is bookmarked. */
const NO_CLEAR_ERROR: GciError = { ...refusedAsInProgress(), number: 0, message: '' };

/** A GemStone error thrown to the library, as the `err` a GciTs call answers. */
const asGciError = (e: GciLibraryError): GciError => ({
  ...refusedAsInProgress(),
  number: e.number ?? 0,
  message: e.message,
});

/** Logins sent a break whose gem's timer is still to be put right; see `settleDelayTimer`. */
const delayTimersToSettle = new WeakSet<object>();

/** GemStone errors that stop the timer correction before it runs, so it is tried again. */
const settleDidNotRun = (errorNumber: number | undefined): boolean =>
  errorNumber === GCI_ERR_OP_IN_PROGRESS ||
  errorNumber === SOFT_BREAK_ERROR ||
  isGemAutoAbort(errorNumber);

/**
 * Per login: what failed runs' errors left in the export set, by the suspended
 * process each stopped in. GemStone exports an error's process, exception and
 * args, and unexporting them is the client's job; they are kept until the
 * process is cleared, which is when nothing (the Debugger included) can use them.
 */
const leftBehindByConnection = new WeakMap<object, Map<bigint, Set<bigint>>>();

/** Per login: what the non-blocking call in progress was sent, for its result's {@link keepLeftBehind}. */
const nonBlockingInputs = new WeakMap<object, () => bigint[]>();

/** Each login's handle, to the token its sessions answer as their `connection`. */
const connections = new WeakMap<object, object>();

function connectionOf(handle: unknown): object {
  // Anything else would give each wrap of one login a token of its own.
  if (typeof handle !== 'object' || handle === null) {
    throw new TypeError(`A GemStone session handle is an object, not ${String(handle)}`);
  }
  let connection = connections.get(handle);
  if (connection === undefined) {
    connection = {};
    connections.set(handle, connection);
  }
  return connection;
}

/**
 * `gci`, calling `onAutoAbort` whenever a call answers or throws GemStone's report
 * that the gem aborted for the session (3007 / 3008). GemStone reports it once, to
 * whichever call comes next, so this sees it whatever made that call. The one
 * exception is a call that talks to the gem but answers a bare value with no error,
 * `GciTsObjExists`: a report landing on it is consumed unseen.
 *
 * Methods are taken from `target` itself, not through this proxy: a method's own
 * nested calls then go unwatched, so one report is not seen twice, and the koffi
 * bindings they reach keep the `.async` property a wrapper would hide (see
 * `wrapWithEnhancedInspectorPerfProxy`).
 */
function reportingGemAutoAbort(gci: GciLibrary, onAutoAbort: () => void): GciLibrary {
  const noticeAnswer = <T>(answer: T): T => {
    const err = (answer as { err?: { number?: number } } | null | undefined)?.err;
    if (isGemAutoAbort(err?.number)) onAutoAbort();
    return answer;
  };
  const noticeThrown = (e: unknown): never => {
    if (e instanceof GciLibraryError && isGemAutoAbort(e.number)) onAutoAbort();
    throw e;
  };
  return new Proxy(gci, {
    get(target, prop) {
      const val: unknown = Reflect.get(target, prop);
      if (typeof val !== 'function') return val;
      return (...args: unknown[]) => {
        let answer: unknown;
        try {
          answer = (val as (...a: unknown[]) => unknown).apply(target, args);
        } catch (e) {
          return noticeThrown(e);
        }
        return answer instanceof Promise
          ? answer.then(noticeAnswer, noticeThrown)
          : noticeAnswer(answer);
      };
    },
  });
}

export class ActiveSession {
  enhancedInspectorAvailable?: boolean;
  /** Whether the server-side refactoring engine (GsRenameInstanceVariableRefactoring)
   *  is resolvable in this session's stone. Drives the `gemstone.rbSupportAvailable`
   *  context key and the Explorer's rename-instance-variable command. Latched at
   *  login (and re-probed after an install) — see refactoringAvailability.ts. */
  rbSupportAvailable?: boolean;
  /** Whether the server plugin's regex support (GsRegexSourceSearch) is resolvable in this
   *  session's stone. Latched at login and after an install — see regexAvailability.ts. */
  regexSupportAvailable?: boolean;
  /** `System myUserProfile symbolList`, memoized on first use — see
   *  `sessionSymbolListOop` in debugQueries.ts, which owns this field. */
  symbolListOop?: bigint;
  /** The session's GemStone transaction mode, as last read from the stone, or
   *  `undefined` when it has not been read (or could not be). Never assumed:
   *  `STN_GEM_INITIAL_TRANSACTION_MODE` lets a stone hand out any of the three
   *  at login. Owned by `SessionManager.refreshTransactionState`. */
  transactionMode?: TransactionMode;
  /** GemStone's error from this session's last logout, when that logout failed. */
  lastLogoutFailure?: GciError;
  /** Whether the session was inside a transaction when the state was last read.
   *  This — not the mode — decides whether a commit can land. Owned by
   *  `SessionManager.refreshTransactionState`. */
  inTransaction?: boolean;
  /** Whether the session held uncommitted changes when the state was last read
   *  (`System needsCommit`). Owned by `SessionManager.refreshTransactionState`. */
  needsCommit?: boolean;
  /** Whether `GemAutoServiceSigAbort` has been armed on this session — set only
   *  once arming succeeds, so a failed attempt is retried on the next read that
   *  finds the session in `manualBegin`. Owned by `SessionManager`. */
  sigAbortArmed?: boolean;

  /**
   * Answers the native session handle, or throws a GciLibraryError once a logout has
   * freed it, which a failed logout usually does too (see `logout`). A logout
   * frees the native session, and any GCI call on
   * a freed handle is undefined behavior, SEGV included; a logout swaps this
   * for a thrower, so no call can reach the library with a freed handle.
   *
   * Only one-line pass-throughs call it. Logic that spans several GCI calls
   * goes through those pass-throughs, never a handle read once and kept: a
   * logout during an `await` would free it under the caller.
   */
  private handle: () => unknown;

  /**
   * A token for the login this wraps, for keying state that belongs to it:
   * every `ActiveSession` built on one login's handle answers the same token,
   * and no other login's does. Not the handle itself, so it can never reach the
   * library, which a freed handle would crash; a logout does not change it.
   */
  readonly connection: object;

  // Counts down, so a transient login's id never matches a registered session's
  // (those count up from 1) and per-session state keyed by id stays apart.
  private static nextTransientId = -1;

  // GciTsCallInProgress can't answer for non-blocking calls (it answers 0 even
  // while one runs, a libgcits bug confirmed by GemTalk), so the session keeps
  // its own count of what GemStone would refuse a call for. See `isBusy`.
  // The same count keeps the non-blocking poll and read off a session a worker
  // owns, where they crash the process instead: see `handleUnlessAWorkerOwnsIt`.
  // For that, a worker call and a non-blocking call must never overlap, not even
  // for GemStone to refuse one: see `trackWorkerCall`.
  private hasUncollectedNonBlockingCall = false;
  private workerCallsInProgress = 0;
  private freedListeners = new Set<() => void>();
  private gemAutoAbortListeners = new Set<() => void>();

  private readonly gci: GciLibrary;

  constructor(
    public id: number,
    gci: GciLibrary,
    handle: unknown,
    public login: GemStoneLogin,
    public stoneVersion: string,
  ) {
    this.gci = reportingGemAutoAbort(gci, () => {
      for (const listener of this.gemAutoAbortListeners) {
        try {
          listener();
        } catch (e) {
          console.error(`A listener for session ${this.id}'s automatic abort failed:`, e);
        }
      }
    });
    this.handle = () => handle;
    this.connection = connectionOf(handle);
  }

  /**
   * Open a new GemStone login, as `login` describes, on this session's GCI
   * library. The library outlives its sessions' logouts, so this session may
   * already be logged out.
   *
   * Answers the new session, which has a negative id no other session has and
   * is not registered anywhere, or no session and GemStone's error when the
   * login is refused. The caller owns the new session and must log it out.
   */
  transientLogin(login: GemStoneLogin): { session: ActiveSession | undefined; err: GciError } {
    const result = this.gci.GciTsLogin(
      stoneNrsFor(login),
      login.host_user || null,
      login.host_password || null,
      false,
      gemNrsFor(login),
      login.gs_user,
      login.gs_password,
      0,
      0,
    );
    if (!result.session) return { session: undefined, err: result.err };
    return {
      session: new ActiveSession(
        ActiveSession.nextTransientId--,
        this.gci,
        result.session,
        login,
        this.stoneVersion,
      ),
      err: result.err,
    };
  }

  /**
   * Logs the session out, warning on the console instead of answering
   * GemStone's error, which is kept in `lastLogoutFailure`. Once the session is
   * gone, every method that needs its handle throws, a second logout included.
   * A failed logout usually frees it too; only a refusal because a call is
   * still in progress leaves it usable.
   *
   * GemStone 3.7.6 refuses a logout without saying why (see
   * `GciLibrary.logout`), so the library is told whether one of this session's
   * own worker calls is outstanding. GemStone still decides: a worker call
   * that has already let go of the session, though its result is not read
   * yet, does not stop the logout.
   *
   * A non-blocking call whose result is not collected yet does not stop the
   * logout, but it can outlive it: a gem whose run has resumed a soft break
   * keeps running after its session logs out. To end such a run, ask whether
   * the session is busy before logging out, and stop the run first; once the
   * session is gone, that question throws.
   *
   * @returns whether the session is gone; false only for that refusal.
   */
  logout(): boolean {
    const { sessionFreed, failure } = this.gci.logout(
      this.handle(),
      this.workerCallsInProgress > 0,
    );
    this.lastLogoutFailure = failure;
    if (sessionFreed) this.handle = loggedOut;
    return sessionFreed;
  }

  /**
   * Whether a logout has freed this session. For code that has to tell "the
   * session went away under me" from a real failure — a breakpoint rule that
   * could not be judged because the session is gone has nothing to stop at.
   */
  isLoggedOut(): boolean {
    return this.handle === loggedOut;
  }

  /**
   * Whether GemStone would refuse a call on this session right now because
   * another one is outstanding: a non-blocking call that has started and whose
   * result is not collected yet, whether the gem is still running it or has
   * finished, or a call running on a worker thread. Answers without a native
   * call.
   *
   * Only calls made through this object count: a second ActiveSession built
   * around the same native session does not see them. Throws once a logout has
   * freed the session, so a caller reports that rather than a busy session.
   */
  isBusy(): boolean {
    this.handle();
    return this.hasCallOutstanding();
  }

  /**
   * Stop counting a non-blocking call whose result nobody will read, because
   * collecting it kept failing (a broken connection, say). Without this,
   * `isBusy` would answer true until logout and every caller would be told to
   * wait for a session that will never answer; with it, their calls reach
   * GemStone and report the session as it is.
   */
  forgetUncollectedCall(): void {
    this.handle();
    this.noticeIfFreed(() => {
      this.hasUncollectedNonBlockingCall = false;
    });
  }

  /**
   * Calls `listener` each time this session stops being busy: a non-blocking
   * call's result is read or forgotten, or the last call on a worker thread
   * settles. It is called synchronously, in the middle of the
   * GCI call that freed the session, so it must not make GCI calls itself;
   * one that throws is logged and does not fail that call. A logout does not
   * count as the session becoming free, not even when a worker call still
   * settling at the logout settles afterwards.
   *
   * @returns A function that stops calling `listener`.
   * @throws {GciLibraryError} If the session is logged out.
   */
  onFreed(listener: () => void): () => void {
    this.handle();
    this.freedListeners.add(listener);
    return () => this.freedListeners.delete(listener);
  }

  /**
   * {@link onFreed}, but `listener` runs on a later task, so it may make GCI
   * calls. By then the session may be busy again or logged out.
   *
   * @returns A function that stops calling `listener`.
   * @throws {GciLibraryError} If the session is logged out.
   */
  onFreedLater(listener: () => void): () => void {
    return this.onFreed(() => setTimeout(listener, 0));
  }

  /**
   * Calls `listener` whenever a call on this session reports that the gem aborted
   * for it by itself (GemStone error 3007, or 3008 for a lost object table): the
   * session's view moved to the newest commit, and anything it had not committed
   * is gone. GemStone reports it to one call only, whichever comes next, and that
   * call may be one that drops its errors, so this is the place to hear of it.
   *
   * Called synchronously, in the middle of the call that reported it, so it must
   * not make GCI calls itself; one that throws is logged and does not fail that
   * call.
   *
   * @returns A function that stops calling `listener`.
   * @throws {GciLibraryError} If the session is logged out.
   */
  onGemAutoAbort(listener: () => void): () => void {
    this.handle();
    this.gemAutoAbortListeners.add(listener);
    return () => this.gemAutoAbortListeners.delete(listener);
  }

  // Each method below is a pass-through to the GciLibrary method of the same
  // name with this session's handle bound in. The contract lives there: the
  // GciTsXxx calls return a GciError, the rest throw GciLibraryError. Five
  // exceptions: after a logout, all of them throw (see `handle`); the
  // non-blocking poll and collect also throw while a call on a worker thread
  // owns the session (see `handleUnlessAWorkerOwnsIt`); a worker call and a
  // non-blocking call that would overlap are refused here, with GemStone's own
  // error number, without reaching the library (see `trackWorkerCall`); and
  // before GemStone 3.7.5, the first execute, perform, continue or clear-stack
  // call after a break makes one more call before it, and, except for a clear,
  // reports an automatic abort that call is handed instead of running (see
  // `settleDelayTimer`); and the run, continue and clear-stack calls keep or
  // unexport what a failed run's error put in the export set (see `keepLeftBehind`).
  // Availability guards for optional bindings (e.g. GciTsNbPoll) stay with
  // the caller.

  /** See {@link GciLibrary.GciTsAbort}. */
  GciTsAbort() {
    return this.gci.GciTsAbort(this.handle());
  }

  /** See {@link GciLibrary.GciTsBegin}. */
  GciTsBegin() {
    return this.gci.GciTsBegin(this.handle());
  }

  /** See {@link GciLibrary.GciTsBreak}. */
  GciTsBreak(hard: boolean) {
    const sent = this.gci.GciTsBreak(this.handle(), hard);
    if (sent.success && breakUpsetsDelayTimer(this.stoneVersion)) {
      delayTimersToSettle.add(this.connection);
    }
    return sent;
  }

  /** See {@link GciLibrary.GciTsCallInProgress}. */
  GciTsCallInProgress() {
    return this.gci.GciTsCallInProgress(this.handle());
  }

  /**
   * See {@link GciLibrary.GciTsClearStack}. Once cleared, unexports what failed
   * runs that stopped in `gsProcess` left behind; see {@link keepLeftBehind}. A
   * clear that fails keeps them, as the process may still be suspended.
   *
   * A process the user bookmarked is left running, and answered as cleared so no caller retries.
   */
  GciTsClearStack(gsProcess: bigint) {
    if (isBookmarkedObject(this.id, gsProcess)) return { success: true, err: NO_CLEAR_ERROR };
    // Clears even after an automatic abort: it runs none of the user's code on the
    // stale view, and refusing would leave the process and its `ensure:` blocks
    // uncleared. `onGemAutoAbort`'s listeners still hear of the abort.
    this.settleDelayTimer();
    const cleared = this.gci.GciTsClearStack(this.handle(), gsProcess);
    if (cleared.success) releaseLeftBehindBy(this, gsProcess);
    return cleared;
  }

  /** See {@link GciLibrary.GciTsClearStackAsync}, and {@link GciTsClearStack} for what follows it. */
  async GciTsClearStackAsync(gsProcess: bigint) {
    if (isBookmarkedObject(this.id, gsProcess)) return { success: true, err: NO_CLEAR_ERROR };
    this.settleDelayTimer(); // clears even after an automatic abort; see GciTsClearStack
    const cleared = await this.trackWorkerCall(
      (handle) => this.gci.GciTsClearStackAsync(handle, gsProcess),
      (err) => ({ success: false, err }),
    );
    if (cleared.success) releaseLeftBehindBy(this, gsProcess);
    return cleared;
  }

  /** See {@link GciLibrary.GciTsCommit}. */
  GciTsCommit() {
    return this.gci.GciTsCommit(this.handle());
  }

  /** See {@link GciLibrary.GciTsContinueWith}. */
  GciTsContinueWith(
    gsProcess: bigint,
    replaceTopOfStack: bigint,
    continueWithError: GciError | null,
    flags: number,
  ) {
    const aborted = this.settleDelayTimer();
    if (aborted) return { result: OOP_ILLEGAL, err: asGciError(aborted) };
    return afterResuming(
      this,
      gsProcess,
      this.gci.GciTsContinueWith(
        this.handle(),
        gsProcess,
        replaceTopOfStack,
        continueWithError,
        flags,
      ),
    );
  }

  /** See {@link GciLibrary.GciTsContinueWithAsync}. */
  GciTsContinueWithAsync(
    gsProcess: bigint,
    replaceTopOfStack: bigint,
    continueWithError: GciError | null,
    flags: number,
  ) {
    const aborted = this.settleDelayTimer();
    if (aborted) return Promise.resolve({ result: OOP_ILLEGAL, err: asGciError(aborted) });
    return this.trackWorkerCall(
      (handle) =>
        this.gci.GciTsContinueWithAsync(
          handle,
          gsProcess,
          replaceTopOfStack,
          continueWithError,
          flags,
        ),
      (err) => ({ result: OOP_ILLEGAL, err }),
    ).then((answer) => afterResuming(this, gsProcess, answer));
  }

  /** See {@link GciLibrary.GciTsExecute}. */
  GciTsExecute(
    sourceStr: string | null,
    sourceOop: bigint,
    contextObject: bigint,
    symbolList: bigint,
    flags: number,
    environmentId: number,
  ) {
    const aborted = this.settleDelayTimer();
    if (aborted) return { result: OOP_ILLEGAL, err: asGciError(aborted) };
    return keepLeftBehind(
      this,
      this.gci.GciTsExecute(
        this.handle(),
        sourceStr,
        sourceOop,
        contextObject,
        symbolList,
        flags,
        environmentId,
      ),
      () => [sourceOop, contextObject, symbolList],
    );
  }

  /** See {@link GciLibrary.GciTsExecuteFetchBytes}. */
  GciTsExecuteFetchBytes(
    sourceStr: string | null,
    sourceSize: number,
    sourceOop: bigint,
    contextObject: bigint,
    symbolList: bigint,
    maxResultSize: number,
  ) {
    const aborted = this.settleDelayTimer();
    if (aborted) return { bytesReturned: -1, data: '', err: asGciError(aborted) };
    return keepLeftBehind(
      this,
      this.gci.GciTsExecuteFetchBytes(
        this.handle(),
        sourceStr,
        sourceSize,
        sourceOop,
        contextObject,
        symbolList,
        maxResultSize,
      ),
      () => [sourceOop, contextObject, symbolList],
    );
  }

  /** See {@link GciLibrary.GciTsFetchChars}. */
  GciTsFetchChars(theObject: bigint, startIndex: bigint, maxSize: number) {
    return this.gci.GciTsFetchChars(this.handle(), theObject, startIndex, maxSize);
  }

  /** See {@link GciLibrary.GciTsFetchClass}. */
  GciTsFetchClass(obj: bigint) {
    return this.gci.GciTsFetchClass(this.handle(), obj);
  }

  /** See {@link GciLibrary.GciTsFetchObjInfo}. */
  GciTsFetchObjInfo(objId: bigint, addToExportSet: boolean, bufSize: number) {
    return this.gci.GciTsFetchObjInfo(this.handle(), objId, addToExportSet, bufSize);
  }

  /** See {@link GciLibrary.GciTsFetchOops}. */
  GciTsFetchOops(theObject: bigint, startIndex: bigint, numOops: number) {
    return this.gci.GciTsFetchOops(this.handle(), theObject, startIndex, numOops);
  }

  /** See {@link GciLibrary.GciTsFetchSize}. */
  GciTsFetchSize(obj: bigint) {
    return this.gci.GciTsFetchSize(this.handle(), obj);
  }

  /** See {@link GciLibrary.GciTsFetchUtf8}. */
  GciTsFetchUtf8(obj: bigint, destSize: number) {
    return this.gci.GciTsFetchUtf8(this.handle(), obj, destSize);
  }

  /** See {@link GciLibrary.GciTsFetchVaryingSize}. */
  GciTsFetchVaryingSize(obj: bigint) {
    return this.gci.GciTsFetchVaryingSize(this.handle(), obj);
  }

  /** See {@link GciLibrary.GciTsI64ToOop}. */
  GciTsI64ToOop(arg: bigint) {
    return this.gci.GciTsI64ToOop(this.handle(), arg);
  }

  /** See {@link GciLibrary.GciTsNbExecute}. */
  GciTsNbExecute(
    sourceStr: string | null,
    sourceOop: bigint,
    contextObject: bigint,
    symbolList: bigint,
    flags: number,
    environmentId: number,
  ) {
    const aborted = this.settleDelayTimer();
    if (aborted) return { success: false, err: asGciError(aborted) };
    nonBlockingInputs.set(this.connection, () => [sourceOop, contextObject, symbolList]);
    return this.trackNonBlockingCall((handle) =>
      this.gci.GciTsNbExecute(
        handle,
        sourceStr,
        sourceOop,
        contextObject,
        symbolList,
        flags,
        environmentId,
      ),
    );
  }

  /** See {@link GciLibrary.GciTsNbPerform}. */
  GciTsNbPerform(
    receiver: bigint,
    selector: bigint,
    selectorStr: string | null,
    args: bigint[],
    flags: number,
    environmentId: number,
  ) {
    const aborted = this.settleDelayTimer();
    if (aborted) return { success: false, err: asGciError(aborted) };
    nonBlockingInputs.set(this.connection, () => [receiver, ...args]);
    return this.trackNonBlockingCall((handle) =>
      this.gci.GciTsNbPerform(handle, receiver, selector, selectorStr, args, flags, environmentId),
    );
  }

  /**
   * See {@link GciLibrary.GciTsNbPoll}.
   *
   * Refuses while a call on another thread owns the session: there, GemStone
   * 3.7.x crashes the whole process (SIGSEGV) instead of answering an error,
   * which takes down every extension sharing the host.
   *
   * @throws {GciLibraryError} If a call on another thread owns the session, or
   *   the session is logged out. Either way the library is not called.
   */
  GciTsNbPoll(timeoutMs: number) {
    // eslint-disable-next-line no-restricted-syntax -- guards only the session's ownership; each caller keeps its own availability guard
    return this.gci.GciTsNbPoll(this.handleUnlessAWorkerOwnsIt(), timeoutMs);
  }

  /**
   * See {@link GciLibrary.GciTsNbResult}.
   *
   * Refuses while a call on another thread owns the session: there, GemStone
   * 3.6.2 crashes the whole process (SIGSEGV) instead of answering an error,
   * which takes down every extension sharing the host.
   *
   * @throws {GciLibraryError} If a call on another thread owns the session, or
   *   the session is logged out. Either way the library is not called.
   */
  GciTsNbResult() {
    const collected = keepLeftBehind(
      this,
      this.gci.GciTsNbResult(this.handleUnlessAWorkerOwnsIt()),
      () => nonBlockingInputs.get(this.connection)?.() ?? [],
    );
    // Any other answer, a Smalltalk error included, means the call is over.
    // Only defensive: reading before the result is ready blocks until it is,
    // rather than answering GCI_ERR_OP_IN_PROGRESS (seen on 3.6.2).
    if (collected.err.number !== GCI_ERR_OP_IN_PROGRESS) {
      this.noticeIfFreed(() => {
        this.hasUncollectedNonBlockingCall = false;
      });
    }
    return collected;
  }

  /** See {@link GciLibrary.GciTsNewString}. */
  GciTsNewString(cString: string) {
    return this.gci.GciTsNewString(this.handle(), cString);
  }

  /** See {@link GciLibrary.GciTsNewSymbol}. */
  GciTsNewSymbol(cString: string) {
    return this.gci.GciTsNewSymbol(this.handle(), cString);
  }

  /** See {@link GciLibrary.GciTsObjExists}. */
  GciTsObjExists(obj: bigint) {
    return this.gci.GciTsObjExists(this.handle(), obj);
  }

  /** See {@link GciLibrary.GciTsOopToI64}. */
  GciTsOopToI64(oop: bigint) {
    return this.gci.GciTsOopToI64(this.handle(), oop);
  }

  /** See {@link GciLibrary.GciTsPerform}. */
  GciTsPerform(
    receiver: bigint,
    selector: bigint,
    selectorStr: string | null,
    args: bigint[],
    flags: number,
    environmentId: number,
  ) {
    const aborted = this.settleDelayTimer();
    if (aborted) return { result: OOP_ILLEGAL, err: asGciError(aborted) };
    return keepLeftBehind(
      this,
      this.gci.GciTsPerform(
        this.handle(),
        receiver,
        selector,
        selectorStr,
        args,
        flags,
        environmentId,
      ),
      () => [receiver, ...args],
    );
  }

  /** See {@link GciLibrary.GciTsPerformAsync}. */
  GciTsPerformAsync(
    receiver: bigint,
    selector: bigint,
    selectorStr: string | null,
    args: bigint[],
    flags: number,
    environmentId: number,
  ) {
    const aborted = this.settleDelayTimer();
    if (aborted) return Promise.resolve({ result: OOP_ILLEGAL, err: asGciError(aborted) });
    return this.trackWorkerCall(
      (handle) =>
        this.gci.GciTsPerformAsync(
          handle,
          receiver,
          selector,
          selectorStr,
          args,
          flags,
          environmentId,
        ),
      (err) => ({ result: OOP_ILLEGAL, err }),
    ).then((answer) => keepLeftBehind(this, answer, () => [receiver, ...args]));
  }

  /** See {@link GciLibrary.GciTsPerformFetchBytes}. */
  GciTsPerformFetchBytes(
    receiver: bigint,
    selectorStr: string,
    args: bigint[],
    maxResultSize: number,
  ) {
    const aborted = this.settleDelayTimer();
    if (aborted) return { bytesReturned: -1, data: '', err: asGciError(aborted) };
    return keepLeftBehind(
      this,
      this.gci.GciTsPerformFetchBytes(this.handle(), receiver, selectorStr, args, maxResultSize),
      () => [receiver, ...args],
    );
  }

  /** See {@link GciLibrary.GciTsReleaseObjs}. */
  GciTsReleaseObjs(oops: bigint[]) {
    return this.gci.GciTsReleaseObjs(this.handle(), oops);
  }

  /** See {@link GciLibrary.GciTsReleaseObjsAsync}. */
  async GciTsReleaseObjsAsync(oops: bigint[]) {
    return await this.trackWorkerCall(
      (handle) => this.gci.GciTsReleaseObjsAsync(handle, oops),
      (err) => ({ success: false, err }),
    );
  }

  /** See {@link GciLibrary.GciTsSaveObjs}. */
  GciTsSaveObjs(oops: bigint[]) {
    return this.gci.GciTsSaveObjs(this.handle(), oops);
  }

  /** See {@link GciLibrary.GciTsSocket}. */
  GciTsSocket() {
    return this.gci.GciTsSocket(this.handle());
  }

  /** See {@link GciLibrary.executeAndFetchString}. */
  executeAndFetchString(code: string) {
    const aborted = this.settleDelayTimer();
    if (aborted) throw aborted;
    return this.gci.executeAndFetchString(this.handle(), code);
  }

  /** See {@link GciLibrary.fetchStringAndRelease}. */
  fetchStringAndRelease(resultOop: bigint, maxBytes?: number) {
    return this.gci.fetchStringAndRelease(this.handle(), resultOop, maxBytes);
  }

  /** See {@link GciLibrary.oopToInteger}. */
  oopToInteger(oop: bigint) {
    return this.gci.oopToInteger(this.handle(), oop);
  }

  /** See {@link GciLibrary.resolveSymbol}. */
  resolveSymbol(symbolName: string) {
    return this.gci.resolveSymbol(this.handle(), symbolName);
  }

  /** See {@link GciLibrary.utf8ClassOop}. */
  utf8ClassOop() {
    return this.gci.utf8ClassOop(this.handle());
  }

  // Library-level: these never touch the session handle, so they stay valid
  // after logout.

  /** See {@link GciLibrary.GciTsOopIsSpecial}. */
  GciTsOopIsSpecial(oop: bigint) {
    return this.gci.GciTsOopIsSpecial(oop);
  }

  /** See {@link GciLibrary.GciTsVersion}. */
  GciTsVersion() {
    return this.gci.GciTsVersion();
  }

  /** See {@link GciLibrary.isAvailable}. */
  isAvailable(name: GciOptionalFunctionName) {
    return this.gci.isAvailable(name);
  }

  // Bookkeeping for `isBusy` and the worker guard. Unlike the library-level calls above, these need
  // the session.

  /**
   * Runs `call` on this session's handle, counting it as a worker call until it settles.
   *
   * While a non-blocking call is uncollected, answers `refused` instead, which is what GemStone
   * would answer. GemStone must not be asked: it takes the session for the worker before it
   * refuses the call, and a non-blocking poll (3.7.x) or read (3.6.2) on the main thread in that
   * instant crashes the process, while a 3.7.x read fails with 2203.
   */
  private async trackWorkerCall<T>(
    call: (handle: unknown) => Promise<T>,
    refused: (err: GciError) => T,
  ): Promise<T> {
    const handle = this.handle();
    if (this.hasUncollectedNonBlockingCall) return refused(refusedAsInProgress());
    this.workerCallsInProgress++;
    try {
      return await call(handle);
    } finally {
      this.noticeIfFreed(() => {
        this.workerCallsInProgress--;
      });
    }
  }

  /**
   * Before GemStone 3.7.5, put the gem's timer right after a break, before the
   * session next runs code: otherwise that code's first timed wait, or one still
   * pending in another process, can end at once (see `breakUpsetsDelayTimer`).
   * Not while a call is outstanding, such as the stopped call itself, whose stop
   * may send the break again. A soft break handed to it is tried again at once,
   * since GemStone reports one only once; a busy refusal or an automatic abort
   * leaves it to the next call to run code. Best-effort: any other failure is
   * logged, and the call goes ahead. Blocking, because it must finish before the
   * call it precedes starts; it is one round trip to an idle gem.
   *
   * @returns GemStone's report of an automatic abort, which it makes only once,
   *   for the preceded call to report in its place rather than run (a clear of a
   *   stopped process goes ahead instead; see `GciTsClearStack`).
   */
  private settleDelayTimer(): GciLibraryError | undefined {
    if (
      !delayTimersToSettle.has(this.connection) ||
      this.isLoggedOut() ||
      this.hasCallOutstanding()
    ) {
      return undefined;
    }
    delayTimersToSettle.delete(this.connection);
    let failure = this.runSettleDelayTimer();
    if (failure instanceof GciLibraryError && failure.number === SOFT_BREAK_ERROR) {
      failure = this.runSettleDelayTimer();
    }
    if (failure === undefined) return undefined;
    if (failure instanceof GciLibraryError && settleDidNotRun(failure.number)) {
      delayTimersToSettle.add(this.connection);
    } else {
      console.error(`Could not put session ${this.id}'s timer right after a break:`, failure);
    }
    return failure instanceof GciLibraryError && isGemAutoAbort(failure.number)
      ? failure
      : undefined;
  }

  /** @returns What running {@link SETTLE_DELAY_TIMER} threw, if anything. */
  private runSettleDelayTimer(): unknown {
    try {
      this.gci.execute(this.handle(), SETTLE_DELAY_TIMER);
      return undefined;
    } catch (e) {
      return e;
    }
  }

  private hasCallOutstanding(): boolean {
    return this.hasUncollectedNonBlockingCall || this.workerCallsInProgress > 0;
  }

  /** Applies `change` to the busy bookkeeping, telling the `onFreed` listeners if it freed the session. */
  private noticeIfFreed(change: () => void): void {
    const wasBusy = this.hasCallOutstanding();
    change();
    if (!wasBusy || this.hasCallOutstanding() || this.isLoggedOut()) return;
    for (const listener of this.freedListeners) {
      try {
        listener();
      } catch (e) {
        console.error(`A listener for session ${this.id} becoming free failed:`, e);
      }
    }
  }

  /**
   * Guards the native session for calls that crash the process, rather than
   * being refused, while a call on a worker thread owns the session.
   *
   * While a non-blocking call is uncollected, no worker call is in flight to
   * own the session: `trackWorkerCall` and `trackNonBlockingCall` each refuse
   * to start one while the other is outstanding.
   *
   * @returns The native session handle.
   * @throws {GciLibraryError} If a worker call may own the session, or the
   *   session is logged out.
   */
  private handleUnlessAWorkerOwnsIt(): unknown {
    const handle = this.handle();
    if (this.workerCallsInProgress > 0) {
      throw GciLibraryError.withMessage(
        'A call is running on another thread for this GemStone session, and polling for or ' +
          'reading a non-blocking result now would crash the GCI library.',
      );
    }
    return handle;
  }

  /**
   * Runs `start` on this session's handle, counting the call as uncollected once it has started.
   * Refused while a worker call is in progress, for the reason in `trackWorkerCall`: started before
   * the worker reaches GemStone, it would be polled while the worker is being refused.
   */
  private trackNonBlockingCall(start: (handle: unknown) => { success: boolean; err: GciError }): {
    success: boolean;
    err: GciError;
  } {
    const handle = this.handle();
    if (this.workerCallsInProgress > 0) return { success: false, err: refusedAsInProgress() };
    const started = start(handle);
    if (started.success) this.hasUncollectedNonBlockingCall = true;
    return started;
  }
}

/**
 * Note what a failed run's error left exported. Kept with the process it stopped
 * in, until that process is cleared (see {@link releaseLeftBehindBy}); an error
 * without a process, a compile error say, has nothing to debug, so its objects
 * are released now. `keep` answers what the caller sent and still holds: the
 * export set doesn't count holders, so releasing a receiver named in a
 * doesNotUnderstand's args would unexport it for the caller too.
 */
function keepLeftBehind<T extends { err: GciError }>(
  session: ActiveSession,
  answer: T,
  keep: () => bigint[] = () => [],
): T {
  const { err } = answer;
  if (err.number === 0 || err.number === CLIENT_FORWARDER_SEND_ERR) return answer;
  const context = toBigInt(err.context ?? OOP_NIL);
  const objects = objectsErrorExported(err, keep());
  if (objects.length === 0) return answer;
  if (isObjectOop(context)) {
    const byProcess =
      leftBehindByConnection.get(session.connection) ?? new Map<bigint, Set<bigint>>();
    leftBehindByConnection.set(session.connection, byProcess);
    const kept = byProcess.get(context) ?? new Set<bigint>();
    byProcess.set(context, kept);
    for (const oop of objects) kept.add(oop);
  } else {
    releaseLeftBehind(session, objects);
  }
  return answer;
}

/**
 * {@link keepLeftBehind} for a resumed process. One that ran to the end has
 * nothing left to debug, so what its earlier stops left is released now, all
 * but the process itself, which is released when it is cleared, and the run's
 * answer, which may be one of them: the export set doesn't count holders, so
 * releasing it would take away the caller's export too.
 */
function afterResuming<T extends { result: bigint; err: GciError }>(
  session: ActiveSession,
  gsProcess: bigint,
  answer: T,
): T {
  const objects = leftBehindByConnection.get(session.connection)?.get(gsProcess);
  if (answer.err.number === 0 && objects) {
    // The process stays until it is cleared: a Debugger still holds it, and clears it on closing.
    objects.delete(gsProcess);
    objects.delete(toBigInt(answer.result));
    releaseLeftBehind(session, [...objects]);
    objects.clear();
    objects.add(gsProcess);
  }
  return keepLeftBehind(session, answer);
}

/** Unexport what failed runs stopped in `gsProcess` left behind, the process included. */
function releaseLeftBehindBy(session: ActiveSession, gsProcess: bigint): void {
  const byProcess = leftBehindByConnection.get(session.connection);
  const objects = byProcess?.get(gsProcess);
  if (!byProcess || !objects) return;
  byProcess.delete(gsProcess);
  releaseLeftBehind(session, [...objects]);
}

/** Best-effort, and never an object an Inspector, the Debugger or a bookmark has pinned. */
function releaseLeftBehind(session: ActiveSession, objects: bigint[]): void {
  const unpinned = [...new Set(objects)].filter((oop) => pinCount(session.id, oop) === 0);
  if (unpinned.length === 0) return;
  try {
    const { success, err } = session.GciTsReleaseObjs(unpinned);
    if (!success) {
      console.error(
        `Session ${session.id}: could not release a failed run's objects: ${err.message || `GemStone error ${err.number}`}`,
      );
    }
  } catch {
    // A logged-out session's export set went with it.
  }
}

/**
 * Clear the process a failed blocking call stopped in, for a caller nothing will
 * debug, which unexports what its error left behind. Never a process in `keep`,
 * such as one being debugged that the call was sent to. Blocking, as the call
 * was: clearing runs the process's `ensure:` blocks.
 */
export function clearFailedRun(session: ActiveSession, err: GciError, keep: bigint[] = []): void {
  const context = toBigInt(err.context ?? OOP_NIL);
  if (!isObjectOop(context) || keep.includes(context)) return;
  try {
    session.GciTsClearStack(context);
  } catch {
    // Best-effort: the call's own error is the one to report.
  }
}

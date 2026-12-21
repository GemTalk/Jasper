import * as vscode from 'vscode';
import { GciLibrary, GciError } from './gciLibrary';
import { ActiveSession } from './activeSession';
// Type-only: a value use (`new`, `instanceof`) must import from './activeSession'.
export type { ActiveSession } from './activeSession';
import { OOP_NIL } from './gciConstants';
import { GemStoneLogin, gemNrsFor, loginLabel, stoneNrsFor } from './loginTypes';
import { logInfo, logWarning } from './gciLog';
import { createSessionGciLibrary } from './enhancedInspector/enhancedInspectorPerfTracker';
import { installTranscriptSink } from './transcriptSink';
import { forgetSession, isRunning, stopCallsOn, stoppedRunHolds } from './nbRunner';
import { NO_PRIVILEGE_ERROR } from './queries/sessionOfLogin';
import {
  armForceStop,
  endServerSession,
  forceStop,
  forgetForceStop,
  sendStopSignal,
  serverSessionOf,
  type ForceStopDeps,
} from './forceStop';
import { GciLibraryError } from './gciLibraryError';
import { installMethodHistory } from './methodHistory/methodHistoryServer';
import {
  TransactionMode,
  getTransactionState,
  setGemAutoServiceSigAbort,
  setTransactionMode as applyTransactionMode,
} from './queries/transactionMode';

// How often the non-blocking login path polls GciTsNbLoginFinished. Small enough
// that connect latency is imperceptible, large enough not to busy-spin while the
// background login thread works.
const LOGIN_POLL_INTERVAL_MS = 25;

/** How {@link SessionManager} words its warning about a gem left after a logout. */
interface LeftoverGemWording {
  why: string;
  /** Leads "needs the SessionAccess and SystemControl privileges". */
  needs: string;
  /** Leads the error that stopped Jasper from ending it. */
  failed: string;
  administrator: string;
}

const RUN_STILL_GOING: LeftoverGemWording = {
  why: 'its run ignored every stop and is still running on the server',
  needs: 'Ending it',
  failed: 'It could not be ended',
  administrator: 'An administrator can end it',
};

const GEM_MAY_BE_LEFT: LeftoverGemWording = {
  why: "GemStone didn't confirm the logout, so its gem may still be on the server",
  needs: 'Checking for it',
  failed: 'Jasper could not check for it',
  administrator: 'If it is still there, an administrator can end it',
};

/**
 * Log `session` out, answering false only when it was refused because a call
 * is still in progress. A session that is already logged out counts as gone.
 */
export function logOutOrFindGone(session: ActiveSession): boolean {
  try {
    return session.logout();
  } catch {
    return true;
  }
}

/**
 * Decide whether a new login may proceed given the current session count.
 * Returns an error message to show the user, or null when the login is allowed.
 *
 * Pure (no VS Code / GCI dependencies) so the policy can be unit-tested directly.
 * Single mode (the default) caps the extension at one session.
 */
export function evaluateLoginPolicy(mode: string, existingCount: number): string | null {
  if (existingCount === 0) return null;
  if (mode !== 'multiple') {
    return (
      'Only one GemStone session is allowed at a time. Log out of the current session before ' +
      'logging in again. (Set "gemstone.sessionMode": "multiple" to enable concurrent sessions.)'
    );
  }
  return null;
}

export class SessionManager {
  private sessions = new Map<number, ActiveSession>();
  private gciInstances = new Map<string, GciLibrary>();
  private nextId = 1;
  // Kept from the logout until its removal has been heard.
  private readonly endReasons = new Map<number, string>();
  // Logins started but not yet registered as sessions (the async window of
  // loginAsync). Counted alongside sessions for the single-session policy.
  private pendingLogins = 0;
  // Logouts still waiting for a refused session's calls to stop, so a second
  // logout of the same session joins the first instead of racing it.
  private loggingOut = new Map<number, Promise<boolean>>();
  // Sessions a logoutAll is logging out, which must not be made current meanwhile.
  private leaving = new Set<number>();

  private _selectedId: number | null = null;
  // Session ids in the order they were last made current, most recent last.
  // Read when the current session is logged out, to hand the window back to the
  // session the user was working in before it.
  private selectionOrder: number[] = [];
  private _onDidChangeSelection = new vscode.EventEmitter<number | null>();
  readonly onDidChangeSelection = this._onDidChangeSelection.event;

  // Fires with a session id whenever a logout drops a session from the manager,
  // regardless of whether it was the selected one, and only once the logout has
  // freed it (or found it already gone). Unlike onDidChangeSelection (which only fires for the selected
  // session), this lets listeners — e.g. the stale-tab reaper and
  // registerSessionTeardown — react to *any* session going away. Not fired at
  // shutdown (`dispose`).
  private _onDidRemoveSession = new vscode.EventEmitter<number>();
  readonly onDidRemoveSession = this._onDidRemoveSession.event;

  // Fires with a session id whenever a session joins the manager. There was no
  // such signal: onDidChangeSelection is the only thing a new session fired, and
  // finalizeSession makes a login current only when nothing else is — so a
  // second login was silent, and anything drawing session state (the panel's
  // login rows) went on showing "Log in" for a login that was already connected.
  private _onDidAddSession = new vscode.EventEmitter<number>();
  readonly onDidAddSession = this._onDidAddSession.event;

  // Fires with a session id whenever that session's transaction mode,
  // in-transaction state or uncommitted-changes flag changes, so the surfaces
  // that draw it — the session row, the status bar, the Databases panel — redraw
  // together rather than each polling the stone on its own schedule and
  // disagreeing in between.
  private _onDidChangeTransactionState = new vscode.EventEmitter<number>();
  readonly onDidChangeTransactionState = this._onDidChangeTransactionState.event;

  // Fires with a session id whenever that session stops being busy, so a
  // lookup a busy session refused can be made again. ActiveSession.onFreed
  // tells us in the middle of the GCI call that freed the session, where a
  // GCI call is unsafe, so this fires on a later task instead: a listener may
  // query straight away. By then the session may be busy again or logged out.
  private _onDidFreeSession = new vscode.EventEmitter<number>();
  readonly onDidFreeSession = this._onDidFreeSession.event;

  // Fires with a session id when the gem has aborted that session by itself (see
  // ActiveSession.onGemAutoAbort), whichever call it was reported to. On a later
  // task, as onDidFreeSession is, so a listener may query straight away; reports
  // made in one task fire once.
  private _onDidGemAutoAbort = new vscode.EventEmitter<number>();
  readonly onDidGemAutoAbort = this._onDidGemAutoAbort.event;
  private gemAutoAbortsToFire = new Set<number>();

  get selectedId(): number | null {
    return this._selectedId;
  }

  selectSession(id: number): void {
    const s = this.sessions.get(id);
    if (!s) throw new Error('Session not found');
    this._selectedId = id;
    this.selectionOrder = [...this.selectionOrder.filter((sid) => sid !== id), id];
    this._onDidChangeSelection.fire(id);
    vscode.commands.executeCommand('setContext', 'gemstone.hasActiveSession', true);
  }

  getSession(id: number): ActiveSession | undefined {
    return this.sessions.get(id);
  }

  getSelectedSession(): ActiveSession | undefined {
    if (this._selectedId !== null) {
      return this.sessions.get(this._selectedId);
    }
    return undefined;
  }

  /**
   * The session a command should act in: the selected one, or an answer from the
   * user when there isn't one.
   *
   * `alwaysAsk` asks even when a session IS selected, for a command consequential
   * enough that "whichever session happens to be current" is not good enough — File
   * In, which can redefine classes across a whole dictionary in whatever stone it
   * lands in. The selected session leads the list and is marked, so accepting the
   * default is one keystroke. With only one session logged in there is nothing to
   * choose between, so it is used without asking however this is called.
   */
  async resolveSession(options?: {
    alwaysAsk?: boolean;
    placeHolder?: string;
  }): Promise<ActiveSession | undefined> {
    const selected = this.getSelectedSession();
    if (selected && !options?.alwaysAsk) return selected;

    const sessions = this.getSessions();
    if (sessions.length === 0) {
      vscode.window.showErrorMessage('No GemStone sessions are active. Please log in first.');
      return undefined;
    }
    if (sessions.length === 1) {
      this.selectSession(sessions[0].id);
      return sessions[0];
    }

    // Current first: the list is otherwise in login order, and the session the
    // window is already showing is the likeliest answer.
    const ordered = selected
      ? [selected, ...sessions.filter((s) => s.id !== selected.id)]
      : sessions;
    const items = ordered.map((s) => ({
      label: loginLabel(s.login),
      description: s.id === selected?.id ? `Session ${s.id} (current)` : `Session ${s.id}`,
      session: s,
    }));
    const pick = await vscode.window.showQuickPick(items, {
      placeHolder: options?.placeHolder ?? 'Select a GemStone session for code execution',
    });
    if (!pick) return undefined;
    this.selectSession(pick.session.id);
    return pick.session;
  }

  private getGciLibrary(libraryPath: string): GciLibrary {
    let gci = this.gciInstances.get(libraryPath);
    if (!gci) {
      gci = createSessionGciLibrary(libraryPath);
      this.gciInstances.set(libraryPath, gci);
    }
    return gci;
  }

  // Blocking login: GciTsLogin holds the calling thread until the handshake
  // completes, so a slow connect freezes the extension host. Prefer loginAsync
  // for interactive connects; this stays for the synchronous callers (and is the
  // fallback loginAsync uses on Windows / older libraries).
  login(login: GemStoneLogin, libraryPath: string): ActiveSession {
    const { gci, stoneNrs, gemNrs } = this.prepareLogin(login, libraryPath);
    const handle = this.blockingLoginHandle(gci, stoneNrs, gemNrs, login);
    return this.finalizeSession(gci, login, handle);
  }

  /**
   * Like {@link login}, but uses the non-blocking GciTsNbLogin path when the
   * library supports it (non-Windows builds since 3.6.2): the handshake runs on
   * a background thread while this polls GciTsNbLoginFinished, yielding to the
   * event loop between polls so the extension host — and any progress UI — stay
   * responsive during a slow connect. Falls back to the blocking GciTsLogin on
   * Windows / older libraries.
   */
  async loginAsync(login: GemStoneLogin, libraryPath: string): Promise<ActiveSession> {
    const { gci, stoneNrs, gemNrs } = this.prepareLogin(login, libraryPath);

    // Count this attempt while it is in flight so a concurrent login (e.g. to a
    // different stone) sees it in the single-session policy check — a guarantee
    // the blocking path got for free by completing atomically.
    this.pendingLogins++;
    try {
      // Yield once so the caller's progress notification paints before we touch
      // the GCI — and, on the blocking fallback, before GciTsLogin freezes the
      // extension-host thread.
      await this.sleep(0);

      const handle = gci.supportsNonBlockingLogin()
        ? await this.nonBlockingLoginHandle(gci, stoneNrs, gemNrs, login)
        : this.blockingLoginHandle(gci, stoneNrs, gemNrs, login);

      return this.finalizeSession(gci, login, handle);
    } finally {
      this.pendingLogins--;
    }
  }

  // Validate the session policy and resolve the shared connect parameters (the
  // GCI library plus the stone/gem NRS strings). Throws with a user-facing
  // message when the single-session / export-path policy forbids another login.
  private prepareLogin(
    login: GemStoneLogin,
    libraryPath: string,
  ): { gci: GciLibrary; stoneNrs: string; gemNrs: string } {
    // Pending logins count toward the total so the single-session cap holds
    // during loginAsync's window.
    const mode = vscode.workspace.getConfiguration('gemstone').get<string>('sessionMode', 'single');
    const policyError = evaluateLoginPolicy(mode, this.sessions.size + this.pendingLogins);
    if (policyError) {
      throw new Error(policyError);
    }

    const gci = this.getGciLibrary(libraryPath);
    const stoneNrs = stoneNrsFor(login);
    const gemNrs = gemNrsFor(login);
    return { gci, stoneNrs, gemNrs };
  }

  // Run GciTsLogin (blocking) and return the session handle, or throw with the
  // explained login failure when no session was created.
  private blockingLoginHandle(
    gci: GciLibrary,
    stoneNrs: string,
    gemNrs: string,
    login: GemStoneLogin,
  ): unknown {
    const result = gci.GciTsLogin(
      stoneNrs,
      login.host_user || null,
      login.host_password || null,
      false,
      gemNrs,
      login.gs_user,
      login.gs_password,
      0,
      0,
    );
    if (!result.session) {
      throw GciLibraryError.fromLoginFailure(result.err);
    }
    return result.session;
  }

  // Start GciTsNbLogin (returns a handle immediately, logs in on a background
  // thread) and poll GciTsNbLoginFinished — 0 pending, 1 done, -1 failed —
  // yielding to the event loop between checks. Only GciTsNbLoginFinished may be
  // called while a login is in progress, so the shared setup waits for "done".
  private async nonBlockingLoginHandle(
    gci: GciLibrary,
    stoneNrs: string,
    gemNrs: string,
    login: GemStoneLogin,
  ): Promise<unknown> {
    // eslint-disable-next-line no-restricted-syntax -- only reached via supportsNonBlockingLogin(); Windows falls back to the blocking GciTsLogin in login()
    const { session } = gci.GciTsNbLogin(
      stoneNrs,
      login.host_user || null,
      login.host_password || null,
      false,
      gemNrs,
      login.gs_user,
      login.gs_password,
      0,
      0,
    );
    if (!session) {
      throw new Error('Login failed: could not start a non-blocking login');
    }

    for (;;) {
      // eslint-disable-next-line no-restricted-syntax -- same guard as the GciTsNbLogin call above; only reached on the non-blocking path
      const { result, err } = gci.GciTsNbLoginFinished(session);
      if (result === 1) {
        return session;
      }
      if (result === -1) {
        throw GciLibraryError.fromLoginFailure(err);
      }
      await this.sleep(LOGIN_POLL_INTERVAL_MS);
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // Shared post-login setup for both the blocking and non-blocking paths:
  // records the session, installs the Transcript sink, drops the fresh session's
  // spurious uncommitted state, and auto-selects a lone session.
  private finalizeSession(gci: GciLibrary, login: GemStoneLogin, handle: unknown): ActiveSession {
    const { version } = gci.GciTsVersion();

    const session = new ActiveSession(this.nextId++, gci, handle, login, version);
    session.enhancedInspectorAvailable = false;
    session.rbSupportAvailable = false;
    session.regexSupportAvailable = false;
    session.onFreed(() => setTimeout(() => this._onDidFreeSession.fire(session.id), 0));
    session.onGemAutoAbort(() => this.fireGemAutoAbortSoon(session.id));

    this.sessions.set(session.id, session);
    logInfo(
      `[Session ${session.id}] Logged in: ${login.gs_user}@${login.gem_host}/${login.stone} (${version})`,
    );

    // Jade-style server-side Transcript sink: compiled into the session at
    // login, kept alive via SessionTemps, never committed. Non-fatal on
    // failure — the session simply has no Transcript display.
    installTranscriptSink(session);

    // Per-method history helper, installed the same way (SessionTemps, no commit,
    // no plugin) so method history works on a bare stone. Non-fatal on failure —
    // capture is soft-guarded, so the session simply records no history.
    installMethodHistory(session);

    armForceStop(session);

    // Clear the spurious "uncommitted changes" a fresh login carries. Beginning
    // the login transaction rebuilds the session-method dictionary, which bumps a
    // change-counter on the *persistent* singleton
    // `SessionMethodTransactionBoundaryPolicy current` — so a session that only
    // browsed shows uncommitted work at logout, and two concurrent committers
    // false-conflict on that kernel object. The session methods themselves (and
    // the Transcript sink above) are transient and survive abort, and the
    // counter's cross-session cache invalidation is driven by the *committed*
    // value, so aborting only drops the noise. Safe here because a just-logged-in
    // session has no user-authored work to lose. (A kernel-side fix — not bumping
    // the counter during a session-local rebuild — remains the proper fix.)
    //
    // Safe in every transaction mode, not just the autoBegin default: a stone
    // whose STN_GEM_INITIAL_TRANSACTION_MODE hands out manualBegin or
    // transactionless leaves the session outside a transaction at login, where an
    // abort only refreshes the view. Nothing the user began can be lost here,
    // because nothing has happened yet.
    try {
      const { success, err } = session.GciTsAbort();
      if (!success) {
        logInfo(
          `[Session ${session.id}] Post-login abort failed (error ${err.number}); leaving spurious uncommitted state`,
        );
      }
    } catch (e: unknown) {
      logInfo(
        `[Session ${session.id}] Post-login abort threw: ${e instanceof Error ? e.message : String(e)}`,
      );
    }

    // Read the transaction mode the stone actually handed out rather than assuming
    // the autoBegin default: STN_GEM_INITIAL_TRANSACTION_MODE is per-stone and
    // accepts all three values. Read *after* the abort above, so the answer
    // describes the state the session is left in. A stone that hands out
    // manualBegin gets the gem's SigAbort servicing armed here too, which is the
    // whole reason this cannot wait for the user to switch modes by hand.
    this.refreshTransactionState(session.id);

    // Not only the first login: while a logoutAll is under way the window can
    // have no current session with leaving ones still registered, and a login
    // made then must not lose the window to one whose logout is refused.
    if (this._selectedId === null) {
      this.selectSession(session.id);
    }

    // Announced after any auto-select, so a listener that reads the selection
    // sees the settled state rather than the moment in between.
    this._onDidAddSession.fire(session.id);

    return session;
  }

  // A transient, unregistered login for destructive admin flows (e.g. logical
  // restore) that log in and out repeatedly across a stone stop/start cycle. It
  // does NOT create an interactive session — no Transcript sink, no Sessions-view
  // entry, no single-session-mode gating, no auto-select — so it never disturbs
  // the user's session state. Logs in on `session`'s GciLibrary, which
  // survives `session`'s logout, so `session` may already be logged out. The
  // caller MUST log out via the returned `logout`.
  loginTransient(
    login: GemStoneLogin,
    session: ActiveSession,
  ): { session: ActiveSession; logout: () => void } {
    const { session: transient, err } = session.transientLogin(login);
    if (!transient) {
      throw GciLibraryError.fromLoginFailure(err);
    }
    transient.enhancedInspectorAvailable = false;
    transient.rbSupportAvailable = false;
    transient.regexSupportAvailable = false;
    return {
      session: transient,
      logout: () => {
        logOutOrFindGone(transient);
      },
    };
  }

  /**
   * The session to hand the window to when the current one is logged out: the
   * one worked in most recently before it.
   *
   * Discards entries for sessions that have gone, rather than stepping over
   * them — a session that left without being pruned would otherwise be looked
   * up again on every later logout, and the list would only grow. `logout` is
   * the one path that removes a session and it prunes as it goes, so today
   * nothing reaches this; it is what keeps a future removal path that forgets
   * to prune from handing the window a logged-out session.
   *
   * Steps over sessions a {@link logoutAll} is still logging out, without
   * discarding them: one whose logout is refused stays, and stays a candidate.
   *
   * Falls back to the lowest remaining id when the order has no answer at all —
   * several sessions logged in and never switched between, since login makes a
   * session current only when no other one is.
   */
  private sessionToPromote(): ActiveSession | undefined {
    this.selectionOrder = this.selectionOrder.filter((id) => this.sessions.has(id));
    const remembered = this.selectionOrder.findLast((id) => !this.leaving.has(id));
    if (remembered !== undefined) return this.sessions.get(remembered);
    return [...this.sessions.values()]
      .filter((s) => !this.leaving.has(s.id))
      .reduce<ActiveSession | undefined>(
        (best, s) => (best === undefined || s.id < best.id ? s : best),
        undefined,
      );
  }

  /**
   * Whether session `id` was given out by this window and has since ended, as
   * against one named by a tab restored from before a reload, whose number a
   * login here can take.
   */
  endedHere(id: number): boolean {
    return id < this.nextId && !this.sessions.has(id);
  }

  /**
   * Why session `id` was logged out without the user being asked first ("its gem
   * was ended"), or undefined when they were asked or it is still live. Known only
   * to the listeners of {@link onDidRemoveSession}, while it fires.
   */
  whyEnded(id: number): string | undefined {
    return this.endReasons.get(id);
  }

  /**
   * Log several sessions out together, as stopping their stone does.
   *
   * None of them is made current while they are going: the window moves
   * straight to a session that stays, or to none. Only if a refused logout
   * keeps one of them, and nothing else stays, is it made current at the end.
   * Logged out one by one, the first to go could hand the window to another
   * that is about to go too — current for as long as its logout waits on a run.
   *
   * @returns each logout's outcome, in the order of `ids`.
   */
  async logoutAll(ids: number[], why?: string): Promise<PromiseSettledResult<boolean>[]> {
    for (const id of ids) this.leaving.add(id);
    try {
      return await Promise.allSettled(ids.map((id) => this.logout(id, false, why)));
    } finally {
      for (const id of ids) this.leaving.delete(id);
      // Only leaving sessions were left to take over, and a refused logout kept one.
      if (this.leaving.size === 0 && this._selectedId === null && this.sessions.size > 0) {
        this.handOnSelection();
      }
    }
  }

  /**
   * Log session `id` out and drop it from the manager, handing the selection on
   * when it was the current one.
   *
   * A run still on the session is stopped first, with Force Stop if it ignores
   * the stop: a gem whose run has resumed a soft break keeps running after its
   * logout, for good (measured on 3.6.2 and 3.7.5). A run that ignores Force Stop
   * too is ended on the server after the logout, which needs the SessionAccess
   * and SystemControl privileges; without them the user is told what is left
   * running.
   *
   * A logout of a session already being logged out waits for that one and
   * shares its outcome.
   *
   * @param stopAlreadyTried - the caller's own {@link stopRun} has just answered
   *   that the run ignores every stop, so it is not stopped again.
   * @param why - why the session is ending, for {@link whyEnded}: given by every
   *   caller that ends a session without first asking the user about it.
   * @returns whether this call logged the session out: false when the session
   *   was already gone or another logout of it did the work.
   * @throws {Error} when the logout is refused (a call on a worker thread
   *   still owns the session); the session stays open and registered.
   */
  async logout(id: number, stopAlreadyTried = false, why?: string): Promise<boolean> {
    const pending = this.loggingOut.get(id);
    if (pending) return await pending.then(() => false);
    const s = this.sessions.get(id);
    if (!s) return false;
    if (why !== undefined) this.endReasons.set(id, why);
    const done = this.logOutAndDrop(id, s, stopAlreadyTried)
      .catch((e: unknown) => {
        // Still open: a later logout must not inherit this reason.
        this.endReasons.delete(id);
        throw e;
      })
      .finally(() => this.loggingOut.delete(id));
    this.loggingOut.set(id, done);
    return await done;
  }

  private async logOutAndDrop(
    id: number,
    s: ActiveSession,
    stopAlreadyTried: boolean,
  ): Promise<boolean> {
    logInfo(`[Session ${id}] Logging out: ${s.login.gs_user}@${s.login.gem_host}/${s.login.stone}`);
    const serverSession = serverSessionOf(id);
    let stillRunning = await this.stopRun(id, stopAlreadyTried);
    if (!logOutOrFindGone(s)) {
      // A worker thread still owns the session; ending the gem frees it.
      const ended =
        serverSession !== undefined && this.tryEndServerSession(s, serverSession) === undefined;
      await stopCallsOn(s);
      if (!logOutOrFindGone(s)) {
        throw new Error(
          `Session ${id} could not be logged out: its run is ignoring every stop, and a ` +
            "session can't be logged out while that run goes on. The session is still open. " +
            `An administrator can end it with: System stopSession: ${serverSession ?? '<its number>'}`,
        );
      }
      // Not when the logout got through only because the worker let go for a
      // moment: the run can still be going.
      if (ended) stillRunning = false;
    }
    if (stillRunning) {
      this.endLeftoverGem(s, serverSession, RUN_STILL_GOING);
    } else if (s.lastLogoutFailure?.number === 0) {
      // GemStone 3.7.6 fails a refused logout with no error number (bug 52223), so the
      // gem may still be logged in; see GciLibrary.logout. Not after other failures:
      // the check's login blocks the extension host, for 45 s against an unreachable stone.
      this.endLeftoverGem(s, serverSession, GEM_MAY_BE_LEFT);
    }
    forgetSession(s);
    forgetForceStop(id);
    this.sessions.delete(id);
    // Drop it from the selection order too, so it cannot be promoted later. This
    // is what makes that guarantee, for a background session as much as the
    // current one; sessionToPromote's own discard is the backstop behind it.
    this.selectionOrder = this.selectionOrder.filter((sid) => sid !== id);
    // Signal removal unconditionally so listeners reap even when a *background*
    // (non-selected) session is logged out — onDidChangeSelection below only
    // fires for the selected session.
    this._onDidRemoveSession.fire(id);
    this.endReasons.delete(id);

    if (this._selectedId === id) {
      this._selectedId = null;
      // Hand the selection on rather than leaving the window with none: every
      // command that acts in "the current session" would otherwise have nothing
      // to act in, so a palette Commit or Abort would have to stop and ask which
      // session it means — mid-transaction, and unasked for.
      this.handOnSelection();
    }
    return true;
  }

  private handOnSelection(): void {
    const promoted = this.sessionToPromote();
    if (promoted) {
      this.selectSession(promoted.id);
      // Said out loud, because the window has just moved out from under the
      // user: everything that acts in "the current session" — Display It,
      // Execute It, Debug It, a notebook cell, a search — now acts in a stone
      // they did not choose, and most of those run without a confirmation of
      // their own. The alternative was leaving nothing selected, which is what
      // used to happen and which stopped those commands to ask which session
      // they meant.
      vscode.window.showInformationMessage(
        `Session ${promoted.id} — ${loginLabel(promoted.login)} is now the current session.`,
      );
    } else {
      this._onDidChangeSelection.fire(null);
      vscode.commands.executeCommand('setContext', 'gemstone.hasActiveSession', false);
    }
  }

  /**
   * Re-read the session's transaction mode, in-transaction state and
   * uncommitted-changes flag from the stone, and announce the result when any
   * of them changed.
   *
   * Called wherever the state can have moved: at login, after every commit, abort,
   * begin and mode switch, after a Display It (user code is free to commit or
   * begin), after the MCP tools that do the same on Claude's behalf, and after a
   * write or method change (see `transactionStatusBar.ts`). It is not
   * polled — a session's mode only changes because something asked it to, and a
   * background poll of every open session would spend a GCI round trip a second to
   * learn nothing.
   *
   * Best effort by design. A busy or unreachable session leaves the cached state
   * alone rather than blanking it: the last known mode is a better answer for the
   * UI than "unknown", and everything downstream already treats an unknown
   * transaction state as "let the stone say no" rather than as a refusal.
   *
   * Runs the query straight against the GCI rather than through browserQueries,
   * which would make this module depend on the one that depends on it.
   *
   * Arms the gem's own SigAbort servicing whenever the read finds the session in
   * `manualBegin` and not yet armed — see {@link armGemAutoServiceSigAbort}. Doing
   * it here rather than in {@link setTransactionMode} is what covers the case that
   * is not a Jasper mode switch at all: a stone whose
   * `STN_GEM_INITIAL_TRANSACTION_MODE` is `manualBegin` hands the session out in
   * that mode at login, and another tool sharing the session can move it there
   * behind Jasper's back. Keyed on `sigAbortArmed` rather than on the mode
   * changing, so a failed arm is retried by the next read instead of never, and a
   * session armed once is not armed again.
   */
  refreshTransactionState(id: number): void {
    const s = this.sessions.get(id);
    if (!s) return;
    try {
      if (s.isBusy()) return;
      const { mode, inTransaction, needsCommit } = getTransactionState((code) =>
        s.executeAndFetchString(code),
      );
      if (mode === undefined && inTransaction === undefined && needsCommit === undefined) return;
      // Each part is kept independently: a read that parses one and not another
      // must not blank the part it did read, which is what the promise above says.
      const nextMode = mode ?? s.transactionMode;
      const nextInTransaction = inTransaction ?? s.inTransaction;
      const nextNeedsCommit = needsCommit ?? s.needsCommit;
      const changed =
        s.transactionMode !== nextMode ||
        s.inTransaction !== nextInTransaction ||
        s.needsCommit !== nextNeedsCommit;
      s.transactionMode = nextMode;
      s.inTransaction = nextInTransaction;
      s.needsCommit = nextNeedsCommit;
      if (nextMode === 'manualBegin' && !s.sigAbortArmed) this.armGemAutoServiceSigAbort(s);
      if (changed) this._onDidChangeTransactionState.fire(id);
    } catch (e: unknown) {
      logInfo(
        `[Session ${id}] Could not read the transaction mode: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * Ask the gem to service the stone's SigAbort itself, for a session now in
   * `manualBegin`.
   *
   * A session sitting outside a transaction pins a commit record the stone will
   * come asking for, and a gem that does not answer within STN_GEM_ABORT_TIMEOUT
   * (60 seconds by default) is sent ABORT_ERR_LOST_OT_ROOT and then either stopped
   * or made to reinitialize every one of its object caches. Letting the gem answer
   * while it is idle waiting for the next GCI command is what keeps that from
   * happening, and costs no client-side thread.
   *
   * Failing to arm it is not fatal — whatever put the session into `manualBegin`
   * still succeeded, and the session merely goes back to needing the user to abort
   * promptly — so it is logged as a warning rather than raised, and left unmarked
   * so the next read tries again.
   *
   * Never undone, deliberately. GemStone raises the auto-service errors (3007 /
   * 3008) only in `manualBegin`, and a session in `autoBegin` is never outside a
   * transaction for the stone to signal in the first place — so leaving the option
   * armed after a switch back is inert, and disarming it would spend a round trip
   * to change nothing.
   */
  private armGemAutoServiceSigAbort(s: ActiveSession): void {
    try {
      setGemAutoServiceSigAbort((code) => s.executeAndFetchString(code), true);
      s.sigAbortArmed = true;
    } catch (e: unknown) {
      logWarning(
        `[Session ${s.id}] Could not arm GemAutoServiceSigAbort, so the stone may force-abort ` +
          `this session (error 3031) while it sits outside a transaction; will retry: ` +
          `${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * Put the session into `mode`, then re-read the state so the cache reflects
   * what the stone actually did rather than what was asked for.
   *
   * **The switch aborts the current transaction** — callers own telling the user
   * that and getting their agreement first, and own the post-abort refresh of
   * everything showing the old view.
   *
   * The switch itself goes through `queries/transactionMode`'s
   * {@link applyTransactionMode}, which is the doit the unit and live-stone suites
   * pin — so the code that ships is the code those tests exercise. The re-read
   * that follows is what updates the cache, and what arms the gem's own SigAbort
   * servicing when the session has landed in `manualBegin`.
   *
   * Throws when the stone reports a mode other than `mode`, after that re-read,
   * so the caller reports a switch that did not land instead of announcing the
   * old mode as though it were the new one. The abort may still have happened.
   */
  setTransactionMode(id: number, mode: TransactionMode): void {
    const s = this.sessions.get(id);
    if (!s) throw new Error('Session not found');
    const reached = applyTransactionMode((code) => s.executeAndFetchString(code), mode);
    this.refreshTransactionState(id);
    if (reached !== mode) {
      throw new Error(
        `the stone reports ${reached ?? 'an unrecognized mode'} after the switch, not ${mode}`,
      );
    }
  }

  begin(id: number): { success: boolean; err: GciError } {
    const s = this.sessions.get(id);
    if (!s) throw new Error('Session not found');
    const result = s.GciTsBegin();
    this.refreshTransactionState(id);
    return result;
  }

  commit(id: number): { success: boolean; err: GciError } {
    const s = this.sessions.get(id);
    if (!s) throw new Error('Session not found');
    const result = s.GciTsCommit();
    // Under manualBegin a commit leaves the session outside a transaction, so the
    // state has moved whether or not the commit itself succeeded.
    this.refreshTransactionState(id);
    return result;
  }

  abort(id: number): { success: boolean; err: GciError } {
    const s = this.sessions.get(id);
    if (!s) throw new Error('Session not found');
    const result = s.GciTsAbort();
    // Same as commit: under manualBegin this drops the session out of its
    // transaction, and nothing starts another one.
    this.refreshTransactionState(id);
    return result;
  }

  /**
   * Confirm the session is alive and responsive by forcing a round-trip to the
   * gem without compiling or executing Smalltalk: fetch the instVar count of
   * nil (a low-level GCI call). Returns cleanly when the session responds.
   */
  ping(id: number): { success: boolean; err: GciError } {
    const s = this.sessions.get(id);
    if (!s) throw new Error('Session not found');
    const { err } = s.GciTsFetchSize(OOP_NIL);
    return { success: err.number === 0, err };
  }

  private fireGemAutoAbortSoon(id: number): void {
    if (this.gemAutoAbortsToFire.has(id)) return;
    this.gemAutoAbortsToFire.add(id);
    setTimeout(() => {
      this.gemAutoAbortsToFire.delete(id);
      this._onDidGemAutoAbort.fire(id);
    }, 0);
  }

  /** Whether session `id` has a run on it, going or stopped but still finishing. */
  hasRun(id: number): boolean {
    const s = this.sessions.get(id);
    return s !== undefined && (isRunning(s) || stoppedRunHolds(s));
  }

  /**
   * Stop the run on session `id`, if there is one, as logging out does: run first
   * so the logout's uncommitted-changes check can reach the session. Answers
   * whether the run is still going anyway; with `alreadyTried`, whether it is
   * still going, without stopping it again.
   */
  async stopRun(id: number, alreadyTried = false): Promise<boolean> {
    const s = this.sessions.get(id);
    if (!s || !this.hasRun(id)) return false;
    if (alreadyTried) return true;
    // Without this a Log out click looks like it did nothing.
    return await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Stopping the run on ${loginLabel(s.login)} before logging out…`,
      },
      () => this.stopRunBeforeLogout(s),
    );
  }

  private readonly forceStopDeps: ForceStopDeps = {
    loginTransient: (from) => this.loginTransient(from.login, from),
  };

  /**
   * Stop the run on `s` the way its Stop and then Force Stop would. Answers
   * whether it is still running anyway.
   */
  private async stopRunBeforeLogout(s: ActiveSession): Promise<boolean> {
    await stopCallsOn(s);
    if (!stoppedRunHolds(s)) return false;
    try {
      return !(await forceStop(s, this.forceStopDeps));
    } catch (e) {
      logInfo(
        `[Session ${s.id}] Force Stop before logout failed: ` +
          (e instanceof Error ? e.message : String(e)),
      );
      return true;
    }
  }

  /**
   * End a logged-out session's gem if it is still on the server, or say why not.
   * {@link GEM_MAY_BE_LEFT} only says the gem may be there: a logout failed with
   * no error number doesn't say whether the gem is gone, and without the
   * privileges Jasper can't look.
   */
  private endLeftoverGem(
    s: ActiveSession,
    serverSession: string | undefined,
    { why, needs, failed, administrator }: LeftoverGemWording,
  ): void {
    const left = `Session ${s.id} is logged out, but ${why}.`;
    if (serverSession === undefined) {
      void vscode.window.showWarningMessage(`${left} ${administrator}.`);
      return;
    }
    const failure = this.tryEndServerSession(s, serverSession);
    if (failure === undefined) return;
    const notEnded =
      failure instanceof GciLibraryError && failure.number === NO_PRIVILEGE_ERROR
        ? `${needs} needs the SessionAccess and SystemControl privileges, which ` +
          `${s.login.gs_user} doesn't have.`
        : `${failed} (${failure instanceof Error ? failure.message : String(failure)}).`;
    void vscode.window.showWarningMessage(
      `${left} ${notEnded} ${administrator} with: System stopSession: ${serverSession}`,
    );
  }

  /** Answers the error, or undefined once the server session is ended. */
  private tryEndServerSession(s: ActiveSession, serverSession: string): unknown {
    try {
      endServerSession(s, serverSession, this.forceStopDeps);
      return undefined;
    } catch (e) {
      logInfo(
        `[Session ${s.id}] Could not end server session ${serverSession}: ` +
          (e instanceof Error ? e.message : String(e)),
      );
      return e;
    }
  }

  getSessions(): ActiveSession[] {
    return Array.from(this.sessions.values());
  }

  dispose(): void {
    for (const s of this.sessions.values()) {
      // No waiting here: the window is closing. The signal ends a stopped run
      // before the logout reaches the gem, which a resumed soft break would
      // otherwise keep running.
      const serverSession = serverSessionOf(s.id);
      const busy = serverSession !== undefined && (isRunning(s) || stoppedRunHolds(s));
      if (busy) {
        try {
          sendStopSignal(s, serverSession, this.forceStopDeps);
        } catch (e) {
          logInfo(`[Session ${s.id}] Could not signal its run at shutdown: ${String(e)}`);
        }
      }
      logOutOrFindGone(s);
      // A run that caught the signal too: there is no one left to tell if this
      // fails, so it is only logged.
      if (busy) this.tryEndServerSession(s, serverSession);
      forgetSession(s);
      forgetForceStop(s.id);
    }
    this.sessions.clear();
    // Both halves of the selection go with the sessions. getSelectedSession()
    // reads through the map so a stale id answered undefined anyway, but leaving
    // one behind while clearing the order it belongs to is a trap for the next
    // reader.
    this._selectedId = null;
    this.selectionOrder = [];
    // The GCI libraries stay loaded; GciLibrary's `lib` field says why.
    this._onDidChangeSelection.dispose();
    this._onDidRemoveSession.dispose();
    this._onDidAddSession.dispose();
    this._onDidChangeTransactionState.dispose();
    this._onDidFreeSession.dispose();
    this._onDidGemAutoAbort.dispose();
  }
}

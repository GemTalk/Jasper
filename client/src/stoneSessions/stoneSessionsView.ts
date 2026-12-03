import * as vscode from 'vscode';
import type { ActiveSession } from '../activeSession';
import { GciLibraryError } from '../gciLibraryError';
import { NO_PRIVILEGE_ERROR } from '../queries/sessionOfLogin';
import {
  gemIsHere,
  sessionAge,
  StoneSession,
  StoneSessionList,
  StopSessionOutcome,
  TransientLogin,
} from './stoneSessions';

/** What the stone's session lists need from outside them. */
export interface StoneSessionsDeps {
  /** Read the stone's sessions through a login of its own on `through`'s library; may throw. */
  read(through: ActiveSession): StoneSessionList;
  /** The gem processes among `sessions` this OS user may signal; see `signalableGems`. */
  signalableGems(sessions: StoneSession[]): Set<number>;
  /**
   * Whether `host` names this machine. Asked at each showing: on Windows the
   * WSL guest's address is known only once probed.
   */
  isThisMachine(host: string): boolean;
  /** Whether a run the user stopped still holds `session`. */
  stuck(session: ActiveSession): boolean;
  /** The serial number of a Jasper session's login, once known. */
  loginSerialOf(jasperId: number): string | undefined;
  transientLogin(through: ActiveSession): TransientLogin;
  stop(target: StoneSession, login: TransientLogin): Promise<StopSessionOutcome>;
  kill(target: StoneSession, login: TransientLogin): Promise<StopSessionOutcome>;
  /** Drop this window's Jasper session whose gem was ended. */
  logout(jasperId: number, why: string): Promise<unknown>;
}

/** One session as the Databases & Versions panel draws it. */
export interface StoneSessionRow {
  id: number;
  serial: number;
  user: string;
  gemPid: number;
  host: string;
  /** How long ago it logged in: `45s`, `14m`, `3h`, `2d`. */
  age: string;
  /** The Jasper session in this window that is this session, if any. */
  jasperSessionId?: number;
  systemGem?: string;
  /** A run the user stopped is still running on it. */
  stuck: boolean;
  /** The commit records it holds back, once the stone asks sessions to abort over them. */
  heldBackCommitRecords?: number;
  /** How many sessions hold those same records back, this one included. */
  backlogHolders?: number;
  canStop: boolean;
  canKill: boolean;
  /** The row's hover text. */
  tip: string;
}

/** One stone's session list, or the one line standing in for it. */
export type StoneSessionsInfo =
  | {
      key: string;
      kind: 'sessions';
      rows: StoneSessionRow[];
      /** The stone's commit-record backlog, and the size at which it asks sessions to abort. */
      commitRecords: number;
      abortThreshold: number;
    }
  | { key: string; kind: 'message'; message: string; detail: string };

/** A row's session, with what acting on it needs. */
export interface StoneSessionTarget {
  stoneSession: StoneSession;
  jasperSession?: ActiveSession;
  canKill: boolean;
  /** The GemStone user the list was read as, for the privilege messages. */
  loginUser: string;
  /** A session of this window on the stone, whose GCI library the action logs in on. */
  through: ActiveSession;
}

/**
 * How long after a logout its list is read again: a session of this window's,
 * or the short-lived login Stop and Kill use. The stone lets a gem go a moment
 * after the logout returns, so the read straight after can still list it.
 */
export const REREAD_AFTER_LOGOUT_MS = 2000;

/** The list as last read, or why it couldn't be. */
type StoneSessionsRead = StoneSessionList | { kind: 'error'; message: string };

interface CacheEntry {
  read: StoneSessionsRead;
  /** Asked only once a row's gem is judged here: the check blocks, on Windows for a `wsl.exe`. */
  signalable?: Set<number>;
  /** This window's session ids when it was read: a login or logout here changes the list. */
  windowSessions: string;
}

/**
 * Each stone's session list, by a key naming the stone. Read on first showing,
 * on Refresh, when a session of this window logs in, and a moment after one
 * logs out or Stop or Kill ends a session; kept otherwise: a read is a login,
 * which blocks the window while it runs, and the panel redraws on every
 * selection and transaction change.
 */
export class StoneSessions {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly targets = new Map<string, Map<number, StoneSessionTarget>>();
  private readonly rereads = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly changed = new vscode.EventEmitter<void>();
  /** A list was forgotten on its own, and should be shown again. */
  readonly onDidChange = this.changed.event;

  constructor(private readonly deps: StoneSessionsDeps) {}

  /** The stone `key`'s list, read through `through` unless it is kept. */
  describe(
    key: string,
    through: ActiveSession,
    allWindowSessions: ActiveSession[],
  ): StoneSessionsInfo {
    const { deps } = this;
    // GemStone numbers each stone's logins from 1, so only sessions on this
    // stone may be matched by login serial. A stone here may be reached by
    // any of this machine's names.
    const { stone, gem_host } = through.login;
    const sameHost = (host: string) =>
      host === gem_host || (deps.isThisMachine(host) && deps.isThisMachine(gem_host));
    const windowSessions = allWindowSessions.filter(
      (s) => s.login.stone === stone && sameHost(s.login.gem_host),
    );
    const seen = windowSessions.map((s) => s.id).join(',');
    let entry = this.cache.get(key);
    if (entry && entry.windowSessions !== seen) {
      const before = entry.windowSessions.split(',').filter(Boolean);
      const now = windowSessions.map((s) => String(s.id));
      if (before.some((id) => !now.includes(id))) this.rereadAfterLogout(key);
      // A read now could still list the gem that just logged out.
      if (now.every((id) => before.includes(id))) entry.windowSessions = seen;
      else entry = undefined;
    }
    if (!entry) {
      let read: StoneSessionsRead;
      try {
        read = deps.read(through);
      } catch (e) {
        read = { kind: 'error', message: e instanceof Error ? e.message : String(e) };
      }
      entry = { read, windowSessions: seen };
      this.cache.set(key, entry);
    }
    const { read } = entry;
    const loginUser = through.login.gs_user;
    if (read.kind === 'noAccess') {
      this.targets.delete(key);
      return {
        key,
        kind: 'message',
        message: 'Seeing other sessions needs the SessionAccess privilege',
        detail:
          `${loginUser} doesn't have the SessionAccess privilege, which GemStone requires to ` +
          'look at any session but its own. DataCurator and SystemUser have it.',
      };
    }
    if (read.kind === 'error') {
      this.targets.delete(key);
      return { key, kind: 'message', message: 'Could not read the sessions', detail: read.message };
    }

    // By login serial: a session number passes to the next login once its gem
    // has gone, even while the Jasper session that had it is still open.
    const byLoginSerial = new Map<string, ActiveSession>();
    for (const s of windowSessions) {
      const serial = deps.loginSerialOf(s.id);
      if (serial !== undefined) byLoginSerial.set(serial, s);
    }
    // Some session always holds the oldest commit record; it is only news once
    // the stone itself asks sessions to abort over the backlog.
    const backlog =
      read.commitRecordBacklog >= read.abortThreshold
        ? {
            ...read,
            holders: read.sessions.filter((s) => s.holdsOldestCommitRecord).length,
          }
        : undefined;
    const kept = entry;
    const signalable = (pid: number) =>
      (kept.signalable ??= deps.signalableGems(read.sessions)).has(pid);
    const targets = new Map<number, StoneSessionTarget>();
    const rows = read.sessions.map((stoneSession) => {
      const jasperSession = byLoginSerial.get(String(stoneSession.serial));
      const row = describeRow(stoneSession, read.serverNow, {
        jasperSession,
        stuck: jasperSession !== undefined && deps.stuck(jasperSession),
        mayStop: read.canStopSessions,
        canSignalGem:
          gemIsHere(stoneSession.host, read.stoneHostname, deps.isThisMachine) &&
          signalable(stoneSession.gemPid),
        backlog: stoneSession.holdsOldestCommitRecord ? backlog : undefined,
        loginUser,
      });
      targets.set(stoneSession.serial, {
        stoneSession,
        jasperSession,
        canKill: row.canKill,
        loginUser,
        through,
      });
      return row;
    });
    this.targets.set(key, targets);
    return {
      key,
      kind: 'sessions',
      rows,
      commitRecords: read.commitRecordBacklog,
      abortThreshold: read.abortThreshold,
    };
  }

  /** Read the stone `key`'s list again next time it is shown. */
  forget(key: string): void {
    this.cache.delete(key);
  }

  /** One pending re-read per stone: Stop or Kill on this window's own session asks twice. */
  private rereadAfterLogout(key: string): void {
    clearTimeout(this.rereads.get(key));
    this.rereads.set(
      key,
      setTimeout(() => {
        this.rereads.delete(key);
        this.forget(key);
        this.changed.fire();
      }, REREAD_AFTER_LOGOUT_MS),
    );
  }

  /** Forget every list, so each is read again next time it is shown. */
  forgetAll(): void {
    this.cache.clear();
  }

  /**
   * Forget the lists of stones not among `shown`, as the panel last drew them:
   * a stone that stopped, or that no session of this window is logged in to.
   */
  retain(shown: ReadonlySet<string>): void {
    for (const key of [...this.cache.keys(), ...this.targets.keys()]) {
      if (shown.has(key)) continue;
      this.cache.delete(key);
      this.targets.delete(key);
    }
  }

  /** The session behind a row last shown, or undefined for one no longer listed. */
  target(key: string, serial: number): StoneSessionTarget | undefined {
    return this.targets.get(key)?.get(serial);
  }

  /** Where Jasper session `jasperId`'s row was last shown. */
  rowOf(jasperId: number): { key: string; serial: number } | undefined {
    for (const [key, rows] of this.targets) {
      for (const [serial, t] of rows) {
        if (t.jasperSession?.id === jasperId) return { key, serial };
      }
    }
    return undefined;
  }

  /** Stop Session on a row last shown; the list is read again after. */
  async stop(key: string, serial: number): Promise<void> {
    const target = this.target(key, serial);
    if (target) await stopStoneSessionCommand(target, this.commandDeps(key, serial));
  }

  /** Kill on a row last shown; the list is read again after. */
  async kill(key: string, serial: number): Promise<void> {
    const target = this.target(key, serial);
    if (target?.canKill) await killStoneSessionCommand(target, this.commandDeps(key, serial));
  }

  private commandDeps(key: string, serial: number): StoneSessionCommandDeps {
    const { stop, kill, transientLogin, logout } = this.deps;
    const refresh = (left: boolean) => {
      if (left) this.dropRow(key, serial);
      this.rereadAfterLogout(key);
    };
    return { stop, kill, transientLogin, logout, refresh };
  }

  private dropRow(key: string, serial: number): void {
    const entry = this.cache.get(key);
    if (entry?.read.kind !== 'sessions') return;
    const sessions = entry.read.sessions.filter((s) => s.serial !== serial);
    entry.read = { ...entry.read, sessions };
  }
}

interface RowContext {
  jasperSession?: ActiveSession;
  stuck: boolean;
  /** The login has the privileges `System stopSession:` needs. */
  mayStop: boolean;
  /** Its gem runs on this machine (in WSL, on Windows) as a process this OS user may signal. */
  canSignalGem: boolean;
  backlog?: { commitRecordBacklog: number; abortThreshold: number; holders: number };
  loginUser: string;
}

export function describeRow(
  stoneSession: StoneSession,
  serverNow: number,
  context: RowContext,
): StoneSessionRow {
  const { id, serial, user, gemPid, host, loggedInAt, systemGem } = stoneSession;
  const { jasperSession, stuck, mayStop, canSignalGem, backlog, loginUser } = context;
  const age = sessionAge(loggedInAt, serverNow);
  // Each is offered where it can work, and neither on GemStone's own gems.
  // Both are offered on this window's own sessions too, whose state Jasper
  // can't always judge: the user decides, and the Jasper session is logged
  // out after.
  const canStop = !systemGem && mayStop;
  const canKill = canSignalGem && !systemGem;

  // Only what the row's own text and badges don't already say.
  const tip = [`${transactionWording(stoneSession.transaction)}.`];
  if (stuck) {
    tip.push(
      `Force Stop or log out Jasper session ${jasperSession?.id} to end the run` +
        (canKill ? '; Kill if its gem is frozen.' : '.'),
    );
  } else if (jasperSession && (canStop || canKill)) {
    const offered =
      canStop && canKill ? "Stop and Kill don't" : canStop ? "Stop doesn't" : "Kill doesn't";
    tip.push(`${offered} ask about uncommitted changes; Log out does.`);
  }
  if (!systemGem && !mayStop) tip.push(`No Stop: ${loginUser} lacks the SystemControl privilege.`);
  if (backlog) {
    const who =
      backlog.holders === 1
        ? 'this one commits or aborts'
        : backlog.holders === 2
          ? 'both of these sessions commit or abort'
          : `all ${backlog.holders} of these sessions commit or abort`;
    tip.push(
      `The stone asks sessions to abort at ${backlog.abortThreshold} commit records; none can be ` +
        `reclaimed until ${who}. The count is updated only on Refresh.`,
    );
  }

  return {
    id,
    serial,
    user,
    gemPid,
    host,
    age,
    jasperSessionId: jasperSession?.id,
    systemGem,
    stuck,
    heldBackCommitRecords: backlog?.commitRecordBacklog,
    backlogHolders: backlog?.holders,
    canStop,
    canKill,
    tip: tip.join('\n'),
  };
}

function transactionWording(transaction: StoneSession['transaction']): string {
  switch (transaction) {
    case 'in':
      return 'In a transaction';
    case 'transactionless':
      return 'Transactionless';
    default:
      return 'Not in a transaction';
  }
}

export interface StoneSessionCommandDeps {
  stop(target: StoneSession, login: TransientLogin): Promise<StopSessionOutcome>;
  kill(target: StoneSession, login: TransientLogin): Promise<StopSessionOutcome>;
  transientLogin: (through: ActiveSession) => TransientLogin;
  /** Drop this window's Jasper session whose gem was ended. */
  logout(jasperId: number, why: string): Promise<unknown>;
  /**
   * Have the list read again once the stone has let go of the gems of the
   * short-lived login and any session that ended; `left` drops the row meanwhile.
   */
  refresh(left: boolean): void;
}

export const STOP_SESSION = 'Stop Session';
export const KILL = 'Kill';

/**
 * `text` ending in one closing mark, with no trailing whitespace (raw `kill`
 * stderr ends in a newline). An explained login failure already ends in ".)".
 */
function asSentence(text: string): string {
  const trimmed = text.trimEnd();
  if (!trimmed) return 'no reason was given.';
  return /[.?!]\)?$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * End a session on the stone, after a warning that its uncommitted work is
 * lost. Where that can't work, says so and names what an administrator can run,
 * as logging out does.
 */
export async function stopStoneSessionCommand(
  target: StoneSessionTarget,
  deps: StoneSessionCommandDeps,
): Promise<void> {
  const { id, user, gemPid, host } = target.stoneSession;
  const { jasperSession } = target;
  const who = `GemStone session ${id} (${user || 'unknown user'} on ${host}, gem ${gemPid})`;
  const confirmed = await vscode.window.showWarningMessage(
    `Stop ${who}? Anything it hasn't committed will be lost.` +
      (jasperSession ? ` Jasper session ${jasperSession.id} will be logged out.` : ''),
    { modal: true },
    STOP_SESSION,
  );
  if (confirmed !== STOP_SESSION) return;

  let outcome: StopSessionOutcome;
  try {
    outcome = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Stopping GemStone session ${id}…` },
      () => deps.stop(target.stoneSession, deps.transientLogin(target.through)),
    );
  } catch (e) {
    const administrator = `An administrator can end it with: System stopSession: ${id}`;
    void vscode.window.showWarningMessage(
      e instanceof GciLibraryError && e.number === NO_PRIVILEGE_ERROR
        ? `Stopping a session needs the SessionAccess and SystemControl privileges, which ` +
            `${target.loginUser} doesn't have. ${administrator}`
        : `GemStone session ${id} could not be stopped: ` +
            `${asSentence(e instanceof Error ? e.message : String(e))} ${administrator}`,
    );
    deps.refresh(false);
    return;
  }
  if (jasperSession && outcome !== 'stuck') {
    await logOutAfter(jasperSession, 'its gem was stopped from Session Processes', deps);
  }
  deps.refresh(outcome !== 'stuck');
  switch (outcome) {
    case 'ended':
      void vscode.window.showInformationMessage(`GemStone session ${id} is stopped.`);
      return;
    case 'gone':
      void vscode.window.showInformationMessage(`GemStone session ${id} had already ended.`);
      return;
    case 'stuck': {
      const message =
        `GemStone session ${id} was told to stop but is still on the stone: its gem isn't answering. ` +
        `Only ending its process will clear it — process ${gemPid} on ${host}.`;
      if (!target.canKill) {
        void vscode.window.showWarningMessage(message);
        return;
      }
      if ((await vscode.window.showWarningMessage(message, KILL)) === KILL) {
        await killStoneSessionCommand(target, deps);
      }
    }
  }
}

/**
 * End a session by ending its gem's process on this machine, after a warning
 * that its uncommitted work is lost. For a gem frozen for good, which nothing
 * sent through GemStone can reach. A Jasper session of this window whose gem
 * it was is logged out after.
 */
export async function killStoneSessionCommand(
  target: StoneSessionTarget,
  deps: StoneSessionCommandDeps,
): Promise<void> {
  const { id, user, gemPid, host } = target.stoneSession;
  const { jasperSession } = target;
  const confirmed = await vscode.window.showWarningMessage(
    `Kill GemStone session ${id} (${user || 'unknown user'} on ${host})? Its gem, process ` +
      `${gemPid}, will be ended on this machine, and anything it hasn't committed will be lost.` +
      (jasperSession ? ` Jasper session ${jasperSession.id} will be logged out.` : ''),
    { modal: true },
    KILL,
  );
  if (confirmed !== KILL) return;

  let outcome: StopSessionOutcome;
  try {
    outcome = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Killing GemStone session ${id}…` },
      () => deps.kill(target.stoneSession, deps.transientLogin(target.through)),
    );
  } catch (e) {
    void vscode.window.showWarningMessage(
      `GemStone session ${id} could not be killed: ${asSentence(e instanceof Error ? e.message : String(e))} ` +
        `Someone allowed to end process ${gemPid} on ${host} can run: kill -9 ${gemPid}`,
    );
    deps.refresh(false);
    return;
  }
  if (jasperSession && outcome !== 'stuck') {
    await logOutAfter(jasperSession, 'its gem was killed from Session Processes', deps);
  }
  deps.refresh(outcome !== 'stuck');
  switch (outcome) {
    case 'ended':
      void vscode.window.showInformationMessage(`GemStone session ${id} is killed.`);
      return;
    case 'gone':
      void vscode.window.showInformationMessage(`GemStone session ${id} had already ended.`);
      return;
    case 'stuck':
      void vscode.window.showWarningMessage(
        `GemStone session ${id} is still on the stone after its gem, process ${gemPid}, was sent SIGKILL. ` +
          'Check that process on this machine.',
      );
  }
}

/** Log out this window's Jasper session whose gem has just been ended. */
async function logOutAfter(
  session: ActiveSession,
  why: string,
  deps: { logout(jasperId: number, why: string): Promise<unknown> },
): Promise<void> {
  try {
    await deps.logout(session.id, why);
  } catch (e) {
    void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
  }
}

// Orchestrates the incremental class-sync engine in client/src/sync/ (manifest
// build/diff, chunked transport, and file-out of changed classes).
// Full design: docs/incremental-class-sync.md
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { ActiveSession } from './sessionManager';
import { shouldSyncClasses } from './loginTypes';
import { isPidAlive } from './mcpOwnerSidecar';
import { NbCancelledError, isRunning, queuedReadHolds, stoppedRunLetGo } from './nbRunner';
import { boundLimitExecutorAsync, isBusyRefusal } from './browserQueries';
import { fetchBlob, newStats, RequestTiming } from './sync/syncTransport';
import {
  MANIFEST_BUILD_EXPR,
  contentBuildExpr,
  syncClassBuildExpr,
  SYNC_REFS_PER_BATCH,
  ClassRef,
} from './sync/syncProtocol';
import { parseManifest, parseContent, ClassSource } from './sync/syncFraming';
import {
  diffManifest,
  emptyState,
  entryKey,
  splitKey,
  chunkRefs,
  MirrorState,
} from './sync/manifestDiff';

const STATE_FILE = '.manifest.json';
const STATE_VERSION = 1;

// Names the live session writing a mirror folder, so another window's session
// with the same login takes the next `_N` folder instead of overwriting it.
const OWNER_FILE = '.jasper-owner.json';
const MAX_MIRROR_SLOTS = 50;

const CHANGE_FOLDER = 'Change…';
// Notifications render Markdown links, including command links.
const MIRROR_SETTING_LINK =
  '[gemstone.mirrorFolder](command:workbench.action.openSettings?' +
  encodeURIComponent(JSON.stringify(['gemstone.mirrorFolder'])) +
  ')';

interface OwnerRecord {
  pid: number;
  host: string;
  sessionId: number;
  /**
   * When the holder's machine last started (ms since the epoch). Not about the
   * mirror at all: it tells a dead holder from a live one. Process numbers start
   * over at every boot, so a record left by a crash before a reboot can name a
   * number some unrelated process now has, and probing it says "alive" forever.
   * A record from an earlier boot of this machine can't have a living holder.
   */
  boot?: number;
}

export interface ExportManagerOptions {
  /** Where the mirror goes when `gemstone.mirrorFolder` is empty: Jasper's private storage. */
  defaultMirrorDir?: string;
}

type Waiter = Pick<PromiseWithResolvers<void>, 'resolve' | 'reject'>;

// Mirror work for one session, waiting for the job that is running to end.
// gaveWay: a call of the user's held the session, so the sync stopped to run again once it is free.
type SyncOutcome = 'done' | 'cancelled' | 'failed' | 'gaveWay';

interface SessionWork {
  // A full sync, run once for everyone who asked. Silent only if every request was.
  // keepOnCancel: cancelling the sync running when it was asked for doesn't drop it.
  full?: { silent: boolean; keepOnCancel: boolean; waiters: Waiter[] };
  // Single-class writes and deletes, by class; a later request replaces an earlier one.
  classes: Map<string, { run: () => Promise<void>; waiters: Waiter[] }>;
}

// Files written/deleted concurrently during a sync. Overlapping per-file latency
// keeps a slow or network filesystem from serializing thousands of tiny writes.
const SYNC_WRITE_CONCURRENCY = 32;

interface PersistedState {
  version: number;
  classes: Record<string, string>;
}

// Restrict a path segment derived from connection metadata to filesystem-safe
// characters (also blocks `..` traversal from an oddly named stone/user).
function safeSegment(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]/g, '_') || '_';
}

/**
 * Is `fsPath` inside the mirror folder `root`? A plain prefix test is wrong here:
 * `…/DataCurator` is a prefix of the sibling `…/DataCurator_2`.
 */
export function isInsideRoot(root: string, fsPath: string): boolean {
  const relative = path.relative(root, fsPath);
  return !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * Maintains a local mirror of a session's classes as read-only Topaz file-out
 * (`.gs`) files, which the System Browser opens for class-level navigation.
 *
 * The mirror is kept current with an incremental sync (see client/src/sync/):
 * one server-built manifest of per-class fingerprints is diffed against a persisted
 * state, and only changed/new classes are re-fetched (in batches, through a
 * chunked transport). This collapses the old per-class round trips — the cost
 * that made large, remote images take minutes — into a handful of round trips.
 *
 * File structure, kept across logout so a reconnect syncs incrementally:
 *   <mirror folder>/<host>/<stone>/<user>[_N]/<index>-<dictName>/<ClassName>.gs
 *
 * The mirror folder is `gemstone.mirrorFolder`, or Jasper's private storage when
 * that is empty; the open workspace folder plays no part. `_N` is taken only
 * while another live session holds the plain folder.
 */
export class ExportManager {
  // Suppress file-watcher events while we are writing the mirror. A count, not a flag:
  // two sessions' syncs overlap, and the first to end must not clear it for the other.
  private writesInProgress = 0;

  // Only one job (a full sync or a single-class write) touches a session's mirror at a
  // time; the rest wait here, since a job that read a class earlier would overwrite a newer
  // copy. Present exactly while a job runs.
  private workBySession = new Map<number, SessionWork>();

  private logChannel: vscode.OutputChannel | undefined;

  // Debounced full re-syncs, keyed by session, for structural changes where a
  // targeted patch is fiddlier than re-running the (cheap) manifest diff.
  private refreshTimers = new Map<number, ReturnType<typeof setTimeout>>();

  // Decided once per session: recomputing from the login would hand two sessions
  // with the same login the same folder.
  private assignedRoots = new Map<number, string>();
  private unwritableReported = new Set<number>();
  // Logged-out sessions, so a refresh queued just before logout can't claim a folder again.
  private releasedSessions = new Set<number>();
  // Syncs waiting for a call of the user's to end; a logout ends the wait too.
  private freeWaits = new Map<number, Set<() => void>>();
  private claimedUnder: string | undefined;

  constructor(private readonly options: ExportManagerOptions = {}) {}

  get isWriting(): boolean {
    return this.writesInProgress > 0;
  }

  /** Runs `write`, during which {@link isWriting} is true, so the file events it causes are ignored. */
  private async writingMirror<T>(write: () => T | Promise<T>): Promise<T> {
    this.writesInProgress++;
    try {
      return await write();
    } finally {
      this.writesInProgress--;
    }
  }

  /**
   * Create (once) and return the "GemStone Class Sync" output channel. Called
   * from activate() so the channel is listed in the Output dropdown up front —
   * not only after the first sync — and by log() as a fallback. Returns
   * undefined only in the test environment, where createOutputChannel is absent.
   */
  ensureLogChannel(): vscode.OutputChannel | undefined {
    if (!this.logChannel && vscode.window.createOutputChannel) {
      this.logChannel = vscode.window.createOutputChannel('GemStone Class Sync');
    }
    return this.logChannel;
  }

  private log(message: string): void {
    const channel = this.ensureLogChannel();
    const ts = new Date().toISOString().slice(11, 23); // HH:MM:SS.mmm
    channel?.appendLine(`[${ts}] ${message}`);
  }

  /** The folder all mirrors go under, or undefined when no default location was given. */
  mirrorFolder(): string | undefined {
    const configured = vscode.workspace
      .getConfiguration('gemstone')
      .get<string>('mirrorFolder', '')
      .trim();
    if (!configured) return this.options.defaultMirrorDir;
    const expanded = configured.replace(/^~(?=$|[\\/])/, os.homedir());
    return path.resolve(os.homedir(), expanded);
  }

  /** Full path for a specific dictionary directory. */
  getDictPath(session: ActiveSession, dictIndex: number, dictName: string): string | undefined {
    const root = this.getSessionRoot(session);
    if (!root) return undefined;
    return path.join(root, `${dictIndex}-${dictName}`);
  }

  /**
   * The session's mirror folder (parent of all dictionary directories), or undefined
   * while a syncing session holds none. Never touches the disk: editors call this on
   * every cursor move, so claiming happens only in {@link claimSessionRoot}.
   */
  getSessionRoot(session: ActiveSession): string | undefined {
    if (this.releasedSessions.has(session.id)) return undefined;
    const assigned = this.assignedRoots.get(session.id);
    if (assigned) return assigned;
    // A login that doesn't sync writes nothing, so it reads the plain folder without holding it.
    return shouldSyncClasses(session.login) ? undefined : this.baseRoot(session);
  }

  /**
   * For code about to write the mirror: the session's folder, claiming one first if
   * it holds none. A failed claim returns the plain folder unheld, for the error.
   */
  claimSessionRoot(session: ActiveSession): string | undefined {
    if (this.releasedSessions.has(session.id)) return undefined;
    const assigned = this.assignedRoots.get(session.id);
    if (assigned) return assigned;
    const { root, claimed } = this.claimRoot(session) ?? {};
    // A folder this session couldn't claim is not kept, so the next sync tries again.
    if (root && claimed) this.assignedRoots.set(session.id, root);
    return root;
  }

  private baseRoot(session: ActiveSession): string | undefined {
    const parent = this.mirrorFolder();
    if (!parent) return undefined;
    const { gem_host, stone, gs_user } = session.login;
    return path.join(parent, safeSegment(gem_host), safeSegment(stone), safeSegment(gs_user));
  }

  /** The session has logged out: give up its folder so a later session can take it. */
  releaseSession(sessionId: number): void {
    this.releasedSessions.add(sessionId);
    const timer = this.refreshTimers.get(sessionId);
    if (timer) clearTimeout(timer);
    this.refreshTimers.delete(sessionId);
    this.unwritableReported.delete(sessionId);
    this.dropClaim(sessionId);
    for (const endWait of [...(this.freeWaits.get(sessionId) ?? [])]) endWait();
  }

  private async giveWay(session: ActiveSession): Promise<void> {
    this.log('Sync gave way to a call of yours; it runs again once the session is free.');
    await this.untilSessionFree(session);
  }

  /** Settles once nothing holds the session, or it logs out. */
  private untilSessionFree(session: ActiveSession): Promise<void> {
    return new Promise((resolve) => {
      if (this.releasedSessions.has(session.id) || session.isLoggedOut() || !sessionHeld(session)) {
        resolve();
        return;
      }
      const waits = this.freeWaits.get(session.id) ?? new Set();
      this.freeWaits.set(session.id, waits);
      const endWait = () => {
        stopListening();
        waits.delete(endWait);
        resolve();
      };
      const stopListening = session.onFreedLater(endWait);
      waits.add(endWait);
    });
  }

  /**
   * `gemstone.mirrorFolder` changed: move the live sessions to the new folder and
   * sync them there now, since until a sync the new folder is empty and the
   * System Browser can't open a class from it.
   */
  async mirrorFolderChanged(liveSessions: ActiveSession[]): Promise<void> {
    const folder = this.mirrorFolder();
    // An edit that resolves to the same folder must not reshuffle sessions into
    // each other's `_N` folders, which would copy every class again.
    if (folder === this.claimedUnder) return;
    this.claimedUnder = folder;
    for (const id of [...this.assignedRoots.keys()]) this.dropClaim(id);
    this.unwritableReported.clear();
    for (const session of liveSessions) {
      // Cancelling the old folder's sync must not also drop the one that fills the new folder.
      if (shouldSyncClasses(session.login)) await this.requestFullSync(session, true, true);
    }
  }

  private dropClaim(sessionId: number): void {
    const root = this.assignedRoots.get(sessionId);
    this.assignedRoots.delete(sessionId);
    if (!root) return;
    const owner = readOwner(root);
    if (owner?.record?.pid === process.pid && owner.record.sessionId === sessionId) {
      try {
        fs.unlinkSync(path.join(root, OWNER_FILE));
      } catch {
        /* already gone */
      }
    }
  }

  private claimRoot(session: ActiveSession): { root: string; claimed: boolean } | undefined {
    const base = this.baseRoot(session);
    if (!base) return undefined;
    this.claimedUnder = this.mirrorFolder();
    // Nothing is written for a login that doesn't sync, so it holds no folder.
    if (!shouldSyncClasses(session.login)) return { root: base, claimed: false };
    const heldHere = new Set(this.assignedRoots.values());
    for (let n = 1; n <= MAX_MIRROR_SLOTS; n++) {
      const candidate = n === 1 ? base : `${base}_${n}`;
      if (!heldHere.has(candidate) && claimSlot(candidate, session.id)) {
        return { root: candidate, claimed: true };
      }
    }
    // Every slot failed, most likely because the folder can't be written at all;
    // exportSession reports that against the plain folder.
    return { root: base, claimed: false };
  }

  /** Can the mirror be written? Says so once per session when it can't. */
  private ensureWritable(session: ActiveSession, root: string): boolean {
    try {
      fs.mkdirSync(root, { recursive: true });
      fs.accessSync(root, fs.constants.W_OK);
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.log(`Cannot write the class mirror at ${root}: ${msg}`);
      if (!this.unwritableReported.has(session.id)) {
        this.unwritableReported.add(session.id);
        void vscode.window
          .showErrorMessage(
            `Jasper can't write its copy of this stone's classes to ${root} (${msg}). ` +
              `Set ${MIRROR_SETTING_LINK} to a folder you can write to.`,
            CHANGE_FOLDER,
          )
          .then((choice) => {
            if (choice === CHANGE_FOLDER) openMirrorFolderSetting();
          });
      }
      return false;
    }
  }

  /**
   * Sync the class mirror for a session: fetch the manifest, diff against the
   * persisted state, and re-fetch only what changed. Cancellable; a cancelled
   * run leaves a consistent partial mirror that the next sync completes.
   *
   * Asked for while other mirror work runs on the session, it runs afterwards, once
   * however many asked, since the running job may have read the classes before the
   * change that prompted the request. A cancelled sync drops the syncs asked for during
   * it, except the one that fills a newly chosen mirror folder. The promise settles with
   * the run that served this caller.
   *
   * @param silent when true, skip the completion toast (used for the automatic
   *   syncs on login / commit / abort). An unwritable mirror is reported regardless.
   */
  exportSession(session: ActiveSession, silent = false): Promise<void> {
    return this.requestFullSync(session, silent, false);
  }

  private requestFullSync(
    session: ActiveSession,
    silent: boolean,
    keepOnCancel: boolean,
  ): Promise<void> {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    this.enqueue(session, (work) => {
      work.full ??= { silent: true, keepOnCancel: false, waiters: [] };
      work.full.silent &&= silent;
      work.full.keepOnCancel ||= keepOnCancel;
      work.full.waiters.push({ resolve, reject });
    });
    return promise;
  }

  private enqueueClassJob(session: ActiveSession, key: string, run: () => Promise<void>) {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    this.enqueue(session, (work) => {
      const queued = work.classes.get(key);
      if (queued) {
        queued.run = run;
        queued.waiters.push({ resolve, reject });
      } else {
        work.classes.set(key, { run, waiters: [{ resolve, reject }] });
      }
    });
    return promise;
  }

  // The work entry is registered before the first job starts, so a request made while
  // that job is still in its synchronous start waits too.
  private enqueue(session: ActiveSession, add: (work: SessionWork) => void): void {
    const running = this.workBySession.get(session.id);
    const work = running ?? { classes: new Map() };
    add(work);
    if (running) return;
    this.workBySession.set(session.id, work);
    void this.drain(session, work);
  }

  private async drain(session: ActiveSession, work: SessionWork): Promise<void> {
    try {
      for (;;) {
        const full = work.full;
        if (full) {
          work.full = undefined;
          // A full sync reads every class after these were asked for, so it covers them,
          // unless it fails or is cancelled first.
          const covered = new Map(work.classes);
          work.classes.clear();
          let outcome: SyncOutcome;
          try {
            outcome = await this.syncOnce(session, full.silent);
          } catch (e) {
            outcome = 'failed';
            for (const w of full.waiters) w.reject(e);
            full.waiters = [];
          }
          if (outcome === 'gaveWay') {
            // Run it again once the user's call ends; its callers wait for that run.
            const later = work.full as SessionWork['full'];
            work.full = {
              silent: full.silent && (later?.silent ?? true),
              keepOnCancel: full.keepOnCancel || (later?.keepOnCancel ?? false),
              waiters: [...full.waiters, ...(later?.waiters ?? [])],
            };
            this.putBack(work, covered);
            await this.giveWay(session);
            continue;
          }
          // A failure syncOnce reports itself still resolves its callers.
          for (const w of full.waiters) w.resolve();
          if (outcome === 'done') {
            for (const job of covered.values()) for (const w of job.waiters) w.resolve();
          } else {
            this.putBack(work, covered);
          }
          // Requests made while the sync ran set this; TypeScript can't see that.
          const askedDuringRun = work.full as SessionWork['full'];
          if (outcome === 'cancelled' && askedDuringRun && !askedDuringRun.keepOnCancel) {
            for (const w of askedDuringRun.waiters) w.resolve();
            work.full = undefined;
          }
          continue;
        }
        const next = work.classes.entries().next();
        if (next.done) return;
        const [key, job] = next.value;
        work.classes.delete(key);
        try {
          await job.run();
          for (const w of job.waiters) w.resolve();
        } catch (e) {
          if (e instanceof GaveWayToUser) {
            this.putBack(work, new Map([[key, job]]));
            await this.giveWay(session);
            continue;
          }
          for (const w of job.waiters) w.reject(e);
        }
      }
    } finally {
      this.workBySession.delete(session.id);
    }
  }

  /** Queues `jobs` again, behind any later request for the same class, whose code wins. */
  private putBack(work: SessionWork, jobs: SessionWork['classes']): void {
    for (const [key, job] of jobs) {
      const later = work.classes.get(key);
      work.classes.set(
        key,
        later ? { run: later.run, waiters: [...job.waiters, ...later.waiters] } : job,
      );
    }
  }

  /**
   * Runs one full sync. A GemStone error, or a class the server didn't send, is
   * reported here and answers 'failed', so the queue reruns the saves it was to cover.
   */
  private async syncOnce(session: ActiveSession, silent: boolean): Promise<SyncOutcome> {
    if (!shouldSyncClasses(session.login)) {
      this.log(
        `Sync skipped for ${session.login.gs_user}@${session.login.stone}: disabled for this login.`,
      );
      return 'done';
    }

    const sessionRoot = this.claimSessionRoot(session);
    // Saves it covered would hit the same unwritable folder, so there is nothing to rerun.
    if (!sessionRoot || !this.ensureWritable(session, sessionRoot)) return 'done';

    let cancellation: vscode.CancellationToken | undefined;
    let failed = false;
    // Stopped by someone other than this sync's Cancel: a logout, say.
    let stopped = false;
    let gaveWay = false;
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Syncing GemStone classes',
        cancellable: true,
      },
      async (progress, token) => {
        cancellation = token;
        const startMs = Date.now();
        const { exec, wasStopped } = stoppableSyncExecutor(session, token);
        // Logged out, or released by a logout still under way: write nothing more.
        const gone = () => session.isLoggedOut() || this.releasedSessions.has(session.id);
        // Whether `e` ends the sync without a failure to report.
        const endsQuietly = async (e: unknown): Promise<boolean> => {
          if (e instanceof GaveWayToUser) {
            gaveWay = true;
          } else if (gone() || (await wasStopped(e))) {
            stopped = true;
          } else {
            return false;
          }
          return true;
        };
        const readOnly = vscode.workspace
          .getConfiguration('gemstone')
          .get<boolean>('classSync.readOnlyMirror', true);

        // Per-request timing line, so a slow sync can be localized to the server
        // (build) vs the network (net ≈ wall − server).
        const reqLog = (t: RequestTiming) => {
          const net = Math.max(0, t.wallMs - t.serverMs);
          this.log(
            `  ${t.label}: server=${t.serverMs}ms wall=${t.wallMs}ms net≈${net}ms ${formatBytes(t.bytes)}`,
          );
        };

        // 1. Fetch the manifest (a fingerprint of every class) and diff against local state.
        progress.report({ message: 'checking for changes…' });
        const manifestStats = newStats();
        let manifestText: string;
        try {
          manifestText = await fetchBlob(
            exec,
            'manifest',
            MANIFEST_BUILD_EXPR,
            undefined,
            manifestStats,
            reqLog,
          );
        } catch (e) {
          if (await endsQuietly(e)) return;
          this.reportError(e, silent);
          failed = true;
          return;
        }
        if (token.isCancellationRequested || gone()) return;

        const manifest = parseManifest(manifestText);
        if (manifest.classCount !== null && manifest.classCount !== manifest.classes.length) {
          this.log(
            `WARNING: manifest looks truncated — server declared ${manifest.classCount} ` +
              `classes but only ${manifest.classes.length} parsed.`,
          );
        }
        const dictNameByIndex = new Map<number, string>();
        for (const d of manifest.dictionaries) dictNameByIndex.set(d.dictIndex, d.dictName);

        const local = this.loadState(sessionRoot);
        const { toFetch, toDeleteKeys, unchanged } = diffManifest(manifest, local);

        // Evolving state — persisted even on cancel so it always reflects disk.
        const newState: MirrorState = { classes: { ...local.classes } };
        const hashByKey = new Map<string, string>();
        for (const c of manifest.classes) {
          hashByKey.set(entryKey(c.dictIndex, c.dictName, c.className), c.hash);
        }

        const contentStats = newStats();
        let fetched = 0;
        let deleted = 0;
        // Audit: classes we asked for but didn't get back, and batch parse errors.
        const missing: ClassRef[] = [];
        const parseErrors: string[] = [];
        // Local-disk time, measured separately from the GCI requests: on a slow
        // or network filesystem this — not the network — can dominate the sync.
        let writeMs = 0;
        let deleteMs = 0;

        try {
          // 2. Create all dictionary directories (including empty ones).
          const currentDictDirs = new Set<string>();
          await this.writingMirror(() => {
            for (const d of manifest.dictionaries) {
              const dir = this.getDictPath(session, d.dictIndex, d.dictName)!;
              fs.mkdirSync(dir, { recursive: true });
              currentDictDirs.add(dir);
            }
          });

          // 3. Delete classes that no longer exist (in parallel).
          const deletePaths: string[] = [];
          for (const key of toDeleteKeys) {
            const { dictIndex, dictName, className } = splitKey(key);
            const dir = this.getDictPath(session, dictIndex, dictName);
            if (dir) deletePaths.push(path.join(dir, `${className}.gs`));
            delete newState.classes[key];
            deleted++;
          }
          const delT0 = Date.now();
          await this.writingMirror(() =>
            runPool(deletePaths, SYNC_WRITE_CONCURRENCY, (fp) => this.deleteClassFileAsync(fp)),
          );
          deleteMs += Date.now() - delT0;

          // 4. Fetch & write changed/new classes in batches.
          const batches = chunkRefs(toFetch, SYNC_REFS_PER_BATCH);
          for (const batch of batches) {
            if (token.isCancellationRequested || gone()) break;
            let payload: string;
            try {
              payload = await fetchBlob(
                exec,
                'content',
                contentBuildExpr(batch),
                undefined,
                contentStats,
                reqLog,
              );
            } catch (e) {
              if (await endsQuietly(e)) break;
              this.reportError(e, silent);
              failed = true;
              break;
            }
            if (gone()) break;
            const parsed = parseContent(payload);
            if (parsed.error) parseErrors.push(parsed.error);

            // Resolve write targets (cheap), then write them in parallel.
            const writes: { rec: ClassSource; dictName: string; filePath: string }[] = [];
            for (const rec of parsed.records) {
              const dictName = dictNameByIndex.get(rec.dictIndex);
              if (dictName === undefined) continue;
              const dir = this.getDictPath(session, rec.dictIndex, dictName)!;
              writes.push({ rec, dictName, filePath: path.join(dir, `${rec.className}.gs`) });
            }
            const got = new Set<string>();
            const wt0 = Date.now();
            await this.writingMirror(() =>
              runPool(writes, SYNC_WRITE_CONCURRENCY, async (w) => {
                const ok = await this.writeClassFileAsync(w.filePath, w.rec.source, readOnly);
                if (!ok) return;
                const key = entryKey(w.rec.dictIndex, w.dictName, w.rec.className);
                const h = hashByKey.get(key);
                if (h !== undefined) newState.classes[key] = h;
                got.add(`${w.rec.dictIndex}\t${w.rec.className}`);
                fetched++;
              }),
            );
            writeMs += Date.now() - wt0;

            for (const ref of batch) {
              if (!got.has(`${ref.dictIndex}\t${ref.className}`)) missing.push(ref);
            }
            progress.report({
              message: `${fetched}/${toFetch.length} classes`,
              increment: toFetch.length > 0 ? (batch.length / toFetch.length) * 100 : 0,
            });
          }

          // 5. Prune dictionary directories that no longer exist.
          if (!gone()) {
            await this.writingMirror(() => this.removeStaleDictDirs(sessionRoot, currentDictDirs));
          }
        } finally {
          // 6. Persist state reflecting exactly what's on disk (resumable). Not once the session
          // is gone: another session may hold the folder now, and a state that lags the disk
          // only makes the next sync fetch those classes again.
          if (!gone()) this.saveState(sessionRoot, newState);
        }
        if (gone()) return;

        const elapsed = Date.now() - startMs;
        const cancelled = token.isCancellationRequested;
        const serverMs = manifestStats.serverMs + contentStats.serverMs;
        const wallMs = manifestStats.wallMs + contentStats.wallMs;
        const roundTrips = manifestStats.roundTrips + contentStats.roundTrips;
        this.log(
          `${session.login.gs_user}@${session.login.stone}` +
            (cancelled ? ' (cancelled)' : '') +
            ` — ${manifest.classes.length} classes` +
            (manifest.methodCount !== null ? ` / ${manifest.methodCount} methods` : '') +
            `, ${unchanged} unchanged, ${fetched} fetched, ${deleted} deleted; ` +
            `${roundTrips} requests; server ${serverMs}ms, wall ${wallMs}ms, net≈${Math.max(0, wallMs - serverMs)}ms; ` +
            `disk ${writeMs + deleteMs}ms (write ${writeMs}ms, delete ${deleteMs}ms); ` +
            `total ${elapsed}ms; content ${formatBytes(contentStats.chars)}`,
        );

        // 7. Audit: report (loudly) any requested class we failed to write.
        const auditFailed = !cancelled && (missing.length > 0 || parseErrors.length > 0);
        if (auditFailed) {
          failed = true;
          this.log(
            `AUDIT FAILED: ${missing.length} requested class(es) not written; ` +
              `${parseErrors.length} batch parse error(s).`,
          );
          for (const e of parseErrors) this.log(`  parse error: ${e}`);
          for (const m of missing.slice(0, 50)) this.log(`  missing: ${m.dictName}/${m.className}`);
          if (missing.length > 50) this.log(`  …and ${missing.length - 50} more`);
          if (!silent) {
            vscode.window.showWarningMessage(
              `GemStone class sync: ${missing.length} class(es) could not be written. ` +
                `See the "GemStone Class Sync" output for details.`,
            );
          }
        }

        // A sync that gave way or was stopped is unfinished: it has nothing to report.
        if (!silent && !cancelled && !gaveWay && !stopped && !auditFailed) {
          vscode.window.showInformationMessage(
            fetched + deleted === 0
              ? 'GemStone classes already up to date.'
              : `Synced GemStone classes: ${fetched} updated, ${deleted} removed.`,
          );
        }
      },
    );
    if (failed) return 'failed';
    if (gaveWay) return 'gaveWay';
    return cancellation?.isCancellationRequested || stopped ? 'cancelled' : 'done';
  }

  /** Re-sync after a commit or abort (another session's changes may be visible). */
  async refreshSession(session: ActiveSession): Promise<void> {
    return await this.exportSession(session, true);
  }

  /**
   * Update one class's mirror file in place (and its persisted hash), keeping
   * the mirror in step with a single mutation — a method save, a deleted/moved
   * method, a recategorize. Resolves the dictionary index by name server-side so
   * the file lands under the same `{index}-{dictName}` dir the manifest uses.
   * One round trip once it runs, but it waits for other mirror work on the session
   * (see exportSession). Silent; failures are logged, not surfaced.
   */
  async syncClass(session: ActiveSession, dictName: string, className: string): Promise<void> {
    if (!shouldSyncClasses(session.login)) return;
    await this.enqueueClassJob(session, `${dictName}\t${className}`, () =>
      this.writeOneClass(session, dictName, className),
    );
  }

  private async writeOneClass(
    session: ActiveSession,
    dictName: string,
    className: string,
  ): Promise<void> {
    const sessionRoot = this.claimSessionRoot(session);
    if (!sessionRoot) return;
    try {
      const payload = await fetchBlob(
        yieldingExecutor(session),
        'class',
        syncClassBuildExpr(dictName, className),
      );
      const nl = payload.indexOf('\n');
      if (nl < 0) return; // dictionary/class not found — nothing to write
      const header = payload.slice(0, nl);
      const tab = header.indexOf('\t');
      if (tab < 0) return;
      const dictIndex = parseInt(header.slice(0, tab), 10);
      const hash = header.slice(tab + 1);
      const source = payload.slice(nl + 1);
      const dir = this.getDictPath(session, dictIndex, dictName);
      if (!dir) return;
      const readOnly = vscode.workspace
        .getConfiguration('gemstone')
        .get<boolean>('classSync.readOnlyMirror', true);

      await this.writingMirror(async () => {
        fs.mkdirSync(dir, { recursive: true });
        await this.writeClassFileAsync(path.join(dir, `${className}.gs`), source, readOnly);
      });

      const state = this.loadState(sessionRoot);
      state.classes[entryKey(dictIndex, dictName, className)] = hash;
      this.saveState(sessionRoot, state);
    } catch (e) {
      if (e instanceof GaveWayToUser) throw e;
      this.log(
        `syncClass failed for ${dictName}/${className}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * Remove one class's mirror file (and its persisted hash) after the class is
   * deleted or moved out of a dictionary. The index is known by the caller, so
   * no server round trip is needed.
   */
  removeClassFile(
    session: ActiveSession,
    dictIndex: number,
    dictName: string,
    className: string,
  ): void {
    if (!shouldSyncClasses(session.login)) return;
    // Queued, so a sync that read the class earlier can't write it back afterwards. With
    // nothing queued the job starts at once, so the file is gone before this returns.
    this.enqueueClassJob(session, `${dictName}\t${className}`, async () =>
      this.deleteOneClass(session, dictIndex, dictName, className),
    ).catch((e: unknown) =>
      this.log(
        `removeClassFile failed for ${dictName}/${className}: ${e instanceof Error ? e.message : String(e)}`,
      ),
    );
  }

  private deleteOneClass(
    session: ActiveSession,
    dictIndex: number,
    dictName: string,
    className: string,
  ): void {
    const sessionRoot = this.getSessionRoot(session);
    if (!sessionRoot) return;
    const dir = this.getDictPath(session, dictIndex, dictName);
    this.writesInProgress++;
    try {
      if (dir) this.deleteClassFile(dir, className);
    } finally {
      this.writesInProgress--;
    }
    const state = this.loadState(sessionRoot);
    const key = entryKey(dictIndex, dictName, className);
    if (state.classes[key] !== undefined) {
      delete state.classes[key];
      this.saveState(sessionRoot, state);
    }
  }

  /**
   * Forget every class written for one dictionary folder, so the next sync writes the folder
   * again. For a folder deleted on disk while its dictionary survived: the sync compares only
   * these saved hashes with the stone, so it would count the classes unchanged and never notice.
   */
  forgetDictionary(session: ActiveSession, dictIndex: number, dictName: string): void {
    if (!shouldSyncClasses(session.login)) return;
    const sessionRoot = this.getSessionRoot(session);
    if (!sessionRoot) return;
    const state = this.loadState(sessionRoot);
    const prefix = entryKey(dictIndex, dictName, '');
    const keys = Object.keys(state.classes).filter((k) => k.startsWith(prefix));
    if (keys.length === 0) return;
    for (const k of keys) delete state.classes[k];
    this.saveState(sessionRoot, state);
  }

  /**
   * Debounced full re-sync, for structural changes (dictionary add/remove/
   * reorder, class move, file-in) where indices shift and the manifest diff is
   * the simplest correct reconciliation. Coalesces rapid changes.
   */
  scheduleRefresh(session: ActiveSession, delayMs = 400): void {
    if (!shouldSyncClasses(session.login)) return;
    const prev = this.refreshTimers.get(session.id);
    if (prev) clearTimeout(prev);
    this.refreshTimers.set(
      session.id,
      setTimeout(() => {
        this.refreshTimers.delete(session.id);
        void this.refreshSession(session);
      }, delayMs),
    );
  }

  /**
   * Delete the mirror for a session's target (explicit "clear mirror"). No longer
   * called on logout — the mirror persists so reconnects sync incrementally.
   */
  deleteSessionFiles(session: ActiveSession): void {
    const sessionRoot = this.getSessionRoot(session);
    if (!sessionRoot || !fs.existsSync(sessionRoot)) return;

    this.writesInProgress++;
    try {
      fs.rmSync(sessionRoot, { recursive: true, force: true });
    } finally {
      this.writesInProgress--;
    }

    // Remove now-empty ancestor directories up to (and excluding) the mirror folder.
    const mirror = this.mirrorFolder();
    let dir = path.dirname(sessionRoot);
    while (mirror && dir.startsWith(mirror) && dir !== mirror) {
      try {
        if (fs.readdirSync(dir).length > 0) break;
        fs.rmdirSync(dir);
      } catch {
        break;
      }
      dir = path.dirname(dir);
    }
  }

  // ── persisted state ────────────────────────────────────────────────────────

  private statePath(sessionRoot: string): string {
    return path.join(sessionRoot, STATE_FILE);
  }

  private loadState(sessionRoot: string): MirrorState {
    try {
      const raw = fs.readFileSync(this.statePath(sessionRoot), 'utf-8');
      const parsed = JSON.parse(raw) as PersistedState;
      if (parsed && parsed.version === STATE_VERSION && parsed.classes) {
        return { classes: parsed.classes };
      }
    } catch {
      /* missing or unreadable — treat as a full sync */
    }
    return emptyState();
  }

  private saveState(sessionRoot: string, state: MirrorState): void {
    const payload: PersistedState = { version: STATE_VERSION, classes: state.classes };
    try {
      fs.mkdirSync(sessionRoot, { recursive: true });
      fs.writeFileSync(this.statePath(sessionRoot), JSON.stringify(payload), 'utf-8');
    } catch (e) {
      this.log(`Failed to persist sync state: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ── file helpers ─────────────────────────────────────────────────────────────

  // Write one mirror file. Skips an upfront existsSync (one fewer syscall per
  // file) by writing directly and, only if that fails because the file is an
  // existing read-only mirror file, making it writable and retrying. Returns
  // false (and logs) if the class could not be written, so the audit catches it.
  private async writeClassFileAsync(
    filePath: string,
    source: string,
    readOnly: boolean,
  ): Promise<boolean> {
    try {
      await fs.promises.writeFile(filePath, source, 'utf-8');
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'EACCES' || code === 'EPERM') {
        try {
          await fs.promises.chmod(filePath, 0o644);
          await fs.promises.writeFile(filePath, source, 'utf-8');
        } catch (e2) {
          this.log(
            `Failed to write ${path.basename(filePath)}: ${e2 instanceof Error ? e2.message : String(e2)}`,
          );
          return false;
        }
      } else {
        this.log(
          `Failed to write ${path.basename(filePath)}: ${e instanceof Error ? e.message : String(e)}`,
        );
        return false;
      }
    }
    if (readOnly) {
      try {
        await fs.promises.chmod(filePath, 0o444);
      } catch {
        /* best effort — a writable mirror file is still usable */
      }
    }
    return true;
  }

  private async deleteClassFileAsync(filePath: string): Promise<void> {
    try {
      await fs.promises.unlink(filePath);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return; // already gone
      if (code === 'EACCES' || code === 'EPERM') {
        try {
          await fs.promises.chmod(filePath, 0o644);
          await fs.promises.unlink(filePath);
        } catch {
          /* ignore */
        }
      }
    }
  }

  private deleteClassFile(dir: string, className: string): void {
    const filePath = path.join(dir, `${className}.gs`);
    if (!fs.existsSync(filePath)) return;
    try {
      fs.chmodSync(filePath, 0o644);
      fs.unlinkSync(filePath);
    } catch {
      /* ignore */
    }
  }

  private removeStaleDictDirs(sessionRoot: string, currentDirs: Set<string>): void {
    if (!fs.existsSync(sessionRoot)) return;
    for (const entry of fs.readdirSync(sessionRoot)) {
      const full = path.join(sessionRoot, entry);
      let isDir: boolean;
      try {
        isDir = fs.statSync(full).isDirectory();
      } catch {
        continue;
      }
      if (!isDir || currentDirs.has(full)) continue;
      try {
        fs.rmSync(full, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }

  private reportError(e: unknown, silent: boolean): void {
    const msg = e instanceof Error ? e.message : String(e);
    this.log(`Sync error: ${msg}`);
    if (!silent) vscode.window.showErrorMessage(`GemStone class sync failed: ${msg}`);
  }

  dispose(): void {
    for (const timer of this.refreshTimers.values()) clearTimeout(timer);
    this.refreshTimers.clear();
    for (const id of [...this.assignedRoots.keys()]) this.releaseSession(id);
    this.logChannel?.dispose();
  }
}

/** A sync request not sent, or refused, because another call holds the session. */
class GaveWayToUser extends Error {}

/** Whether any call holds the session: the user's, or one of Jasper's own reads. */
function sessionHeld(session: ActiveSession): boolean {
  return isRunning(session) || session.isBusy();
}

/**
 * A non-blocking executor for the sync that gives way to the user's calls. It sends nothing
 * while one holds the session, since the runner would refuse it and tell the user a run is in
 * progress, and it turns a busy refusal into {@link GaveWayToUser}, so the sync runs again later
 * rather than failing.
 */
function yieldingExecutor(
  session: ActiveSession,
  onStart?: (cancel: () => void) => void,
  stopWhileWaitingForSession?: AbortSignal,
): (label: string, code: string, maxBytes: number) => Promise<string> {
  const run = boundLimitExecutorAsync(session, onStart, stopWhileWaitingForSession);
  return async (label: string, code: string, maxBytes: number) => {
    if (!queuedReadHolds(session) && sessionHeld(session)) throw new GaveWayToUser();
    try {
      return await run(label, code, maxBytes);
    } catch (e) {
      throw isBusyRefusal(e) ? new GaveWayToUser() : e;
    }
  };
}

/**
 * A non-blocking executor for one sync. The notification's Cancel stops the call running on the
 * stone, or one still waiting for the session, and no request starts after it. Once the sync is
 * over, cancelling does nothing, so the listener needn't be removed; VS Code drops it with the
 * token when the notification closes.
 *
 * `wasStopped` answers whether a request failed because the sync was stopped, by its Cancel or
 * by anything else that stops calls (a logout), after waiting for the stopped call to let go of
 * the session: a save queued behind the sync would otherwise be refused as busy.
 */
export function stoppableSyncExecutor(session: ActiveSession, token: vscode.CancellationToken) {
  let cancelRunning: (() => void) | undefined;
  const beforeStart = new AbortController();
  token.onCancellationRequested(() => {
    beforeStart.abort();
    cancelRunning?.();
  });
  const run = yieldingExecutor(
    session,
    (cancel) => {
      cancelRunning = cancel;
    },
    beforeStart.signal,
  );
  return {
    exec: (label: string, code: string, maxBytes: number): Promise<string> =>
      token.isCancellationRequested
        ? Promise.reject(new NbCancelledError())
        : run(label, code, maxBytes),
    wasStopped: async (e: unknown): Promise<boolean> => {
      if (!token.isCancellationRequested && !(e instanceof NbCancelledError)) return false;
      await stoppedRunLetGo(session);
      return true;
    },
  };
}

function openMirrorFolderSetting(): void {
  void vscode.commands.executeCommand('workbench.action.openSettings', 'gemstone.mirrorFolder');
}

interface OwnerFile {
  raw: string;
  /** Undefined when the file can't be parsed. */
  record?: OwnerRecord;
}

/** Undefined when there is no record; `{ raw: '' }` when it can't be read. */
function readOwner(dir: string): OwnerFile | undefined {
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(dir, OWNER_FILE), 'utf-8');
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : { raw: '' };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<OwnerRecord>;
    if (typeof parsed.pid === 'number' && typeof parsed.host === 'string') {
      return {
        raw,
        record: {
          pid: parsed.pid,
          host: parsed.host,
          sessionId: Number(parsed.sessionId),
          boot: typeof parsed.boot === 'number' ? parsed.boot : undefined,
        },
      };
    }
  } catch {
    /* fall through */
  }
  return { raw };
}

// The boot time is derived from the wall clock, so a clock correction moves it a
// little; a gap smaller than this is the same boot. A reboot moves it by at least
// the previous boot's uptime.
const SAME_BOOT_TOLERANCE_MS = 5 * 60 * 1000;

function machineBootTime(): number {
  return Date.now() - os.uptime() * 1000;
}

// A record we can't read, or one from another machine (whose process we can't
// probe), counts as held: the cost is a spare `_N` folder, never a shared one.
// The host name, not vscode.env.machineId, says which machine: the ID lives in
// VS Code's user-data folder, which a home directory shared over NFS shares too,
// so two machines would each take the other's records for their own.
function heldByAnotherProcess({ record }: OwnerFile): boolean {
  if (!record || record.host !== os.hostname()) return true;
  if (record.pid === process.pid) return false;
  // Left before this machine last started, so its pid proves nothing: see OwnerRecord.boot.
  if (
    record.boot !== undefined &&
    Math.abs(record.boot - machineBootTime()) > SAME_BOOT_TOLERANCE_MS
  ) {
    return false;
  }
  return isPidAlive(record.pid);
}

/**
 * Claim `dir` for this session unless another live process holds it. Exported for
 * tests; `beforeWrite` lets a test act as another window between the check and the write.
 */
export function claimSlot(dir: string, sessionId: number, beforeWrite?: () => void): boolean {
  const owner = readOwner(dir);
  if (owner !== undefined && heldByAnotherProcess(owner)) return false;
  beforeWrite?.();
  if (owner !== undefined && !moveStaleRecordAside(dir, owner.raw)) return false;
  return writeOwner(dir, sessionId);
}

// Two windows taking over the same dead holder's record: a rename succeeds for
// only one of them, and a record that changed since it was read is put back.
function moveStaleRecordAside(dir: string, staleRaw: string): boolean {
  const record = path.join(dir, OWNER_FILE);
  const aside = `${record}.${process.pid}.stale`;
  try {
    fs.renameSync(record, aside);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT';
  }
  let movedRaw = '';
  try {
    movedRaw = fs.readFileSync(aside, 'utf-8');
  } catch {
    /* treat as changed */
  }
  if (movedRaw !== staleRaw) {
    try {
      fs.linkSync(aside, record);
    } catch {
      /* someone has written a newer record already */
    }
  }
  try {
    fs.unlinkSync(aside);
  } catch {
    /* already gone */
  }
  return movedRaw === staleRaw;
}

/**
 * Record this process as holding `dir`, failing if a record already exists. Written
 * under a temporary name and linked into place, so no reader sees it half-written.
 * Exported for tests, which pass a `link` that refuses.
 */
export function writeOwner(
  dir: string,
  sessionId: number,
  link: (from: string, to: string) => void = fs.linkSync,
): boolean {
  const record: OwnerRecord = {
    pid: process.pid,
    host: os.hostname(),
    sessionId,
    boot: machineBootTime(),
  };
  const json = JSON.stringify(record);
  const target = path.join(dir, OWNER_FILE);
  const temp = `${target}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(temp, json, 'utf-8');
    try {
      link(temp, target);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
      // No hard links here (exFAT, FAT, some SMB or FUSE mounts): an exclusive
      // create still claims, at the cost of a moment where the record is partial.
      fs.writeFileSync(target, json, { encoding: 'utf-8', flag: 'wx' });
    }
    return true;
  } catch {
    return false;
  } finally {
    try {
      fs.unlinkSync(temp);
    } catch {
      /* never written */
    }
  }
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

// Run `fn` over `items` with at most `limit` promises in flight at once.
async function runPool<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      await fn(items[next++]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
}

// Re-exported so callers/tests can reference the ref shape without reaching into
// the sync internals.
export type { ClassRef };

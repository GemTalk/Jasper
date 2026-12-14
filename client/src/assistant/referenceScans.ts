/**
 * Show References and Show Path to Root for an object the user already has, such as an
 * Inspector's row: the scan, a confirmation in place of the stone's refusal when there is
 * uncommitted work, and the same graph tab the Assistant opens.
 */
import * as vscode from 'vscode';
import type { ActiveSession } from '../activeSession';
import { NbCancelledError } from '../nbRunner';
import type { NbQueryExecutor } from '../queries/types';
import { committedAmong } from '../basicInspector/queries/inspectorEditQueries';
import { answerChart, type AnswerData, type Chart, type InspectWhat } from './answerFormats';
import {
  pathToRoot,
  REFERRER_COLLECTION_LIMIT,
  referrerCollection,
  referrers,
} from './queries/referrers';

export type ReferenceScan = 'references' | 'rootPath';

export interface ReferenceScanDeps {
  /** Runs the scan without blocking, queued behind the session's other reads. */
  executor(session: ActiveSession): NbQueryExecutor;
  /** The extension's own Commit; answers whether it landed. */
  commit(session: ActiveSession): Promise<boolean>;
  /** The extension's own Abort, the discard already confirmed here. */
  abort(session: ActiveSession): Promise<void>;
  /** Whether `oop` is an immediate (a SmallInteger, a Character, nil), stored in each slot that
   *  holds it rather than as an object of its own. */
  isImmediate(session: ActiveSession, oop: bigint): boolean;
  /** The object's class name and printString, for the graph's box for it. */
  describe(
    session: ActiveSession,
    oop: bigint,
  ): Promise<{ className: string; printString: string }>;
  /** Bring Jasper's views up to the view the scan's own abort moved the session to. Called after
   *  every scan, even one that failed or was cancelled, since the abort may already have run. */
  afterScan(session: ActiveSession): Promise<void>;
  /** Open the graph in an editor tab, naming the session it came from. `subject` tells apart
   *  graphs of two objects that print alike, so each keeps a tab of its own. */
  show(chart: Chart, session: ActiveSession, subject: string): void;
}

type Runner = (
  session: ActiveSession,
  scan: ReferenceScan,
  oop: bigint,
  label: string,
) => Promise<void>;

let runner: Runner | undefined;

/** The extension registers the scan here, where the graph tabs live, for the Inspectors to reach. */
export function setReferenceScanRunner(r: Runner | undefined): void {
  runner = r;
}

/** Show References or Show Path to Root, from an Inspector. */
export async function runReferenceScan(
  session: ActiveSession,
  scan: ReferenceScan,
  oop: bigint,
  label: string,
): Promise<void> {
  await runner?.(session, scan, oop, label);
}

/**
 * After a scan, `refresh` Jasper's views if the scan's own abort moved the session to a newer
 * view. A scan GemStone refused for uncommitted work moved nothing. The check waits behind the
 * scan in the session's queue, so a cancelled scan has let go first; an answer that is not a
 * clear "nothing uncommitted" refreshes nothing, rather than re-read a session still busy.
 */
export async function refreshIfScanMoved(
  execute: NbQueryExecutor,
  refresh: () => Promise<void>,
): Promise<void> {
  let needsCommit: string;
  try {
    needsCommit = (await execute('System needsCommit printString')).trim();
  } catch {
    return;
  }
  if (needsCommit === 'false') await refresh();
}

export const COMMIT_AND_SCAN = 'Commit and Scan';
export const ABORT_AND_SCAN = 'Abort and Scan';

const LABEL_LIMIT = 40;

function shortLabel(label: string): string {
  return label.length > LABEL_LIMIT ? `${label.slice(0, LABEL_LIMIT)}...` : label;
}

export function scanTitle(scan: ReferenceScan, label: string): string {
  return scan === 'references'
    ? `References to ${shortLabel(label)}`
    : `Path from Root to ${shortLabel(label)}`;
}

/** Run `scan` on the object at `oop` and show its graph, or say why there is none. */
export async function showReferenceScan(
  deps: ReferenceScanDeps,
  session: ActiveSession,
  scan: ReferenceScan,
  oop: bigint,
  label: string,
): Promise<void> {
  if (deps.isImmediate(session, oop)) {
    void vscode.window.showInformationMessage(
      `${shortLabel(label)} is a value such as a number or nil, held in each slot that uses it ` +
        'rather than as an object of its own, so nothing refers to it.',
    );
    return;
  }
  const execute = deps.executor(session);
  try {
    let shown = await scanAndShow(deps, session, execute, scan, oop, label);
    if (shown !== 'needsCommit') return;
    if (!(await madeClean(deps, session, execute, scan, oop, label))) return;
    shown = await scanAndShow(deps, session, execute, scan, oop, label);
    if (shown === 'needsCommit') {
      void vscode.window.showWarningMessage(
        'Nothing was scanned: the session still has uncommitted changes.',
      );
    }
  } catch (e) {
    if (e instanceof NbCancelledError) return;
    void vscode.window.showErrorMessage(
      `Could not scan the repository: ${e instanceof Error ? e.message : String(e)}`,
    );
  } finally {
    await deps.afterScan(session);
  }
}

async function scanAndShow(
  deps: ReferenceScanDeps,
  session: ActiveSession,
  execute: NbQueryExecutor,
  scan: ReferenceScan,
  oop: bigint,
  label: string,
): Promise<'shown' | 'needsCommit'> {
  const title = scanTitle(scan, label);
  let data: AnswerData;
  if (scan === 'references') {
    const result = await referrers(execute, oop);
    if (result.kind === 'needsCommit') return 'needsCommit';
    if (result.kind === 'unavailable') throw new Error(result.reason);
    if (result.groups.length === 0) {
      void vscode.window.showInformationMessage(
        `Nothing in the repository points at ${shortLabel(label)}.`,
      );
      return 'shown';
    }
    data = {
      kind: 'references',
      title,
      sessionId: session.id,
      target: { oop: oop.toString(), ...(await deps.describe(session, oop)) },
      groups: result.groups,
      scanMillis: result.scanMillis,
    };
  } else {
    const result = await pathToRoot(execute, oop);
    if (result.kind === 'needsCommit') return 'needsCommit';
    if (result.kind === 'unavailable') throw new Error(result.reason);
    if (result.kind === 'unreachable') {
      void vscode.window.showInformationMessage(
        `No root reaches ${shortLabel(label)}: it is garbage and will be collected, or it is ` +
          'new and not yet committed. Objects Jasper has inspected in this session stay alive ' +
          'until it logs out, even so.',
      );
      return 'shown';
    }
    data = { kind: 'rootPath', title, sessionId: session.id, steps: result.steps };
  }
  const chart = answerChart(data, scan === 'references' ? 'referenceGraph' : 'rootPath');
  if (chart) deps.show(chart, session, `${scan} ${session.id} ${oop}`);
  return 'shown';
}

/**
 * The scan aborts the session, so GemStone refuses it while there is uncommitted work. Rather
 * than refuse too, offer to commit or abort first. An object not yet committed would be
 * discarded by the abort, and the scan sees only committed objects, so then only Commit is
 * offered. Answers whether the session is now clean.
 */
async function madeClean(
  deps: ReferenceScanDeps,
  session: ActiveSession,
  execute: NbQueryExecutor,
  scan: ReferenceScan,
  oop: bigint,
  label: string,
): Promise<boolean> {
  const isNew = (await committedAmong(execute, [oop])).length === 0;
  const what = scan === 'references' ? 'Finding what points at' : 'Finding why';
  const choice = await vscode.window.showWarningMessage(
    `${what} ${shortLabel(label)} scans the repository, which aborts the session. You have ` +
      'uncommitted changes.',
    {
      modal: true,
      detail: isNew
        ? 'The object itself is not committed yet: aborting would discard it, and the scan ' +
          'sees only committed objects. Commit first to scan for it.'
        : 'Commit them, or abort to discard them, and then scan.',
    },
    ...(isNew ? [COMMIT_AND_SCAN] : [COMMIT_AND_SCAN, ABORT_AND_SCAN]),
  );
  if (choice === COMMIT_AND_SCAN) return await deps.commit(session);
  if (choice === ABORT_AND_SCAN) {
    await deps.abort(session);
    return true;
  }
  return false;
}

export interface GraphInspectDeps {
  /** Runs the scan that gathers a class's referring objects, as for the graph itself. */
  executor(session: ActiveSession): NbQueryExecutor;
  afterScan(session: ActiveSession): Promise<void>;
  /** Focus an Inspector already open on `oop`, or open one. */
  inspect(session: ActiveSession, oop: bigint, label: string): void;
  /** Focus an Inspector already open on `oop`; answers whether there was one. */
  reveal(session: ActiveSession, oop: bigint): boolean;
}

// The array each class box gathered, by session, object and class: clicking the box again
// brings back its Inspector rather than scanning the repository for another copy.
const gathered = new Map<string, bigint>();

/** Inspect what a reference graph's box stands for: its one object, or the objects of its class
 *  that point at the object asked about, which takes a scan. */
export async function inspectFromGraph(
  deps: GraphInspectDeps,
  session: ActiveSession,
  what: InspectWhat,
  label: string,
): Promise<void> {
  if ('oop' in what) {
    deps.inspect(session, BigInt(what.oop), label);
    return;
  }
  const key = `${session.id} ${what.targetOop} ${what.classOop}`;
  const before = gathered.get(key);
  if (before !== undefined && deps.reveal(session, before)) return;
  let found;
  try {
    found = await referrerCollection(
      deps.executor(session),
      BigInt(what.targetOop),
      BigInt(what.classOop),
    );
  } catch (e) {
    if (e instanceof NbCancelledError) return;
    throw e;
  } finally {
    await deps.afterScan(session);
  }
  if (found.kind === 'needsCommit') {
    void vscode.window.showWarningMessage(
      'Commit or abort first: finding these objects scans the repository, which aborts ' +
        'the session, so GemStone will not do it while there are uncommitted changes.',
    );
    return;
  }
  if (found.kind === 'unavailable') throw new Error(found.reason);
  gathered.set(key, BigInt(found.oop));
  const shown = Math.min(found.total, REFERRER_COLLECTION_LIMIT);
  const of = shown < found.total ? `the first ${shown} of ${found.total}` : `${found.total}`;
  deps.inspect(session, BigInt(found.oop), `${label}: ${of} that point at it`);
}

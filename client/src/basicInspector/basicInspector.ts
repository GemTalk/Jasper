/**
 * The basic tabbed Inspector — a webview panel that presents an object as tabs,
 * in the Enhanced Inspector's idiom, but built entirely on GCI primitives and
 * kernel sends so it needs **no server-side support installed**.
 *
 * This is what a session gets when the Enhanced Inspector is out of reach: its
 * payload isn't installed, or the stone is below the payload's 3.7.5 floor. Both
 * inspectors are editor-tab webviews driving the same miller-column strip
 * (`webview/millerColumns.js`), so which one a session routes to
 * (see `inspectRouter.ts`) is not something a user has to think about.
 *
 * Every read is in `queries/basicInspectorQueries.ts`, which documents the
 * no-server-support constraints the doits are written under. Every change to
 * an object is in `queries/inspectorEditQueries.ts`, one non-blocking call
 * each. The evaluation pane goes through the kernel sends in `debugQueries.ts`.
 */
import * as vscode from 'vscode';
import { SessionPanelTitle } from '../activeSessionDisplay';
import { EvalMode } from '../evaluateMode';
import * as crypto from 'crypto';
import { ActiveSession } from '../sessionManager';
import * as debug from '../debugger/debugQueries';
import * as pins from '../exportSetPins';
import { ColumnBookmarks, toggleColumnBookmark } from '../bookmarks/columnBookmarksHost';
import { BOOKMARK_FILLED_SVG, BOOKMARK_OUTLINE_SVG } from '../bookmarks/bookmarkIcons';
import {
  announceWriteLanded,
  autoCommitAfterWrite,
  autoCommitAfterWriteNb,
  type AutoCommitOutcome,
} from '../autoCommit/autoCommitRunner';
import { getAutoCommitStatus } from '../autoCommit/autoCommitState';
import {
  executeFetchString,
  orderedEditNbQueryExecutorUsing,
  queuedNbQueryExecutorUsing,
} from '../browserQueries';
import { logError } from '../gciLog';
import { GciLibraryError, SESSION_BUSY_MESSAGE } from '../gciLibraryError';
import { GCI_ERR_OP_IN_PROGRESS } from '../gciConstants';
import { QueryExecutor } from '../queries/types';
import { readWebviewScript } from '../webviewAssets';
import {
  PAGE_SIZE,
  ObjectHeader,
  InspectorRow,
  fetchObjectHeader,
  fetchObjectHeaderAsync,
  fetchSlots,
  fetchItems,
  fetchEntries,
  fetchBytes,
  fetchObjectMeta,
  fetchMethodSource,
  fetchBrowseLocation,
} from './queries/basicInspectorQueries';
import * as edits from './queries/inspectorEditQueries';
import { EditResult, SlotKind, SlotRef } from './queries/inspectorEditQueries';
import { openLiveFilterBox, LiveFilterBox } from '../liveFilterBox';
import { filterRegExp } from '../explorerFilter';
import { SessionPanelRegistry } from '../sessionPanelRegistry';
import { SYMBOLS } from '../symbolGuide/symbolGuide';
import { runReferenceScan, type ReferenceScan } from '../assistant/referenceScans';
import { messageOf } from '../messageOf';

// All four webview scripts are read at runtime and injected as <script> tags —
// they are NOT compiled into the bundle (see webviewAssets.ts, and the `!` lines
// in .vscodeignore that keep them in the package).
// The evaluate tab's keys and expression history, shared with the debugger's
// evaluate pane so the same gesture cannot mean two things (see
// client/src/webview/evaluatePane.js). basicInspectorView.js wires its tab
// through the global this registers, so it has to be injected first.
const evaluatePaneJs = readWebviewScript('evaluatePane.js', 'webview');
const millerColumnsJs = readWebviewScript('millerColumns.js', 'webview');
const columnBookmarksJs = readWebviewScript('columnBookmarks.js', 'webview');
const basicInspectorViewJs = readWebviewScript('basicInspectorView.js', 'basicInspector');

/** Preferred starting width of a column; it grows to fill spare space. */
const DEFAULT_COLUMN_WIDTH = 340;
/** Below this a column stops shrinking and the strip scrolls instead. */
const MIN_COLUMN_WIDTH = 280;

/**
 * How many pages one "Load all" click reads before stopping and leaving the rest
 * for the next click, when the user hasn't said otherwise. See
 * {@link BasicInspector.readPages}, and `gemstone.inspector.loadAllPageLimit`,
 * which is what a user who wants to read more per click raises.
 */
const LOAD_ALL_MAX_PAGES = 50;

/**
 * Settings the webview may ask to open, by exact id. The panel renders these as
 * links in the notes that name them; anything else arriving under `openSetting`
 * is ignored rather than passed to `workbench.action.openSettings`, whose
 * argument is a search query and not an identifier.
 */
const OPENABLE_SETTINGS = ['gemstone.inspector.loadAllPageLimit'];

/**
 * The user's ceiling for one "Load all", in pages. Read per request rather than
 * latched, so changing the setting takes effect on the next click.
 */
function loadAllPageLimit(): number {
  const configured = vscode.workspace
    .getConfiguration('gemstone')
    .get<number>('inspector.loadAllPageLimit', LOAD_ALL_MAX_PAGES);
  return Number.isFinite(configured) && configured >= 1
    ? Math.floor(configured)
    : LOAD_ALL_MAX_PAGES;
}

/** Which tab's data is being asked for. */
type TabName = 'slots' | 'items' | 'entries' | 'bytes' | 'meta' | 'print';

type PageReader<T> = (exec: QueryExecutor, oop: bigint, from: number, count: number) => T[];

/**
 * A tab read a page at a time, and how. A tab of rows names the slot kind they
 * revert as; Bytes have none, and post as `bytes`, not `rows`.
 */
type PagedTab =
  | { pageSize: number; read: PageReader<InspectorRow>; revertKind: SlotKind }
  | { pageSize: number; read: PageReader<number> };

const PAGED_TABS: Partial<Record<TabName, PagedTab>> = {
  items: { pageSize: PAGE_SIZE, read: fetchItems, revertKind: 'indexed' },
  entries: { pageSize: PAGE_SIZE, read: fetchEntries, revertKind: 'entry' },
  bytes: { pageSize: PAGE_SIZE * 4, read: fetchBytes },
};

/** A SessionTemps key unique to each panel, for what it keeps alive on the stone. */
let nextHoldId = 1;

/** One row a Remove takes out. */
interface RowToRemove {
  index: number;
  rowOop?: string;
  keyOop?: string;
  /** A dynamic instance variable's name. */
  name?: string;
  /**
   * What the confirmation calls the row: `element 2 (42)`, a value, `key #a`,
   * `dynamic instance variable color`.
   */
  description: string;
}

/** How Remove takes rows out: by position, the elements themselves, by key, or by name. */
type RemoveBy = 'index' | 'element' | 'key' | 'dynamic';

/** An element the user added, and the position it sits at now: 0 in a collection with no positions. */
interface AddedElement {
  oop: bigint;
  position: number;
}

/** Where a write's answer goes: its column, and the id the page gave the write, echoed back. */
interface ReplyTo {
  columnId: number;
  requestId?: number;
}

const replyFields = (to: ReplyTo) => ({
  columnId: to.columnId,
  ...(to.requestId === undefined ? {} : { requestId: to.requestId }),
});

/** A dynamic instance variable is written and removed by name, so a request without one is refused. */
const NO_DYNAMIC_NAME = { ok: false as const, error: 'No dynamic instance variable was named.' };

/** What a confirmation calls several of the rows a remove takes out. */
const REMOVED_THINGS: Record<RemoveBy, string> = {
  index: 'elements',
  element: 'elements',
  key: 'keys',
  dynamic: 'dynamic instance variables',
};

/** How many rows a remove confirmation lists before saying how many more. */
const REMOVE_LIST_LIMIT = 5;

type BasicInspectorMessage =
  | { command: 'ready' }
  /** Open VS Code's filter box for a tab, starting from the filter it has in force. */
  | { command: 'openFilter'; columnId: number; tab: TabName; filter?: string }
  | { command: 'filterCleared'; columnId: number; tab: TabName }
  /** A row was used while filtered: keep the filter, closing its box. */
  | { command: 'keepFilter' }
  | {
      command: 'fetchTab';
      columnId: number;
      oop: string;
      tab: TabName;
      from: number;
      /** Keep reading pages to the end of the tab, rather than taking just one. */
      all?: boolean;
      /**
       * Keep reading pages until at least this many rows are in hand. A refetch
       * after a write sends the count the tab already had, so a tab the user
       * had paged past the first page comes back the same length.
       */
      through?: number;
    }
  | { command: 'inspectRow'; sourceColumnId: number; oop: string; label: string }
  | {
      command: 'diveHere';
      columnId: number;
      oop: string;
      label: string;
      /**
       * Whether this dive should be recorded in the column's history. False for
       * a Back/Forward step, which is walking that history already. The host
       * doesn't interpret it — it echoes it back so the webview, which owns the
       * history, can tell the two apart.
       */
      remember: boolean;
    }
  | {
      command: 'evaluate';
      columnId: number;
      oop: string;
      expression: string;
      mode: EvalMode;
    }
  | {
      command: 'setSlot';
      columnId: number;
      requestId?: number;
      oop: string;
      kind: SlotKind;
      index: number;
      keyOop?: string;
      name?: string;
      expression: string;
    }
  | {
      command: 'revertSlot';
      columnId: number;
      requestId?: number;
      oop: string;
      kind: SlotKind;
      index: number;
      keyOop?: string;
      name?: string;
    }
  | {
      command: 'addElement';
      columnId: number;
      requestId?: number;
      oop: string;
      expression: string;
    }
  | {
      command: 'addEntry';
      columnId: number;
      requestId?: number;
      oop: string;
      keyExpression: string;
      valueExpression: string;
    }
  | {
      command: 'removeRow';
      columnId: number;
      requestId?: number;
      oop: string;
      by: RemoveBy;
      /** The rows selected, removed in one call. */
      rows: RowToRemove[];
      /** The object's class name, for the confirmation. */
      from: string;
      /** The object has been committed, so an abort would put it back. */
      committed?: boolean;
    }
  | {
      command: 'rereadColumns';
      columns: { columnId: number; oop: string; tab: string; through: number }[];
    }
  | {
      command: 'revertAdd';
      columnId: number;
      requestId?: number;
      oop: string;
      rowOop?: string;
      index?: number;
      keyOop?: string;
    }
  | {
      command: 'fetchMethodSource';
      columnId: number;
      oop: string;
      selector: string;
      isClassSide: boolean;
    }
  | { command: 'browseClass'; oop: string }
  | { command: 'referenceScan'; scan: ReferenceScan; oop: string; label: string }
  | { command: 'browseMethod'; oop: string; selector: string; isMeta: boolean }
  | { command: 'copyText'; text: string; what: string }
  | { command: 'openSetting'; id: string }
  | { command: 'setTitle'; title: string }
  | { command: 'toggleBookmark'; oop: string; label: string }
  | { command: 'closePanel' };

export class BasicInspector {
  private static panels = new SessionPanelRegistry<BasicInspector>();
  private readonly panel: vscode.WebviewPanel;
  private readonly sessionId: number;
  private disposables: vscode.Disposable[] = [];
  private disposed = false;
  /** Print tab fetches still holding the session; see {@link dispose}. */
  private printsInFlight = 0;
  // Titles go through this, never `panel.title`, so they keep the session tag.
  private readonly title: SessionPanelTitle;
  /** Monotonic id handed to each miller column; the root column is 0. */
  private nextColumnId = 1;

  /** Writes still holding the session; see {@link dispose}. */
  private writesInFlight = 0;

  /** The filter in force on each tab, keyed `${columnId}:${tab}`; the webview applies it. */
  private readonly filters = new Map<string, string>();
  private openFilterBox?: LiveFilterBox;

  /**
   * Slots the user has edited, keyed by {@link slotKey}: the OOP the slot held
   * before its FIRST edit, so revert always restores the original rather than
   * the previous edit. Mirrors the debugger's variable-revert bookkeeping.
   */
  private undoOriginals = new Map<string, bigint>();
  /** Slots still holding an edited value — drives the revert affordance. */
  private undoDirty = new Set<string>();
  /**
   * What each collection has had added, by the collection's OOP: the elements,
   * each with the position it sits at (0 where there are none), and a
   * dictionary's new keys. Each offers a revert on its row until it is taken
   * back or removed. The position is what tells an added `1` from a `1` that
   * was already there.
   */
  private added = new Map<string, { elements: AddedElement[]; keys: bigint[] }>();
  /**
   * The SessionTemps slot where the stone keeps alive every original and every
   * added object a revert needs, and every object a column was opened on, so
   * none can be collected and its OOP reused for a different object. Dropped
   * when the panel closes.
   */
  private readonly holdIn = `JasperInspectorHeld${nextHoldId++}`;
  /** Something has been put in {@link holdIn}. */
  private holding = false;
  /**
   * This panel holds a claim on its root object in the session's export set,
   * where Inspect It's answer arrives; see {@link claimRoot}.
   */
  private rootClaimed = false;
  /** Stops waiting for the session to free up, set while a release waits for it. */
  private stopWaitingForFree: (() => void) | undefined;

  static create(session: ActiveSession, oop: bigint, label: string): BasicInspector {
    const panel = vscode.window.createWebviewPanel(
      'gemstoneBasicInspector',
      'Inspector',
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] },
    );
    const inspector = new BasicInspector(panel, session, oop, label);
    inspector.claimRoot();
    BasicInspector.panels.add(session.id, inspector);
    return inspector;
  }

  /**
   * Close this inspector's panel. Used by an owner (e.g. the debugger that
   * opened it) to tear it down; disposing the panel fires onDidDispose →
   * `dispose()`, which takes it out of the session's registry.
   */
  close(): void {
    this.panel.dispose();
  }

  /**
   * Focus the panel this session already has open on `label`, if there is one,
   * and answer whether it took focus.
   *
   * Inspecting the same global twice from the Explorer's Globals view should
   * land on the panel it already opened rather than stacking up editor tabs for
   * one object — what the classic Inspector tree did by revealing the root it
   * already had for that label. Only that command asks: an Inspect It in a
   * workspace opens a panel of its own every time, as it always has, since two
   * inspectors on one object are a reasonable thing to want side by side.
   *
   * Keyed by the label the panel was OPENED with, exactly as the tree keyed its
   * roots. A column that has since been dived elsewhere still answers to the
   * name it opened under, which is the same bargain the tree struck.
   */
  static revealExisting(session: ActiveSession, label: string): boolean {
    for (const inspector of BasicInspector.panels.of(session.id)) {
      if (inspector.rootLabel === label) {
        inspector.panel.reveal();
        return true;
      }
    }
    return false;
  }

  /**
   * Focus the panel this session already has open on the object at `oop`, if there is one, and
   * answer whether it took focus. A reference graph asks, so clicking a box again lands on the
   * Inspector it opened rather than stacking up another.
   */
  static revealRoot(session: ActiveSession, oop: bigint): boolean {
    for (const inspector of BasicInspector.panels.of(session.id)) {
      if (inspector.rootOop === oop) {
        inspector.panel.reveal();
        return true;
      }
    }
    return false;
  }

  /**
   * Bring every Inspector on a session in line with a transaction view that was
   * just replaced: an abort, a transaction-mode switch, a begin. An abort puts
   * committed objects back, so the reverts recorded on them no longer describe
   * them; and any column may now show stale contents, so every column is read
   * again whether or not anything was edited.
   */
  static async refreshForSession(sessionId: number): Promise<void> {
    await Promise.all(
      BasicInspector.panels.of(sessionId).map((inspector) => inspector.afterViewReplaced()),
    );
  }

  static disposeForSession(sessionId: number): void {
    BasicInspector.panels.closeAll(sessionId);
  }

  private constructor(
    panel: vscode.WebviewPanel,
    private readonly session: ActiveSession,
    private readonly rootOop: bigint,
    private readonly rootLabel: string,
  ) {
    this.panel = panel;
    this.sessionId = session.id;
    this.title = new SessionPanelTitle(panel, session.id, 'Inspector');
    this.disposables.push(this.title);
    this.panel.webview.html = this.getHtml();
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.panel.webview.onDidReceiveMessage(
      (msg: BasicInspectorMessage) => this.handleMessage(msg),
      null,
      this.disposables,
    );
    this.bookmarks = new ColumnBookmarks(this.sessionId, this.panel.webview);
    this.disposables.push(this.bookmarks);
  }

  private readonly bookmarks: ColumnBookmarks;

  private dispose(): void {
    this.disposed = true;
    this.openFilterBox?.commit();
    // A print or write still running holds the session, which would refuse the
    // release; the last one to finish releases instead.
    this.releaseWhenIdle();
    BasicInspector.panels.remove(this.sessionId, this);
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
  }

  private makeExecutor(): QueryExecutor {
    return (code: string) => executeFetchString(this.session, code);
  }

  /**
   * Runs a change to an object without blocking, showing progress past a couple of seconds. It
   * waits for earlier edits and for whatever holds the session, an Execute It included, showing
   * that it waits, with a Cancel; it is never refused for a busy session.
   */
  private editExecutor() {
    return orderedEditNbQueryExecutorUsing(this.session, 'GemStone: Changing the object…');
  }

  /**
   * Auto-commit a change that has landed, without blocking. A run holding the session refuses
   * the commit rather than having it wait in the queue ahead of the run's own commit; it is tried
   * again once the session frees.
   */
  private autoCommit(what: string): Promise<AutoCommitOutcome> {
    return autoCommitAfterWriteNb(
      this.session,
      what,
      queuedNbQueryExecutorUsing(this.session, 'GemStone: Committing…'),
    );
  }

  // ── Message dispatch ─────────────────────────────────

  private handleMessage(msg: BasicInspectorMessage): void {
    try {
      switch (msg.command) {
        case 'ready':
          this.postColumn('addRoot', 0, this.rootOop, this.rootLabel);
          this.bookmarks.tellPage();
          return;
        case 'toggleBookmark':
          toggleColumnBookmark(this.session, msg.oop, msg.label);
          return;
        case 'fetchTab':
          if (msg.tab === 'print') {
            void this.postPrintTab(msg.columnId, BigInt(msg.oop));
            return;
          }
          try {
            this.postTabData(
              msg.columnId,
              BigInt(msg.oop),
              msg.tab,
              msg.from,
              msg.all === true,
              msg.through ?? 0,
            );
          } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            logError(this.sessionId, message);
            this.postTabFailed(msg.columnId, BigInt(msg.oop), msg.tab, message);
          }
          return;
        case 'inspectRow':
          this.postColumn('addChild', this.nextColumnId++, BigInt(msg.oop), msg.label, {
            sourceColumnId: msg.sourceColumnId,
          });
          return;
        case 'diveHere':
          this.postColumn('replaceColumn', msg.columnId, BigInt(msg.oop), msg.label, {
            remember: msg.remember,
          });
          return;
        case 'evaluate':
          this.evaluate(msg.columnId, BigInt(msg.oop), msg.expression, msg.mode);
          return;
        case 'setSlot':
          void this.whileWriting(() => this.setSlot(msg));
          return;
        case 'revertSlot':
          void this.whileWriting(() => this.revertSlot(msg));
          return;
        case 'addElement':
          void this.whileWriting(() => this.addElement(msg));
          return;
        case 'addEntry':
          void this.whileWriting(() => this.addEntry(msg));
          return;
        case 'removeRow':
          void this.removeRow(msg);
          return;
        case 'rereadColumns':
          void this.rereadColumns(msg.columns);
          return;
        case 'openFilter':
          this.openFilter(msg.columnId, msg.tab, msg.filter);
          return;
        case 'filterCleared':
          this.filters.delete(`${msg.columnId}:${msg.tab}`);
          return;
        case 'keepFilter':
          this.openFilterBox?.commit();
          return;
        case 'revertAdd':
          void this.whileWriting(() => this.revertAdd(msg));
          return;
        case 'fetchMethodSource':
          this.postMethodSource(msg.columnId, BigInt(msg.oop), msg.selector, msg.isClassSide);
          return;
        case 'browseClass':
          this.browseClass(BigInt(msg.oop));
          return;
        case 'referenceScan':
          void runReferenceScan(this.session, msg.scan, BigInt(msg.oop), msg.label);
          return;
        case 'browseMethod':
          this.browseMethod(BigInt(msg.oop), msg.selector, msg.isMeta);
          return;
        case 'copyText':
          void vscode.env.clipboard.writeText(msg.text).then(() => {
            vscode.window.setStatusBarMessage(`${msg.what} copied`, 2000);
          });
          return;
        case 'openSetting':
          // The ceiling note names a setting; this is that name clicked. Only
          // this panel's own settings are reachable — the id comes off the
          // webview wire, and `workbench.action.openSettings` takes a free-text
          // query, so an unfiltered one would let the webview open Settings on
          // anything it liked.
          if (OPENABLE_SETTINGS.includes(msg.id)) {
            void vscode.commands.executeCommand('workbench.action.openSettings', msg.id);
          }
          return;
        case 'setTitle':
          this.title.setTitle(msg.title ? `Inspector: ${msg.title}` : 'Inspector');
          return;
        case 'closePanel':
          this.panel.dispose();
          return;
      }
    } catch (e: unknown) {
      logError(this.sessionId, e instanceof Error ? e.message : String(e));
    }
  }

  // ── Columns ──────────────────────────────────────────

  /**
   * Send a column's header — the cheap facts the webview needs to lay out its
   * tab bar. `kind` distinguishes a fresh root, a drilled child inserted to the
   * right, and a dive that replaces an existing column's object in place.
   */
  private postColumn(
    kind: 'addRoot' | 'addChild' | 'replaceColumn',
    columnId: number,
    oop: bigint,
    label: string,
    extra: Record<string, unknown> = {},
  ): void {
    const which = { command: kind, columnId, oop: oop.toString(), label, ...extra };
    // Held for as long as the panel is open: an object reached from a row is
    // otherwise alive only through its parent, and a removal or edit there
    // could let it be collected while its column still shows it.
    let header: ObjectHeader | null;
    try {
      header = fetchObjectHeader(this.makeExecutor(), oop, this.holdIn);
    } catch (e: unknown) {
      const failed = messageOf(e);
      logError(this.sessionId, failed);
      this.panel.webview.postMessage({ ...which, failed });
      return;
    }
    this.holding = true;
    this.panel.webview.postMessage({ ...which, header: header ?? unreadableHeader() });
  }

  /**
   * Fetch one page of one tab — or, for a "Load all", every remaining page, or
   * for a post-write refetch, back to the row count the tab already had — and
   * post the result to the column that asked.
   */
  private postTabData(
    columnId: number,
    oop: bigint,
    tab: TabName,
    from: number,
    all = false,
    through = 0,
  ): void {
    // Refused here without the "a run is still going" notice a refused read raises: the tab says
    // so itself. An edit's re-read, or an abort's, can find a queued query holding the session.
    const busy = this.busyError();
    if (busy) throw new Error(busy);
    const exec = this.makeExecutor();
    const payload: Record<string, unknown> = {
      command: 'tabData',
      columnId,
      oop: oop.toString(),
      tab,
      from,
    };
    const maxPages = loadAllPageLimit();

    const paged = PAGED_TABS[tab];
    if (paged) {
      const pages = <T>(read: PageReader<T>) =>
        this.readPages(
          from,
          paged.pageSize,
          all,
          (at, count) => read(exec, oop, at, count),
          through,
          maxPages,
        );
      if ('revertKind' in paged) {
        const read = pages(paged.read);
        payload.rows = this.stampRevertible(oop, read.rows, paged.revertKind);
        payload.stoppedAtLimit = read.stoppedAtLimit;
      } else {
        const read = pages(paged.read);
        payload.bytes = read.rows;
        payload.stoppedAtLimit = read.stoppedAtLimit;
      }
      // With stoppedAtLimit, lets the toolbar explain a Load all that stopped short of "all".
      payload.loadAllRows = maxPages * paged.pageSize;
    } else if (tab === 'slots') {
      payload.rows = this.stampRevertible(oop, fetchSlots(exec, oop), 'instvar');
    } else if (tab === 'meta') {
      payload.meta = fetchObjectMeta(exec, oop);
    }
    this.panel.webview.postMessage(payload);
  }

  /**
   * The Print tab: the object's printString up to the cap, fetched without
   * blocking, so it has its own path rather than a case in {@link postTabData}.
   * The panel may have closed while the gem printed.
   */
  private async postPrintTab(columnId: number, oop: bigint): Promise<void> {
    this.printsInFlight++;
    let full;
    try {
      full = await debug.fetchFullPrintString(this.session, oop);
    } finally {
      this.printsInFlight--;
      this.releaseWhenIdle();
    }
    if (this.disposed) return;
    if ('error' in full) {
      this.postTabFailed(columnId, oop, 'print', full.error);
      return;
    }
    this.panel.webview.postMessage({
      command: 'tabData',
      columnId,
      oop: oop.toString(),
      tab: 'print',
      from: 1,
      text: full.text,
      cutShortAt: full.cutShortAt,
    });
  }

  /** A method's source for the Meta tab, or word that the read failed, which the column must not keep. */
  private postMethodSource(
    columnId: number,
    oop: bigint,
    selector: string,
    isClassSide: boolean,
  ): void {
    const which = { columnId, selector, isClassSide };
    let source: string | null;
    try {
      source = fetchMethodSource(this.makeExecutor(), oop, selector, isClassSide);
    } catch (e: unknown) {
      const error = messageOf(e);
      logError(this.sessionId, error);
      this.panel.webview.postMessage({ command: 'methodSourceFailed', ...which, error });
      return;
    }
    this.panel.webview.postMessage({
      command: 'methodSource',
      ...which,
      source: source ?? '"Source unavailable."',
    });
  }

  /**
   * Tell the column a tab's read failed, typically refused because another call
   * holds the session, so it can say so and let a click on the tab try again
   * instead of showing "Loading…" for good.
   */
  private postTabFailed(columnId: number, oop: bigint, tab: TabName, error: string): void {
    this.panel.webview.postMessage({
      command: 'tabFailed',
      columnId,
      oop: oop.toString(),
      tab,
      error,
    });
  }

  /**
   * One page from a paged reader, every page left over for a "Load all", or as
   * many pages as it takes to reach `through` rows for a refetch — plus whether
   * it was the ceiling that stopped it.
   *
   * Each page is a synchronous round trip to the stone, so "Load all" cannot
   * simply loop to the end: an Array of a million elements would hold the
   * extension host — and with it the webview — for as long as the reads took,
   * and then hand the webview a million rows to lay out. It stops after
   * `maxPages` (`gemstone.inspector.loadAllPageLimit`), which leaves the tab
   * showing a remainder and its Load more / Load all still offered, so another
   * click carries on from where this one stopped — and `stoppedAtLimit` says
   * that is what happened, so the toolbar can tell the user rather than looking
   * like a Load all that quietly didn't. A short page means the end of the
   * object, and ends the loop whatever the ceiling is.
   *
   * `through` is a row count the read must reach before stopping — what a
   * refetch after a write sends so the tab comes back as long as it was. The
   * same ceiling applies: a tab grown past it over several clicks comes back
   * shorter, still with its Load more offered.
   */
  private readPages<T>(
    from: number,
    pageSize: number,
    all: boolean,
    readPage: (at: number, count: number) => T[],
    through = 0,
    maxPages = LOAD_ALL_MAX_PAGES,
  ): { rows: T[]; stoppedAtLimit: boolean } {
    const first = readPage(from, pageSize);
    // Rows still wanted after this page, counting from where the read started.
    const wanted = all ? Number.MAX_SAFE_INTEGER : through - (from - 1);
    // A short page is the end of the object; a full one that is all that was
    // asked for stopped on the ask, not on a ceiling. Either way, nothing to
    // report. (A "Load all" never takes this branch — it always wants more.)
    if (first.length < pageSize || first.length >= wanted) {
      return { rows: first, stoppedAtLimit: false };
    }
    const rows = first;
    for (let page = 1; page < maxPages; page++) {
      const next = readPage(from + rows.length, pageSize);
      rows.push(...next);
      if (next.length < pageSize) return { rows, stoppedAtLimit: false };
      if (rows.length >= wanted) return { rows, stoppedAtLimit: false };
    }
    // Ran out of pages with a full page in hand: there is more to come.
    return { rows, stoppedAtLimit: true };
  }

  // ── Editing ──────────────────────────────────────────

  /**
   * Identifies one writable slot. The object's OOP is part of the key because a
   * panel holds several objects at once, and two of them can have a slot at the
   * same index.
   */
  private slotKey(
    oop: bigint,
    kind: SlotKind,
    index: number,
    keyOop?: string,
    name?: string,
  ): string {
    const at = kind === 'entry' ? keyOop : kind === 'dynamic' ? name : index;
    return `${oop}:${kind}:${at}`;
  }

  /**
   * Mark the rows that offer a revert: a slot the user has edited, and an
   * element or key the user added.
   */
  private stampRevertible(oop: bigint, rows: InspectorRow[], kind: SlotKind): InspectorRow[] {
    const added = this.added.get(String(oop));
    if (this.undoDirty.size === 0 && !added) return rows;
    const addedElements = added?.elements ?? [];
    const addedKeys = new Set((added?.keys ?? []).map(String));
    return rows.map((row) => {
      const rowKind = row.dynamic ? 'dynamic' : kind;
      const revertible = this.undoDirty.has(
        this.slotKey(oop, rowKind, row.index, row.keyOop, row.label),
      );
      const revertsAdd =
        kind === 'entry'
          ? row.keyOop !== undefined && addedKeys.has(row.keyOop)
          : kind === 'indexed' &&
            addedElements.some(
              (e) => String(e.oop) === row.oop && (e.position === 0 || e.position === row.index),
            );
      if (!revertible && !revertsAdd) return row;
      return {
        ...row,
        ...(revertible ? { revertible: true } : {}),
        ...(revertsAdd ? { revertsAdd: true } : {}),
      };
    });
  }

  /**
   * Refuse a write while the session is mid-call. One GCI call is in flight per
   * session at a time, so a write issued now would fail deep in the binding with
   * a much less helpful message than this one.
   */
  private busyError(): string | null {
    return this.session.isBusy() ? SESSION_BUSY_MESSAGE : null;
  }

  /** Run a write, counted so a panel closing meanwhile releases only once it ends. */
  private async whileWriting(write: () => Promise<void>): Promise<void> {
    this.writesInFlight++;
    try {
      await write();
    } catch (e: unknown) {
      logError(this.sessionId, e instanceof Error ? e.message : String(e));
    } finally {
      this.writesInFlight--;
      this.releaseWhenIdle();
    }
  }

  /**
   * The slot a write names. A position also names the element the user saw there, so the stone
   * refuses the write if a run has moved it. The view lets a row be changed only once its last
   * change shows, so what the user saw is what the row holds unless something else changed it.
   */
  private slotRef(
    kind: SlotKind,
    index: number,
    keyOop?: string,
    name?: string,
    valueOop?: string,
  ): SlotRef {
    return {
      kind,
      index,
      keyOop: keyOop === undefined ? undefined : BigInt(keyOop),
      ...(kind === 'dynamic' ? { name } : {}),
      ...(kind === 'indexed' && valueOop !== undefined ? { expectOop: BigInt(valueOop) } : {}),
    };
  }

  /**
   * Evaluate the typed expression and write the slot, in one call. The value
   * the slot held is kept on the first edit only, so a revert goes back to the
   * original rather than to the previous edit.
   */
  private async setSlot(msg: {
    columnId: number;
    requestId?: number;
    oop: string;
    kind: SlotKind;
    index: number;
    keyOop?: string;
    name?: string;
    valueOop?: string;
    expression: string;
  }): Promise<void> {
    const oop = BigInt(msg.oop);
    if (msg.kind === 'dynamic' && !msg.name) {
      await this.postSlotResult(msg, oop, NO_DYNAMIC_NAME);
      return;
    }
    const key = this.slotKey(oop, msg.kind, msg.index, msg.keyOop, msg.name);
    const first = !this.undoOriginals.has(key);
    let commit: AutoCommitOutcome | undefined;
    const slot = this.slotRef(msg.kind, msg.index, msg.keyOop, msg.name, msg.valueOop);
    const result = await edits.writeSlot(
      this.editExecutor(),
      oop,
      slot,
      msg.expression,
      first ? this.holdIn : null,
    );
    if (result.ok) {
      this.holding = true;
      // Checked again: an edit of the same slot queued alongside this one may have landed first,
      // and the original is what the earlier of the two found there.
      if (!this.undoOriginals.has(key)) this.undoOriginals.set(key, result.previousOop);
      this.undoDirty.add(key);
      commit = await this.autoCommit('Inspector value edit');
    }
    await this.postSlotResult(msg, oop, result, commit);
  }

  private async revertSlot(msg: {
    columnId: number;
    requestId?: number;
    oop: string;
    kind: SlotKind;
    index: number;
    keyOop?: string;
    name?: string;
    valueOop?: string;
  }): Promise<void> {
    const oop = BigInt(msg.oop);
    if (msg.kind === 'dynamic' && !msg.name) {
      await this.postSlotResult(msg, oop, NO_DYNAMIC_NAME);
      return;
    }
    const key = this.slotKey(oop, msg.kind, msg.index, msg.keyOop, msg.name);
    const original = this.undoOriginals.get(key);
    if (original === undefined) {
      await this.postSlotResult(msg, oop, {
        ok: false,
        error: 'No original value recorded for this slot.',
      });
      return;
    }
    // The original object itself goes back — nothing is re-evaluated. It stays
    // held: the user can edit and revert the same slot again.
    let commit: AutoCommitOutcome | undefined;
    const slot = this.slotRef(msg.kind, msg.index, msg.keyOop, msg.name, msg.valueOop);
    const result = await edits.restoreSlot(this.editExecutor(), oop, slot, original);
    if (result.ok) {
      this.undoDirty.delete(key);
      commit = await this.autoCommit('Inspector value revert');
    }
    await this.postSlotResult(msg, oop, result, commit);
  }

  /**
   * A successful write leaves every printString and OOP on the tab stale — the
   * slot now points at a different object — and the object's own print with
   * them, so it carries the header, re-read, and the webview re-fetches rather
   * than patching the one row.
   */
  private async postSlotResult(
    to: ReplyTo,
    oop: bigint,
    result: EditResult,
    commit?: AutoCommitOutcome,
  ): Promise<void> {
    const header = result.ok ? await fetchObjectHeaderAsync(this.readExecutor(), oop) : null;
    if (this.disposed) return;
    this.panel.webview.postMessage({
      command: 'setSlotResult',
      ...replyFields(to),
      oop: String(oop),
      ok: result.ok,
      error: result.ok ? undefined : result.error,
      header: header ?? undefined,
      ...(commit ? { commit } : {}),
    });
  }

  private addedTo(oop: bigint): { elements: AddedElement[]; keys: bigint[] } {
    let added = this.added.get(String(oop));
    if (!added) {
      added = { elements: [], keys: [] };
      this.added.set(String(oop), added);
    }
    return added;
  }

  /**
   * Stop offering a revert on every position from `from` on: an insert or a
   * removal there moved each of them, so a recorded original would go back
   * into the wrong slot.
   */
  private forgetPositionsFrom(oop: bigint, from: number): void {
    const prefix = `${oop}:indexed:`;
    for (const key of [...this.undoOriginals.keys()]) {
      if (key.startsWith(prefix) && Number(key.slice(prefix.length)) >= from) {
        this.undoOriginals.delete(key);
        this.undoDirty.delete(key);
      }
    }
  }

  /** Stop offering a revert on a dynamic instance variable that is gone. */
  private forgetDynamic(oop: bigint, name: string): void {
    const key = this.slotKey(oop, 'dynamic', 0, undefined, name);
    this.undoOriginals.delete(key);
    this.undoDirty.delete(key);
  }

  /** Stop offering any revert on a key that is gone. */
  private forgetKey(oop: bigint, keyOop: bigint): void {
    const key = this.slotKey(oop, 'entry', 0, String(keyOop));
    this.undoOriginals.delete(key);
    this.undoDirty.delete(key);
    const added = this.added.get(String(oop));
    if (added) added.keys = added.keys.filter((k) => k !== keyOop);
  }

  /** Stop offering to take back the add of `element` at `position` (0: no positions). */
  private forgetAddedElement(oop: bigint, element: bigint, position: number): void {
    const added = this.added.get(String(oop));
    if (!added) return;
    const at = added.elements.findIndex((e) => e.oop === element && e.position === position);
    if (at >= 0) added.elements.splice(at, 1);
  }

  /**
   * Keep each added element's position true after rows were taken out at
   * `removed`: an add at one of them is gone, and one after them moves up.
   */
  private removedPositions(oop: bigint, removed: number[]): void {
    const added = this.added.get(String(oop));
    if (!added) return;
    added.elements = added.elements
      .filter((e) => !removed.includes(e.position))
      .map((e) =>
        e.position === 0
          ? e
          : { ...e, position: e.position - removed.filter((r) => r < e.position).length },
      );
  }

  private async addElement(msg: ReplyTo & { oop: string; expression: string }) {
    const oop = BigInt(msg.oop);
    const result = await edits.addElement(this.editExecutor(), oop, msg.expression, this.holdIn);
    if (result.ok) {
      this.holding = true;
      const added = this.addedTo(oop);
      // An append moves nothing; an insert (a SortedCollection) moves every row after it.
      if (result.position > 0) {
        this.forgetPositionsFrom(oop, result.position);
        added.elements = added.elements.map((e) =>
          e.position >= result.position ? { ...e, position: e.position + 1 } : e,
        );
      }
      added.elements.push({ oop: result.addedOop, position: result.position });
    }
    await this.postStructureResult(msg, oop, result, 'Inspector add');
  }

  private async addEntry(msg: {
    columnId: number;
    requestId?: number;
    oop: string;
    keyExpression: string;
    valueExpression: string;
  }) {
    const oop = BigInt(msg.oop);
    const result = await edits.addEntry(
      this.editExecutor(),
      oop,
      msg.keyExpression,
      msg.valueExpression,
      this.holdIn,
    );
    if (result.ok) {
      this.holding = true;
      this.addedTo(oop).keys.push(result.keyOop);
    }
    await this.postStructureResult(msg, oop, result, 'Inspector add');
  }

  /**
   * Remove elements, keys or dynamic instance variables, once the user has
   * confirmed it. A removal offers no revert, so the confirmation says what
   * undoes it instead: nothing, once auto-commit has committed it; Abort,
   * otherwise.
   */
  private async removeRow(msg: {
    columnId: number;
    requestId?: number;
    oop: string;
    by: RemoveBy;
    rows: RowToRemove[];
    from: string;
    committed?: boolean;
  }): Promise<void> {
    if (msg.rows.length === 0) return;
    if (msg.by === 'dynamic' && msg.rows.some((r) => !r.name)) {
      await this.postStructureResult(msg, BigInt(msg.oop), NO_DYNAMIC_NAME, 'Inspector remove');
      return;
    }
    const undo =
      msg.committed === false
        ? `Nothing can undo this: the Inspector can't put back what you remove, and Abort leaves alone ${msg.by === 'dynamic' ? 'an object' : 'a collection'} that has never been committed.`
        : getAutoCommitStatus(this.sessionId) === 'on'
          ? "Auto-commit is on, so the removal is committed at once and can't be undone."
          : "The Inspector can't put back what you remove. Abort undoes the removal, but it also undoes every other change you haven't committed.";
    const many = msg.rows.length > 1;
    const what = many ? `${msg.rows.length} ${REMOVED_THINGS[msg.by]}` : msg.rows[0].description;
    const listed = msg.rows.slice(0, REMOVE_LIST_LIMIT).map((r) => r.description);
    const more = msg.rows.length - listed.length;
    const detail = many
      ? `${listed.join('\n')}${more > 0 ? `\nand ${more} more` : ''}\n\n${undo}`
      : undo;
    const choice = await vscode.window.showWarningMessage(
      `Remove ${what} from this ${msg.from}?`,
      { modal: true, detail },
      'Remove',
    );
    if (choice !== 'Remove' || this.disposed) return;
    await this.whileWriting(() => this.remove(msg));
  }

  private async remove(msg: {
    columnId: number;
    requestId?: number;
    oop: string;
    by: RemoveBy;
    rows: RowToRemove[];
  }): Promise<void> {
    const oop = BigInt(msg.oop);
    const removal: edits.Removal =
      msg.by === 'key'
        ? { by: 'key', keyOops: msg.rows.map((r) => BigInt(r.keyOop!)) }
        : msg.by === 'index'
          ? {
              by: 'index',
              indexes: msg.rows.map((r) => r.index),
              expectOops: msg.rows.map((r) =>
                r.rowOop === undefined ? undefined : BigInt(r.rowOop),
              ),
            }
          : msg.by === 'dynamic'
            ? { by: 'dynamic', names: msg.rows.map((r) => r.name!) }
            : { by: 'element', elementOops: msg.rows.map((r) => BigInt(r.rowOop!)) };
    const result = await edits.removeRows(this.editExecutor(), oop, removal);
    if (result.ok) {
      for (const r of msg.rows) {
        if (msg.by === 'key') this.forgetKey(oop, BigInt(r.keyOop!));
        else if (msg.by === 'dynamic') this.forgetDynamic(oop, r.name!);
        else if (msg.by === 'element' && r.rowOop !== undefined)
          this.forgetAddedElement(oop, BigInt(r.rowOop), 0);
      }
      if (removal.by === 'index') {
        this.removedPositions(oop, removal.indexes);
        this.forgetPositionsFrom(oop, Math.min(...removal.indexes));
      }
    } else if (result.removed) {
      // Some went and some didn't, and only the stone knows which: no revert on it is safe.
      this.forgetEverythingOn(oop);
    }
    await this.postStructureResult(msg, oop, result, 'Inspector remove');
  }

  /**
   * Where the add of `element` on the row at `index` sits: that index, 0 in a
   * collection with no positions, or undefined when no add is recorded there.
   */
  private addedPositionOf(oop: bigint, element: bigint, index: number): number | undefined {
    const elements = this.added.get(String(oop))?.elements ?? [];
    return elements.find((e) => e.oop === element && (e.position === 0 || e.position === index))
      ?.position;
  }

  /** Take back an add: the very object added, or the key. */
  private async revertAdd(msg: {
    columnId: number;
    requestId?: number;
    oop: string;
    rowOop?: string;
    index?: number;
    keyOop?: string;
  }): Promise<void> {
    const oop = BigInt(msg.oop);
    const exec = this.editExecutor();
    let result: EditResult;
    if (msg.keyOop !== undefined) {
      const keyOop = BigInt(msg.keyOop);
      result = await edits.revertAddedEntry(exec, oop, keyOop);
      if (result.ok) this.forgetKey(oop, keyOop);
    } else {
      const element = BigInt(msg.rowOop!);
      const position = this.addedPositionOf(oop, element, msg.index ?? 0);
      result =
        position === undefined
          ? { ok: false, error: edits.ADDED_ELEMENT_GONE }
          : await edits.revertAddedElement(exec, oop, element, position);
      // Taken back, or no longer there to take back: either way, offer it no more. Any other
      // refusal, a busy session say, leaves the add where it was, so its revert stays.
      if (position !== undefined && (result.ok || result.gone))
        this.forgetAddedElement(oop, element, position);
      if (result.ok && position) {
        this.removedPositions(oop, [position]);
        this.forgetPositionsFrom(oop, position);
      }
    }
    await this.postStructureResult(msg, oop, result, 'Inspector add revert');
  }

  /**
   * Answer a change to what a collection holds. Its print and count have
   * changed, and so may the tabs it gets, so a success carries the object's
   * header, re-read.
   */
  private async postStructureResult(
    to: ReplyTo,
    oop: bigint,
    result: EditResult,
    what: string,
  ): Promise<void> {
    // A multi-row remove the stone stopped partway still changed the collection.
    if (!result.ok && !result.removed) {
      if (!this.disposed) {
        this.panel.webview.postMessage({
          command: 'structureResult',
          ...replyFields(to),
          oop: String(oop),
          ok: false,
          error: result.error,
        });
      }
      return;
    }
    const commit = await this.autoCommit(what);
    const header = await fetchObjectHeaderAsync(this.readExecutor(), oop);
    if (this.disposed) return;
    this.panel.webview.postMessage({
      command: 'structureResult',
      ...replyFields(to),
      oop: String(oop),
      ok: true,
      header: header ?? undefined,
      commit,
      ...(result.ok ? {} : { note: result.error }),
    });
  }

  /**
   * Let go of what the stone holds for this panel's reverts, once the panel is
   * closed and nothing it started still holds the session, which would refuse
   * the release. Best effort: the session may already be gone, and its
   * SessionTemps go with it.
   */
  private releaseWhenIdle(): void {
    if (!this.disposed || this.printsInFlight > 0 || this.writesInFlight > 0) return;
    // A logout took what was held with it.
    if (this.session.isLoggedOut()) return;
    // Asking a busy session would only be refused, with a notice about a run the
    // user did not start here, so wait for it to free up. A logout never frees
    // it, and takes what is held with it.
    if (this.session.isBusy()) {
      try {
        this.stopWaitingForFree ??= this.session.onFreedLater(() => this.releaseWhenIdle());
      } catch {
        // Logged out: nothing is left to release.
      }
      return;
    }
    this.stopWaitingForFree?.();
    this.stopWaitingForFree = undefined;
    if (this.rootClaimed) {
      this.rootClaimed = false;
      try {
        pins.unpinObjects(this.session, [this.rootOop]);
      } catch {
        // Best effort, as above.
      }
    }
    if (!this.holding) return;
    this.holding = false;
    this.undoOriginals.clear();
    this.undoDirty.clear();
    this.added.clear();
    // Quiet: a run started since the check above is waited out without a notice, not refused.
    const release = orderedEditNbQueryExecutorUsing(this.session, 'GemStone: Releasing…', {
      quiet: true,
    });
    edits.releaseHeld(release, this.holdIn).catch(() => {});
  }

  /**
   * Claim the root object in the session's export set. Inspect It's answer
   * arrives there and nothing else ever took it out, so every Inspect It kept
   * its object alive until logout. The claim is counted (`exportSetPins.ts`), so
   * closing the panel releases the object only when no other holder — another
   * Inspector on the same object, a debugger's revert — still claims it. If the
   * claim can't be made, the panel simply doesn't release.
   */
  private claimRoot(): void {
    try {
      this.rootClaimed = pins.pinUnlessImmediate(this.session, this.rootOop);
    } catch (e: unknown) {
      logError(this.sessionId, e instanceof Error ? e.message : String(e));
    }
  }

  // ── Filtering a tab ──────────────────────────────────

  /**
   * Filter a tab's loaded rows as the user types: the text anywhere in a row's
   * label or value, with `*` as a wildcard, the Explorer's match unanchored.
   * The webview applies it, with the RegExp compiled here.
   */
  private openFilter(columnId: number, tab: TabName, inForce: string | undefined): void {
    // A box already open over another tab is put away as kept, as the Explorer's is.
    this.openFilterBox?.commit();
    const key = `${columnId}:${tab}`;
    if (inForce) this.filters.set(key, inForce);
    else this.filters.delete(key);
    const box: LiveFilterBox = openLiveFilterBox({
      initial: inForce,
      placeholder: 'contains… (use * as a wildcard)',
      title: 'Filter Loaded Rows',
      scope: 'Searches only the rows loaded so far, not the whole object.',
      apply: (filter) => {
        if (this.disposed) return;
        if (filter) this.filters.set(key, filter);
        else this.filters.delete(key);
        this.panel.webview.postMessage({
          command: 'setFilter',
          columnId,
          tab,
          filter,
          source: filter ? (filterRegExp(filter, false)?.source ?? '') : undefined,
        });
      },
      current: () => this.filters.get(key),
      onClosed: () => {
        if (this.openFilterBox === box) this.openFilterBox = undefined;
      },
    });
    this.openFilterBox = box;
  }

  // ── After an abort ───────────────────────────────────

  /**
   * See {@link refreshForSession}. Reverts on objects that are committed are
   * dropped first, so the rows read again no longer offer them; if the stone
   * can't say which those are, every revert is kept rather than guessed at.
   */
  private async afterViewReplaced(): Promise<void> {
    const recordedOn = new Set<bigint>();
    for (const key of this.undoOriginals.keys()) recordedOn.add(BigInt(key.split(':')[0]));
    for (const oop of this.added.keys()) recordedOn.add(BigInt(oop));
    if (recordedOn.size > 0) {
      try {
        const committed = await edits.committedAmong(this.readExecutor(), [...recordedOn]);
        for (const oop of committed) this.forgetEverythingOn(oop);
      } catch (e: unknown) {
        logError(this.sessionId, e instanceof Error ? e.message : String(e));
      }
    }
    if (!this.disposed) this.panel.webview.postMessage({ command: 'rereadAll' });
  }

  /** Stop offering any revert on `oop`. */
  private forgetEverythingOn(oop: bigint): void {
    const prefix = `${oop}:`;
    for (const key of [...this.undoOriginals.keys()]) {
      if (key.startsWith(prefix)) {
        this.undoOriginals.delete(key);
        this.undoDirty.delete(key);
      }
    }
    this.added.delete(String(oop));
  }

  /**
   * Read each column the webview listed again: its header, which may have a new
   * count and print, then the tab it shows, to the rows it had. The header read
   * queues behind the rest of the abort's refresh rather than being refused by
   * it; the tab read follows straight on, while the session is free.
   */
  private async rereadColumns(
    columns: { columnId: number; oop: string; tab: string; through: number }[],
  ): Promise<void> {
    for (const column of columns) {
      const oop = BigInt(column.oop);
      const header = await fetchObjectHeaderAsync(this.readExecutor(), oop);
      if (this.disposed) return;
      this.panel.webview.postMessage({
        command: 'columnReread',
        columnId: column.columnId,
        oop: column.oop,
        header: header ?? undefined,
      });
      this.rereadTab(column.columnId, oop, column.tab, column.through);
    }
  }

  private rereadTab(columnId: number, oop: bigint, tab: string, through: number): void {
    if (tab === 'print') {
      void this.postPrintTab(columnId, oop);
      return;
    }
    if (!['slots', 'items', 'entries', 'bytes', 'meta'].includes(tab)) return;
    try {
      this.postTabData(columnId, oop, tab as TabName, 1, false, through);
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      logError(this.sessionId, message);
      this.postTabFailed(columnId, oop, tab as TabName, message);
    }
  }

  /** Reads that wait their turn behind other queued queries rather than being refused. */
  private readExecutor() {
    return queuedNbQueryExecutorUsing(this.session, 'GemStone: Reading the object…');
  }

  // ── Evaluation pane ──────────────────────────────────

  /**
   * Run the pane's expression with the inspected object bound to `self`, and do
   * with the result what the editor's command of the same name does: Display It
   * prints it, Execute It is silent bar a status-bar line, Inspect It opens it
   * in a new column.
   */
  private evaluate(columnId: number, oop: bigint, expression: string, mode: EvalMode): void {
    // A refused run never started, so the pane may offer to send this same one again.
    const refused = (text: string) =>
      this.panel.webview.postMessage({
        command: 'evalResult',
        columnId,
        ok: false,
        text,
        retry: { expression, mode },
      });
    const busy = this.busyError();
    if (busy) {
      void refused(busy);
      return;
    }
    let resultOop: bigint;
    try {
      resultOop = debug.evaluateWithReceiverToOop(this.session, oop, expression);
      autoCommitAfterWrite(this.session, 'Inspector evaluate');
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      logError(this.sessionId, message);
      if (e instanceof GciLibraryError && e.number === GCI_ERR_OP_IN_PROGRESS) {
        void refused(message);
        return;
      }
      // Commits nothing, but the expression may have written before it raised.
      announceWriteLanded(this.session);
      this.panel.webview.postMessage({ command: 'evalResult', columnId, ok: false, text: message });
      return;
    }
    if (mode === 'execute') {
      // Execute It is intentionally silent about its result, in the editor and
      // here alike; the pane's output box is cleared rather than left showing
      // the answer to the previous expression.
      vscode.window.setStatusBarMessage('GemStone: Executed successfully.', 3000);
      this.panel.webview.postMessage({ command: 'evalResult', columnId, ok: true, text: '' });
      return;
    }
    if (mode === 'inspect') {
      this.postColumn('addChild', this.nextColumnId++, resultOop, expression, {
        sourceColumnId: columnId,
      });
      this.panel.webview.postMessage({ command: 'evalResult', columnId, ok: true, text: '' });
      return;
    }
    this.panel.webview.postMessage({
      command: 'evalResult',
      columnId,
      ok: true,
      text: debug.getObjectPrintString(this.session, resultOop),
    });
  }

  // ── Browse ───────────────────────────────────────────

  /**
   * Browse the class of the value a row points at — in the GemStone Explorer,
   * which is where class browsing lives. `findClass` cascades its panes to the
   * class and opens its definition; it is handed the dictionary this session
   * resolved as the class's home, so a name shadowed across dictionaries lands
   * on THIS class rather than on the first of its name.
   *
   * {@link browseMethod} is the same gesture one level in — the Meta tab's
   * selector rows — and lands in the same place, on the selector.
   */
  private browseClass(oop: bigint): void {
    const location = this.browseLocation(oop, 'this value', () => this.browseClass(oop));
    if (location === undefined) return;
    if (!location || !location.dictName) {
      void vscode.window.showWarningMessage(
        'Cannot browse this value: failed to locate its class in GemStone.',
      );
      return;
    }
    void vscode.commands.executeCommand(
      'gemstone.explorer.findClass',
      location.className,
      this.sessionId,
      location.dictName,
    );
  }

  /**
   * Browse one of the Meta tab's selectors — the same Explorer landing as
   * {@link browseClass}, refined to the method. `findClass`'s fourth argument
   * cascades the Methods pane to the selector and opens its source, which is
   * where the debugger's frame Browse already goes.
   *
   * `isMeta` is the Meta tab's own Instance/Class Methods sub-tab, so the class
   * side of a selector that exists on both lands on the class side.
   */
  private browseMethod(oop: bigint, selector: string, isMeta: boolean): void {
    const location = this.browseLocation(oop, `#${selector}`, () =>
      this.browseMethod(oop, selector, isMeta),
    );
    if (location === undefined) return;
    if (!location || !location.dictName) {
      void vscode.window.showWarningMessage(
        `Cannot browse #${selector}: failed to locate its class in GemStone.`,
      );
      return;
    }
    void vscode.commands.executeCommand(
      'gemstone.explorer.findClass',
      location.className,
      this.sessionId,
      location.dictName,
      { selector, isMeta },
    );
  }

  /**
   * Where to browse `oop`'s class, or undefined when the read failed (refused while a run holds
   * the session, say, or the connection lost), after a warning that says why and whose Try Again
   * runs `retry`.
   */
  private browseLocation(oop: bigint, what: string, retry: () => void) {
    try {
      return fetchBrowseLocation(this.makeExecutor(), oop);
    } catch (e: unknown) {
      const error = messageOf(e);
      logError(this.sessionId, error);
      void vscode.window
        .showWarningMessage(`Cannot browse ${what}: ${error}`, 'Try Again')
        .then((choice) => {
          if (choice === 'Try Again' && !this.disposed) retry();
        });
      return undefined;
    }
  }

  // ── Webview ──────────────────────────────────────────

  private getHtml(): string {
    const nonce = crypto.randomBytes(16).toString('hex');
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <title>Inspector</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-editor-foreground);
      background: var(--vscode-editor-background);
      height: 100vh;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }
    /* ── Column strip (miller columns) ─────────── */
    #columnStrip {
      display: flex;
      flex: 1;
      min-height: 0;
      overflow-x: auto;
      overflow-y: hidden;
      scrollbar-width: thin;
      /* Gutters between columns: the strip's divider-colored background shows
         through the flex gap, so each column reads as a separate pane. */
      gap: 6px;
      background: var(--vscode-editorGroup-border, var(--vscode-contrastBorder, var(--vscode-panel-border)));
    }
    .column {
      flex: 1 1 auto;
      min-width: ${MIN_COLUMN_WIDTH}px;
      height: 100%;
      position: relative;
      background: var(--vscode-editor-background);
      display: flex;
    }
    .col-inner { display: flex; flex-direction: column; height: 100%; width: 100%; overflow: hidden; }
    .column.focused .header { background: var(--vscode-list-inactiveSelectionBackground); }
    .col-resize-edge { position: absolute; top: 0; right: -2px; bottom: 0; width: 5px; cursor: col-resize; z-index: 5; }
    .col-resize-edge:hover, .col-resize-edge.active { background: var(--vscode-focusBorder, #007fd4); opacity: 0.7; }
    /* ── Header ──────────────────────────────── */
    .header {
      display: flex; align-items: center; gap: 5px; padding: 3px 8px;
      border-bottom: 1px solid var(--vscode-panel-border);
      flex-shrink: 0; min-height: 26px; overflow: hidden;
    }
    .nav-btn {
      cursor: pointer; user-select: none; flex-shrink: 0;
      opacity: 0.75; padding: 0 3px; line-height: 1; font-size: 1.05em;
      background: none; border: none; color: inherit; font-family: inherit;
    }
    .nav-btn:hover:not(:disabled) { opacity: 1; color: var(--vscode-textLink-foreground); }
    .nav-btn:disabled { opacity: 0.25; cursor: default; }
    .obj-class { font-weight: 600; white-space: nowrap; flex-shrink: 0; }
    .obj-sep { color: var(--vscode-descriptionForeground); flex-shrink: 0; }
    .obj-label {
      color: var(--vscode-descriptionForeground); font-size: 0.88em;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .header-oop {
      margin-left: auto; font-size: 0.78em; color: var(--vscode-descriptionForeground);
      white-space: nowrap; flex-shrink: 1; min-width: 0;
      overflow: hidden; text-overflow: ellipsis; user-select: text;
    }
    .col-close {
      cursor: pointer; flex-shrink: 0; opacity: 0.5; font-size: 1.1em;
      line-height: 1; padding: 0 2px; user-select: none;
    }
    .col-close:hover { opacity: 1; color: var(--vscode-errorForeground); }
    .col-bookmark {
      cursor: pointer; flex-shrink: 0; opacity: 0.5; display: inline-flex; padding: 0 2px;
    }
    .col-bookmark:hover, .col-bookmark.on { opacity: 1; }
    /* ── Tab bar ─────────────────────────────── */
    .tab-bar {
      display: flex; border-bottom: 1px solid var(--vscode-panel-border);
      flex-shrink: 0; overflow-x: auto; scrollbar-width: thin;
    }
    .tab {
      padding: 3px 14px; cursor: pointer; font-size: 0.85em;
      color: var(--vscode-descriptionForeground);
      border-bottom: 2px solid transparent; user-select: none;
      margin-bottom: -1px; white-space: nowrap;
    }
    .tab:hover { color: var(--vscode-foreground); }
    .tab.active {
      color: var(--vscode-foreground);
      border-bottom-color: var(--vscode-focusBorder, var(--vscode-button-background));
    }
    /* ── Content pane ────────────────────────── */
    .content-pane { flex: 1; overflow: hidden; display: flex; flex-direction: column; }
    .placeholder { padding: 12px 10px; color: var(--vscode-descriptionForeground); font-style: italic; }
    .tab-failed-reason + .btn { margin-left: 8px; font-style: normal; }
    .detail-value {
      font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size);
      white-space: pre-wrap; word-break: break-word; overflow: auto;
      flex: 1; min-height: 0; padding: 8px 10px; user-select: text;
    }
    /* ── Tables ──────────────────────────────── */
    .table-wrap { overflow: auto; flex: 1; }
    table.rows { border-collapse: collapse; width: 100%; }
    table.rows th {
      position: sticky; top: 0; z-index: 1; background: var(--vscode-editor-background);
      text-align: left; padding: 2px 6px; border-bottom: 1px solid var(--vscode-panel-border);
      font-weight: 600; white-space: nowrap; user-select: none;
    }
    table.rows td {
      padding: 2px 6px; border-bottom: 1px solid var(--vscode-list-hoverBackground);
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 0;
    }
    /* Rows drill in on double-click, so they read as list rows, not text: arrow plus hover
       highlight. Not a hand, which would promise a single click. A selected row keeps its
       selection colours: \`[data-row]\` lifts this rule above the selection rule below. */
    table.rows tr[data-row] td { cursor: default; }
    table.rows tr[data-row]:not(.selected):hover td { background: var(--vscode-list-hoverBackground); }
    /* In several themes the hover and inactive-selection greys are near twins, so a row under the
       pointer passed for selected. Webviews get no High Contrast selection outline from VS Code,
       hence the focus-colour bar, as GemStone Search draws. The text colour is forced so grey and
       yellow cell text stays readable on the selection background. */
    table.rows tr.selected td {
      background: var(--vscode-list-activeSelectionBackground, var(--vscode-list-inactiveSelectionBackground));
      color: var(--vscode-list-activeSelectionForeground, inherit);
    }
    table.rows tr.selected td :not(input):not(textarea) { color: inherit; }
    /* Only High Contrast themes define this colour, so only they get the dotted outline VS Code's own lists draw. */
    table.rows tr.selected { outline: 1px dotted var(--vscode-contrastActiveBorder); outline-offset: -1px; }
    table.rows tr.selected td:first-child {
      box-shadow: inset 3px 0 0 0 var(--vscode-focusBorder, var(--vscode-list-focusOutline, #007acc));
    }
    .cell-label { font-family: var(--vscode-editor-font-family); width: 30%; }
    th.sortable { cursor: pointer; user-select: none; }
    th.sortable:hover { color: var(--vscode-textLink-foreground); }
    .sort-mark { margin-left: 4px; font-size: 0.85em; color: var(--vscode-descriptionForeground); }
    .cell-class { color: var(--vscode-descriptionForeground); width: 22%; }
    .cell-edited { color: var(--vscode-gitDecoration-modifiedResourceForeground, var(--vscode-charts-yellow)); }
    .revert-btn {
      background: none; border: none; cursor: pointer; color: inherit;
      opacity: 0.7; padding: 0 3px; font-size: 0.95em;
    }
    .revert-btn:hover { opacity: 1; color: var(--vscode-textLink-foreground); }
    .load-more-row td { padding: 4px 8px; color: var(--vscode-textLink-foreground); cursor: pointer; font-style: italic; }
    .load-more-row:hover td { text-decoration: underline; }
    .row-editor {
      /* It would otherwise inherit the row's arrow. */
      cursor: text;
      width: 100%; font-family: var(--vscode-editor-font-family);
      font-size: var(--vscode-editor-font-size);
      background: var(--vscode-input-background); color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-focusBorder); padding: 1px 3px;
    }
    .edit-error { color: var(--vscode-errorForeground); font-size: 0.85em; padding: 3px 8px; }
    /* ── Status line ─────────── */
    #statusLine {
      display: flex;
      gap: 16px;
      flex: 0 0 auto;
      padding: 2px 8px;
      font-size: 0.85em;
      border-top: 1px solid var(--vscode-panel-border);
      color: var(--vscode-descriptionForeground);
      white-space: nowrap;
      overflow: hidden;
    }
    #statusLine span { overflow: hidden; text-overflow: ellipsis; min-height: 1.3em; }
    #statusLine .status-selection { flex: 0 1 auto; max-width: 45%; }
    #statusLine .status-event { flex: 1 1 auto; text-align: right; }
    #statusLine .status-event.error { color: var(--vscode-errorForeground); }
    .add-row td { white-space: normal; max-width: none; padding: 4px 6px; }
    .add-row .row-editor { display: block; margin-bottom: 3px; }
    textarea.row-editor { resize: vertical; }
    .empty-row td { color: var(--vscode-descriptionForeground); font-style: italic; }
    .dynamic-heading td { padding: 6px 8px 2px; color: var(--vscode-descriptionForeground); font-style: italic; border-top: 1px solid var(--vscode-panel-border, transparent); }
    .dynamic-row .cell-label { font-style: italic; }
    /* ── Bytes ───────────────────────────────── */
    /* The dump is column-aligned by spaces, so they have to survive. */
    .bytes {
      font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size);
      padding: 8px 10px; overflow: auto; flex: 1; user-select: text; white-space: pre;
    }
    .bytes-head {
      color: var(--vscode-descriptionForeground); border-bottom: 1px solid var(--vscode-panel-border);
      margin-bottom: 3px; padding-bottom: 2px; position: sticky; top: 0;
      background: var(--vscode-editor-background);
    }
    .bytes .off { color: var(--vscode-descriptionForeground); }
    .bytes .txt { color: var(--vscode-textLink-foreground); }
    /* ── Meta ────────────────────────────────── */
    /* Laid out like the Enhanced Inspector's Meta tab: a class heading, an info
       bar of one-line facts, then sub-tabs over a single scrolling pane. Only
       .meta-sub-content scrolls, so the heading and sub-tab bar stay put. */
    .meta { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
    .meta-head { padding: 8px 12px 4px; flex-shrink: 0; }
    .meta-head-label {
      font-size: 0.75em; color: var(--vscode-descriptionForeground); margin-bottom: 2px;
    }
    .meta-class-name {
      font-family: var(--vscode-editor-font-family); font-size: 1.15em;
      font-weight: 600; word-break: break-all;
    }
    .meta-info-bar {
      padding: 2px 12px 6px; flex-shrink: 0; font-size: 0.82em;
      color: var(--vscode-descriptionForeground);
      border-bottom: 1px solid var(--vscode-panel-border);
      display: flex; gap: 12px; flex-wrap: wrap; user-select: text;
    }
    .meta-info-bar strong { color: var(--vscode-foreground); font-weight: 600; }
    .meta-sub-bar {
      display: flex; flex-shrink: 0; overflow-x: auto; scrollbar-width: thin;
      border-bottom: 1px solid var(--vscode-panel-border);
    }
    .meta-sub-content { flex: 1; min-height: 0; overflow: auto; padding: 6px 10px; }
    .meta-pre {
      font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size);
      white-space: pre-wrap; word-break: break-word; user-select: text; margin: 0;
    }
    .meta-comment { font-family: var(--vscode-font-family); line-height: 1.5; }
    /* A selector list is a list of clickable rows, not a paragraph of words:
       each one gets a rule under it and a disclosure caret, so where one ends
       and the next begins is not something the eye has to work out. */
    .method-list { border-top: 1px solid var(--vscode-panel-border); }
    .method-item {
      padding: 3px 6px 3px 4px; cursor: pointer; user-select: none;
      font-family: var(--vscode-editor-font-family);
      border-bottom: 1px solid var(--vscode-panel-border);
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .method-item::before {
      content: '${SYMBOLS.collapsed.glyph}'; display: inline-block; width: 12px;
      color: var(--vscode-descriptionForeground); font-size: 0.85em;
    }
    .method-item.open::before { content: '${SYMBOLS.expanded.glyph}'; }
    .method-item:hover { background: var(--vscode-list-hoverBackground); color: var(--vscode-textLink-foreground); }
    .method-item.open { background: var(--vscode-list-inactiveSelectionBackground); }
    .method-source-box {
      margin: 4px 0 6px 14px; padding: 6px 8px;
      background: var(--vscode-textCodeBlock-background, var(--vscode-editor-background));
      border: 1px solid var(--vscode-panel-border); border-radius: 3px;
      font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size);
      white-space: pre-wrap; user-select: text;
    }
    /* ── Evaluate pane ───────────────────────── */
    .eval { display: flex; flex-direction: column; flex: 1; min-height: 0; padding: 8px 10px; gap: 6px; }
    .eval textarea {
      font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size);
      background: var(--vscode-input-background); color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
      padding: 4px 6px; resize: vertical; min-height: 60px;
    }
    .eval-body { display: flex; flex: 1; min-height: 0; gap: 8px; }
    .eval-editor { display: flex; flex-direction: column; flex: 1; min-width: 0; gap: 6px; }
    /* The clear button sits inside the expression box's top-right corner and is
       revealed only when there is text — matching the debugger's eval bar. */
    .eval-input-wrap { position: relative; display: flex; flex-shrink: 0; }
    /* Sole flex item of the wrap, so it has to be told to fill it — a bare
       textarea would otherwise fall back to its default column width. */
    .eval-input-wrap textarea { flex: 1; min-width: 0; padding-right: 1.6rem; }
    .clear-btn {
      position: absolute; right: 6px; top: 6px;
      visibility: hidden; background: none; border: none; padding: 0 2px;
      cursor: pointer; line-height: 1; font-size: 12px;
      color: var(--vscode-descriptionForeground);
    }
    .clear-btn:hover { color: var(--vscode-foreground); }
    .eval-input-wrap.has-text .clear-btn { visibility: visible; }
    /* The names list fills what was dead space to the right of the expression.
       Sized in ch so it holds a realistic identifier without crowding the
       editor, and it gives way first when the column is narrow. */
    .eval-vars {
      width: 26ch; min-width: 14ch; flex-shrink: 1; display: flex; flex-direction: column;
      border-left: 1px solid var(--vscode-panel-border); padding-left: 8px; min-height: 0;
    }
    .eval-vars-list { overflow: auto; flex: 1; min-height: 0; }
    /* The declaring class of the names under it — an inherited instance
       variable is as much in scope here as one the class declares itself, and
       this is what says so. */
    .eval-var-owner {
      font-size: 0.75em; color: var(--vscode-descriptionForeground);
      border-bottom: 1px solid var(--vscode-panel-border);
      padding: 4px 3px 1px; margin-bottom: 2px; position: sticky; top: 0;
      background: var(--vscode-editor-background);
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .eval-var-owner:first-child { padding-top: 0; }
    .eval-var {
      display: flex; align-items: baseline; gap: 6px; cursor: pointer;
      padding: 1px 3px; border-radius: 2px;
      font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size);
    }
    .eval-var:hover { background: var(--vscode-list-hoverBackground); }
    .eval-var-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .eval-var-class {
      margin-left: auto; font-size: 0.85em; color: var(--vscode-descriptionForeground);
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex-shrink: 1;
    }
    .eval-var-copy {
      background: none; border: none; cursor: pointer; color: inherit;
      opacity: 0; padding: 0 2px; font-size: 0.85em; flex-shrink: 0;
    }
    .eval-var:hover .eval-var-copy { opacity: 0.7; }
    .eval-var-copy:hover { opacity: 1; }
    .eval-hint { font-size: 0.8em; color: var(--vscode-descriptionForeground); }
    .eval-hint.armed { color: var(--vscode-textLink-foreground); }
    /* A transient answer that is not a result -- "there is nothing to recall". Tinted so it reads as
       a reply to the keystroke rather than as the chord hint having changed wording. */
    .eval-hint.flash { color: var(--vscode-foreground); font-style: italic; }
    .eval-out {
      flex: 1; min-height: 0; overflow: auto; white-space: pre-wrap; word-break: break-word;
      font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size);
      user-select: text; padding: 4px 6px;
      background: var(--vscode-textCodeBlock-background, var(--vscode-editor-background));
      border: 1px solid var(--vscode-panel-border); border-radius: 3px;
    }
    .eval-out.error { color: var(--vscode-errorForeground); }
    /* ── Shared bits ─────────────────────────── */
    .toolbar { display: flex; align-items: center; gap: 6px; padding: 3px 6px; flex-shrink: 0; border-bottom: 1px solid var(--vscode-panel-border); }
    .toolbar-gap { flex: 1; }
    .btn {
      background: var(--vscode-button-secondaryBackground, transparent);
      border: 1px solid var(--vscode-panel-border); border-radius: 3px;
      color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
      cursor: pointer; padding: 1px 8px; font-size: 0.8em; font-family: var(--vscode-font-family);
    }
    .btn:hover { background: var(--vscode-list-hoverBackground); }
    .btn.active { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border-color: var(--vscode-button-background); }
    .toolbar-label { font-size: 0.8em; color: var(--vscode-descriptionForeground); }
    .load-note {
      font-size: 0.8em; color: var(--vscode-descriptionForeground);
      padding: 3px 8px; border-bottom: 1px solid var(--vscode-panel-border);
    }
    .load-note code { font-family: var(--vscode-editor-font-family); font-size: 0.95em; }
    .setting-link { color: var(--vscode-textLink-foreground); text-decoration: none; cursor: pointer; }
    .setting-link:hover { color: var(--vscode-textLink-activeForeground); text-decoration: underline; }
    .setting-link:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
    .setting-link code { color: inherit; }
    .ctx-menu {
      position: fixed; display: none;
      background: var(--vscode-menu-background, var(--vscode-editor-background));
      border: 1px solid var(--vscode-panel-border); border-radius: 3px;
      padding: 2px 0; z-index: 1000; box-shadow: 0 2px 8px rgba(0,0,0,0.3);
    }
    .ctx-item { padding: 4px 16px; cursor: pointer; white-space: nowrap; color: var(--vscode-menu-foreground, var(--vscode-foreground)); font-size: 0.9em; }
    .ctx-item:hover { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground); }
    .ctx-sep { height: 1px; margin: 3px 0; background: var(--vscode-panel-border); }
  </style>
</head>
<body>
  <div id="columnStrip"></div>
  <div id="statusLine"></div>
  <div id="rowCtxMenu" class="ctx-menu">
    <div class="ctx-item" data-action="inspect">Inspect</div>
    <div class="ctx-item" data-action="dive">Dive Here</div>
    <div class="ctx-item" data-action="inspectKey">Inspect Key</div>
    <div class="ctx-item" data-action="diveKey">Dive into Key</div>
    <div class="ctx-sep"></div>
    <div class="ctx-item" data-action="edit">Edit Value…</div>
    <div class="ctx-item" data-action="remove">Remove…</div>
    <div class="ctx-sep"></div>
    <div class="ctx-item" data-action="copyValue">Copy printString</div>
    <div class="ctx-item" data-action="copyOop">Copy OOP</div>
    <div class="ctx-sep"></div>
    <div class="ctx-item" data-action="browse">Browse Class</div>
    <div class="ctx-sep" data-scan-sep></div>
    <div class="ctx-item" data-action="references">Show References</div>
    <div class="ctx-item" data-action="rootPath">Show Path to Root</div>
  </div>
  <!-- The Meta tab's selector rows are not table rows, so they get their own
       menu rather than a mostly-hidden copy of the row menu above. Its one item
       is also why the rows suppress the host's Cut/Copy/Paste: all three are
       meaningless over a selector, and none of them takes you to the method. -->
  <div id="methodCtxMenu" class="ctx-menu">
    <div class="ctx-item" data-action="browseMethod">Browse Method</div>
  </div>
  <!-- The column header and the Meta tab's header are read-only labels, so the
       host's Cut and Paste mean nothing over them; this menu keeps Copy, and acts
       on the column's object. -->
  <div id="headerCtxMenu" class="ctx-menu">
    <div class="ctx-item" data-action="copy">Copy</div>
    <div class="ctx-sep"></div>
    <div class="ctx-item" data-action="references">Show References</div>
    <div class="ctx-item" data-action="rootPath">Show Path to Root</div>
  </div>
  <script nonce="${nonce}">${evaluatePaneJs}</script>
  <script nonce="${nonce}">${millerColumnsJs}</script>
  <script nonce="${nonce}">${columnBookmarksJs}</script>
  <script nonce="${nonce}">${basicInspectorViewJs}</script>
  <script nonce="${nonce}">
    BasicInspectorView.init({
      strip: document.getElementById('columnStrip'),
      ctxMenu: document.getElementById('rowCtxMenu'),
      methodCtxMenu: document.getElementById('methodCtxMenu'),
      headerCtxMenu: document.getElementById('headerCtxMenu'),
      statusLine: document.getElementById('statusLine'),
      vscode: acquireVsCodeApi(),
      pageSize: ${PAGE_SIZE},
      defaultColumnWidth: ${DEFAULT_COLUMN_WIDTH},
      minColumnWidth: ${MIN_COLUMN_WIDTH},
      bookmarkIcons: { outline: ${JSON.stringify(BOOKMARK_OUTLINE_SVG)}, filled: ${JSON.stringify(BOOKMARK_FILLED_SVG)} },
    });
  </script>
</body>
</html>`;
  }
}

/**
 * Stand-in header for an object the stone wouldn't describe. The column still
 * renders — with a Print tab and nothing else — rather than coming up empty.
 */
function unreadableHeader(): ObjectHeader {
  return {
    className: '<unreadable>',
    superclassName: '',
    namedSize: 0,
    itemCount: 0,
    entryCount: 0,
    isBytes: false,
    byteSize: 0,
    isDictionary: false,
    printString: '<could not read this object>',
    sizeUnit: '',
    writable: false,
    addKind: '',
    removeKind: '',
    committed: false,
    dynamicCount: 0,
  };
}

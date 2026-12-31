import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Mock } from 'vitest';

/** Settings the panel reads, so a test can stand in for the user's own. */
const settings = vi.hoisted(() => ({
  loadAllPageLimit: undefined as number | undefined,
  sessionMode: undefined as string | undefined,
}));

vi.mock('vscode', () => ({
  window: {
    createWebviewPanel: vi.fn(),
    showWarningMessage: vi.fn(),
    setStatusBarMessage: vi.fn(),
  },
  workspace: {
    getConfiguration: () => ({
      get: (key: string, fallback: unknown) =>
        key === 'inspector.loadAllPageLimit' && settings.loadAllPageLimit !== undefined
          ? settings.loadAllPageLimit
          : key === 'sessionMode' && settings.sessionMode !== undefined
            ? settings.sessionMode
            : fallback,
    }),
    onDidChangeConfiguration: () => ({ dispose() {} }),
  },
  commands: { executeCommand: vi.fn() },
  env: { clipboard: { writeText: vi.fn(() => Promise.resolve()) } },
  ViewColumn: { Beside: 2 },
}));

vi.mock('../../browserQueries', () => ({
  executeFetchString: vi.fn(() => ''),
  queuedNbQueryExecutorUsing: vi.fn(() => vi.fn()),
  orderedEditNbQueryExecutorUsing: vi.fn(() => vi.fn()),
}));
vi.mock('../../gciLog', () => ({ logError: vi.fn() }));
vi.mock('../../assistant/referenceScans', () => ({
  runReferenceScan: vi.fn(() => Promise.resolve()),
}));
vi.mock('../../autoCommit/autoCommitRunner', () => ({
  announceWriteLanded: vi.fn(),
  autoCommitAfterWrite: vi.fn(),
  autoCommitAfterWriteNb: vi.fn(),
}));

/** The session's auto-commit switch, as the remove confirmation reads it. */
const autoCommit = vi.hoisted(() => ({ status: 'off' }));
vi.mock('../../autoCommit/autoCommitState', () => ({
  getAutoCommitStatus: () => autoCommit.status,
}));

vi.mock('../../liveFilterBox', () => ({
  openLiveFilterBox: vi.fn(() => ({ commit: vi.fn() })),
}));

vi.mock('../queries/inspectorEditQueries', () => ({
  writeSlot: vi.fn(),
  restoreSlot: vi.fn(),
  addElement: vi.fn(),
  addEntry: vi.fn(),
  removeRows: vi.fn(),
  revertAddedElement: vi.fn(),
  revertAddedEntry: vi.fn(),
  releaseHeld: vi.fn(),
  committedAmong: vi.fn(),
  ADDED_ELEMENT_GONE: 'The element you added is no longer in the collection.',
}));

vi.mock('../queries/basicInspectorQueries', () => ({
  PAGE_SIZE: 100,
  fetchObjectHeader: vi.fn(),
  fetchObjectHeaderAsync: vi.fn(),
  fetchSlots: vi.fn(() => []),
  fetchItems: vi.fn(() => []),
  fetchEntries: vi.fn(() => []),
  fetchBytes: vi.fn(() => []),
  fetchObjectMeta: vi.fn(() => null),
  fetchMethodSource: vi.fn(() => null),
  fetchBrowseLocation: vi.fn(() => null),
}));

vi.mock('../../debugger/debugQueries', () => ({
  fetchFullPrintString: vi.fn(() => Promise.resolve({ text: 'an Account', cutShortAt: 0 })),
  FULL_PRINT_STRING_MAX_CHARS: 1_000_000,
  getObjectPrintString: vi.fn(() => '84'),
  evaluateWithReceiverToOop: vi.fn(() => 777n),
  isSpecialOop: vi.fn(() => false),
  saveObjs: vi.fn(),
  releaseObjs: vi.fn(),
}));

import * as vscode from 'vscode';
import { BasicInspector } from '../basicInspector';
import { forgetBookmarkedObjects, markBookmarked } from '../../bookmarks/bookmarkedObjects';
import { BOOKMARK_FILLED_SVG, BOOKMARK_OUTLINE_SVG } from '../../bookmarks/bookmarkIcons';
import { SessionPanelRegistry } from '../../sessionPanelRegistry';
import * as queries from '../queries/basicInspectorQueries';
import * as debug from '../../debugger/debugQueries';
import * as edits from '../queries/inspectorEditQueries';
import { autoCommitAfterWrite, autoCommitAfterWriteNb } from '../../autoCommit/autoCommitRunner';
import * as pins from '../../exportSetPins';
import * as browser from '../../browserQueries';
import { runReferenceScan } from '../../assistant/referenceScans';
import { openLiveFilterBox } from '../../liveFilterBox';
import type { ActiveSession } from '../../sessionManager';
import { GciLibraryError } from '../../gciLibraryError';
import { GCI_ERR_OP_IN_PROGRESS } from '../../gciConstants';
import { fakeActiveSession, startNonBlockingCall } from '../../__tests__/fakeActiveSession';
import {
  exchangeUntilQuiet,
  hoverRulesFor,
  loadServedPage,
  type ServedPage,
} from '../../__tests__/servedWebviewPage';

/**
 * The panel host: what it asks the stone for, what it posts back, and the
 * bookkeeping behind editing a slot. Every query and kernel send is mocked —
 * this is about the panel's decisions, not the doits, which have their own
 * tests and are exercised against a live stone in the routing integration test.
 */

interface MockPanel {
  webview: {
    html: string;
    postMessage: Mock<(msg: unknown) => void>;
    onDidReceiveMessage: Mock<(handler: (msg: unknown) => void) => void>;
  };
  title: string;
  onDidDispose: Mock<(handler: () => void) => void>;
  dispose: Mock<() => void>;
  reveal: Mock<() => void>;
}

let panel: MockPanel;

function makeMockPanel(): MockPanel {
  const p: MockPanel = {
    webview: { html: '', postMessage: vi.fn(), onDidReceiveMessage: vi.fn() },
    title: 'Inspector',
    onDidDispose: vi.fn(),
    dispose: vi.fn(() => {
      p.onDidDispose.mock.calls[0]?.[0]?.();
    }),
    reveal: vi.fn(),
  };
  return p;
}

function makeSession(): ActiveSession {
  return fakeActiveSession({
    id: 1,
    handle: {},
    gci: {
      GciTsNbExecute: () => ({ success: true, err: { number: 0 } }),
      logout: () => ({ sessionFreed: true }),
    },
  });
}

let session: ActiveSession;

function open(oop = 100n, label = 'anAccount'): BasicInspector {
  return BasicInspector.create(session, oop, label);
}

/** Deliver a webview message to the panel, as the webview bridge would. */
function send(msg: Record<string, unknown>): void {
  panel.webview.onDidReceiveMessage.mock.calls[0][0](msg);
}

const postsOf = (command: string) =>
  panel.webview.postMessage.mock.calls
    .map((c) => c[0] as Record<string, unknown>)
    .filter((m) => m.command === command);

const HEADER = {
  className: 'Account',
  superclassName: 'Object',
  namedSize: 2,
  itemCount: 0,
  entryCount: 0,
  isBytes: false,
  byteSize: 0,
  isDictionary: false,
  printString: 'an Account',
  sizeUnit: '',
  writable: true,
  addKind: '' as const,
  removeKind: '' as const,
  committed: true,
  dynamicCount: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  settings.loadAllPageLimit = undefined;
  settings.sessionMode = undefined;
  session = makeSession();
  panel = makeMockPanel();
  vi.mocked(vscode.window.createWebviewPanel).mockImplementation(
    () => panel as unknown as vscode.WebviewPanel,
  );
  // Tests run in random order and `clearAllMocks` clears calls but not queued
  // return values, so every default a test may override is re-stated here.
  vi.mocked(queries.fetchObjectHeader).mockReturnValue(HEADER);
  vi.mocked(queries.fetchSlots).mockReturnValue([]);
  vi.mocked(queries.fetchItems).mockReturnValue([]);
  vi.mocked(queries.fetchEntries).mockReturnValue([]);
  vi.mocked(queries.fetchBytes).mockReturnValue([]);
  vi.mocked(queries.fetchBrowseLocation).mockReturnValue(null);
  vi.mocked(queries.fetchObjectHeaderAsync).mockResolvedValue(HEADER);
  vi.mocked(debug.evaluateWithReceiverToOop).mockReturnValue(777n);
  vi.mocked(edits.writeSlot).mockResolvedValue({ ok: true, previousOop: 500n });
  vi.mocked(edits.restoreSlot).mockResolvedValue({ ok: true });
  vi.mocked(edits.addElement).mockResolvedValue({ ok: true, addedOop: 909n, position: 4 });
  vi.mocked(edits.addEntry).mockResolvedValue({ ok: true, keyOop: 4242n });
  vi.mocked(edits.removeRows).mockResolvedValue({ ok: true, removed: 1 });
  vi.mocked(edits.revertAddedElement).mockResolvedValue({ ok: true });
  vi.mocked(edits.revertAddedEntry).mockResolvedValue({ ok: true });
  vi.mocked(edits.releaseHeld).mockResolvedValue(undefined);
  vi.mocked(edits.committedAmong).mockResolvedValue([]);
  vi.mocked(debug.isSpecialOop).mockReturnValue(false);
  // Claims are counted per session in module state; start each test with none.
  pins.forgetSession(session.id);
  autoCommit.status = 'off';
  // Panels stay in the static per-session registry until disposed; a leftover
  // from an earlier test would be closed by the next disposeForSession.
  (BasicInspector as unknown as { panels: unknown }).panels = new SessionPanelRegistry();
});

describe('opening the panel', () => {
  it('opens beside the editor without stealing focus from it', () => {
    open();

    expect(vscode.window.createWebviewPanel).toHaveBeenCalledWith(
      'gemstoneBasicInspector',
      'Inspector',
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      expect.objectContaining({ enableScripts: true, retainContextWhenHidden: true }),
    );
  });

  it('serves a page whose scripts are locked to a single nonce', () => {
    open();

    // Five script tags: the shared evaluate pane, the shared column model, the shared
    // column bookmark button, this panel's view, and the bootstrap that wires them together.
    // Counting them (rather than scanning for `<script`) keeps the assertion off
    // the `<script>` mentions inside the injected files' own comments.
    const nonce = /script-src 'nonce-([0-9a-f]{32})'/.exec(panel.webview.html)?.[1];
    expect(nonce).toBeDefined();
    expect(panel.webview.html).not.toContain('<script src');
    expect(panel.webview.html.split(`<script nonce="${nonce}">`)).toHaveLength(6);
  });

  it('serves the shared evaluate-pane script, ahead of the view that uses it', () => {
    open();

    const html = panel.webview.html;

    // The webview scripts are injected as raw text, so nothing links them: the view calls
    // `EvaluatePane.create` while wiring the pane, and a page that never defined that global — or
    // defined it after the view — throws there, leaving an evaluate pane that does nothing. Every
    // jsdom test loads the three scripts by hand, so the page itself is the only thing that can be
    // asked whether the real webview would have them, and in what order.
    const defined = html.indexOf('root.EvaluatePane =');
    const used = html.indexOf('EvaluatePane.create(');

    expect(defined).toBeGreaterThanOrEqual(0);
    expect(used).toBeGreaterThan(defined);
  });

  it('loads no script the content-security-policy would block', () => {
    open();

    // A `</script>` inside an injected file would close the block early and
    // strand the rest of it as page text, whatever the nonce says.
    expect(panel.webview.html.match(/<\/script>/g)).toHaveLength(5);
  });

  it("builds the header rows' menu of Copy and the column object's scans, and hands it to the view", () => {
    // The view is exercised in jsdom with a hand-built harness, so only the page
    // can say whether the real webview has the element the view needs.
    open();

    const html = panel.webview.html;
    const id = /headerCtxMenu:\s*document\.getElementById\('([^']+)'\)/.exec(html)?.[1];
    expect(id).toBeDefined();
    const menu = new RegExp(`<div id="${id}"[^>]*>([\\s\\S]*?)</div>\\s*</div>`).exec(html)?.[1];
    expect(menu).toBeDefined();
    const actions = Array.from(menu!.matchAll(/data-action="([^"]+)"/g), (m) => m[1]);
    expect(actions).toEqual(['copy', 'references', 'rootPath']);
  });

  it('offers both the value and, for an entry, its key on the row menu', () => {
    open();

    const html = panel.webview.html;
    const id = /ctxMenu:\s*document\.getElementById\('([^']+)'\)/.exec(html)?.[1];
    const menu = new RegExp(`<div id="${id}"[^>]*>([\\s\\S]*?)</div>\\s*</div>`).exec(html)?.[1];
    const items = Array.from(
      menu!.matchAll(/data-action="([^"]+)">([^<]*)</g),
      (m) => `${m[1]}: ${m[2]}`,
    );
    expect(items.slice(0, 4)).toEqual([
      'inspect: Inspect',
      'dive: Dive Here',
      'inspectKey: Inspect Key',
      'diveKey: Dive into Key',
    ]);
  });

  it('builds the status line under the columns and hands it to the view', () => {
    open();

    const html = panel.webview.html;
    const id = /statusLine:\s*document\.getElementById\('([^']+)'\)/.exec(html)?.[1];
    expect(id).toBeDefined();
    const strip = html.indexOf('<div id="columnStrip">');
    const line = html.indexOf(`<div id="${id}"`);
    expect(strip).toBeGreaterThan(-1);
    expect(line).toBeGreaterThan(strip);
  });

  it('sends the inspected object once the webview says it is ready', () => {
    open(100n, 'anAccount');

    send({ command: 'ready' });

    expect(postsOf('addRoot')[0]).toMatchObject({
      columnId: 0,
      oop: '100',
      label: 'anAccount',
      header: HEADER,
    });
  });

  it('still opens a column for an object the stone will not describe', () => {
    vi.mocked(queries.fetchObjectHeader).mockReturnValue(null);
    open();

    send({ command: 'ready' });

    expect(postsOf('addRoot')[0].header).toMatchObject({ className: '<unreadable>' });
  });

  it('says a column failed when a run refused its read, rather than showing it as unreadable', () => {
    vi.mocked(queries.fetchObjectHeader).mockImplementationOnce(() => {
      throw new Error('session busy');
    });
    open();

    send({ command: 'ready' });

    expect(postsOf('addRoot')[0]).toMatchObject({ oop: '100', failed: 'session busy' });
    expect(postsOf('addRoot')[0]).not.toHaveProperty('header');
  });
});

describe('serving a tab', () => {
  beforeEach(() => {
    open();
    send({ command: 'ready' });
  });

  it('reads named slots for the slots tab', () => {
    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'slots', from: 1 });

    expect(queries.fetchSlots).toHaveBeenCalledWith(expect.any(Function), 100n);
  });

  it('asks for one page of items at a time', () => {
    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 101 });

    expect(queries.fetchItems).toHaveBeenCalledWith(expect.any(Function), 100n, 101, 100);
  });

  // The print is awaited inside the message handler; one macrotask lets it settle.
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it('prints the object the tab asked for', async () => {
    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'print', from: 1 });
    await settle();

    expect(debug.fetchFullPrintString).toHaveBeenCalledWith(session, 100n);
    expect(postsOf('tabData').at(-1)).toEqual({
      command: 'tabData',
      columnId: 0,
      oop: '100',
      tab: 'print',
      from: 1,
      text: 'an Account',
      cutShortAt: 0,
    });
  });

  it('tells the tab the cap it stopped at when the print was cut short', async () => {
    vi.mocked(debug.fetchFullPrintString).mockResolvedValueOnce({
      text: '#( 1, 2...',
      cutShortAt: 1_000_000,
    });

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'print', from: 1 });
    await settle();

    expect(postsOf('tabData').at(-1)).toMatchObject({
      tab: 'print',
      text: '#( 1, 2...',
      cutShortAt: 1_000_000,
    });
  });

  it('tells the tab a failed print failed, rather than showing the error as the print', async () => {
    vi.mocked(debug.fetchFullPrintString).mockResolvedValueOnce({ error: 'session busy' });

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'print', from: 1 });
    await settle();

    expect(postsOf('tabData').filter((m) => m.tab === 'print')).toHaveLength(0);
    expect(postsOf('tabFailed').at(-1)).toEqual({
      command: 'tabFailed',
      columnId: 0,
      oop: '100',
      tab: 'print',
      error: 'session busy',
    });
  });

  it('tells the tab a refused read failed, so it does not wait for good', () => {
    vi.mocked(queries.fetchSlots).mockImplementationOnce(() => {
      throw new Error('session busy');
    });

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'slots', from: 1 });

    expect(postsOf('tabFailed').at(-1)).toEqual({
      command: 'tabFailed',
      columnId: 0,
      oop: '100',
      tab: 'slots',
      error: 'session busy',
    });
  });

  it('posts nothing when the panel closed while the gem printed', async () => {
    let finish!: (v: { text: string; cutShortAt: number }) => void;
    vi.mocked(debug.fetchFullPrintString).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'print', from: 1 });
    const before = postsOf('tabData').length;

    panel.dispose();
    finish({ text: 'late', cutShortAt: 0 });
    await settle();

    expect(postsOf('tabData')).toHaveLength(before);
  });

  /** A reader that answers full pages until `total` rows are gone. */
  function pagesOf(total: number) {
    return (_exec: unknown, _oop: bigint, from: number, count: number) =>
      Array.from({ length: Math.max(0, Math.min(count, total - from + 1)) }, (_, i) => ({
        label: `[${from + i}]`,
        value: '1',
        oop: '900',
        className: 'SmallInteger',
        index: from + i,
      }));
  }

  it('carries a Load all on from the rows already loaded', () => {
    vi.mocked(queries.fetchItems).mockImplementation(pagesOf(450));

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 101, all: true });

    expect(queries.fetchItems).toHaveBeenNthCalledWith(1, expect.any(Function), 100n, 101, 100);
    expect((postsOf('tabData').at(-1)!.rows as unknown[]).length).toBe(350);
  });

  /**
   * What a refetch after a write sends, so a tab the user had paged through
   * comes back the length it was rather than as page one.
   */
  it('reads on until it has the rows a refetch asked to restore', () => {
    vi.mocked(queries.fetchItems).mockImplementation(pagesOf(450));

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 1, through: 300 });

    expect(queries.fetchItems).toHaveBeenCalledTimes(3);
    expect((postsOf('tabData').at(-1)!.rows as unknown[]).length).toBe(300);
  });

  it('takes one page when a refetch has only one page to restore', () => {
    vi.mocked(queries.fetchItems).mockImplementation(pagesOf(450));

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 1, through: 100 });

    expect(queries.fetchItems).toHaveBeenCalledTimes(1);
  });

  it('stops a refetch at the same ceiling a Load all stops at', () => {
    vi.mocked(queries.fetchItems).mockImplementation(pagesOf(1_000_000));

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 1, through: 20_000 });

    expect((postsOf('tabData').at(-1)!.rows as unknown[]).length).toBe(5000);
  });

  it('reports no ceiling for a plain Load more, which only ever wanted one page', () => {
    vi.mocked(queries.fetchItems).mockImplementation(pagesOf(1_000_000));

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 101 });

    expect(postsOf('tabData').at(-1)).toMatchObject({ stoppedAtLimit: false });
  });

  it('falls back to the standard ceiling when the setting is nonsense', () => {
    settings.loadAllPageLimit = 0;
    vi.mocked(queries.fetchItems).mockImplementation(pagesOf(1_000_000));

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 1, all: true });

    expect((postsOf('tabData').at(-1)!.rows as unknown[]).length).toBe(5000);
  });

  /**
   * Items, Entries and Bytes share one paging path, so each guarantee is
   * checked on all three: a slip in one tab's settings shows only on that tab.
   */
  describe.each([
    { tab: 'items', fetch: 'fetchItems', pageSize: 100, field: 'rows' },
    { tab: 'entries', fetch: 'fetchEntries', pageSize: 100, field: 'rows' },
    { tab: 'bytes', fetch: 'fetchBytes', pageSize: 400, field: 'bytes' },
  ] as const)('the $tab tab', ({ tab, fetch, pageSize, field }) => {
    function holding(total: number) {
      vi.mocked(queries[fetch]).mockImplementation(pagesOf(total) as never);
    }
    function shown(): number {
      return (postsOf('tabData').at(-1)![field] as unknown[]).length;
    }

    it('reads one page of its own size', () => {
      holding(1_000_000);

      send({ command: 'fetchTab', columnId: 0, oop: '100', tab, from: 1 });

      expect(queries[fetch]).toHaveBeenCalledTimes(1);
      expect(queries[fetch]).toHaveBeenCalledWith(expect.anything(), 100n, 1, pageSize);
      expect(shown()).toBe(pageSize);
    });

    it('reads to the end of the object for a Load all', () => {
      holding(pageSize * 3 + 7);

      send({ command: 'fetchTab', columnId: 0, oop: '100', tab, from: 1, all: true });

      expect(shown()).toBe(pageSize * 3 + 7);
      expect(postsOf('tabData').at(-1)).toMatchObject({ stoppedAtLimit: false });
    });

    it('reads back to the length it had after a write', () => {
      holding(1_000_000);

      send({ command: 'fetchTab', columnId: 0, oop: '100', tab, from: 1, through: pageSize * 3 });

      expect(shown()).toBe(pageSize * 3);
    });

    it('stops a Load all at the ceiling, and says how many rows a click is worth', () => {
      holding(1_000_000);

      send({ command: 'fetchTab', columnId: 0, oop: '100', tab, from: 1, all: true });

      expect(shown()).toBe(pageSize * 50);
      expect(postsOf('tabData').at(-1)).toMatchObject({
        stoppedAtLimit: true,
        loadAllRows: pageSize * 50,
      });
    });

    it('stops a Load all where the user set the ceiling', () => {
      settings.loadAllPageLimit = 2;
      holding(1_000_000);

      send({ command: 'fetchTab', columnId: 0, oop: '100', tab, from: 1, all: true });

      expect(shown()).toBe(pageSize * 2);
      expect(postsOf('tabData').at(-1)).toMatchObject({ loadAllRows: pageSize * 2 });
    });
  });

  it('sends the Meta tab what the stone says about the object', () => {
    const meta = { className: 'Account' } as unknown as ReturnType<typeof queries.fetchObjectMeta>;
    vi.mocked(queries.fetchObjectMeta).mockReturnValue(meta);

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'meta', from: 1 });

    expect(postsOf('tabData').at(-1)).toMatchObject({ tab: 'meta', meta });
  });

  it('answers the column that asked, so a stale reply cannot land elsewhere', () => {
    send({ command: 'fetchTab', columnId: 7, oop: '100', tab: 'slots', from: 1 });

    expect(postsOf('tabData').at(-1)).toMatchObject({ columnId: 7, tab: 'slots' });
  });
});

describe('drilling and diving', () => {
  beforeEach(() => {
    open();
    send({ command: 'ready' });
  });

  it('gives a drilled column its own id, to the right of its source', () => {
    send({ command: 'inspectRow', sourceColumnId: 0, oop: '900', label: 'balance' });

    expect(postsOf('addChild')[0]).toMatchObject({
      columnId: 1,
      sourceColumnId: 0,
      oop: '900',
      label: 'balance',
    });
  });

  it('never reuses a column id across drills', () => {
    send({ command: 'inspectRow', sourceColumnId: 0, oop: '900', label: 'a' });
    send({ command: 'inspectRow', sourceColumnId: 0, oop: '901', label: 'b' });

    expect(postsOf('addChild').map((m) => m.columnId)).toEqual([1, 2]);
  });

  it('replaces a column in place on a dive, keeping its id', () => {
    send({ command: 'diveHere', columnId: 0, oop: '900', label: 'balance', remember: true });

    expect(postsOf('replaceColumn')[0]).toMatchObject({ columnId: 0, oop: '900' });
  });

  it('echoes back whether a dive should be remembered, since the webview owns the history', () => {
    send({ command: 'diveHere', columnId: 0, oop: '900', label: 'b', remember: false });

    expect(postsOf('replaceColumn')[0]).toMatchObject({ remember: false });
  });
});

/** Let the panel's pending writes, and what follows them, run to the end. */
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('editing a slot', () => {
  const EDIT = {
    command: 'setSlot',
    columnId: 0,
    oop: '100',
    kind: 'instvar',
    index: 2,
    expression: 'self balance * 2',
  };
  const REVERT = { command: 'revertSlot', columnId: 0, oop: '100', kind: 'instvar', index: 2 };

  beforeEach(() => {
    open();
    send({ command: 'ready' });
  });

  it('evaluates the expression and writes the slot in one call to the stone', async () => {
    send(EDIT);
    await settle();

    expect(edits.writeSlot).toHaveBeenCalledTimes(1);
    expect(vi.mocked(edits.writeSlot).mock.calls[0].slice(1, 4)).toEqual([
      100n,
      { kind: 'instvar', index: 2, keyOop: undefined },
      'self balance * 2',
    ]);
    expect(postsOf('setSlotResult').at(-1)).toMatchObject({ ok: true });
  });

  it("sends the object's header, re-read, with an edit's result, since its print has changed", async () => {
    vi.mocked(queries.fetchObjectHeaderAsync).mockResolvedValueOnce({
      ...HEADER,
      printString: 'an Account (84)',
    });

    send(EDIT);
    await settle();

    expect(postsOf('setSlotResult').at(-1)).toMatchObject({
      ok: true,
      header: { printString: 'an Account (84)' },
    });
  });

  it("sends the object's header, re-read, with a revert's result", async () => {
    send(EDIT);
    await settle();
    vi.mocked(queries.fetchObjectHeaderAsync).mockResolvedValueOnce({
      ...HEADER,
      printString: 'an Account (42)',
    });

    send(REVERT);
    await settle();

    expect(postsOf('setSlotResult').at(-1)).toMatchObject({
      ok: true,
      header: { printString: 'an Account (42)' },
    });
  });

  it('runs the write without blocking, answering the webview once the stone has', async () => {
    let answer!: (v: { ok: true; previousOop: bigint }) => void;
    vi.mocked(edits.writeSlot).mockReturnValueOnce(new Promise((r) => (answer = r)));

    send(EDIT);
    expect(postsOf('setSlotResult')).toHaveLength(0);

    answer({ ok: true, previousOop: 500n });
    await settle();
    expect(postsOf('setSlotResult').at(-1)).toMatchObject({ ok: true });
  });

  it('waits, showing it is waiting, for a run holding the session, rather than being refused', async () => {
    const waiting = vi.fn();
    vi.mocked(browser.orderedEditNbQueryExecutorUsing).mockReturnValueOnce(waiting);

    send(EDIT);
    await settle();

    expect(vi.mocked(edits.writeSlot).mock.calls[0][0]).toBe(waiting);
    expect(browser.orderedEditNbQueryExecutorUsing).toHaveBeenLastCalledWith(
      session,
      'GemStone: Changing the object…',
    );
  });

  it('refuses an edit of a position that no longer holds the element the user saw', async () => {
    send({ ...EDIT, kind: 'indexed', index: 3, valueOop: '901' });
    await settle();

    expect(vi.mocked(edits.writeSlot).mock.calls[0][2]).toEqual({
      kind: 'indexed',
      index: 3,
      keyOop: undefined,
      expectOop: 901n,
    });
  });

  it('names the element the user saw with every edit of a position, an earlier edit of it still going or not', async () => {
    let answer!: (v: { ok: true; previousOop: bigint }) => void;
    vi.mocked(edits.writeSlot).mockReturnValueOnce(new Promise((r) => (answer = r)));
    send({ ...EDIT, kind: 'indexed', index: 3, valueOop: '901' });
    send({ ...EDIT, kind: 'indexed', index: 3, valueOop: '901', expression: '2' });
    answer({ ok: true, previousOop: 500n });
    await settle();
    send({ ...EDIT, kind: 'indexed', index: 3, valueOop: '903' });
    await settle();

    expect(vi.mocked(edits.writeSlot).mock.calls.map((c) => c[2].expectOop)).toEqual([
      901n,
      901n,
      903n,
    ]);
  });

  it('expects no element for a slot that is not a position', async () => {
    send({ ...EDIT, valueOop: '901' });
    await settle();

    expect(vi.mocked(edits.writeSlot).mock.calls[0][2].expectOop).toBeUndefined();
  });

  it('refuses a revert of a position that no longer holds the element the user saw', async () => {
    send({ ...EDIT, kind: 'indexed', index: 3, valueOop: '901' });
    await settle();
    send({ ...REVERT, kind: 'indexed', index: 3, valueOop: '777' });
    await settle();

    expect(vi.mocked(edits.restoreSlot).mock.calls[0][2]).toMatchObject({ expectOop: 777n });
  });

  it('writes a dictionary entry at its key, not at a slot number', async () => {
    send({ ...EDIT, kind: 'entry', index: 0, keyOop: '800' });
    await settle();

    expect(vi.mocked(edits.writeSlot).mock.calls[0][2]).toEqual({
      kind: 'entry',
      index: 0,
      keyOop: 800n,
    });
  });

  it('reports why a write was refused, and records nothing to revert', async () => {
    vi.mocked(edits.writeSlot).mockResolvedValueOnce({ ok: false, error: 'Session is busy' });

    send(EDIT);
    await settle();
    send(REVERT);
    await settle();

    expect(postsOf('setSlotResult').map((m) => m.ok)).toEqual([false, false]);
    expect(postsOf('setSlotResult')[0].error).toBe('Session is busy');
    expect(edits.restoreSlot).not.toHaveBeenCalled();
  });

  it('keeps the value from before the first edit only, so revert goes back to the original', async () => {
    send(EDIT);
    await settle();
    vi.mocked(edits.writeSlot).mockResolvedValueOnce({ ok: true, previousOop: 999n });
    send({ ...EDIT, expression: 'self balance * 3' });
    await settle();

    send(REVERT);
    await settle();

    expect(vi.mocked(edits.writeSlot).mock.calls[0][4]).not.toBeNull();
    expect(vi.mocked(edits.writeSlot).mock.calls[1][4]).toBeNull();
    expect(vi.mocked(edits.restoreSlot).mock.calls[0].slice(1)).toEqual([
      100n,
      { kind: 'instvar', index: 2, keyOop: undefined },
      500n,
    ]);
  });

  it('restores the original without evaluating anything', async () => {
    send(EDIT);
    await settle();

    send(REVERT);
    await settle();

    expect(edits.writeSlot).toHaveBeenCalledTimes(1);
    expect(postsOf('setSlotResult').at(-1)).toMatchObject({ ok: true });
  });

  it('auto-commits the edit and the revert, and not a write that failed', async () => {
    send(EDIT);
    await settle();
    send(REVERT);
    await settle();
    vi.mocked(edits.writeSlot).mockResolvedValueOnce({ ok: false, error: 'nope' });
    send(EDIT);
    await settle();

    expect(autoCommitAfterWriteNb).toHaveBeenCalledTimes(2);
  });

  it('commits an edit and a revert without blocking, through a commit that a run refuses rather than waits for', async () => {
    const committing = vi.fn();
    vi.mocked(browser.queuedNbQueryExecutorUsing).mockImplementation((_s, title) =>
      title === 'GemStone: Committing…' ? committing : vi.fn(),
    );
    send(EDIT);
    await settle();
    send(REVERT);
    await settle();

    expect(vi.mocked(autoCommitAfterWriteNb).mock.calls).toEqual([
      [session, 'Inspector value edit', committing],
      [session, 'Inspector value revert', committing],
    ]);
    expect(autoCommitAfterWrite).not.toHaveBeenCalled();
  });

  it('reads the object again after an edit or a revert as a read, which a run refuses rather than waits for', async () => {
    const reading = vi.fn();
    vi.mocked(browser.queuedNbQueryExecutorUsing).mockImplementation((_s, title) =>
      title === 'GemStone: Reading the object…' ? reading : vi.fn(),
    );
    send(EDIT);
    await settle();
    send(REVERT);
    await settle();

    expect(vi.mocked(queries.fetchObjectHeaderAsync).mock.calls.map((c) => c[0])).toEqual([
      reading,
      reading,
    ]);
  });

  it('says so rather than guessing when a slot has no recorded original', async () => {
    send(REVERT);
    await settle();

    expect(postsOf('setSlotResult').at(-1)).toMatchObject({ ok: false });
    expect(edits.restoreSlot).not.toHaveBeenCalled();
  });

  it('marks an edited slot so its rows come back offering a revert', async () => {
    vi.mocked(queries.fetchSlots).mockReturnValue([
      { label: 'owner', value: "'Fred'", oop: '901', className: 'String', index: 1 },
      { label: 'balance', value: '84', oop: '902', className: 'SmallInteger', index: 2 },
    ]);
    send(EDIT);
    await settle();

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'slots', from: 1 });

    const rows = postsOf('tabData').at(-1)!.rows as { label: string; revertible?: boolean }[];
    expect(rows.map((r) => r.revertible)).toEqual([undefined, true]);
  });

  it('stops marking a slot once its original has been put back', async () => {
    vi.mocked(queries.fetchSlots).mockReturnValue([
      { label: 'balance', value: '42', oop: '902', className: 'SmallInteger', index: 2 },
    ]);
    send(EDIT);
    await settle();
    send(REVERT);
    await settle();

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'slots', from: 1 });

    const rows = postsOf('tabData').at(-1)!.rows as { revertible?: boolean }[];
    expect(rows[0].revertible).toBeUndefined();
  });

  it('lets go of every value it kept for a revert when the panel closes', async () => {
    send(EDIT);
    await settle();

    panel.dispose();
    await settle();

    expect(edits.releaseHeld).toHaveBeenCalledTimes(1);
    expect(vi.mocked(edits.releaseHeld).mock.calls[0][1]).toBe(
      vi.mocked(edits.writeSlot).mock.calls[0][4],
    );
  });

  it('lets go through a quiet edit, so a run started just before it is waited out, not refused', async () => {
    send(EDIT);
    await settle();
    const quiet = vi.fn();
    vi.mocked(browser.orderedEditNbQueryExecutorUsing).mockImplementation((_s, _t, opts) =>
      opts?.quiet ? quiet : vi.fn(),
    );

    panel.dispose();
    await settle();

    expect(vi.mocked(edits.releaseHeld).mock.calls[0][0]).toBe(quiet);
  });

  it('waits for a print still holding the session before letting go', async () => {
    let finish!: (v: { text: string; cutShortAt: number }) => void;
    vi.mocked(debug.fetchFullPrintString).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    send(EDIT);
    await settle();
    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'print', from: 1 });

    panel.dispose();
    await settle();
    expect(edits.releaseHeld).not.toHaveBeenCalled();

    finish({ text: 'late', cutShortAt: 0 });
    await settle();
    expect(edits.releaseHeld).toHaveBeenCalledTimes(1);
  });

  it('waits for a write still holding the session before letting go', async () => {
    send(EDIT);
    await settle();
    let answer!: (v: { ok: true; previousOop: bigint }) => void;
    vi.mocked(edits.writeSlot).mockReturnValueOnce(new Promise((r) => (answer = r)));
    send({ ...EDIT, index: 1 });

    panel.dispose();
    await settle();
    expect(edits.releaseHeld).not.toHaveBeenCalled();

    answer({ ok: true, previousOop: 501n });
    await settle();
    expect(edits.releaseHeld).toHaveBeenCalledTimes(1);
  });

  it('reverts to the original even when two edits of one slot were in flight at once', async () => {
    let first!: (v: { ok: true; previousOop: bigint }) => void;
    let second!: (v: { ok: true; previousOop: bigint }) => void;
    vi.mocked(edits.writeSlot)
      .mockReturnValueOnce(new Promise((r) => (first = r)))
      .mockReturnValueOnce(new Promise((r) => (second = r)));
    send(EDIT);
    send({ ...EDIT, expression: '7' });

    first({ ok: true, previousOop: 500n });
    await settle();
    second({ ok: true, previousOop: 600n });
    await settle();
    send(REVERT);
    await settle();

    expect(vi.mocked(edits.restoreSlot).mock.calls[0][3]).toBe(500n);
  });

  it('says the session is busy, rather than show an empty tab, when a re-read finds it held', async () => {
    vi.mocked(queries.fetchItems).mockReturnValue([]);
    startNonBlockingCall(session);

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 1 });

    expect(postsOf('tabData')).toHaveLength(0);
    expect(postsOf('tabFailed').at(-1)).toMatchObject({ tab: 'items' });
    expect(queries.fetchItems).not.toHaveBeenCalled();
  });

  it('posts nothing when the panel closed while the stone wrote', async () => {
    let answer!: (v: { ok: true; previousOop: bigint }) => void;
    vi.mocked(edits.writeSlot).mockReturnValueOnce(new Promise((r) => (answer = r)));
    send(EDIT);

    panel.dispose();
    answer({ ok: true, previousOop: 500n });
    await settle();

    expect(postsOf('setSlotResult')).toHaveLength(0);
  });
});

describe('adding to a collection', () => {
  const COLLECTION = {
    ...HEADER,
    className: 'OrderedCollection',
    namedSize: 0,
    itemCount: 3,
    addKind: 'element' as const,
    removeKind: 'index' as const,
  };
  const ADD = { command: 'addElement', columnId: 0, oop: '100', expression: '4 + 5' };
  const item = (index: number, oop: string) => ({
    label: `[${index}]`,
    value: oop,
    oop,
    className: 'SmallInteger',
    index,
  });

  beforeEach(() => {
    vi.mocked(queries.fetchObjectHeader).mockReturnValue(COLLECTION);
    open();
    send({ command: 'ready' });
  });

  it('adds what the expression answers, in one call to the stone', async () => {
    send(ADD);
    await settle();

    expect(vi.mocked(edits.addElement).mock.calls[0].slice(1, 3)).toEqual([100n, '4 + 5']);
  });

  it("sends the column the collection's new header, so its count and tab are current", async () => {
    vi.mocked(queries.fetchObjectHeaderAsync).mockResolvedValueOnce({
      ...COLLECTION,
      itemCount: 4,
    });

    send(ADD);
    await settle();

    expect(postsOf('structureResult').at(-1)).toMatchObject({
      columnId: 0,
      ok: true,
      header: { itemCount: 4 },
    });
  });

  it('keeps the typed expression and reports why when the add fails', async () => {
    vi.mocked(edits.addElement).mockResolvedValueOnce({ ok: false, error: 'CompileError' });

    send(ADD);
    await settle();

    expect(postsOf('structureResult').at(-1)).toMatchObject({ ok: false, error: 'CompileError' });
    expect(autoCommitAfterWriteNb).not.toHaveBeenCalled();
  });

  it('auto-commits an add', async () => {
    send(ADD);
    await settle();

    expect(autoCommitAfterWriteNb).toHaveBeenCalledTimes(1);
  });

  it('offers a revert on the row it added, and nowhere else', async () => {
    vi.mocked(edits.addElement).mockResolvedValueOnce({ ok: true, addedOop: 909n, position: 4 });
    vi.mocked(queries.fetchItems).mockReturnValue([item(1, '901'), item(4, '909')]);
    send(ADD);
    await settle();

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 1 });

    const rows = postsOf('tabData').at(-1)!.rows as { revertsAdd?: boolean }[];
    expect(rows.map((r) => r.revertsAdd)).toEqual([undefined, true]);
  });

  it('undoes an add by removing the very object it added', async () => {
    vi.mocked(edits.addElement).mockResolvedValueOnce({ ok: true, addedOop: 909n, position: 4 });
    send(ADD);
    await settle();

    send({ command: 'revertAdd', columnId: 0, oop: '100', rowOop: '909', index: 4 });
    await settle();

    expect(vi.mocked(edits.revertAddedElement).mock.calls[0].slice(1)).toEqual([100n, 909n, 4]);
    expect(postsOf('structureResult').at(-1)).toMatchObject({ ok: true });
  });

  it('offers no second revert of an add once it has been undone', async () => {
    vi.mocked(edits.addElement).mockResolvedValueOnce({ ok: true, addedOop: 909n, position: 4 });
    vi.mocked(queries.fetchItems).mockReturnValue([item(4, '909')]);
    send(ADD);
    await settle();
    send({ command: 'revertAdd', columnId: 0, oop: '100', rowOop: '909', index: 4 });
    await settle();

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 1 });

    const rows = postsOf('tabData').at(-1)!.rows as { revertsAdd?: boolean }[];
    expect(rows[0].revertsAdd).toBeUndefined();
  });

  it('offers the revert only on the copy it added when the collection already held that object', async () => {
    vi.mocked(edits.addElement).mockResolvedValueOnce({ ok: true, addedOop: 909n, position: 4 });
    vi.mocked(queries.fetchItems).mockReturnValue([item(1, '909'), item(4, '909')]);
    send(ADD);
    await settle();

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 1 });

    const rows = postsOf('tabData').at(-1)!.rows as { revertsAdd?: boolean }[];
    expect(rows.map((r) => r.revertsAdd)).toEqual([undefined, true]);
  });

  it('keeps offering to undo an add the stone refused to undo, since it is still there', async () => {
    vi.mocked(queries.fetchItems).mockReturnValue([item(4, '909')]);
    vi.mocked(edits.revertAddedElement).mockResolvedValueOnce({
      ok: false,
      error: 'Session is busy',
    });
    send(ADD);
    await settle();
    send({ command: 'revertAdd', columnId: 0, oop: '100', rowOop: '909', index: 4 });
    await settle();

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 1 });

    const rows = postsOf('tabData').at(-1)!.rows as { revertsAdd?: boolean }[];
    expect(rows[0].revertsAdd).toBe(true);
  });

  it('stops offering to undo an add that is no longer there', async () => {
    vi.mocked(queries.fetchItems).mockReturnValue([item(4, '909')]);
    vi.mocked(edits.revertAddedElement).mockResolvedValueOnce({
      ok: false,
      error: edits.ADDED_ELEMENT_GONE,
      gone: true,
    });
    send(ADD);
    await settle();
    send({ command: 'revertAdd', columnId: 0, oop: '100', rowOop: '909', index: 4 });
    await settle();

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 1 });

    const rows = postsOf('tabData').at(-1)!.rows as { revertsAdd?: boolean }[];
    expect(rows[0].revertsAdd).toBeUndefined();
  });

  it('follows an added element up when rows before it are removed', async () => {
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('Remove' as never);
    send(ADD);
    await settle();
    send({
      command: 'removeRow',
      columnId: 0,
      oop: '100',
      by: 'index',
      rows: [{ index: 1, rowOop: '901', description: 'element 1' }],
      from: 'OrderedCollection',
    });
    await settle();
    vi.mocked(queries.fetchItems).mockReturnValue([item(3, '909')]);

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 1 });
    send({ command: 'revertAdd', columnId: 0, oop: '100', rowOop: '909', index: 3 });
    await settle();

    expect((postsOf('tabData').at(-1)!.rows as { revertsAdd?: boolean }[])[0].revertsAdd).toBe(
      true,
    );
    expect(vi.mocked(edits.revertAddedElement).mock.calls[0].slice(1)).toEqual([100n, 909n, 3]);
  });

  it('asks the stone nothing to undo an add it has no record of', async () => {
    send({ command: 'revertAdd', columnId: 0, oop: '100', rowOop: '909', index: 4 });
    await settle();

    expect(edits.revertAddedElement).not.toHaveBeenCalled();
    expect(postsOf('structureResult').at(-1)).toMatchObject({
      ok: false,
      error: edits.ADDED_ELEMENT_GONE,
    });
  });

  it('follows an added element down when a later add is sorted in ahead of it', async () => {
    vi.mocked(edits.addElement)
      .mockResolvedValueOnce({ ok: true, addedOop: 909n, position: 4 })
      .mockResolvedValueOnce({ ok: true, addedOop: 910n, position: 2 });
    send(ADD);
    await settle();
    send(ADD);
    await settle();
    vi.mocked(queries.fetchItems).mockReturnValue([item(2, '910'), item(5, '909')]);

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 1 });

    const rows = postsOf('tabData').at(-1)!.rows as { revertsAdd?: boolean }[];
    expect(rows.map((r) => r.revertsAdd)).toEqual([true, true]);
  });

  it('keeps the reverts on rows an append did not move', async () => {
    vi.mocked(edits.addElement).mockResolvedValueOnce({ ok: true, addedOop: 909n, position: 4 });
    send({
      command: 'setSlot',
      columnId: 0,
      oop: '100',
      kind: 'indexed',
      index: 2,
      expression: '0',
    });
    await settle();

    send(ADD);
    await settle();
    send({ command: 'revertSlot', columnId: 0, oop: '100', kind: 'indexed', index: 2 });
    await settle();

    expect(edits.restoreSlot).toHaveBeenCalledTimes(1);
  });

  it('drops the reverts on rows that undoing an insert moved', async () => {
    vi.mocked(edits.addElement).mockResolvedValueOnce({ ok: true, addedOop: 909n, position: 2 });
    send(ADD);
    await settle();
    send({
      command: 'setSlot',
      columnId: 0,
      oop: '100',
      kind: 'indexed',
      index: 3,
      expression: '0',
    });
    await settle();

    send({ command: 'revertAdd', columnId: 0, oop: '100', rowOop: '909', index: 2 });
    await settle();
    send({ command: 'revertSlot', columnId: 0, oop: '100', kind: 'indexed', index: 3 });
    await settle();

    expect(edits.restoreSlot).not.toHaveBeenCalled();
  });

  it('drops the reverts on rows an insert moved, rather than restore the wrong one', async () => {
    vi.mocked(edits.addElement).mockResolvedValueOnce({ ok: true, addedOop: 909n, position: 2 });
    send({
      command: 'setSlot',
      columnId: 0,
      oop: '100',
      kind: 'indexed',
      index: 3,
      expression: '0',
    });
    await settle();

    send(ADD);
    await settle();
    send({ command: 'revertSlot', columnId: 0, oop: '100', kind: 'indexed', index: 3 });
    await settle();

    expect(edits.restoreSlot).not.toHaveBeenCalled();
  });

  it('adds a key and its value to a dictionary, both evaluated by the stone', async () => {
    send({
      command: 'addEntry',
      columnId: 0,
      oop: '100',
      keyExpression: '#rate',
      valueExpression: '0.5',
    });
    await settle();

    expect(vi.mocked(edits.addEntry).mock.calls[0].slice(1, 4)).toEqual([100n, '#rate', '0.5']);
  });

  it('offers a revert on the key it added, which removes that key', async () => {
    vi.mocked(edits.addEntry).mockResolvedValueOnce({ ok: true, keyOop: 4242n });
    vi.mocked(queries.fetchEntries).mockReturnValue([
      { label: '#rate', value: '0.5', oop: '950', className: 'Float', index: 0, keyOop: '4242' },
    ]);
    send({
      command: 'addEntry',
      columnId: 0,
      oop: '100',
      keyExpression: '#rate',
      valueExpression: '0.5',
    });
    await settle();
    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'entries', from: 1 });
    expect((postsOf('tabData').at(-1)!.rows as { revertsAdd?: boolean }[])[0].revertsAdd).toBe(
      true,
    );

    send({ command: 'revertAdd', columnId: 0, oop: '100', keyOop: '4242' });
    await settle();

    expect(vi.mocked(edits.revertAddedEntry).mock.calls[0].slice(1)).toEqual([100n, 4242n]);
  });
});

describe('removing from a collection', () => {
  const COLLECTION = {
    ...HEADER,
    className: 'OrderedCollection',
    namedSize: 0,
    itemCount: 3,
    addKind: 'element' as const,
    removeKind: 'index' as const,
  };
  const REMOVE = {
    command: 'removeRow',
    columnId: 0,
    oop: '100',
    by: 'index',
    rows: [{ index: 2, rowOop: '902', description: 'element 2 (42)' }],
    from: 'OrderedCollection',
    committed: true,
  };
  /** A removal of one key, by its OOP. */
  const removeKey = (keyOop: string) => ({
    ...REMOVE,
    by: 'key',
    rows: [{ index: 0, keyOop, description: `key #k${keyOop}` }],
  });

  beforeEach(() => {
    vi.mocked(queries.fetchObjectHeader).mockReturnValue(COLLECTION);
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Remove' as never);
    open();
    send({ command: 'ready' });
  });

  it('asks before removing, naming what goes and where from', async () => {
    send(REMOVE);
    await settle();

    const [message, options] = vi.mocked(vscode.window.showWarningMessage).mock.calls[0];
    expect(message).toBe('Remove element 2 (42) from this OrderedCollection?');
    expect(options).toMatchObject({ modal: true });
  });

  it('reads the collection again after a removal as a read, which a run refuses rather than waits for', async () => {
    const reading = vi.fn();
    vi.mocked(browser.queuedNbQueryExecutorUsing).mockImplementation((_s, title) =>
      title === 'GemStone: Reading the object…' ? reading : vi.fn(),
    );
    vi.mocked(queries.fetchObjectHeaderAsync).mockClear();

    send(REMOVE);
    await settle();

    expect(vi.mocked(queries.fetchObjectHeaderAsync).mock.calls.at(-1)?.[0]).toBe(reading);
  });

  it('removes nothing when the user cancels', async () => {
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(undefined);

    send(REMOVE);
    await settle();

    expect(edits.removeRows).not.toHaveBeenCalled();
    expect(postsOf('structureResult')).toHaveLength(0);
  });

  it('says the removal cannot be reverted, and that Abort undoes it with every other uncommitted change, with auto-commit off', async () => {
    send(REMOVE);
    await settle();

    const options = vi.mocked(vscode.window.showWarningMessage).mock.calls[0][1] as {
      detail: string;
    };
    expect(options.detail).toMatch(/can't put back what you remove/);
    expect(options.detail).toMatch(
      /Abort undoes the removal, but it also undoes every other change/,
    );
  });

  it('says the removal cannot be undone at all, with auto-commit on', async () => {
    autoCommit.status = 'on';

    send(REMOVE);
    await settle();

    const options = vi.mocked(vscode.window.showWarningMessage).mock.calls[0][1] as {
      detail: string;
    };
    expect(options.detail).toMatch(/committed at once and can't be undone/);
  });

  it('says nothing undoes the removal from a collection that was never committed', async () => {
    send({ ...REMOVE, committed: false });
    await settle();

    const options = vi.mocked(vscode.window.showWarningMessage).mock.calls[0][1] as {
      detail: string;
    };
    expect(options.detail).toMatch(/never been committed/);
    expect(options.detail).not.toMatch(/Abort undoes/);
  });

  it('says nothing undoes the removal from a never-committed collection, auto-commit or not', async () => {
    autoCommit.status = 'on';

    send({ ...REMOVE, committed: false });
    await settle();

    const options = vi.mocked(vscode.window.showWarningMessage).mock.calls[0][1] as {
      detail: string;
    };
    expect(options.detail).toMatch(/never been committed/);
  });

  it('removes from an ordered collection by position, only if it still holds the element the user saw', async () => {
    send(REMOVE);
    await settle();

    expect(vi.mocked(edits.removeRows).mock.calls[0].slice(1)).toEqual([
      100n,
      { by: 'index', indexes: [2], expectOops: [902n] },
    ]);
    expect(postsOf('structureResult').at(-1)).toMatchObject({ ok: true });
  });

  it('removes from an unordered collection the element itself', async () => {
    send({ ...REMOVE, by: 'element', rows: [{ index: 0, rowOop: '902', description: '42' }] });
    await settle();

    expect(vi.mocked(edits.removeRows).mock.calls[0].slice(1)).toEqual([
      100n,
      { by: 'element', elementOops: [902n] },
    ]);
  });

  it('removes a dictionary entry by its key', async () => {
    send(removeKey('4242'));
    await settle();

    expect(vi.mocked(edits.removeRows).mock.calls[0].slice(1)).toEqual([
      100n,
      { by: 'key', keyOops: [4242n] },
    ]);
  });

  it('auto-commits a removal', async () => {
    send(REMOVE);
    await settle();

    expect(autoCommitAfterWriteNb).toHaveBeenCalledTimes(1);
  });

  it('drops the reverts on the removed row and every row after it, and keeps the ones before', async () => {
    for (const index of [1, 2, 3]) {
      send({
        command: 'setSlot',
        columnId: 0,
        oop: '100',
        kind: 'indexed',
        index,
        expression: '0',
      });
      await settle();
    }

    send(REMOVE);
    await settle();
    for (const index of [1, 2, 3]) {
      send({ command: 'revertSlot', columnId: 0, oop: '100', kind: 'indexed', index });
      await settle();
    }

    expect(vi.mocked(edits.restoreSlot).mock.calls.map((c) => c[2])).toEqual([
      { kind: 'indexed', index: 1, keyOop: undefined },
    ]);
  });

  it("drops the removed key's revert only, keeping the other keys' reverts", async () => {
    for (const keyOop of ['4242', '4343']) {
      send({
        command: 'setSlot',
        columnId: 0,
        oop: '100',
        kind: 'entry',
        index: 0,
        keyOop,
        expression: '0',
      });
      await settle();
    }

    send(removeKey('4242'));
    await settle();
    for (const keyOop of ['4242', '4343']) {
      send({ command: 'revertSlot', columnId: 0, oop: '100', kind: 'entry', index: 0, keyOop });
      await settle();
    }

    expect(vi.mocked(edits.restoreSlot).mock.calls.map((c) => c[2])).toEqual([
      { kind: 'entry', index: 0, keyOop: 4343n },
    ]);
  });

  it('stops offering to take back an element once it has been removed', async () => {
    vi.mocked(edits.addElement).mockResolvedValueOnce({ ok: true, addedOop: 902n, position: 2 });
    vi.mocked(queries.fetchItems).mockReturnValue([
      { label: '[2]', value: '902', oop: '902', className: 'SmallInteger', index: 2 },
    ]);
    send({ command: 'addElement', columnId: 0, oop: '100', expression: '42' });
    await settle();

    send(REMOVE);
    await settle();
    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 1 });

    expect(
      (postsOf('tabData').at(-1)!.rows as { revertsAdd?: boolean }[])[0].revertsAdd,
    ).toBeUndefined();
  });

  it('stops offering to take back a key once it has been removed', async () => {
    vi.mocked(edits.addEntry).mockResolvedValueOnce({ ok: true, keyOop: 4242n });
    vi.mocked(queries.fetchEntries).mockReturnValue([
      {
        label: '#rate',
        value: '1',
        oop: '950',
        className: 'SmallInteger',
        index: 0,
        keyOop: '4242',
      },
    ]);
    send({
      command: 'addEntry',
      columnId: 0,
      oop: '100',
      keyExpression: '#rate',
      valueExpression: '1',
    });
    await settle();

    send(removeKey('4242'));
    await settle();
    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'entries', from: 1 });

    expect(
      (postsOf('tabData').at(-1)!.rows as { revertsAdd?: boolean }[])[0].revertsAdd,
    ).toBeUndefined();
  });

  it('reports a removal the stone refused, and keeps every revert', async () => {
    send({
      command: 'setSlot',
      columnId: 0,
      oop: '100',
      kind: 'indexed',
      index: 3,
      expression: '0',
    });
    await settle();
    vi.mocked(edits.removeRows).mockResolvedValueOnce({
      ok: false,
      error: "You don't have permission to change this object.",
    });

    send(REMOVE);
    await settle();
    send({ command: 'revertSlot', columnId: 0, oop: '100', kind: 'indexed', index: 3 });
    await settle();

    expect(postsOf('structureResult').at(-1)).toMatchObject({ ok: false });
    expect(edits.restoreSlot).toHaveBeenCalledTimes(1);
  });
});

describe('removing several rows at once', () => {
  const COLLECTION = {
    ...HEADER,
    className: 'OrderedCollection',
    namedSize: 0,
    itemCount: 9,
    addKind: 'element' as const,
    removeKind: 'index' as const,
  };
  const row = (index: number) => ({
    index,
    rowOop: String(900 + index),
    description: `element ${index} (${index * 10})`,
  });
  const REMOVE = {
    command: 'removeRow',
    columnId: 0,
    oop: '100',
    by: 'index',
    rows: [row(2), row(5), row(7)],
    from: 'OrderedCollection',
    committed: true,
  };
  const confirmation = () => vi.mocked(vscode.window.showWarningMessage).mock.calls[0];

  beforeEach(() => {
    vi.mocked(queries.fetchObjectHeader).mockReturnValue(COLLECTION);
    vi.mocked(queries.fetchObjectHeaderAsync).mockResolvedValue(COLLECTION);
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Remove' as never);
    open();
    send({ command: 'ready' });
  });

  it('asks once, saying how many go and listing them', async () => {
    send(REMOVE);
    await settle();

    expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
    expect(confirmation()[0]).toBe('Remove 3 elements from this OrderedCollection?');
    const { detail } = confirmation()[1] as { detail: string };
    expect(detail).toContain('element 2 (20)');
    expect(detail).toContain('element 7 (70)');
    expect(detail).toMatch(/can't put back what you remove/);
  });

  it('calls them keys when they are a dictionary’s keys', async () => {
    send({
      ...REMOVE,
      by: 'key',
      rows: [
        { index: 0, keyOop: '1', description: 'key #a' },
        { index: 0, keyOop: '2', description: 'key #b' },
      ],
      from: 'Dictionary',
    });
    await settle();

    expect(confirmation()[0]).toBe('Remove 2 keys from this Dictionary?');
  });

  it('lists the first few and says how many more, rather than a confirmation the screen can’t hold', async () => {
    send({ ...REMOVE, rows: Array.from({ length: 12 }, (_, i) => row(i + 1)) });
    await settle();

    const { detail } = confirmation()[1] as { detail: string };
    expect(detail).toContain('element 5 (50)');
    expect(detail).not.toContain('element 6 (60)');
    expect(detail).toContain('and 7 more');
  });

  it("drops every removed key's revert, not just the first one's", async () => {
    for (const keyOop of ['1', '2', '3']) {
      send({
        command: 'setSlot',
        columnId: 0,
        oop: '100',
        kind: 'entry',
        index: 0,
        keyOop,
        expression: '0',
      });
      await settle();
    }
    send({
      ...REMOVE,
      by: 'key',
      rows: [
        { index: 0, keyOop: '1', description: 'key #a' },
        { index: 0, keyOop: '2', description: 'key #b' },
      ],
    });
    await settle();
    for (const keyOop of ['1', '2', '3']) {
      send({ command: 'revertSlot', columnId: 0, oop: '100', kind: 'entry', index: 0, keyOop });
      await settle();
    }

    expect(vi.mocked(edits.restoreSlot).mock.calls.map((c) => c[2])).toEqual([
      { kind: 'entry', index: 0, keyOop: 3n },
    ]);
  });

  it('asks nothing and removes nothing when no rows are named', async () => {
    send({ ...REMOVE, rows: [] });
    await settle();

    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(edits.removeRows).not.toHaveBeenCalled();
  });

  it('removes them all in one call to the stone, each only if it still holds the element the user saw', async () => {
    send(REMOVE);
    await settle();

    expect(edits.removeRows).toHaveBeenCalledTimes(1);
    expect(vi.mocked(edits.removeRows).mock.calls[0].slice(1)).toEqual([
      100n,
      { by: 'index', indexes: [2, 5, 7], expectOops: [902n, 905n, 907n] },
    ]);
  });

  it('drops the reverts from the first removed position on', async () => {
    for (const index of [1, 3]) {
      send({
        command: 'setSlot',
        columnId: 0,
        oop: '100',
        kind: 'indexed',
        index,
        expression: '0',
      });
      await settle();
    }

    send(REMOVE);
    await settle();
    for (const index of [1, 3]) {
      send({ command: 'revertSlot', columnId: 0, oop: '100', kind: 'indexed', index });
      await settle();
    }

    expect(vi.mocked(edits.restoreSlot).mock.calls.map((c) => c[2])).toEqual([
      { kind: 'indexed', index: 1, keyOop: undefined },
    ]);
  });

  it('reads the collection again after a removal the stone stopped partway, and says how many went', async () => {
    vi.mocked(edits.removeRows).mockResolvedValueOnce({
      ok: false,
      removed: 1,
      error: '1 of the 3 were removed before GemStone refused the rest: no.',
    });

    send(REMOVE);
    await settle();

    expect(postsOf('structureResult').at(-1)).toMatchObject({
      ok: true,
      header: { className: 'OrderedCollection' },
      note: '1 of the 3 were removed before GemStone refused the rest: no.',
    });
    expect(autoCommitAfterWriteNb).toHaveBeenCalledTimes(1);
  });

  it('drops every revert on a collection the stone stopped partway through', async () => {
    send({
      command: 'setSlot',
      columnId: 0,
      oop: '100',
      kind: 'indexed',
      index: 1,
      expression: '0',
    });
    await settle();
    vi.mocked(edits.removeRows).mockResolvedValueOnce({ ok: false, removed: 1, error: 'stopped' });

    send(REMOVE);
    await settle();
    send({ command: 'revertSlot', columnId: 0, oop: '100', kind: 'indexed', index: 1 });
    await settle();

    expect(edits.restoreSlot).not.toHaveBeenCalled();
  });
});

describe('dynamic instance variables', () => {
  /** An Association holding a dynamic `key` beside its declared one. */
  const SLOTS = [
    { label: 'key', value: '#a', oop: '901', className: 'Symbol', index: 1 },
    {
      label: 'key',
      value: '3',
      oop: '902',
      className: 'SmallInteger',
      index: 0,
      dynamic: true as const,
    },
  ];
  const edit = (name: string, expression = '7') => ({
    command: 'setSlot',
    columnId: 0,
    oop: '100',
    kind: 'dynamic',
    index: 0,
    name,
    expression,
  });
  const revert = (name: string) => ({
    command: 'revertSlot',
    columnId: 0,
    oop: '100',
    kind: 'dynamic',
    index: 0,
    name,
  });
  const remove = (...names: string[]) => ({
    command: 'removeRow',
    columnId: 0,
    oop: '100',
    by: 'dynamic',
    rows: names.map((name) => ({
      index: 0,
      name,
      description: `dynamic instance variable ${name}`,
    })),
    from: 'Association',
    committed: true,
  });
  const slotRows = () => {
    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'slots', from: 1 });
    return postsOf('tabData').at(-1)!.rows as { label: string; revertible?: boolean }[];
  };

  beforeEach(() => {
    vi.mocked(queries.fetchObjectHeader).mockReturnValue({ ...HEADER, className: 'Association' });
    vi.mocked(queries.fetchSlots).mockReturnValue(SLOTS);
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Remove' as never);
    open();
    send({ command: 'ready' });
  });

  it('writes a dynamic instance variable by its name', async () => {
    send(edit('key', 'self value + 1'));
    await settle();

    expect(vi.mocked(edits.writeSlot).mock.calls[0].slice(1, 4)).toEqual([
      100n,
      { kind: 'dynamic', index: 0, keyOop: undefined, name: 'key' },
      'self value + 1',
    ]);
  });

  it('keeps the original of each dynamic variable apart, though none has a slot number', async () => {
    send(edit('color'));
    await settle();
    vi.mocked(edits.writeSlot).mockResolvedValueOnce({ ok: true, previousOop: 600n });
    send(edit('size'));
    await settle();

    send(revert('size'));
    await settle();

    expect(vi.mocked(edits.restoreSlot).mock.calls[0].slice(1)).toEqual([
      100n,
      { kind: 'dynamic', index: 0, keyOop: undefined, name: 'size' },
      600n,
    ]);
  });

  it('offers a revert on the edited dynamic variable, not on the declared slot of the same name', async () => {
    send(edit('key'));
    await settle();

    expect(slotRows().map((r) => r.revertible)).toEqual([undefined, true]);
  });

  it('removes dynamic instance variables by name, in one call', async () => {
    send(remove('color', 'size'));
    await settle();

    expect(vi.mocked(edits.removeRows).mock.calls[0].slice(1)).toEqual([
      100n,
      { by: 'dynamic', names: ['color', 'size'] },
    ]);
  });

  it('names what goes when asked to remove several dynamic variables', async () => {
    send(remove('color', 'size'));
    await settle();

    const [message] = vi.mocked(vscode.window.showWarningMessage).mock.calls[0];
    expect(message).toBe('Remove 2 dynamic instance variables from this Association?');
  });

  it('says nothing undoes removing one from an object that was never committed', async () => {
    send({ ...remove('color'), committed: false });
    await settle();

    const options = vi.mocked(vscode.window.showWarningMessage).mock.calls[0][1] as {
      detail: string;
    };
    expect(options.detail).toMatch(/an object that has never been committed/);
  });

  it('refuses a dynamic edit or revert that names no variable, rather than guessing', async () => {
    send({ ...edit('key'), name: undefined });
    await settle();
    send({ ...revert('key'), name: undefined });
    await settle();

    expect(edits.writeSlot).not.toHaveBeenCalled();
    expect(edits.restoreSlot).not.toHaveBeenCalled();
    expect(postsOf('setSlotResult').map((r) => r.ok)).toEqual([false, false]);
  });

  it('refuses to remove a dynamic variable it is given no name for', async () => {
    send({ ...remove('key'), rows: [{ index: 0, description: 'dynamic instance variable key' }] });
    await settle();

    expect(edits.removeRows).not.toHaveBeenCalled();
    expect(postsOf('structureResult').at(-1)).toMatchObject({ ok: false });
  });

  it('says a removal is committed at once when auto-commit is on', async () => {
    autoCommit.status = 'on';

    send(remove('color'));
    await settle();

    const options = vi.mocked(vscode.window.showWarningMessage).mock.calls[0][1] as {
      detail: string;
    };
    expect(options.detail).toMatch(/committed at once and can't be undone/);
  });

  it('drops every revert on the object when the stone stops partway through removing them', async () => {
    send(edit('color'));
    await settle();
    vi.mocked(edits.removeRows).mockResolvedValueOnce({ ok: false, removed: 1, error: 'stopped' });

    send(remove('key', 'color'));
    await settle();
    send(revert('color'));
    await settle();

    expect(edits.restoreSlot).not.toHaveBeenCalled();
  });

  it('stops offering a revert on a dynamic variable once it has been removed', async () => {
    send(edit('key'));
    await settle();

    send(remove('key'));
    await settle();

    expect(slotRows().map((r) => r.revertible)).toEqual([undefined, undefined]);
  });
});

describe('keeping inspected objects alive, and letting them go', () => {
  it('keeps the object each column opens on alive on the stone, in its own slot', () => {
    open();
    send({ command: 'ready' });
    send({ command: 'inspectRow', sourceColumnId: 0, oop: '200', label: 'owner' });

    const slots = vi.mocked(queries.fetchObjectHeader).mock.calls.map((c) => c[2]);
    expect(slots).toHaveLength(2);
    expect(slots[0]).toMatch(/^JasperInspectorHeld\d+$/);
    expect(slots[1]).toBe(slots[0]);
  });

  it('lets go of what it kept alive when the panel closes', async () => {
    open();
    send({ command: 'ready' });

    panel.dispose();
    await settle();

    expect(vi.mocked(edits.releaseHeld).mock.calls[0][1]).toBe(
      vi.mocked(queries.fetchObjectHeader).mock.calls[0][2],
    );
  });

  it('claims the inspected object, and releases it from the export set when the panel closes', async () => {
    open(100n);
    expect(pins.pinCount(session.id, 100n)).toBe(1);

    panel.dispose();
    await settle();

    expect(pins.pinCount(session.id, 100n)).toBe(0);
    expect(debug.releaseObjs).toHaveBeenCalledWith(session, [100n]);
  });

  it('leaves the object held when the session is busy as the panel closes, rather than be refused', async () => {
    open(100n);
    startNonBlockingCall(session);

    panel.dispose();
    await settle();

    expect(debug.releaseObjs).not.toHaveBeenCalled();
    expect(edits.releaseHeld).not.toHaveBeenCalled();
  });

  it('lets go of what it kept alive once a run that was going as the panel closed finishes', async () => {
    open(100n);
    send({ command: 'ready' });
    await settle();
    startNonBlockingCall(session);

    panel.dispose();
    await settle();
    expect(edits.releaseHeld).not.toHaveBeenCalled();
    // Still held while it waits, so the run can't free it.
    expect(pins.pinCount(session.id, 100n)).toBe(1);
    session.forgetUncollectedCall();
    // Not inside the call that freed the session, where no GCI call may be made.
    expect(debug.releaseObjs).not.toHaveBeenCalled();
    await settle();

    expect(debug.releaseObjs).toHaveBeenCalledTimes(1);
    expect(debug.releaseObjs).toHaveBeenCalledWith(session, [100n]);
    expect(edits.releaseHeld).toHaveBeenCalledTimes(1);
  });

  it("still lets go of what it kept alive when another run starts before the first one's end is acted on", async () => {
    open(100n);
    send({ command: 'ready' });
    await settle();
    startNonBlockingCall(session);
    panel.dispose();
    await settle();

    session.forgetUncollectedCall();
    startNonBlockingCall(session);
    await settle();
    expect(debug.releaseObjs).not.toHaveBeenCalled();
    expect(edits.releaseHeld).not.toHaveBeenCalled();

    session.forgetUncollectedCall();
    await settle();
    expect(debug.releaseObjs).toHaveBeenCalledWith(session, [100n]);
    expect(edits.releaseHeld).toHaveBeenCalledTimes(1);
  });

  it('asks nothing of a session that logged out before the run it waited on was over', async () => {
    open(100n);
    send({ command: 'ready' });
    await settle();
    startNonBlockingCall(session);
    panel.dispose();
    await settle();

    session.forgetUncollectedCall();
    session.logout();
    await settle();

    expect(debug.releaseObjs).not.toHaveBeenCalled();
    expect(edits.releaseHeld).not.toHaveBeenCalled();
  });

  it('closes cleanly when the session has already logged out', () => {
    open(100n);
    session.logout();

    expect(() => BasicInspector.disposeForSession(session.id)).not.toThrow();
    expect(debug.releaseObjs).not.toHaveBeenCalled();
  });

  it('leaves an object in the export set while another holder still claims it', async () => {
    pins.pinObject(session, 100n);
    open(100n);

    panel.dispose();
    await settle();

    expect(debug.releaseObjs).not.toHaveBeenCalled();
    expect(pins.pinCount(session.id, 100n)).toBe(1);
  });

  it('claims nothing for an immediate, which is never in the export set', async () => {
    vi.mocked(debug.isSpecialOop).mockReturnValue(true);
    open(34n);

    panel.dispose();
    await settle();

    expect(pins.pinCount(session.id, 34n)).toBe(0);
    expect(debug.saveObjs).not.toHaveBeenCalled();
    expect(debug.releaseObjs).not.toHaveBeenCalled();
  });
});

describe('after an abort', () => {
  const edit = (oop: string, index: number) => ({
    command: 'setSlot',
    columnId: 0,
    oop,
    kind: 'indexed',
    index,
    expression: '0',
  });

  beforeEach(() => {
    open();
    send({ command: 'ready' });
  });

  it('asks the webview which columns to read again, even when nothing was edited', async () => {
    await BasicInspector.refreshForSession(session.id);

    expect(postsOf('rereadAll')).toHaveLength(1);
  });

  it('drops the reverts on committed objects, which the abort put back, and keeps the rest', async () => {
    send(edit('100', 1));
    await settle();
    send(edit('200', 1));
    await settle();
    vi.mocked(edits.committedAmong).mockResolvedValueOnce([100n]);

    await BasicInspector.refreshForSession(session.id);
    send({ command: 'revertSlot', columnId: 0, oop: '100', kind: 'indexed', index: 1 });
    await settle();
    send({ command: 'revertSlot', columnId: 0, oop: '200', kind: 'indexed', index: 1 });
    await settle();

    expect(vi.mocked(edits.committedAmong).mock.calls[0][1]).toEqual(
      expect.arrayContaining([100n, 200n]),
    );
    expect(vi.mocked(edits.restoreSlot).mock.calls.map((c) => c[1])).toEqual([200n]);
  });

  it('stops offering to take back an add to a committed collection', async () => {
    vi.mocked(edits.addElement).mockResolvedValueOnce({ ok: true, addedOop: 909n, position: 4 });
    vi.mocked(queries.fetchItems).mockReturnValue([
      { label: '[4]', value: '9', oop: '909', className: 'SmallInteger', index: 4 },
    ]);
    send({ command: 'addElement', columnId: 0, oop: '100', expression: '9' });
    await settle();
    vi.mocked(edits.committedAmong).mockResolvedValueOnce([100n]);

    await BasicInspector.refreshForSession(session.id);
    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 1 });

    expect(
      (postsOf('tabData').at(-1)!.rows as { revertsAdd?: boolean }[])[0].revertsAdd,
    ).toBeUndefined();
  });

  it('keeps every revert when it cannot learn which objects are committed', async () => {
    send(edit('100', 1));
    await settle();
    vi.mocked(edits.committedAmong).mockRejectedValueOnce(new Error('Session is busy'));

    await BasicInspector.refreshForSession(session.id);
    send({ command: 'revertSlot', columnId: 0, oop: '100', kind: 'indexed', index: 1 });
    await settle();

    expect(edits.restoreSlot).toHaveBeenCalledTimes(1);
  });

  it("reads each column's header and its open tab again, to the rows it had", async () => {
    vi.mocked(queries.fetchObjectHeaderAsync).mockResolvedValueOnce({ ...HEADER, itemCount: 3 });
    const page = (from: number) =>
      Array.from({ length: 100 }, (_, i) => ({
        label: `[${from + i}]`,
        value: '0',
        oop: '901',
        className: 'SmallInteger',
        index: from + i,
      }));
    vi.mocked(queries.fetchItems).mockImplementation((_exec, _oop, from) => page(from));

    send({
      command: 'rereadColumns',
      columns: [{ columnId: 0, oop: '100', tab: 'items', through: 150 }],
    });
    await settle();

    expect(postsOf('columnReread').at(-1)).toMatchObject({
      columnId: 0,
      oop: '100',
      header: { itemCount: 3 },
    });
    expect((postsOf('tabData').at(-1)!.rows as unknown[]).length).toBe(200);
    expect(postsOf('tabData').at(-1)).toMatchObject({ columnId: 0, tab: 'items', from: 1 });
  });

  it('prints a column again whose open tab is Print', async () => {
    send({
      command: 'rereadColumns',
      columns: [{ columnId: 0, oop: '100', tab: 'print', through: 0 }],
    });
    await settle();

    expect(debug.fetchFullPrintString).toHaveBeenCalledWith(session, 100n);
  });

  it('reads nothing for a column on the Evaluate tab, which shows no data', async () => {
    send({
      command: 'rereadColumns',
      columns: [{ columnId: 0, oop: '100', tab: 'eval', through: 0 }],
    });
    await settle();

    expect(postsOf('columnReread')).toHaveLength(1);
    expect(postsOf('tabData')).toHaveLength(0);
  });

  it('touches no other session’s panels', async () => {
    await BasicInspector.refreshForSession(session.id + 1);

    expect(postsOf('rereadAll')).toHaveLength(0);
  });
});

describe('the evaluation pane', () => {
  beforeEach(() => {
    open();
    send({ command: 'ready' });
  });

  const EVAL = { command: 'evaluate', columnId: 0, oop: '100', expression: 'self size' };

  it('shows the printString of the result when asked to display it', () => {
    send({ ...EVAL, mode: 'display' });

    expect(postsOf('evalResult').at(-1)).toMatchObject({ ok: true, text: '84' });
  });

  it('opens the result in a new column when asked to inspect it', () => {
    send({ ...EVAL, mode: 'inspect' });

    expect(postsOf('addChild').at(-1)).toMatchObject({ sourceColumnId: 0, oop: '777' });
  });

  it('says nothing about the result when asked to execute it', () => {
    send({ ...EVAL, mode: 'execute' });

    expect(debug.evaluateWithReceiverToOop).toHaveBeenCalled();
    expect(postsOf('evalResult').at(-1)).toMatchObject({ ok: true, text: '' });
    expect(postsOf('addChild')).toHaveLength(0);
    expect(vscode.window.setStatusBarMessage).toHaveBeenCalled();
  });

  it('auto-commits after an expression runs, and not after one that failed', () => {
    send({ ...EVAL, mode: 'execute' });
    expect(autoCommitAfterWrite).toHaveBeenCalledWith(session, 'Inspector evaluate');

    vi.mocked(autoCommitAfterWrite).mockClear();
    vi.mocked(debug.evaluateWithReceiverToOop).mockImplementationOnce(() => {
      throw new Error('doesNotUnderstand: #nope');
    });
    send({ ...EVAL, mode: 'execute' });
    expect(autoCommitAfterWrite).not.toHaveBeenCalled();
  });

  it('reports why an expression failed instead of opening an empty column', () => {
    vi.mocked(debug.evaluateWithReceiverToOop).mockImplementationOnce(() => {
      throw new Error('doesNotUnderstand: #nope');
    });

    send({ ...EVAL, mode: 'inspect' });

    expect(postsOf('evalResult').at(-1)).toMatchObject({ ok: false });
    expect(postsOf('addChild')).toHaveLength(0);
  });

  it('refuses to evaluate while the session is mid-call, saying what to run again', () => {
    startNonBlockingCall(session);

    send({ ...EVAL, mode: 'display' });

    expect(debug.evaluateWithReceiverToOop).not.toHaveBeenCalled();
    expect(postsOf('evalResult').at(-1)).toMatchObject({
      ok: false,
      retry: { expression: 'self size', mode: 'display' },
    });
  });

  it('says what to run again when the stone refuses the call as busy', () => {
    vi.mocked(debug.evaluateWithReceiverToOop).mockImplementationOnce(() => {
      throw GciLibraryError.fromGciError({
        number: GCI_ERR_OP_IN_PROGRESS,
        message: 'in progress',
      });
    });

    send({ ...EVAL, mode: 'execute' });

    expect(postsOf('evalResult').at(-1)).toMatchObject({
      ok: false,
      retry: { expression: 'self size', mode: 'execute' },
    });
  });

  it('offers nothing to run again when the expression itself failed', () => {
    vi.mocked(debug.evaluateWithReceiverToOop).mockImplementationOnce(() => {
      throw GciLibraryError.fromGciError({ number: 2010, message: 'doesNotUnderstand: #nope' });
    });

    send({ ...EVAL, mode: 'display' });

    expect(postsOf('evalResult').at(-1)).not.toHaveProperty('retry');
  });
});

describe('acting on a row', () => {
  beforeEach(() => {
    open();
    send({ command: 'ready' });
  });

  /**
   * Class browsing lives in the GemStone Explorer, so a row's Browse Class
   * cascades its panes rather than opening the System Browser.
   */
  it('browses the class of the value the row points at, in the Explorer', () => {
    vi.mocked(queries.fetchBrowseLocation).mockReturnValue({
      dictName: 'UserGlobals',
      className: 'Account',
    });

    send({ command: 'browseClass', oop: '900' });

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'gemstone.explorer.findClass',
      'Account',
      session.id,
      'UserGlobals',
    );
  });

  /** The dictionary goes with the name, so a shadowed class resolves to this one. */
  it('names the dictionary it resolved, not just the class', () => {
    vi.mocked(queries.fetchBrowseLocation).mockReturnValue({
      dictName: 'OtherDict',
      className: 'Account',
    });

    send({ command: 'browseClass', oop: '900' });

    expect(vi.mocked(vscode.commands.executeCommand).mock.calls[0][3]).toBe('OtherDict');
  });

  it('says so rather than navigating to nothing', () => {
    vi.mocked(queries.fetchBrowseLocation).mockReturnValue(null);

    send({ command: 'browseClass', oop: '900' });

    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
    expect(vscode.window.showWarningMessage).toHaveBeenCalled();
  });

  it("scans for a value's references or path to a root in the inspector's own session", () => {
    send({ command: 'referenceScan', scan: 'rootPath', oop: '900', label: 'an Order' });

    expect(runReferenceScan).toHaveBeenCalledWith(session, 'rootPath', 900n, 'an Order');
  });

  /**
   * The Meta tab's Browse Method is the same landing one level in: the class the
   * row's value belongs to, refined to the selector — which is where the
   * debugger's frame Browse goes too.
   */
  it('browses a Meta tab selector to that method in the Explorer', () => {
    vi.mocked(queries.fetchBrowseLocation).mockReturnValue({
      dictName: 'UserGlobals',
      className: 'Account',
    });

    send({ command: 'browseMethod', oop: '900', selector: 'deposit:', isMeta: false });

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'gemstone.explorer.findClass',
      'Account',
      session.id,
      'UserGlobals',
      { selector: 'deposit:', isMeta: false },
    );
  });

  /** A selector that exists on both sides must land on the side being looked at. */
  it('carries the class side through', () => {
    vi.mocked(queries.fetchBrowseLocation).mockReturnValue({
      dictName: 'UserGlobals',
      className: 'Account',
    });

    send({ command: 'browseMethod', oop: '900', selector: 'new', isMeta: true });

    expect(vi.mocked(vscode.commands.executeCommand).mock.calls[0][4]).toMatchObject({
      isMeta: true,
    });
  });

  it('names the method it could not locate rather than navigating to nothing', () => {
    vi.mocked(queries.fetchBrowseLocation).mockReturnValue(null);

    send({ command: 'browseMethod', oop: '900', selector: 'deposit:', isMeta: false });

    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('#deposit:'),
    );
  });

  it('copies text to the clipboard', () => {
    send({ command: 'copyText', text: '900', what: 'OOP' });

    expect(vscode.env.clipboard.writeText).toHaveBeenCalledWith('900');
  });

  it('opens the setting the ceiling note links to', () => {
    send({ command: 'openSetting', id: 'gemstone.inspector.loadAllPageLimit' });

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'workbench.action.openSettings',
      'gemstone.inspector.loadAllPageLimit',
    );
  });

  /**
   * `workbench.action.openSettings` takes a search query, not an identifier, so
   * an id straight off the webview wire would let the panel open Settings on
   * anything at all — including another extension's secrets-shaped keys.
   */
  it('ignores a request to open any setting it does not itself link to', () => {
    send({ command: 'openSetting', id: 'gemstone' });
    send({ command: 'openSetting', id: 'files.autoSave' });
    send({ command: 'openSetting', id: '' });

    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });
});

describe('the panel title and lifetime', () => {
  it('names the panel after the focused column', () => {
    open();
    send({ command: 'ready' });

    send({ command: 'setTitle', title: 'Account › balance' });

    expect(panel.title).toBe('Inspector: Account › balance');
  });

  it('keeps the session in the title, in multiple-session mode, as the column changes', () => {
    settings.sessionMode = 'multiple';
    open();
    expect(panel.title).toBe(`Inspector · Session ${session.id}`);

    send({ command: 'setTitle', title: 'Account › balance' });

    expect(panel.title).toBe(`Inspector: Account › balance · Session ${session.id}`);
  });

  it('falls back to a plain name when there is nothing to name it after', () => {
    open();

    send({ command: 'setTitle', title: '' });

    expect(panel.title).toBe('Inspector');
  });

  it('closes the panel when its last column goes', () => {
    open();

    send({ command: 'closePanel' });

    expect(panel.dispose).toHaveBeenCalled();
  });

  it('closes every panel a session had open when it logs out', () => {
    const first = makeMockPanel();
    const second = makeMockPanel();
    vi.mocked(vscode.window.createWebviewPanel)
      .mockImplementationOnce(() => first as unknown as vscode.WebviewPanel)
      .mockImplementationOnce(() => second as unknown as vscode.WebviewPanel);
    open();
    open(200n, 'other');

    BasicInspector.disposeForSession(1);

    expect(first.dispose).toHaveBeenCalled();
    expect(second.dispose).toHaveBeenCalled();
  });

  /**
   * The Globals view's Inspect focuses the panel it already opened for that
   * global rather than adding a second tab for the one object — what the
   * classic Inspector tree did with its roots.
   */
  it('reveals the panel a session already has open on a label', () => {
    open(100n, 'Transcript');

    expect(BasicInspector.revealExisting(session, 'Transcript')).toBe(true);
    expect(panel.reveal).toHaveBeenCalled();
  });

  it('reveals the panel a session already has open on an object, whatever its label', () => {
    open(100n, 'Transcript');

    expect(BasicInspector.revealRoot(session, 100n)).toBe(true);
    expect(BasicInspector.revealRoot(session, 101n)).toBe(false);
    expect(panel.reveal).toHaveBeenCalledTimes(1);
  });

  it('has nothing to reveal for a label no panel was opened with', () => {
    open(100n, 'Transcript');

    expect(BasicInspector.revealExisting(session, 'AllUsers')).toBe(false);
    expect(panel.reveal).not.toHaveBeenCalled();
  });

  it('does not reveal a panel that belongs to another session', () => {
    open(100n, 'Transcript');

    expect(
      BasicInspector.revealExisting(Object.assign(makeSession(), { id: 2 }), 'Transcript'),
    ).toBe(false);
    expect(panel.reveal).not.toHaveBeenCalled();
  });

  it('forgets a panel the user closed: no reveal, and no second dispose at logout', () => {
    open(100n, 'Transcript');
    panel.onDidDispose.mock.calls[0][0]();

    expect(BasicInspector.revealExisting(session, 'Transcript')).toBe(false);
    BasicInspector.disposeForSession(session.id);
    expect(panel.dispose).not.toHaveBeenCalled();
  });

  it('leaves the panels of another session alone', () => {
    const other = makeMockPanel();
    vi.mocked(vscode.window.createWebviewPanel).mockImplementationOnce(
      () => other as unknown as vscode.WebviewPanel,
    );
    BasicInspector.create(Object.assign(makeSession(), { id: 2 }), 100n, 'x');

    BasicInspector.disposeForSession(1);

    expect(other.dispose).not.toHaveBeenCalled();
  });

  it('closes on request, so an owner can tear down what it opened', () => {
    const inspector = open();

    inspector.close();

    expect(panel.dispose).toHaveBeenCalled();
  });
});

describe('a row you can drill into', () => {
  function servedPageShowingSlots(): ServedPage {
    vi.mocked(queries.fetchSlots).mockReturnValue([
      { label: 'balance', value: '42', oop: '900', className: 'SmallInteger', index: 1 },
    ]);
    open();
    const page = loadServedPage(panel.webview.html);

    exchangeUntilQuiet(page, send, panel.webview.postMessage);

    return page;
  }

  function cellsOfFirstRow(page: ServedPage): HTMLTableCellElement[] {
    return Array.from(page.document.querySelectorAll('table.rows tr[data-row="0"] td'));
  }

  it('shows the arrow over every cell, not a text caret', () => {
    const page = servedPageShowingSlots();

    const cells = cellsOfFirstRow(page);

    expect(cells.length).toBeGreaterThan(0);
    for (const td of cells) expect(page.window.getComputedStyle(td).cursor).toBe('default');
  });

  it('highlights under the mouse', () => {
    const page = servedPageShowingSlots();

    const [td] = cellsOfFirstRow(page);

    expect(hoverRulesFor(page, td).some((r) => r.style.background !== '')).toBe(true);
  });

  it('keeps its selection colours under the mouse once selected', () => {
    const page = servedPageShowingSlots();
    const [td] = cellsOfFirstRow(page);

    td.dispatchEvent(new page.window.MouseEvent('mousedown', { bubbles: true }));

    expect(td.parentElement!.classList.contains('selected')).toBe(true);
    expect(
      hoverRulesFor(page, td)
        .filter((r) => r.style.background !== '')
        .map((r) => r.selectorText),
    ).toEqual([]);
  });

  it('keeps a text caret in the editor that opens over a value', () => {
    const page = servedPageShowingSlots();
    const [, value] = cellsOfFirstRow(page);
    const doc = page.document;

    value.dispatchEvent(new page.window.MouseEvent('contextmenu', { bubbles: true }));
    (doc.querySelector('#rowCtxMenu [data-action="edit"]') as HTMLElement).click();

    const input = value.querySelector('.row-editor')!;
    expect(page.window.getComputedStyle(input).cursor).toBe('text');
  });

  it('shows no pointer on the row that says a tab has nothing in it', () => {
    vi.mocked(queries.fetchSlots).mockReturnValue([]);
    open();
    const page = loadServedPage(panel.webview.html);

    exchangeUntilQuiet(page, send, panel.webview.postMessage);

    const td = page.document.querySelector('table.rows tr.empty-row td')!;
    expect(page.window.getComputedStyle(td).cursor).not.toBe('pointer');
  });

  it('does not highlight the row that says a tab has nothing in it', () => {
    vi.mocked(queries.fetchSlots).mockReturnValue([]);
    open();
    const page = loadServedPage(panel.webview.html);

    exchangeUntilQuiet(page, send, panel.webview.postMessage);

    const td = page.document.querySelector('table.rows tr.empty-row td')!;
    expect(
      hoverRulesFor(page, td)
        .filter((r) => r.style.background !== '')
        .map((r) => r.selectorText),
    ).toEqual([]);
  });

  it('does not highlight the row that says no loaded row matches the filter', () => {
    const page = servedPageShowingSlots();

    page.deliver({ command: 'setFilter', columnId: 0, tab: 'slots', filter: 'zz', source: 'zz' });

    const td = page.document.querySelector('table.rows tr.empty-row td')!;
    expect(td.textContent).toMatch(/no loaded rows match/i);
    expect(
      hoverRulesFor(page, td)
        .filter((r) => r.style.background !== '')
        .map((r) => r.selectorText),
    ).toEqual([]);
  });

  it('leaves column titles that do not sort without a pointer', () => {
    const page = servedPageShowingSlots();

    const titles = Array.from(page.document.querySelectorAll('table.rows th:not(.sortable)'));

    expect(titles.length).toBeGreaterThan(0);
    for (const th of titles) expect(page.window.getComputedStyle(th).cursor).not.toBe('pointer');
  });
});

describe('filtering a tab', () => {
  const OPEN = { command: 'openFilter', columnId: 0, tab: 'items', filter: undefined };

  beforeEach(() => {
    open();
    send({ command: 'ready' });
  });

  /** What the panel handed VS Code's filter box when it last opened one. */
  const lastBox = () => vi.mocked(openLiveFilterBox).mock.calls.at(-1)![0];
  const lastCommit = () => vi.mocked(openLiveFilterBox).mock.results.at(-1)!.value.commit as Mock;

  it("opens VS Code's filter box on the filter the tab has in force", () => {
    send({ ...OPEN, filter: 'smith' });

    expect(lastBox().initial).toBe('smith');
  });

  it('says, in the box itself, that only the loaded rows are searched', () => {
    send(OPEN);

    expect(lastBox().title).toBe('Filter Loaded Rows');
    expect(lastBox().scope).toMatch(/only .*loaded.* not the whole object/i);
  });

  it('sends each keystroke to the tab, with a match that finds the text anywhere', () => {
    send(OPEN);

    lastBox().apply('mit');

    const posted = postsOf('setFilter').at(-1)!;
    expect(posted).toMatchObject({ columnId: 0, tab: 'items', filter: 'mit' });
    const match = new RegExp(posted.source as string, 'i');
    expect(match.test('a Person (Smith)')).toBe(true);
    expect(match.test('a Person (Jones)')).toBe(false);
  });

  it('keeps * as a wildcard, as the Explorer filters do', () => {
    send(OPEN);

    lastBox().apply('per*smi');

    const match = new RegExp(postsOf('setFilter').at(-1)!.source as string, 'i');
    expect(match.test('a Person (Smith)')).toBe(true);
  });

  it('matches special characters literally', () => {
    send(OPEN);

    lastBox().apply('(s');

    const match = new RegExp(postsOf('setFilter').at(-1)!.source as string, 'i');
    expect(match.test('a Person (Smith)')).toBe(true);
    expect(match.test('a Person Smith')).toBe(false);
  });

  it('clears the tab filter when the box is emptied', () => {
    send(OPEN);

    lastBox().apply(undefined);

    expect(postsOf('setFilter').at(-1)).toMatchObject({ tab: 'items', filter: undefined });
  });

  it('knows the filter in force as the box opens, before anything is typed', () => {
    send({ ...OPEN, filter: 'smith' });

    expect(lastBox().current()).toBe('smith');
  });

  it('knows the filter in force, so Escape can tell its own edit from a × in the tab', () => {
    send(OPEN);
    lastBox().apply('smith');
    expect(lastBox().current()).toBe('smith');

    send({ command: 'filterCleared', columnId: 0, tab: 'items' });

    expect(lastBox().current()).toBeUndefined();
  });

  it('keeps the filter, closing the box, when a row is used', () => {
    send(OPEN);

    send({ command: 'keepFilter' });

    expect(lastCommit()).toHaveBeenCalled();
  });

  it('puts away an open box before opening another, keeping what it had', () => {
    send(OPEN);
    const first = lastCommit();

    send({ ...OPEN, tab: 'slots' });

    expect(first).toHaveBeenCalled();
  });

  it('closes an open box, keeping its filter, when the panel closes', () => {
    send(OPEN);

    panel.dispose();

    expect(lastCommit()).toHaveBeenCalled();
  });

  it('posts nothing once the panel has closed', () => {
    send(OPEN);
    panel.dispose();
    panel.webview.postMessage.mockClear();

    lastBox().apply('late');

    expect(panel.webview.postMessage).not.toHaveBeenCalled();
  });
});

describe('telling the page whether a change was committed', () => {
  const COLLECTION = {
    ...HEADER,
    className: 'OrderedCollection',
    namedSize: 0,
    itemCount: 3,
    addKind: 'element' as const,
    removeKind: 'index' as const,
  };
  const EDIT = {
    command: 'setSlot',
    columnId: 0,
    oop: '100',
    kind: 'instvar',
    index: 2,
    expression: '5',
  };

  beforeEach(() => {
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Remove' as never);
    open();
    send({ command: 'ready' });
  });

  it.each(['committed', 'skipped', 'deferred', 'failed'])(
    'sends what auto-commit did with an edit (%s)',
    async (outcome) => {
      vi.mocked(autoCommitAfterWriteNb).mockResolvedValueOnce(outcome as never);

      send(EDIT);
      await settle();

      expect(postsOf('setSlotResult').at(-1)).toMatchObject({ ok: true, commit: outcome });
    },
  );

  it('sends what auto-commit did with a revert', async () => {
    send(EDIT);
    await settle();
    vi.mocked(autoCommitAfterWriteNb).mockResolvedValueOnce('deferred');

    send({ command: 'revertSlot', columnId: 0, oop: '100', kind: 'instvar', index: 2 });
    await settle();

    expect(postsOf('setSlotResult').at(-1)).toMatchObject({ ok: true, commit: 'deferred' });
  });

  it('sends what auto-commit did with an add and a removal', async () => {
    vi.mocked(queries.fetchObjectHeader).mockReturnValue(COLLECTION);
    vi.mocked(autoCommitAfterWriteNb)
      .mockResolvedValueOnce('committed')
      .mockResolvedValueOnce('skipped');

    send({ command: 'addElement', columnId: 0, oop: '100', expression: '4' });
    await settle();
    const added = postsOf('structureResult').at(-1);
    send({
      command: 'removeRow',
      columnId: 0,
      oop: '100',
      by: 'index',
      rows: [{ index: 2, rowOop: '902', description: 'element 2 (42)' }],
      from: 'OrderedCollection',
      committed: true,
    });
    await settle();

    expect(added).toMatchObject({ ok: true, commit: 'committed' });
    expect(postsOf('structureResult').at(-1)).toMatchObject({ ok: true, commit: 'skipped' });
  });

  it("echoes each write's id with its answer, so the page can tell which write it answers", async () => {
    vi.mocked(queries.fetchObjectHeader).mockReturnValue(COLLECTION);

    send({ ...EDIT, requestId: 7 });
    await settle();
    send({
      command: 'revertSlot',
      columnId: 0,
      oop: '100',
      kind: 'instvar',
      index: 2,
      requestId: 8,
    });
    await settle();
    send({ command: 'addElement', columnId: 0, oop: '100', expression: '4', requestId: 9 });
    await settle();
    send({
      command: 'addEntry',
      columnId: 0,
      oop: '100',
      keyExpression: '#k',
      valueExpression: '1',
      requestId: 10,
    });
    await settle();
    send({
      command: 'removeRow',
      columnId: 0,
      oop: '100',
      by: 'index',
      rows: [{ index: 2, rowOop: '902', description: 'element 2 (42)' }],
      from: 'OrderedCollection',
      committed: true,
      requestId: 11,
    });
    await settle();
    send({ command: 'revertAdd', columnId: 0, oop: '100', rowOop: '909', index: 4, requestId: 12 });
    await settle();
    send({ ...EDIT, kind: 'dynamic', requestId: 13 });
    await settle();

    expect(postsOf('setSlotResult').map((m) => m.requestId)).toEqual([7, 8, 13]);
    expect(postsOf('structureResult').map((m) => m.requestId)).toEqual([9, 10, 11, 12]);
  });

  it('sends no commit outcome with a change that failed, since nothing was committed', async () => {
    vi.mocked(edits.writeSlot).mockResolvedValueOnce({ ok: false, error: 'nope' });

    send(EDIT);
    await settle();

    expect(postsOf('setSlotResult').at(-1)).not.toHaveProperty('commit');
  });
});

describe("serving a method's source", () => {
  beforeEach(() => {
    open();
    send({ command: 'ready' });
  });

  const askForSource = () =>
    send({
      command: 'fetchMethodSource',
      columnId: 0,
      oop: '100',
      selector: 'balance',
      isClassSide: false,
    });

  it('sends the source the stone answers', () => {
    vi.mocked(queries.fetchMethodSource).mockReturnValueOnce('balance\n  ^balance');

    askForSource();

    expect(postsOf('methodSource').at(-1)).toEqual({
      command: 'methodSource',
      columnId: 0,
      selector: 'balance',
      isClassSide: false,
      source: 'balance\n  ^balance',
    });
  });

  it('tells the column a refused read failed, rather than sending it as source that is missing', () => {
    vi.mocked(queries.fetchMethodSource).mockImplementationOnce(() => {
      throw new Error('session busy');
    });

    askForSource();

    expect(postsOf('methodSource')).toHaveLength(0);
    expect(postsOf('methodSourceFailed').at(-1)).toEqual({
      command: 'methodSourceFailed',
      columnId: 0,
      selector: 'balance',
      isClassSide: false,
      error: 'session busy',
    });
  });
});

describe('Browse, when a run refuses its read', () => {
  beforeEach(() => {
    open();
    send({ command: 'ready' });
  });

  it('gives the reason and offers to try again, which browses once the session answers', async () => {
    vi.mocked(queries.fetchBrowseLocation)
      .mockImplementationOnce(() => {
        throw new Error('session busy');
      })
      .mockReturnValueOnce({ dictName: 'UserGlobals', className: 'Account' });
    const warn: (message: string, ...items: string[]) => Thenable<string | undefined> =
      vscode.window.showWarningMessage;
    vi.mocked(warn).mockResolvedValueOnce('Try Again');

    send({ command: 'browseClass', columnId: 0, oop: '100' });

    expect(warn).toHaveBeenCalledWith('Cannot browse this value: session busy', 'Try Again');
    await vi.waitFor(() =>
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
        'gemstone.explorer.findClass',
        'Account',
        expect.anything(),
        'UserGlobals',
      ),
    );
  });
});

describe('the bookmark button on each column', () => {
  beforeEach(() => forgetBookmarkedObjects(1));

  it('tells the page which objects are bookmarked once it is ready', () => {
    markBookmarked(1, 100n);
    const inspector = open(100n);

    send({ command: 'ready' });

    expect(postsOf('bookmarked').at(-1)).toEqual({ command: 'bookmarked', oops: ['100'] });
    inspector.close();
  });

  it('tells the page again whenever this session’s bookmarks change', () => {
    const inspector = open(100n);
    send({ command: 'ready' });

    markBookmarked(1, 100n);

    expect(postsOf('bookmarked').at(-1)).toEqual({ command: 'bookmarked', oops: ['100'] });
    inspector.close();
  });

  it('says nothing to the page when another session’s bookmarks change', () => {
    const inspector = open(100n);
    send({ command: 'ready' });
    const before = postsOf('bookmarked').length;

    markBookmarked(2, 100n);

    expect(postsOf('bookmarked')).toHaveLength(before);
    inspector.close();
    forgetBookmarkedObjects(2);
  });

  it('stops telling the page once the Inspector is closed', () => {
    const inspector = open(100n);
    send({ command: 'ready' });
    inspector.close();
    const before = postsOf('bookmarked').length;

    markBookmarked(1, 100n);

    expect(postsOf('bookmarked')).toHaveLength(before);
  });

  it('gives the page both bookmark icons to draw the button with', () => {
    const inspector = open(100n);

    expect(
      [BOOKMARK_OUTLINE_SVG, BOOKMARK_FILLED_SVG].map((svg) =>
        panel.webview.html.includes(JSON.stringify(svg)),
      ),
    ).toEqual([true, true]);
    inspector.close();
  });

  it('toggles the bookmark of the clicked column’s object, in this session', () => {
    const inspector = open(100n);

    send({ command: 'toggleBookmark', oop: '4711', label: 'anAccount' });

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('gemstone.bookmarks.toggleObject', {
      session,
      oop: 4711n,
      label: 'anAccount',
    });
    inspector.close();
  });
});

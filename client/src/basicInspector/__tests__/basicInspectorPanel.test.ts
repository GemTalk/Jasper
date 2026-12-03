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

vi.mock('../../browserQueries', () => ({ executeFetchString: vi.fn(() => '') }));
vi.mock('../../gciLog', () => ({ logError: vi.fn() }));
vi.mock('../../autoCommit/autoCommitRunner', () => ({ autoCommitAfterWrite: vi.fn() }));

vi.mock('../queries/basicInspectorQueries', () => ({
  PAGE_SIZE: 100,
  fetchObjectHeader: vi.fn(),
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
  getInstVarOop: vi.fn(() => 500n),
  getIndexedVarOop: vi.fn(() => 501n),
  getDictionaryValueOop: vi.fn(() => 502n),
  setInstVar: vi.fn(),
  setIndexedVar: vi.fn(),
  setDictionaryValue: vi.fn(),
  saveObjs: vi.fn(),
  releaseObjs: vi.fn(),
}));

import * as vscode from 'vscode';
import { BasicInspector } from '../basicInspector';
import * as queries from '../queries/basicInspectorQueries';
import * as debug from '../../debugger/debugQueries';
import { autoCommitAfterWrite } from '../../autoCommit/autoCommitRunner';
import { forgetSession as forgetSessionPins } from '../../exportSetPins';
import type { ActiveSession } from '../../sessionManager';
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
    gci: { GciTsNbExecute: () => ({ success: true, err: { number: 0 } }) },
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
  vi.mocked(debug.evaluateWithReceiverToOop).mockReturnValue(777n);
  vi.mocked(debug.getInstVarOop).mockReturnValue(500n);
  vi.mocked(debug.isSpecialOop).mockReturnValue(false);
  vi.mocked(debug.saveObjs).mockImplementation(() => {});
  // Panels stay in the static per-session registry until disposed; a leftover
  // from an earlier test would be closed by the next disposeForSession.
  (BasicInspector as unknown as { panels: Map<number, unknown> }).panels = new Map();
  // Export-set pins are ref-counted per session in module state, so a test that
  // pins without disposing would otherwise leave a claim standing and stop the
  // next test's pin from reaching the stone.
  forgetSessionPins(session.id);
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

    // Four script tags: the shared evaluate pane, the shared column model, this
    // panel's view, and the one-line bootstrap that wires them together.
    // Counting them (rather than scanning for `<script`) keeps the assertion off
    // the `<script>` mentions inside the injected files' own comments.
    const nonce = /script-src 'nonce-([0-9a-f]{32})'/.exec(panel.webview.html)?.[1];
    expect(nonce).toBeDefined();
    expect(panel.webview.html).not.toContain('<script src');
    expect(panel.webview.html.split(`<script nonce="${nonce}">`)).toHaveLength(5);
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
    expect(panel.webview.html.match(/<\/script>/g)).toHaveLength(4);
  });

  it("builds the header rows' Copy-only menu and hands it to the view", () => {
    // The view is exercised in jsdom with a hand-built harness, so only the page
    // can say whether the real webview has the element the view needs.
    open();

    const html = panel.webview.html;
    const id = /headerCtxMenu:\s*document\.getElementById\('([^']+)'\)/.exec(html)?.[1];
    expect(id).toBeDefined();
    const menu = new RegExp(`<div id="${id}"[^>]*>([\\s\\S]*?)</div>\\s*</div>`).exec(html)?.[1];
    expect(menu).toBeDefined();
    const actions = Array.from(menu!.matchAll(/data-action="([^"]+)"/g), (m) => m[1]);
    expect(actions).toEqual(['copy']);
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

  it('takes one page when the tab asks for one page', () => {
    vi.mocked(queries.fetchItems).mockImplementation(pagesOf(450));

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 1 });

    expect(queries.fetchItems).toHaveBeenCalledTimes(1);
    expect((postsOf('tabData').at(-1)!.rows as unknown[]).length).toBe(100);
  });

  it('reads on to the end of the object for a Load all', () => {
    vi.mocked(queries.fetchItems).mockImplementation(pagesOf(450));

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 1, all: true });

    expect((postsOf('tabData').at(-1)!.rows as unknown[]).length).toBe(450);
  });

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

  it('stops a Load all at a ceiling rather than holding the session', () => {
    vi.mocked(queries.fetchItems).mockImplementation(pagesOf(1_000_000));

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 1, all: true });

    // 50 pages of 100. The tab still shows a remainder, and another click
    // carries on from there.
    expect((postsOf('tabData').at(-1)!.rows as unknown[]).length).toBe(5000);
  });

  /**
   * A "Load all" that stops short of "all" reads as a bug unless the tab says
   * what happened, so the reply carries whether the ceiling is what stopped it
   * and how many rows one click is worth.
   */
  it('reports a Load all that stopped at the ceiling, and what a click is worth', () => {
    vi.mocked(queries.fetchItems).mockImplementation(pagesOf(1_000_000));

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 1, all: true });

    expect(postsOf('tabData').at(-1)).toMatchObject({ stoppedAtLimit: true, loadAllRows: 5000 });
  });

  it('reports no ceiling when a Load all reached the end of the object', () => {
    vi.mocked(queries.fetchItems).mockImplementation(pagesOf(450));

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 1, all: true });

    expect(postsOf('tabData').at(-1)).toMatchObject({ stoppedAtLimit: false });
  });

  it('reports no ceiling for a plain Load more, which only ever wanted one page', () => {
    vi.mocked(queries.fetchItems).mockImplementation(pagesOf(1_000_000));

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 101 });

    expect(postsOf('tabData').at(-1)).toMatchObject({ stoppedAtLimit: false });
  });

  it('reads as far as the user has set the ceiling', () => {
    settings.loadAllPageLimit = 200;
    vi.mocked(queries.fetchItems).mockImplementation(pagesOf(1_000_000));

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 1, all: true });

    expect(postsOf('tabData').at(-1)).toMatchObject({ loadAllRows: 20_000 });
    expect((postsOf('tabData').at(-1)!.rows as unknown[]).length).toBe(20_000);
  });

  it('falls back to the standard ceiling when the setting is nonsense', () => {
    settings.loadAllPageLimit = 0;
    vi.mocked(queries.fetchItems).mockImplementation(pagesOf(1_000_000));

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'items', from: 1, all: true });

    expect((postsOf('tabData').at(-1)!.rows as unknown[]).length).toBe(5000);
  });

  it('counts the bytes ceiling in bytes, which page four at a time', () => {
    vi.mocked(queries.fetchBytes).mockImplementation(
      (_exec: unknown, _oop: bigint, _from: number, count: number) =>
        Array.from({ length: count }, () => 98),
    );

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'bytes', from: 1, all: true });

    expect(postsOf('tabData').at(-1)).toMatchObject({ stoppedAtLimit: true, loadAllRows: 20_000 });
  });

  it('reads every remaining byte for a Load all on the bytes tab', () => {
    vi.mocked(queries.fetchBytes).mockImplementation(
      (_exec: unknown, _oop: bigint, from: number, count: number) =>
        Array.from({ length: Math.max(0, Math.min(count, 1000 - from + 1)) }, () => 98),
    );

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'bytes', from: 1, all: true });

    expect((postsOf('tabData').at(-1)!.bytes as unknown[]).length).toBe(1000);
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

describe('editing a slot', () => {
  const EDIT = {
    command: 'setSlot',
    columnId: 0,
    oop: '100',
    kind: 'instvar',
    index: 2,
    expression: 'self balance * 2',
  };

  beforeEach(() => {
    open();
    send({ command: 'ready' });
  });

  it('evaluates the expression with the inspected object bound to self', () => {
    send(EDIT);

    expect(debug.evaluateWithReceiverToOop).toHaveBeenCalledWith(session, 100n, 'self balance * 2');
  });

  it('stores the evaluated result into the named slot', () => {
    send(EDIT);

    expect(debug.setInstVar).toHaveBeenCalledWith(session, 100n, 2, 777n);
    expect(postsOf('setSlotResult').at(-1)).toMatchObject({ ok: true });
  });

  it('writes an indexed element with at:put:', () => {
    send({ ...EDIT, kind: 'indexed', index: 3 });

    expect(debug.setIndexedVar).toHaveBeenCalledWith(session, 100n, 3, 777n);
  });

  it('writes a dictionary entry at its key, not at a slot number', () => {
    send({ ...EDIT, kind: 'entry', index: 0, keyOop: '800' });

    expect(debug.setDictionaryValue).toHaveBeenCalledWith(session, 100n, 800n, 777n);
  });

  it('leaves the slot untouched when the expression will not evaluate', () => {
    vi.mocked(debug.evaluateWithReceiverToOop).mockImplementationOnce(() => {
      throw new Error('doesNotUnderstand');
    });

    send(EDIT);

    expect(debug.setInstVar).not.toHaveBeenCalled();
    expect(postsOf('setSlotResult').at(-1)).toMatchObject({
      ok: false,
      error: 'doesNotUnderstand',
    });
  });

  it('refuses to write while the session is mid-call', () => {
    startNonBlockingCall(session);

    send(EDIT);

    expect(debug.setInstVar).not.toHaveBeenCalled();
    expect(String(postsOf('setSlotResult').at(-1)!.error)).toContain('busy');
  });

  it('pins the value a slot held so a revert cannot restore a recycled oop', () => {
    send(EDIT);

    expect(debug.saveObjs).toHaveBeenCalledWith(session, [500n]);
  });

  it('does not pin an immediate, which cannot be collected', () => {
    vi.mocked(debug.isSpecialOop).mockReturnValue(true);

    send(EDIT);

    expect(debug.saveObjs).not.toHaveBeenCalled();
  });

  it('auto-commits the edit, and the revert', () => {
    send(EDIT);
    expect(autoCommitAfterWrite).toHaveBeenCalledTimes(1);

    send({ command: 'revertSlot', columnId: 0, oop: '100', kind: 'instvar', index: 2 });
    expect(autoCommitAfterWrite).toHaveBeenCalledTimes(2);
  });

  it('keeps the value from before the first edit, not from the previous one', () => {
    send(EDIT);
    vi.mocked(debug.getInstVarOop).mockReturnValue(999n);

    send({ ...EDIT, expression: 'self balance * 3' });
    send({ command: 'revertSlot', columnId: 0, oop: '100', kind: 'instvar', index: 2 });

    expect(vi.mocked(debug.setInstVar).mock.calls.at(-1)).toEqual([session, 100n, 2, 500n]);
  });

  it('restores the original without re-evaluating anything', () => {
    send(EDIT);
    const evaluations = vi.mocked(debug.evaluateWithReceiverToOop).mock.calls.length;

    send({ command: 'revertSlot', columnId: 0, oop: '100', kind: 'instvar', index: 2 });

    expect(vi.mocked(debug.evaluateWithReceiverToOop).mock.calls).toHaveLength(evaluations);
    expect(postsOf('setSlotResult').at(-1)).toMatchObject({ ok: true });
  });

  it('says so rather than guessing when a slot has no recorded original', () => {
    send({ command: 'revertSlot', columnId: 0, oop: '100', kind: 'instvar', index: 2 });

    expect(postsOf('setSlotResult').at(-1)).toMatchObject({ ok: false });
    expect(debug.setInstVar).not.toHaveBeenCalled();
  });

  it('offers no revert on a slot whose original could not be pinned', () => {
    vi.mocked(debug.saveObjs).mockImplementationOnce(() => {
      throw new Error('export set full');
    });

    send(EDIT);
    send({ command: 'revertSlot', columnId: 0, oop: '100', kind: 'instvar', index: 2 });

    expect(postsOf('setSlotResult').at(-1)).toMatchObject({ ok: false });
  });

  it('marks an edited slot so its rows come back offering a revert', () => {
    vi.mocked(queries.fetchSlots).mockReturnValue([
      { label: 'owner', value: "'Fred'", oop: '901', className: 'String', index: 1 },
      { label: 'balance', value: '84', oop: '902', className: 'SmallInteger', index: 2 },
    ]);
    send(EDIT);

    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'slots', from: 1 });

    const rows = postsOf('tabData').at(-1)!.rows as { label: string; revertible?: boolean }[];
    expect(rows.map((r) => r.revertible)).toEqual([undefined, true]);
  });

  it('stops marking a slot once its original has been put back', () => {
    vi.mocked(queries.fetchSlots).mockReturnValue([
      { label: 'balance', value: '42', oop: '902', className: 'SmallInteger', index: 2 },
    ]);
    send(EDIT);

    send({ command: 'revertSlot', columnId: 0, oop: '100', kind: 'instvar', index: 2 });
    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'slots', from: 1 });

    const rows = postsOf('tabData').at(-1)!.rows as { revertible?: boolean }[];
    expect(rows[0].revertible).toBeUndefined();
  });

  it('releases every pinned value when the panel closes', () => {
    send(EDIT);

    panel.dispose();

    expect(debug.releaseObjs).toHaveBeenCalledWith(session, [500n]);
  });

  it('waits for a print still holding the session before releasing the pins', async () => {
    let finish!: (v: { text: string; cutShortAt: number }) => void;
    vi.mocked(debug.fetchFullPrintString).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    send(EDIT);
    send({ command: 'fetchTab', columnId: 0, oop: '100', tab: 'print', from: 1 });

    panel.dispose();
    expect(debug.releaseObjs).not.toHaveBeenCalled();

    finish({ text: 'late', cutShortAt: 0 });
    await new Promise((r) => setTimeout(r, 0));
    expect(debug.releaseObjs).toHaveBeenCalledWith(session, [500n]);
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

  it('refuses to evaluate while the session is mid-call', () => {
    startNonBlockingCall(session);

    send({ ...EVAL, mode: 'display' });

    expect(debug.evaluateWithReceiverToOop).not.toHaveBeenCalled();
    expect(postsOf('evalResult').at(-1)).toMatchObject({ ok: false });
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

  it('shows a pointer over every cell, not a text caret', () => {
    const page = servedPageShowingSlots();

    const cells = cellsOfFirstRow(page);

    expect(cells.length).toBeGreaterThan(0);
    for (const td of cells) expect(page.window.getComputedStyle(td).cursor).toBe('pointer');
  });

  it('highlights under the mouse', () => {
    const page = servedPageShowingSlots();

    const [td] = cellsOfFirstRow(page);

    expect(hoverRulesFor(page, td).some((r) => r.style.background !== '')).toBe(true);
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
});

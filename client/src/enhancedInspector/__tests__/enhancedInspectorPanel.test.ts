import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('vscode', () => ({
  window: {
    createWebviewPanel: vi.fn(),
    showWarningMessage: vi.fn(),
  },
  workspace: {
    getConfiguration: () => ({ get: (_key: string, fallback?: unknown) => fallback }),
    onDidChangeConfiguration: () => ({ dispose() {} }),
  },
  ViewColumn: { Beside: 2 },
  commands: { executeCommand: vi.fn() },
}));

vi.mock('../../debugger/debugQueries', () => ({
  fetchPrintString: vi.fn(),
  getObjectClassName: vi.fn(),
  fetchFullPrintString: vi.fn(),
  FULL_PRINT_STRING_MAX_CHARS: 1_000_000,
  isSpecialOop: vi.fn(() => false),
  saveObjs: vi.fn(),
  releaseObjs: vi.fn(),
}));

vi.mock('../../browserQueries', () => ({
  executeFetchString: vi.fn(() => ''),
}));
vi.mock('../../gciLog', () => ({ logError: vi.fn() }));

vi.mock('../queries/getEnhancedInspectorViewSpecs', () => ({
  getEnhancedInspectorViewSpecs: vi.fn(),
  fetchObjectMeta: vi.fn(),
  fetchEnhancedInspectorPrintTabData: vi.fn(),
  fetchEnhancedInspectorTextData: vi.fn(),
  fetchEnhancedInspectorListData: vi.fn(),
  fetchEnhancedInspectorForwardListData: vi.fn(),
  fetchEnhancedInspectorForwardListTotal: vi.fn(),
  fetchEnhancedInspectorListTotal: vi.fn(),
  fetchEnhancedInspectorRowOop: vi.fn(),
  fetchEnhancedInspectorForwardRowOop: vi.fn(),
  fetchEnhancedInspectorTreeChildren: vi.fn(),
  fetchMethodSource: vi.fn(),
  fetchMethodBrowseLocation: vi.fn(),
}));

vi.mock('../../systemBrowser', () => ({
  SystemBrowser: { navigateBeside: vi.fn() },
}));
vi.mock('../../assistant/referenceScans', () => ({
  runReferenceScan: vi.fn(() => Promise.resolve()),
}));

import * as vscode from 'vscode';
import * as debug from '../../debugger/debugQueries';
import * as queries from '../queries/getEnhancedInspectorViewSpecs';
import { SystemBrowser } from '../../systemBrowser';
import { EnhancedInspector } from '../enhancedInspector';
import { forgetBookmarkedObjects, markBookmarked } from '../../bookmarks/bookmarkedObjects';
import { BOOKMARK_FILLED_SVG, BOOKMARK_OUTLINE_SVG } from '../../bookmarks/bookmarkIcons';
import { ActiveSession } from '../../sessionManager';
import { fakeActiveSession, startNonBlockingCall } from '../../__tests__/fakeActiveSession';
import * as pins from '../../exportSetPins';
import { runReferenceScan } from '../../assistant/referenceScans';
import {
  exchangeUntilQuiet,
  hoverRulesFor,
  loadServedPage,
  type ServedPage,
} from '../../__tests__/servedWebviewPage';

// ── Mock panel factory ─────────────────────────────────────────────────────
// Each panel is self-contained: its own postMessage, title, and sendMessage.

function makeMockPanel() {
  const postMessage = vi.fn();
  let title = '';
  let html = '';
  let messageHandler: ((msg: unknown) => void) | undefined;

  const panel = {
    webview: {
      get html() {
        return html;
      },
      set html(v: string) {
        html = v;
      },
      postMessage,
      onDidReceiveMessage(cb: (msg: unknown) => void) {
        messageHandler = cb;
        return { dispose: vi.fn() };
      },
    },
    get title() {
      return title;
    },
    set title(v: string) {
      title = v;
    },
    onDidDispose: vi.fn(() => ({ dispose: vi.fn() })),
    dispose: vi.fn(),
  };

  return {
    panel,
    get postMessage() {
      return postMessage;
    },
    get title() {
      return title;
    },
    get html() {
      return html;
    },
    sendMessage(msg: unknown) {
      messageHandler!(msg);
    },
    /** Fire the panel's onDidDispose, as closing it in VS Code does. */
    close() {
      const [onDispose] = panel.onDidDispose.mock.calls[0] as unknown as [() => void];
      onDispose();
    },
  };
}

function createMockSession(): ActiveSession {
  return fakeActiveSession({
    id: 1,
    // Lets a test start a non-blocking call, so the session is busy.
    gci: {
      GciTsNbExecute: () => ({ success: true, err: { number: 0 } }),
      logout: () => ({ sessionFreed: true }),
    },
    handle: {},
    login: { label: 'Test' },
    stoneVersion: '3.7.5',
  });
}

// ── Shared state ───────────────────────────────────────────────────────────

let session: ActiveSession;
let mock: ReturnType<typeof makeMockPanel>;

function setup(oop = 1000n, label = 'test') {
  EnhancedInspector.create(session, oop, label);
  return mock;
}

beforeEach(() => {
  vi.clearAllMocks();
  session = createMockSession();
  mock = makeMockPanel();
  vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(
    mock.panel as unknown as vscode.WebviewPanel,
  );
  vi.mocked(debug.fetchPrintString).mockReturnValue({ value: 'an Object', truncated: false });
  vi.mocked(debug.getObjectClassName).mockReturnValue('Object');
  vi.mocked(queries.getEnhancedInspectorViewSpecs).mockReturnValue([]);
  vi.mocked(queries.fetchObjectMeta).mockReturnValue('{}');
  vi.mocked(debug.isSpecialOop).mockReturnValue(false);
});

afterEach(() => {
  EnhancedInspector.disposeForSession(session.id);
  pins.forgetSession(session.id);
});

// ── Tests ──────────────────────────────────────────────────────────────────

describe('EnhancedInspector', () => {
  describe('A — panel lifecycle', () => {
    it('create() opens the panel beside the editor without stealing focus', () => {
      expect.assertions(1);
      EnhancedInspector.create(session, 1000n, 'test');
      expect(vscode.window.createWebviewPanel).toHaveBeenCalledWith(
        'gemstoneEnhancedInspector',
        'Inspector',
        { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
        expect.any(Object),
      );
    });

    it('disposeForSession() disposes all panels registered to a session', () => {
      expect.assertions(2);
      const mock2 = makeMockPanel();
      vi.mocked(vscode.window.createWebviewPanel)
        .mockReturnValueOnce(mock.panel as unknown as vscode.WebviewPanel)
        .mockReturnValueOnce(mock2.panel as unknown as vscode.WebviewPanel);
      EnhancedInspector.create(session, 1000n, 'first');
      EnhancedInspector.create(session, 2000n, 'second');
      EnhancedInspector.disposeForSession(session.id);
      expect(mock.panel.dispose).toHaveBeenCalled();
      expect(mock2.panel.dispose).toHaveBeenCalled();
    });

    it('disposeForSession() leaves another session’s panels open', () => {
      const other = fakeActiveSession({
        id: 2,
        gci: {},
        handle: {},
        login: { label: 'Other' },
        stoneVersion: '3.7.5',
      });
      const mock2 = makeMockPanel();
      vi.mocked(vscode.window.createWebviewPanel)
        .mockReturnValueOnce(mock.panel as unknown as vscode.WebviewPanel)
        .mockReturnValueOnce(mock2.panel as unknown as vscode.WebviewPanel);
      EnhancedInspector.create(session, 1000n, 'mine');
      EnhancedInspector.create(other, 2000n, 'theirs');

      EnhancedInspector.disposeForSession(session.id);

      expect(mock.panel.dispose).toHaveBeenCalled();
      expect(mock2.panel.dispose).not.toHaveBeenCalled();
      EnhancedInspector.disposeForSession(other.id);
    });

    it('does not dispose again, at logout, a panel the user already closed', () => {
      EnhancedInspector.create(session, 1000n, 'closed');
      mock.close();

      EnhancedInspector.disposeForSession(session.id);

      expect(mock.panel.dispose).not.toHaveBeenCalled();
    });

    it('disposeForSession() is a no-op for an unknown session id', () => {
      expect.assertions(1);
      expect(() => EnhancedInspector.disposeForSession(9999)).not.toThrow();
    });
  });

  describe('B — ready: panel title', () => {
    it('sets title from fetchPrintString when not truncated', () => {
      expect.assertions(1);
      vi.mocked(debug.fetchPrintString).mockReturnValue({ value: 'an Array(3)', truncated: false });
      setup();
      mock.sendMessage({ command: 'ready' });
      expect(mock.title).toBe('an Array(3)');
    });

    it('appends ellipsis to title when print string is truncated', () => {
      expect.assertions(1);
      vi.mocked(debug.fetchPrintString).mockReturnValue({
        value: 'a very long string',
        truncated: true,
      });
      setup();
      mock.sendMessage({ command: 'ready' });
      expect(mock.title).toBe('a very long string…');
    });

    it('calls fetchPrintString with the inspector oop and a limit of 40', () => {
      expect.assertions(2);
      setup(5555n);
      mock.sendMessage({ command: 'ready' });
      const [, oop, limit] = vi.mocked(debug.fetchPrintString).mock.calls[0];
      expect(oop).toBe(5555n);
      expect(limit).toBe(40);
    });
  });

  describe('C — ready: enhancedInspectorViewSpecs message', () => {
    it('always includes meta in the enhancedInspectorViewSpecs message', () => {
      expect.assertions(1);
      vi.mocked(queries.fetchObjectMeta).mockReturnValue('{"className":"Array"}');
      setup();
      mock.sendMessage({ command: 'ready' });
      expect(mock.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          command: 'enhancedInspectorViewSpecs',
          meta: '{"className":"Array"}',
        }),
      );
    });

    it('passes specs through in the enhancedInspectorViewSpecs message even when null', () => {
      expect.assertions(1);
      vi.mocked(queries.getEnhancedInspectorViewSpecs).mockReturnValue(null);
      setup();
      mock.sendMessage({ command: 'ready' });
      expect(mock.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ command: 'enhancedInspectorViewSpecs', specs: null }),
      );
    });

    it('includes className from getObjectClassName in the enhancedInspectorViewSpecs message', () => {
      expect.assertions(1);
      vi.mocked(debug.getObjectClassName).mockReturnValue('OrderedCollection');
      setup();
      mock.sendMessage({ command: 'ready' });
      expect(mock.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          command: 'enhancedInspectorViewSpecs',
          className: 'OrderedCollection',
        }),
      );
    });
  });

  describe('D — fetchEnhancedInspectorViewData routing', () => {
    it('routes gtPrintFor: + text editor view to fetchEnhancedInspectorPrintTabData', () => {
      expect.assertions(1);
      vi.mocked(queries.fetchEnhancedInspectorPrintTabData).mockReturnValue({
        data: '{}',
        truncated: false,
      });
      setup();
      mock.sendMessage({
        command: 'fetchEnhancedInspectorViewData',
        oop: '1000',
        methodSelector: 'gtPrintFor:',
        viewName: 'GtPhlowTextEditorViewSpecification',
      });
      expect(queries.fetchEnhancedInspectorPrintTabData).toHaveBeenCalled();
    });

    it('routes text view to fetchEnhancedInspectorTextData', () => {
      expect.assertions(1);
      vi.mocked(queries.fetchEnhancedInspectorTextData).mockReturnValue('{}');
      setup();
      mock.sendMessage({
        command: 'fetchEnhancedInspectorViewData',
        oop: '1000',
        methodSelector: 'gtTextFor:',
        viewName: 'GtPhlowTextViewSpecification',
      });
      expect(queries.fetchEnhancedInspectorTextData).toHaveBeenCalled();
    });

    it('routes list view to fetchEnhancedInspectorListData', () => {
      expect.assertions(1);
      vi.mocked(queries.fetchEnhancedInspectorListData).mockReturnValue('[]');
      setup();
      mock.sendMessage({
        command: 'fetchEnhancedInspectorViewData',
        oop: '1000',
        methodSelector: 'gtItemsFor:',
        viewName: 'GtPhlowListViewSpecification',
      });
      expect(queries.fetchEnhancedInspectorListData).toHaveBeenCalled();
    });
  });

  describe('E — fetchEnhancedInspectorViewTotal routing', () => {
    it('routes forward view to fetchEnhancedInspectorForwardListTotal', () => {
      expect.assertions(2);
      vi.mocked(queries.fetchEnhancedInspectorForwardListTotal).mockReturnValue(42);
      setup();
      mock.sendMessage({
        command: 'fetchEnhancedInspectorViewTotal',
        oop: '1000',
        methodSelector: 'gtForwardFor:',
        viewName: 'GtPhlowForwardViewSpecification',
      });
      expect(queries.fetchEnhancedInspectorForwardListTotal).toHaveBeenCalled();
      expect(mock.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ command: 'enhancedInspectorViewTotal', total: 42 }),
      );
    });

    it('routes non-forward view to fetchEnhancedInspectorListTotal', () => {
      expect.assertions(2);
      vi.mocked(queries.fetchEnhancedInspectorListTotal).mockReturnValue(10);
      setup();
      mock.sendMessage({
        command: 'fetchEnhancedInspectorViewTotal',
        oop: '1000',
        methodSelector: 'gtItemsFor:',
        viewName: 'GtPhlowListViewSpecification',
      });
      expect(queries.fetchEnhancedInspectorListTotal).toHaveBeenCalled();
      expect(mock.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ command: 'enhancedInspectorViewTotal', total: 10 }),
      );
    });
  });

  describe('F — enhancedInspectRow: double-click drills into a new miller column', () => {
    it('appends a column in the same webview rather than opening a new panel', () => {
      expect.assertions(2);
      vi.mocked(queries.fetchEnhancedInspectorRowOop).mockReturnValue(9999n);
      setup();
      const callsBefore = vi.mocked(vscode.window.createWebviewPanel).mock.calls.length;
      mock.sendMessage({
        command: 'enhancedInspectRow',
        columnId: 0,
        itemOop: '1000',
        methodSelector: 'gtItemsFor:',
        nodeId: 3,
        viewName: 'GtPhlowListViewSpecification',
      });
      expect(mock.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ command: 'addColumn', sourceColumnId: 0, oop: '9999' }),
      );
      expect(vi.mocked(vscode.window.createWebviewPanel).mock.calls.length).toBe(callsBefore);
    });

    it('carries a fresh column id that differs from the source column', () => {
      expect.assertions(1);
      vi.mocked(queries.fetchEnhancedInspectorRowOop).mockReturnValue(9999n);
      setup();
      mock.sendMessage({
        command: 'enhancedInspectRow',
        columnId: 0,
        itemOop: '1000',
        methodSelector: 'gtItemsFor:',
        nodeId: 3,
        viewName: 'GtPhlowListViewSpecification',
      });
      const addColumn = mock.postMessage.mock.calls
        .map((c) => c[0])
        .find((m) => m.command === 'addColumn');
      expect(addColumn.columnId).not.toBe(addColumn.sourceColumnId);
    });

    it('uses fetchEnhancedInspectorForwardRowOop for double-click on a forward view row', () => {
      expect.assertions(1);
      vi.mocked(queries.fetchEnhancedInspectorForwardRowOop).mockReturnValue(8888n);
      setup();
      mock.sendMessage({
        command: 'enhancedInspectRow',
        columnId: 0,
        itemOop: '1000',
        methodSelector: 'gtForwardFor:',
        nodeId: 2,
        viewName: 'GtPhlowForwardViewSpecification',
      });
      expect(queries.fetchEnhancedInspectorForwardRowOop).toHaveBeenCalled();
    });

    it('does not append a column when row OOP is null', () => {
      expect.assertions(1);
      vi.mocked(queries.fetchEnhancedInspectorRowOop).mockReturnValue(null);
      setup();
      mock.sendMessage({
        command: 'enhancedInspectRow',
        columnId: 0,
        itemOop: '1000',
        methodSelector: 'gtItemsFor:',
        nodeId: 3,
        viewName: 'GtPhlowListViewSpecification',
      });
      expect(mock.postMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ command: 'addColumn' }),
      );
    });
  });

  describe('M — column-aware message protocol', () => {
    it('tags the root view specs message with the root column id', () => {
      expect.assertions(1);
      setup();
      mock.sendMessage({ command: 'ready' });
      expect(mock.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ command: 'enhancedInspectorViewSpecs', columnId: 0 }),
      );
    });

    it('echoes the requesting column id back on a view-data response', () => {
      expect.assertions(1);
      vi.mocked(queries.fetchEnhancedInspectorListData).mockReturnValue('[]');
      setup();
      mock.sendMessage({
        command: 'fetchEnhancedInspectorViewData',
        columnId: 7,
        oop: '1000',
        methodSelector: 'gtItemsFor:',
        viewName: 'GtPhlowListViewSpecification',
      });
      expect(mock.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ command: 'enhancedInspectorViewData', columnId: 7 }),
      );
    });

    it('updates the panel title when the focused column changes', () => {
      expect.assertions(1);
      setup();
      mock.sendMessage({ command: 'setTitle', title: 'a Character' });
      expect(mock.title).toBe('a Character');
    });

    it('disposes the whole panel when the root column is closed', () => {
      expect.assertions(1);
      setup();
      mock.sendMessage({ command: 'closePanel' });
      expect(mock.panel.dispose).toHaveBeenCalled();
    });
  });

  describe('H — fetchMoreRows', () => {
    it('posts enhancedInspectorMoreRows (not enhancedInspectorViewData) with list data', () => {
      expect.assertions(1);
      vi.mocked(queries.fetchEnhancedInspectorListData).mockReturnValue('[1,2,3]');
      setup();
      mock.sendMessage({
        command: 'fetchMoreRows',
        oop: '1000',
        methodSelector: 'gtItemsFor:',
        viewName: 'GtPhlowListViewSpecification',
        fromIndex: 11,
      });
      expect(mock.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          command: 'enhancedInspectorMoreRows',
          methodSelector: 'gtItemsFor:',
          data: '[1,2,3]',
        }),
      );
    });

    it('passes fromIndex through to the query function', () => {
      expect.assertions(1);
      vi.mocked(queries.fetchEnhancedInspectorListData).mockReturnValue('[]');
      setup();
      mock.sendMessage({
        command: 'fetchMoreRows',
        oop: '1000',
        methodSelector: 'gtItemsFor:',
        viewName: 'GtPhlowListViewSpecification',
        fromIndex: 21,
      });
      expect(queries.fetchEnhancedInspectorListData).toHaveBeenCalledWith(
        expect.any(Function),
        1000n,
        'gtItemsFor:',
        21,
        expect.any(Number),
      );
    });
  });

  describe('I — fetchEnhancedInspectorRangeData', () => {
    it('routes non-forward view to fetchEnhancedInspectorListData and posts enhancedInspectorRangeData with rangeStart', () => {
      expect.assertions(2);
      vi.mocked(queries.fetchEnhancedInspectorListData).mockReturnValue('[4,5,6]');
      setup();
      mock.sendMessage({
        command: 'fetchEnhancedInspectorRangeData',
        oop: '1000',
        methodSelector: 'gtItemsFor:',
        viewName: 'GtPhlowListViewSpecification',
        fromIndex: 5,
        rangeStart: 5,
      });
      expect(queries.fetchEnhancedInspectorListData).toHaveBeenCalled();
      expect(mock.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          command: 'enhancedInspectorRangeData',
          methodSelector: 'gtItemsFor:',
          rangeStart: 5,
          data: '[4,5,6]',
        }),
      );
    });

    it('routes forward view to fetchEnhancedInspectorForwardListData', () => {
      expect.assertions(1);
      vi.mocked(queries.fetchEnhancedInspectorForwardListData).mockReturnValue('[7,8,9]');
      setup();
      mock.sendMessage({
        command: 'fetchEnhancedInspectorRangeData',
        oop: '1000',
        methodSelector: 'gtForwardFor:',
        viewName: 'GtPhlowForwardViewSpecification',
        fromIndex: 1,
        rangeStart: 1,
      });
      expect(queries.fetchEnhancedInspectorForwardListData).toHaveBeenCalled();
    });
  });

  describe('J — fetchEnhancedInspectorTreeChildren', () => {
    it('calls fetchEnhancedInspectorTreeChildren and posts enhancedInspectorTreeChildren with path and data', () => {
      expect.assertions(2);
      vi.mocked(queries.fetchEnhancedInspectorTreeChildren).mockReturnValue('[{"label":"child"}]');
      setup();
      mock.sendMessage({
        command: 'fetchEnhancedInspectorTreeChildren',
        itemOop: '2000',
        methodSelector: 'gtTreeFor:',
        path: [1, 2],
      });
      expect(queries.fetchEnhancedInspectorTreeChildren).toHaveBeenCalledWith(
        expect.any(Function),
        2000n,
        'gtTreeFor:',
        [1, 2],
      );
      expect(mock.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          command: 'enhancedInspectorTreeChildren',
          methodSelector: 'gtTreeFor:',
          path: [1, 2],
          data: '[{"label":"child"}]',
        }),
      );
    });
  });

  describe('holding the inspected object', () => {
    const settle = () => new Promise((r) => setTimeout(r, 0));

    it('claims the inspected object, and releases it from the export set when the panel closes', () => {
      setup(1000n).close();

      expect(pins.pinCount(session.id, 1000n)).toBe(0);
      expect(debug.saveObjs).toHaveBeenCalledWith(session, [1000n]);
      expect(debug.releaseObjs).toHaveBeenCalledWith(session, [1000n]);
    });

    it('leaves an object in the export set while another holder, such as a tabbed Inspector, still claims it', () => {
      pins.pinObject(session, 1000n);

      setup(1000n).close();

      expect(debug.releaseObjs).not.toHaveBeenCalled();
      expect(pins.pinCount(session.id, 1000n)).toBe(1);
    });

    it('claims nothing for an immediate, which is never in the export set', () => {
      vi.mocked(debug.isSpecialOop).mockReturnValue(true);

      setup(34n).close();

      expect(debug.saveObjs).not.toHaveBeenCalled();
      expect(debug.releaseObjs).not.toHaveBeenCalled();
    });

    it('leaves the object held when the session is busy as it closes, rather than be refused', () => {
      const m = setup(1000n);
      startNonBlockingCall(session);

      m.close();

      expect(debug.releaseObjs).not.toHaveBeenCalled();
    });

    it('lets go of the object once a run that was going as the panel closed finishes', async () => {
      const m = setup(1000n);
      startNonBlockingCall(session);
      m.close();
      // Still held while it waits, so the run can't free it.
      expect(pins.pinCount(session.id, 1000n)).toBe(1);

      session.forgetUncollectedCall();
      // Not inside the call that freed the session, where no GCI call may be made.
      expect(debug.releaseObjs).not.toHaveBeenCalled();
      await settle();

      expect(debug.releaseObjs).toHaveBeenCalledTimes(1);
      expect(debug.releaseObjs).toHaveBeenCalledWith(session, [1000n]);
      expect(pins.pinCount(session.id, 1000n)).toBe(0);
    });

    it("still lets go of the object when another run starts before the first one's end is acted on", async () => {
      const m = setup(1000n);
      startNonBlockingCall(session);
      m.close();

      session.forgetUncollectedCall();
      startNonBlockingCall(session);
      await settle();
      expect(debug.releaseObjs).not.toHaveBeenCalled();

      session.forgetUncollectedCall();
      await settle();
      expect(debug.releaseObjs).toHaveBeenCalledTimes(1);
      expect(pins.pinCount(session.id, 1000n)).toBe(0);
    });

    it('asks nothing of a session that logged out before the run it waited on was over', async () => {
      const m = setup(1000n);
      startNonBlockingCall(session);
      m.close();

      session.forgetUncollectedCall();
      session.logout();
      await settle();

      expect(debug.releaseObjs).not.toHaveBeenCalled();
    });

    it('closes cleanly when the session has already logged out', () => {
      setup(1000n);
      session.logout();

      expect(() => EnhancedInspector.disposeForSession(session.id)).not.toThrow();
      expect(debug.releaseObjs).not.toHaveBeenCalled();
    });

    it('waits for a print still holding the session before letting go', async () => {
      let answer!: (v: { text: string; cutShortAt: number }) => void;
      vi.mocked(debug.fetchFullPrintString).mockReturnValueOnce(new Promise((r) => (answer = r)));
      const m = setup(1000n);
      m.sendMessage({
        command: 'fetchFullPrintString',
        columnId: 0,
        oop: '1000',
        methodSelector: 'gtPrintFor:',
      });

      m.close();
      expect(debug.releaseObjs).not.toHaveBeenCalled();

      answer({ text: 'x', cutShortAt: 0 });
      await settle();
      expect(debug.releaseObjs).toHaveBeenCalledWith(session, [1000n]);
    });
  });

  describe('K — fetchFullPrintString', () => {
    // The fetch is awaited inside the message handler; one macrotask lets it settle.
    const settle = () => new Promise((r) => setTimeout(r, 0));

    function fullPrintPosts() {
      return mock.postMessage.mock.calls
        .map(([m]) => m as { command: string })
        .filter((m) => m.command === 'fullPrintString');
    }

    it('posts the print as styler-less text the webview can render', async () => {
      expect.assertions(1);
      vi.mocked(debug.fetchFullPrintString).mockResolvedValue({
        text: 'this is the full text',
        cutShortAt: 0,
      });
      setup();
      mock.sendMessage({
        command: 'fetchFullPrintString',
        columnId: 3,
        oop: '1000',
        methodSelector: 'gtPrintFor:',
      });
      await settle();
      expect(mock.postMessage).toHaveBeenCalledWith({
        command: 'fullPrintString',
        columnId: 3,
        methodSelector: 'gtPrintFor:',
        data: JSON.stringify({
          string: 'this is the full text',
          stylerSpecification: null,
          cutShortAt: 0,
        }),
      });
    });

    it('fetches the object the column asked for', async () => {
      expect.assertions(1);
      vi.mocked(debug.fetchFullPrintString).mockResolvedValue({ text: 'x', cutShortAt: 0 });
      setup();
      mock.sendMessage({
        command: 'fetchFullPrintString',
        columnId: 0,
        oop: '4242',
        methodSelector: 'gtPrintFor:',
      });
      await settle();
      expect(debug.fetchFullPrintString).toHaveBeenCalledWith(session, 4242n);
    });

    it('tells the webview the cap it stopped at when the print was cut short', async () => {
      expect.assertions(2);
      vi.mocked(debug.fetchFullPrintString).mockResolvedValue({
        text: '#( 1, 2...',
        cutShortAt: 1_000_000,
      });
      setup();
      mock.sendMessage({
        command: 'fetchFullPrintString',
        columnId: 0,
        oop: '1000',
        methodSelector: 'gtPrintFor:',
      });
      await settle();
      expect(fullPrintPosts()).toHaveLength(1);
      const posted = fullPrintPosts()[0] as unknown as { data: string };
      expect(JSON.parse(posted.data)).toMatchObject({
        string: '#( 1, 2...',
        cutShortAt: 1_000_000,
      });
    });

    it('posts nothing when the panel closed while the gem printed', async () => {
      expect.assertions(1);
      let finish!: (v: { text: string; cutShortAt: number }) => void;
      vi.mocked(debug.fetchFullPrintString).mockReturnValue(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      setup();
      mock.sendMessage({
        command: 'fetchFullPrintString',
        columnId: 0,
        oop: '1000',
        methodSelector: 'gtPrintFor:',
      });
      mock.close();
      finish({ text: 'late', cutShortAt: 0 });
      await settle();
      expect(fullPrintPosts()).toHaveLength(0);
    });

    it('posts a failure on its own, so the webview keeps the text it was showing', async () => {
      expect.assertions(2);
      vi.mocked(debug.fetchFullPrintString).mockResolvedValue({ error: 'session busy' });
      setup();
      mock.sendMessage({
        command: 'fetchFullPrintString',
        columnId: 2,
        oop: '1000',
        methodSelector: 'gtPrintFor:',
      });
      await settle();
      expect(fullPrintPosts()).toHaveLength(0);
      expect(mock.postMessage).toHaveBeenCalledWith({
        command: 'fullPrintStringFailed',
        columnId: 2,
        methodSelector: 'gtPrintFor:',
        error: 'session busy',
      });
    });
  });

  describe('L — fetchMethodSource', () => {
    it('posts methodSource with source, methodSelector, and isClassSide', () => {
      expect.assertions(1);
      vi.mocked(queries.fetchMethodSource).mockReturnValue('size\n  ^ self basicSize');
      setup();
      mock.sendMessage({
        command: 'fetchMethodSource',
        oop: '1000',
        methodSelector: 'size',
        isClassSide: false,
      });
      expect(mock.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          command: 'methodSource',
          methodSelector: 'size',
          isClassSide: false,
          source: 'size\n  ^ self basicSize',
        }),
      );
    });
  });

  describe('G — browseMethod', () => {
    it('calls SystemBrowser.navigateBeside when location is found', () => {
      expect.assertions(1);
      vi.mocked(queries.fetchMethodBrowseLocation).mockReturnValue({
        dictName: 'Globals',
        className: 'Array',
        category: 'accessing',
      });
      setup();
      mock.sendMessage({
        command: 'browseMethod',
        oop: '1000',
        methodSelector: 'size',
        isClassSide: false,
      });
      expect(SystemBrowser.navigateBeside).toHaveBeenCalledWith(
        session,
        expect.objectContaining({ className: 'Array', selector: 'size' }),
      );
    });

    it('shows a warning and does not navigate when location is null', () => {
      expect.assertions(2);
      vi.mocked(queries.fetchMethodBrowseLocation).mockReturnValue(null);
      setup();
      mock.sendMessage({
        command: 'browseMethod',
        oop: '1000',
        methodSelector: 'size',
        isClassSide: false,
      });
      expect(vscode.window.showWarningMessage).toHaveBeenCalled();
      expect(SystemBrowser.navigateBeside).not.toHaveBeenCalled();
    });
  });
});

describe('a row you can drill into', () => {
  const ROWS = JSON.stringify([
    { nodeId: 1, nodeValue: { columnValues: [{ itemText: '1' }, { itemText: '42' }] } },
  ]);

  function servedPageShowingItems(viewName = 'GtPhlowColumnedListViewSpecification'): ServedPage {
    vi.mocked(queries.getEnhancedInspectorViewSpecs).mockReturnValue([
      {
        methodSelector: 'gtItemsFor:',
        title: 'Items',
        viewName,
        columnSpecifications: [{ title: 'Index' }, { title: 'Value' }],
      },
    ] as unknown as ReturnType<typeof queries.getEnhancedInspectorViewSpecs>);
    vi.mocked(queries.fetchEnhancedInspectorListData).mockReturnValue(ROWS);
    setup();
    const page = loadServedPage(mock.html);

    exchangeUntilQuiet(page, mock.sendMessage, mock.postMessage);

    return page;
  }

  function cellsOfFirstRow(page: ServedPage): HTMLTableCellElement[] {
    return Array.from(page.document.querySelectorAll('.ei-table tr[data-nodeid="1"] td'));
  }

  it('shows the arrow over every cell, not a text caret', () => {
    const page = servedPageShowingItems();

    const cells = cellsOfFirstRow(page);

    expect(cells).toHaveLength(2);
    for (const td of cells) expect(page.window.getComputedStyle(td).cursor).toBe('default');
  });

  it('highlights under the mouse', () => {
    const page = servedPageShowingItems();

    const [td] = cellsOfFirstRow(page);

    expect(hoverRulesFor(page, td).some((r) => r.style.background !== '')).toBe(true);
  });

  it('leaves the column titles without a pointer', () => {
    const page = servedPageShowingItems();

    const [th] = Array.from(page.document.querySelectorAll('.ei-table th'));

    expect(page.window.getComputedStyle(th).cursor).not.toBe('pointer');
  });

  it('shows the arrow on the rows a tree view opens beneath a row', () => {
    vi.mocked(queries.fetchEnhancedInspectorTreeChildren).mockReturnValue(
      JSON.stringify([
        { nodeId: 7, nodeValue: { columnValues: [{ itemText: 'a' }, { itemText: 'b' }] } },
      ]),
    );
    const page = servedPageShowingItems('GtPhlowColumnedTreeViewSpecification');
    const toggle = page.document.querySelector<HTMLElement>(
      '.ei-table tr[data-nodeid="1"] .tree-toggle',
    )!;

    toggle.click();
    exchangeUntilQuiet(page, mock.sendMessage, mock.postMessage);

    const child = page.document.querySelector('.ei-table tr[data-path="[1,7]"]')!;
    for (const td of Array.from(child.querySelectorAll('td'))) {
      expect(page.window.getComputedStyle(td).cursor).toBe('default');
    }
  });
});

describe('a JSON view', () => {
  function servedPageShowingJson(json: string): ServedPage {
    vi.mocked(queries.getEnhancedInspectorViewSpecs).mockReturnValue([
      { methodSelector: 'gtJsonFor:', title: 'JSON', viewName: 'GtPhlowTextViewSpecification' },
    ] as unknown as ReturnType<typeof queries.getEnhancedInspectorViewSpecs>);
    vi.mocked(queries.fetchEnhancedInspectorTextData).mockReturnValue(
      JSON.stringify({
        string: json,
        stylerSpecification: {
          __typeLabel: 'remotePhlowTextParserStylerSpecification',
          parserClassName: 'JSONParser',
        },
      }),
    );
    setup();
    const page = loadServedPage(mock.html);
    exchangeUntilQuiet(page, mock.sendMessage, mock.postMessage);
    return page;
  }

  const colourOf = (page: ServedPage, text: string) =>
    Array.from(page.document.querySelectorAll<HTMLElement>('.detail-value span')).find(
      (s) => s.textContent === text,
    )?.style.color;

  it('colours true, false and null like the other values', () => {
    const page = servedPageShowingJson('{"a": true, "b": false, "c": null}');

    for (const word of ['true', 'false', 'null'])
      expect(colourOf(page, word)).toBe('rgb(86, 156, 214)');
  });

  it('colours a key as a key when a space comes before its colon', () => {
    const page = servedPageShowingJson('{"key" : 1}');

    expect(colourOf(page, '"key" :')).toBe('rgb(156, 220, 254)');
  });

  it('colours a whole string as a string when it holds <, &, or an escaped quote', () => {
    const page = servedPageShowingJson('{"a": "x < 5 is true", "b": "say \\"hi\\" & go"}');

    expect(colourOf(page, '"x < 5 is true"')).toBe('rgb(206, 145, 120)');
    expect(colourOf(page, '"say \\"hi\\" & go"')).toBe('rgb(206, 145, 120)');
    expect(colourOf(page, '"b":')).toBe('rgb(156, 220, 254)');
    expect(colourOf(page, 'true')).toBeUndefined();
  });
});

describe('the symbol legend', () => {
  it('offers a ? that says what each type icon means', () => {
    setup();
    const page = loadServedPage(mock.html);

    const legend = page.document.querySelector('.symbol-legend');
    expect(legend?.querySelector('.symbol-legend-toggle')?.getAttribute('aria-label')).toBe(
      'Symbol guide',
    );
    expect(legend?.textContent).toContain('A dictionary or a set.');
  });
});

describe("a column header's menu", () => {
  it("shows the references and the path to a root of the column's own object", () => {
    setup(1000n);
    const page = loadServedPage(mock.html);
    exchangeUntilQuiet(page, mock.sendMessage, mock.postMessage);
    const header = page.document.querySelector('.column .header')!;
    const rightClick = () =>
      header.dispatchEvent(new page.window.MouseEvent('contextmenu', { bubbles: true }));
    const item = (scan: string) =>
      page.document.querySelector<HTMLElement>(`#headerCtxMenu [data-scan="${scan}"]`)!;

    rightClick();
    item('references').click();
    rightClick();
    item('rootPath').click();
    exchangeUntilQuiet(page, mock.sendMessage, mock.postMessage);

    expect(vi.mocked(runReferenceScan).mock.calls.map(([, scan, oop]) => [scan, oop])).toEqual([
      ['references', 1000n],
      ['rootPath', 1000n],
    ]);
    expect(vi.mocked(runReferenceScan).mock.calls[0][0]).toBe(session);
  });
});

describe('a read the session refused', () => {
  const refuse = () => {
    throw new Error('session busy');
  };
  const postsOf = (command: string) =>
    mock.postMessage.mock.calls.map(([m]) => m).filter((m) => m.command === command);

  it("tells the column a view's read failed, rather than sending it as no data", () => {
    vi.mocked(queries.fetchEnhancedInspectorListData).mockImplementationOnce(refuse);
    setup();

    mock.sendMessage({
      command: 'fetchEnhancedInspectorViewData',
      columnId: 3,
      oop: '1000',
      methodSelector: 'gtItemsFor:',
      viewName: 'GtPhlowListViewSpecification',
    });

    expect(postsOf('enhancedInspectorViewData')).toHaveLength(0);
    expect(postsOf('enhancedInspectorViewFailed')).toEqual([
      {
        command: 'enhancedInspectorViewFailed',
        columnId: 3,
        methodSelector: 'gtItemsFor:',
        error: 'session busy',
      },
    ]);
  });

  it('tells the column a Print view read failed the same way', () => {
    vi.mocked(queries.fetchEnhancedInspectorPrintTabData).mockImplementationOnce(refuse);
    setup();

    mock.sendMessage({
      command: 'fetchEnhancedInspectorViewData',
      columnId: 3,
      oop: '1000',
      methodSelector: 'gtPrintFor:',
      viewName: 'GtPhlowTextEditorViewSpecification',
    });

    expect(postsOf('enhancedInspectorViewData')).toHaveLength(0);
    expect(postsOf('enhancedInspectorViewFailed')).toHaveLength(1);
  });

  it("tells the column a view's item count failed, rather than sending no count", () => {
    vi.mocked(queries.fetchEnhancedInspectorListTotal).mockImplementationOnce(refuse);
    setup();

    mock.sendMessage({
      command: 'fetchEnhancedInspectorViewTotal',
      columnId: 3,
      oop: '1000',
      methodSelector: 'gtItemsFor:',
      viewName: 'GtPhlowListViewSpecification',
    });

    expect(postsOf('enhancedInspectorViewTotal')).toHaveLength(0);
    expect(postsOf('enhancedInspectorViewTotalFailed')).toEqual([
      {
        command: 'enhancedInspectorViewTotalFailed',
        columnId: 3,
        methodSelector: 'gtItemsFor:',
        error: 'session busy',
      },
    ]);
  });

  it("tells the column a method's source read failed, rather than sending no source", () => {
    vi.mocked(queries.fetchMethodSource).mockImplementationOnce(refuse);
    setup();

    mock.sendMessage({
      command: 'fetchMethodSource',
      columnId: 3,
      oop: '1000',
      methodSelector: 'size',
      isClassSide: true,
    });

    expect(postsOf('methodSource')).toHaveLength(0);
    expect(postsOf('methodSourceFailed')).toEqual([
      {
        command: 'methodSourceFailed',
        columnId: 3,
        methodSelector: 'size',
        isClassSide: true,
        error: 'session busy',
      },
    ]);
  });
});

describe('a view whose read was refused while a run held the session', () => {
  const refuseOnce = () =>
    vi.mocked(queries.fetchEnhancedInspectorListData).mockImplementationOnce(() => {
      throw new Error('session busy');
    });
  const rows = (n: number) =>
    JSON.stringify(
      Array.from({ length: n }, (_, i) => ({
        nodeId: i + 1,
        nodeValue: { columnValues: [{ itemText: String(i + 1) }, { itemText: 'v' }] },
      })),
    );

  function servedPageWithItemsView(): ServedPage {
    vi.mocked(queries.getEnhancedInspectorViewSpecs).mockReturnValue([
      {
        methodSelector: 'gtItemsFor:',
        title: 'Items',
        viewName: 'GtPhlowColumnedListViewSpecification',
        columnSpecifications: [{ title: 'Index' }, { title: 'Value' }],
      },
    ] as unknown as ReturnType<typeof queries.getEnhancedInspectorViewSpecs>);
    vi.mocked(queries.fetchEnhancedInspectorListData).mockReturnValue(rows(1));
    setup();
    return loadServedPage(mock.html);
  }

  const exchange = (page: ServedPage) =>
    exchangeUntilQuiet(page, mock.sendMessage, mock.postMessage);
  // Drawing a table clears the pane's class, so find it by where it sits.
  const pane = (page: ServedPage) => page.document.querySelector('.column .tab-bar + div')!;
  const tab = (page: ServedPage, selector: string) =>
    page.document.querySelector<HTMLElement>(`.column .tab[data-selector="${selector}"]`)!;

  it('says the read failed and how to try again, rather than showing no data', () => {
    refuseOnce();
    const page = servedPageWithItemsView();

    exchange(page);

    expect(pane(page).querySelector('.view-failed .failed-reason')?.textContent).toBe(
      "Couldn't load this view: session busy",
    );
  });

  it('reads the view again, and shows it, when Try again is clicked', () => {
    refuseOnce();
    const page = servedPageWithItemsView();
    exchange(page);

    pane(page).querySelector<HTMLElement>('[data-action="retryView"]')!.click();
    exchange(page);

    expect(pane(page).querySelector('.view-failed')).toBeNull();
    expect(pane(page).querySelectorAll('.ei-table tr[data-nodeid]')).toHaveLength(1);
  });

  it('reads the view again, and shows it, when its tab is clicked again', () => {
    refuseOnce();
    const page = servedPageWithItemsView();
    exchange(page);

    tab(page, 'gtItemsFor:').click();
    exchange(page);

    expect(pane(page).querySelector('.view-failed')).toBeNull();
    expect(pane(page).querySelectorAll('.ei-table tr[data-nodeid]')).toHaveLength(1);
  });

  it('turns Ranges back off when the item count is refused, so Ranges can be tried again', () => {
    vi.mocked(queries.fetchEnhancedInspectorListTotal).mockImplementationOnce(() => {
      throw new Error('session busy');
    });
    const page = servedPageWithItemsView();
    vi.mocked(queries.fetchEnhancedInspectorListData).mockReturnValue(rows(100));
    exchange(page);
    const ranges = () => pane(page).querySelector<HTMLElement>('#rangesToggle')!;

    ranges().click();
    exchange(page);

    expect(ranges().textContent).toBe('Ranges');
    expect(pane(page).querySelector('.view-failed')?.textContent).toBe(
      "Couldn't count the items: session busyTry again",
    );
    ranges().click();
    exchange(page);
    expect(queries.fetchEnhancedInspectorListTotal).toHaveBeenCalledTimes(2);
  });
});

describe("a method's source whose read was refused", () => {
  function servedPageOnMeta(): ServedPage {
    vi.mocked(queries.fetchObjectMeta).mockReturnValue(
      JSON.stringify({ className: 'Account', methodSelectors: ['size'], classMethodSelectors: [] }),
    );
    vi.mocked(queries.fetchMethodSource).mockImplementationOnce(() => {
      throw new Error('session busy');
    });
    setup();
    const page = loadServedPage(mock.html);
    exchange(page);
    page.document.querySelector<HTMLElement>('.column .tab[data-selector="__meta__"]')!.click();
    exchange(page);
    return page;
  }

  const exchange = (page: ServedPage) =>
    exchangeUntilQuiet(page, mock.sendMessage, mock.postMessage);
  const openSize = (page: ServedPage) => {
    page.document
      .querySelector<HTMLElement>('.method-item[data-sel="size"] .method-label')!
      .click();
    exchange(page);
  };
  const sourceShown = (page: ServedPage) =>
    page.document.querySelector('.method-source-code')?.textContent;

  it('says the read failed and how to try again, rather than an error fetching it', () => {
    const page = servedPageOnMeta();

    openSize(page);

    expect(sourceShown(page)).toBe("Couldn't load the source: session busyTry again");
  });

  it('reads the source again when Try again is clicked', () => {
    const page = servedPageOnMeta();
    openSize(page);
    vi.mocked(queries.fetchMethodSource).mockReturnValue('size\n  ^0');

    page.document.querySelector<HTMLElement>('[data-action="retrySource"]')!.click();
    exchange(page);

    expect(sourceShown(page)).toBe('size\n  ^0');
  });

  it('reads the source again when the selector is opened again', () => {
    const page = servedPageOnMeta();
    openSize(page);
    vi.mocked(queries.fetchMethodSource).mockReturnValue('size\n  ^0');

    openSize(page);
    openSize(page);

    expect(sourceShown(page)).toBe('size\n  ^0');
  });
});

describe('the rest of a column, when a run refuses its read', () => {
  const busy = () => {
    throw new Error('session busy');
  };
  const rows = (n: number, from = 1) =>
    JSON.stringify(
      Array.from({ length: n }, (_, i) => ({
        nodeId: from + i,
        nodeValue: { columnValues: [{ itemText: String(from + i) }, { itemText: 'v' }] },
      })),
    );

  function servedPage(viewName = 'GtPhlowColumnedListViewSpecification', count = 1): ServedPage {
    vi.mocked(queries.getEnhancedInspectorViewSpecs).mockReturnValue([
      {
        methodSelector: 'gtItemsFor:',
        title: 'Items',
        viewName,
        columnSpecifications: [{ title: 'Index' }, { title: 'Value' }],
      },
    ] as unknown as ReturnType<typeof queries.getEnhancedInspectorViewSpecs>);
    vi.mocked(queries.fetchEnhancedInspectorListData).mockReturnValueOnce(rows(count));
    setup();
    const page = loadServedPage(mock.html);
    exchange(page);
    return page;
  }

  const exchange = (page: ServedPage) =>
    exchangeUntilQuiet(page, mock.sendMessage, mock.postMessage);
  const columns = (page: ServedPage) => page.document.querySelectorAll('.column');
  const pane = (page: ServedPage, i = 0) => columns(page)[i].querySelector('.tab-bar + div')!;
  const tryAgain = (el: ParentNode, action: string) =>
    el.querySelector<HTMLElement>(`[data-action="${action}"]`);

  describe('a page asked for with Load more', () => {
    function refusedLoadMore(): ServedPage {
      const page = servedPage(undefined, 100);
      vi.mocked(queries.fetchEnhancedInspectorListData).mockImplementationOnce(busy);
      pane(page).querySelector<HTMLElement>('.load-more-row')!.click();
      exchange(page);
      return page;
    }

    it('says it failed, keeping the rows already shown', () => {
      const page = refusedLoadMore();

      expect(pane(page).querySelector('.load-more-row')!.textContent).toBe(
        "Couldn't load more: session busyTry again",
      );
      expect(pane(page).querySelectorAll('tr[data-nodeid]')).toHaveLength(100);
    });

    it('reads the page when Try again is clicked', () => {
      const page = refusedLoadMore();
      vi.mocked(queries.fetchEnhancedInspectorListData).mockReturnValueOnce(rows(3, 101));

      tryAgain(pane(page), 'retryMore')!.click();
      exchange(page);

      expect(pane(page).querySelectorAll('tr[data-nodeid]')).toHaveLength(103);
    });
  });

  describe('a range being opened', () => {
    function refusedRange(): ServedPage {
      const page = servedPage(undefined, 100);
      vi.mocked(queries.fetchEnhancedInspectorListTotal).mockReturnValueOnce(250);
      pane(page).querySelector<HTMLElement>('#rangesToggle')!.click();
      exchange(page);
      vi.mocked(queries.fetchEnhancedInspectorListData).mockImplementationOnce(busy);
      pane(page).querySelector<HTMLElement>('.range-node[data-range-start="101"]')!.click();
      exchange(page);
      return page;
    }

    it('says it failed under the range, which stays closed', () => {
      const page = refusedRange();

      expect(pane(page).querySelector('.range-failed')!.textContent).toBe(
        "Couldn't load this range: session busyTry again",
      );
      expect(
        pane(page).querySelector<HTMLElement>('.range-node[data-range-start="101"]')!.dataset
          .expanded,
      ).not.toBe('true');
    });

    it('reads the range when Try again is clicked', () => {
      const page = refusedRange();
      vi.mocked(queries.fetchEnhancedInspectorListData).mockReturnValueOnce(rows(2, 101));

      tryAgain(pane(page), 'retryRange')!.click();
      exchange(page);

      expect(pane(page).querySelector('.range-failed')).toBeNull();
      expect(pane(page).querySelector('tr[data-nodeid="101"]')).not.toBeNull();
    });

    it('drops the failure once the range is opened again by clicking it', () => {
      const page = refusedRange();
      vi.mocked(queries.fetchEnhancedInspectorListData).mockReturnValueOnce(rows(2, 101));

      pane(page).querySelector<HTMLElement>('.range-node[data-range-start="101"]')!.click();
      exchange(page);

      expect(pane(page).querySelector('.range-failed')).toBeNull();
      expect(pane(page).querySelector('tr[data-nodeid="101"]')).not.toBeNull();
    });

    it('shows one failure, however often the range is refused', () => {
      const page = refusedRange();
      vi.mocked(queries.fetchEnhancedInspectorListData).mockImplementationOnce(busy);

      pane(page).querySelector<HTMLElement>('.range-node[data-range-start="101"]')!.click();
      exchange(page);

      expect(pane(page).querySelectorAll('.range-failed')).toHaveLength(1);
    });
  });

  describe('a tree row being expanded', () => {
    function refusedExpand(): ServedPage {
      const page = servedPage('GtPhlowColumnedTreeViewSpecification');
      vi.mocked(queries.fetchEnhancedInspectorTreeChildren).mockImplementationOnce(busy);
      pane(page).querySelector<HTMLElement>('tr[data-nodeid="1"] .tree-toggle')!.click();
      exchange(page);
      return page;
    }
    const toggle = (page: ServedPage) =>
      pane(page).querySelector<HTMLElement>('tr[data-nodeid="1"] .tree-toggle')!;

    it('says it failed under the row, which stays closed', () => {
      const page = refusedExpand();

      expect(pane(page).querySelector('.tree-failed')!.textContent).toBe(
        "Couldn't load what this row holds: session busyTry again",
      );
      expect(toggle(page).dataset.state).toBe('collapsed');
    });

    it('reads the row when Try again is clicked', () => {
      const page = refusedExpand();
      vi.mocked(queries.fetchEnhancedInspectorTreeChildren).mockReturnValueOnce(
        JSON.stringify([
          { nodeId: 7, nodeValue: { columnValues: [{ itemText: 'a' }, { itemText: 'b' }] } },
        ]),
      );

      tryAgain(pane(page), 'retryTree')!.click();
      exchange(page);

      expect(pane(page).querySelector('.tree-failed')).toBeNull();
      expect(pane(page).querySelector('tr[data-path="[1,7]"]')).not.toBeNull();
      expect(toggle(page).dataset.state).toBe('expanded');
    });

    it('drops the failure once the row is expanded again with its arrow', () => {
      const page = refusedExpand();
      vi.mocked(queries.fetchEnhancedInspectorTreeChildren).mockReturnValueOnce(
        JSON.stringify([
          { nodeId: 7, nodeValue: { columnValues: [{ itemText: 'a' }, { itemText: 'b' }] } },
        ]),
      );

      toggle(page).click();
      exchange(page);

      expect(pane(page).querySelector('.tree-failed')).toBeNull();
      expect(pane(page).querySelector('tr[data-path="[1,7]"]')).not.toBeNull();
    });

    it('shows one failure, however often the row is refused', () => {
      const page = refusedExpand();
      vi.mocked(queries.fetchEnhancedInspectorTreeChildren).mockImplementationOnce(busy);

      toggle(page).click();
      exchange(page);

      expect(pane(page).querySelectorAll('.tree-failed')).toHaveLength(1);
    });
  });

  describe('a row being drilled into', () => {
    function refusedDrill(): ServedPage {
      const page = servedPage();
      vi.mocked(queries.fetchEnhancedInspectorRowOop).mockImplementationOnce(busy);
      pane(page)
        .querySelector('tr[data-nodeid="1"] td')!
        .dispatchEvent(new page.window.MouseEvent('dblclick', { bubbles: true }));
      exchange(page);
      return page;
    }

    it('says it failed, opening no column', () => {
      const page = refusedDrill();

      expect(columns(page)).toHaveLength(1);
      expect(pane(page).querySelector('.drill-failed')!.textContent).toBe(
        "Couldn't open that row: session busyTry again",
      );
    });

    it('opens the row when Try again is clicked', () => {
      const page = refusedDrill();
      vi.mocked(queries.fetchEnhancedInspectorRowOop).mockReturnValueOnce(2000n);

      tryAgain(pane(page), 'retryDrill')!.click();
      exchange(page);

      expect(columns(page)).toHaveLength(2);
      expect(pane(page).querySelector('.drill-failed')).toBeNull();
    });
  });

  describe('a column whose object could not be read', () => {
    function refusedRoot(): ServedPage {
      vi.mocked(queries.getEnhancedInspectorViewSpecs).mockImplementationOnce(busy);
      setup();
      const page = loadServedPage(mock.html);
      exchange(page);
      return page;
    }

    it('says it failed, rather than showing an object with no views', () => {
      const page = refusedRoot();

      expect(pane(page).querySelector('.column-failed')!.textContent).toBe(
        "Couldn't read this object: session busyTry again",
      );
      expect(columns(page)[0].querySelectorAll('.tab-bar .tab')).toHaveLength(0);
    });

    it('reads the object and shows its views when Try again is clicked', () => {
      const page = refusedRoot();
      vi.mocked(queries.getEnhancedInspectorViewSpecs).mockReturnValueOnce([
        {
          methodSelector: 'gtItemsFor:',
          title: 'Items',
          viewName: 'GtPhlowColumnedListViewSpecification',
          columnSpecifications: [{ title: 'Index' }, { title: 'Value' }],
        },
      ] as unknown as ReturnType<typeof queries.getEnhancedInspectorViewSpecs>);
      vi.mocked(queries.fetchEnhancedInspectorListData).mockReturnValueOnce(rows(1));

      tryAgain(pane(page), 'retryColumn')!.click();
      exchange(page);

      expect(columns(page)).toHaveLength(1);
      expect(columns(page)[0].querySelector('.tab[data-selector="gtItemsFor:"]')).not.toBeNull();
      expect(pane(page).querySelectorAll('tr[data-nodeid]')).toHaveLength(1);
    });

    it('says so in a drilled column too, which then reads on Try again', () => {
      const page = servedPage();
      vi.mocked(queries.fetchEnhancedInspectorRowOop).mockReturnValueOnce(2000n);
      vi.mocked(queries.getEnhancedInspectorViewSpecs).mockImplementationOnce(busy);
      pane(page)
        .querySelector('tr[data-nodeid="1"] td')!
        .dispatchEvent(new page.window.MouseEvent('dblclick', { bubbles: true }));
      exchange(page);
      expect(pane(page, 1).querySelector('.column-failed')).not.toBeNull();

      tryAgain(pane(page, 1), 'retryColumn')!.click();
      exchange(page);

      expect(pane(page, 1).querySelector('.column-failed')).toBeNull();
      expect(columns(page)[1].querySelector('.tab[data-selector="gtItemsFor:"]')).not.toBeNull();
    });
  });

  it('offers Try again when the item count for Ranges is refused', () => {
    const page = servedPage(undefined, 100);
    vi.mocked(queries.fetchEnhancedInspectorListTotal).mockImplementationOnce(busy);
    pane(page).querySelector<HTMLElement>('#rangesToggle')!.click();
    exchange(page);
    vi.mocked(queries.fetchEnhancedInspectorListTotal).mockReturnValueOnce(250);

    tryAgain(pane(page), 'retryTotal')!.click();
    exchange(page);

    expect(pane(page).querySelector('.range-node[data-range-start="101"]')).not.toBeNull();
  });
});

describe('Browse, when a run refuses its read', () => {
  it('gives the reason and offers to try again, which browses once the session answers', async () => {
    vi.mocked(queries.fetchMethodBrowseLocation).mockImplementationOnce(() => {
      throw new Error('session busy');
    });
    const warn: (message: string, ...items: string[]) => Thenable<string | undefined> =
      vscode.window.showWarningMessage;
    vi.mocked(warn).mockResolvedValueOnce('Try Again');
    vi.mocked(queries.fetchMethodBrowseLocation).mockReturnValueOnce({
      dictName: 'Globals',
      className: 'Array',
      category: 'accessing',
    });
    setup();

    mock.sendMessage({
      command: 'browseMethod',
      oop: '1000',
      methodSelector: 'size',
      isClassSide: false,
    });

    expect(warn).toHaveBeenCalledWith('Cannot browse size: session busy', 'Try Again');
    await vi.waitFor(() => expect(SystemBrowser.navigateBeside).toHaveBeenCalled());
  });
});

describe('the bookmark button on each column', () => {
  beforeEach(() => forgetBookmarkedObjects(1));

  const bookmarkedPosts = () =>
    mock.postMessage.mock.calls
      .map(([m]) => m as Record<string, unknown>)
      .filter((m) => m.command === 'bookmarked');

  it('tells the page which objects are bookmarked once it is ready', () => {
    markBookmarked(1, 1000n);
    setup(1000n);

    mock.sendMessage({ command: 'ready' });

    expect(bookmarkedPosts().at(-1)).toEqual({ command: 'bookmarked', oops: ['1000'] });
    mock.close();
  });

  it('tells the page again whenever this session’s bookmarks change', () => {
    setup(1000n);
    mock.sendMessage({ command: 'ready' });

    markBookmarked(1, 1000n);

    expect(bookmarkedPosts().at(-1)).toEqual({ command: 'bookmarked', oops: ['1000'] });
    mock.close();
  });

  it('says nothing to the page when another session’s bookmarks change', () => {
    setup(1000n);
    mock.sendMessage({ command: 'ready' });
    const before = bookmarkedPosts().length;

    markBookmarked(2, 1000n);

    expect(bookmarkedPosts()).toHaveLength(before);
    mock.close();
    forgetBookmarkedObjects(2);
  });

  it('stops telling the page once the Inspector is closed', () => {
    setup(1000n);
    mock.sendMessage({ command: 'ready' });
    mock.close();
    const before = bookmarkedPosts().length;

    markBookmarked(1, 1000n);

    expect(bookmarkedPosts()).toHaveLength(before);
  });

  it('gives the page both bookmark icons to draw the button with', () => {
    setup(1000n);

    expect(
      [BOOKMARK_OUTLINE_SVG, BOOKMARK_FILLED_SVG].map((svg) =>
        mock.html.includes(JSON.stringify(svg)),
      ),
    ).toEqual([true, true]);
    mock.close();
  });

  it('toggles the bookmark of the clicked column’s object, in this session', () => {
    setup(1000n);

    mock.sendMessage({ command: 'toggleBookmark', oop: '4711', label: 'an Account' });

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('gemstone.bookmarks.toggleObject', {
      session,
      oop: 4711n,
      label: 'an Account',
    });
    mock.close();
  });
});

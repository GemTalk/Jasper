import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

vi.mock('../../browserQueries', () => ({
  getGlobalsForDictionary: vi.fn(),
}));

import { window, commands, ViewColumn, __setConfig, __resetConfig } from '../../__mocks__/vscode';
import { GlobalsBrowser } from '../globalsBrowser';
import * as queries from '../../browserQueries';
import type { ActiveSession } from '../../sessionManager';
import type { GemStoneLogin } from '../../loginTypes';

function makeSession(id = 1): ActiveSession {
  return {
    id,
    login: { label: 'test' } as GemStoneLogin,
  } as unknown as ActiveSession;
}

const sampleGlobals = [
  { name: '_remoteNil', className: 'UndefinedObject', oop: '20', value: 'remoteNil' },
  { name: 'AllUsers', className: 'UserProfileSet', oop: '110593', value: 'anUserProfileSet(...)' },
];

describe('GlobalsBrowser', () => {
  let session: ActiveSession;
  let mockPanel: {
    webview: {
      html: string;
      postMessage: ReturnType<typeof vi.fn>;
      onDidReceiveMessage: ReturnType<typeof vi.fn>;
    };
    title: string;
    reveal: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
    onDidDispose: ReturnType<typeof vi.fn>;
  };
  let messageHandler: (msg: unknown) => void;

  beforeEach(() => {
    vi.clearAllMocks();
    (GlobalsBrowser as unknown as { panels: Map<number, unknown> }).panels = new Map();

    session = makeSession();

    vi.mocked(window.createWebviewPanel).mockImplementation((_type: string, title: string) => {
      mockPanel = {
        webview: {
          html: '',
          postMessage: vi.fn(),
          onDidReceiveMessage: vi.fn((handler: (msg: unknown) => void) => {
            messageHandler = handler;
            return { dispose: () => {} };
          }),
        },
        title,
        reveal: vi.fn(),
        dispose: vi.fn(),
        onDidDispose: vi.fn((_handler: unknown) => ({ dispose: () => {} })),
      };
      return mockPanel as unknown as ReturnType<typeof window.createWebviewPanel>;
    });

    vi.mocked(commands.executeCommand).mockResolvedValue(undefined);
    vi.mocked(queries.getGlobalsForDictionary).mockResolvedValue(sampleGlobals);
  });

  afterEach(() => {
    (GlobalsBrowser as unknown as { panels: Map<number, unknown> }).panels = new Map();
    __resetConfig();
  });

  describe('showOrUpdate (first call)', () => {
    it('opens a tab titled Globals: <dictName> in the first editor column', async () => {
      await GlobalsBrowser.showOrUpdate(session, 'Globals', 1);

      expect(window.createWebviewPanel).toHaveBeenCalledTimes(1);
      expect(window.createWebviewPanel).toHaveBeenCalledWith(
        'gemstoneGlobalsBrowser',
        'Globals: Globals',
        ViewColumn.One,
        expect.objectContaining({ enableScripts: true, retainContextWhenHidden: true }),
      );
    });

    it('does not set editor layout (handled by systemBrowser)', async () => {
      await GlobalsBrowser.showOrUpdate(session, 'Globals', 1);

      expect(commands.executeCommand).not.toHaveBeenCalledWith(
        'vscode.setEditorLayout',
        expect.anything(),
      );
    });

    it('sends loadGlobals after the webview signals ready', async () => {
      await GlobalsBrowser.showOrUpdate(session, 'Globals', 1);

      // Not yet sent — webview has not signalled ready
      expect(mockPanel.webview.postMessage).not.toHaveBeenCalled();

      messageHandler({ command: 'ready' });

      expect(mockPanel.webview.postMessage).toHaveBeenCalledWith({
        command: 'loadGlobals',
        items: sampleGlobals,
        tabId: expect.any(Number),
      });
    });

    it('reads the globals of the dictionary it was given, by index and name', async () => {
      await GlobalsBrowser.showOrUpdate(session, 'DataCurator', 2);

      expect(queries.getGlobalsForDictionary).toHaveBeenCalledWith(session, 2, 'DataCurator');
    });
  });

  describe('opening the same dictionary again', () => {
    beforeEach(async () => {
      await GlobalsBrowser.showOrUpdate(session, 'Globals', 1);
      messageHandler({ command: 'ready' });
      vi.mocked(mockPanel.webview.postMessage).mockClear();
      vi.mocked(window.createWebviewPanel).mockClear();
    });

    it('reuses its tab instead of opening another', async () => {
      await GlobalsBrowser.showOrUpdate(session, 'Globals', 1);

      expect(window.createWebviewPanel).not.toHaveBeenCalled();
    });

    it('brings its tab forward without stealing focus', async () => {
      await GlobalsBrowser.showOrUpdate(session, 'Globals', 1);

      expect(mockPanel.reveal).toHaveBeenCalledWith(undefined, true);
    });

    it('shows freshly read globals in that tab', async () => {
      const newGlobals = [
        { name: 'SomeGlobal', className: 'String', oop: '123393', value: "'hello'" },
      ];
      vi.mocked(queries.getGlobalsForDictionary).mockResolvedValue(newGlobals);

      await GlobalsBrowser.showOrUpdate(session, 'Globals', 1);

      expect(mockPanel.webview.postMessage).toHaveBeenCalledWith({
        command: 'loadGlobals',
        items: newGlobals,
        tabId: expect.any(Number),
      });
    });
  });

  describe('opening a second dictionary', () => {
    let first: typeof mockPanel;

    beforeEach(async () => {
      await GlobalsBrowser.showOrUpdate(session, 'Globals', 1);
      first = mockPanel;
      vi.mocked(window.createWebviewPanel).mockClear();
    });

    it('opens its own tab in column 2, beside the first, so the two can be compared', async () => {
      await GlobalsBrowser.showOrUpdate(session, 'UserGlobals', 2);

      expect(window.createWebviewPanel).toHaveBeenCalledWith(
        'gemstoneGlobalsBrowser',
        'Globals: UserGlobals',
        ViewColumn.Two,
        expect.anything(),
      );
    });

    it('leaves the first tab showing its own dictionary', async () => {
      await GlobalsBrowser.showOrUpdate(session, 'UserGlobals', 2);

      expect(first.title).toBe('Globals: Globals');
      expect(first.reveal).not.toHaveBeenCalled();
    });

    it('an abort refreshes every open tab of the session', async () => {
      await GlobalsBrowser.showOrUpdate(session, 'UserGlobals', 2);
      vi.mocked(queries.getGlobalsForDictionary).mockClear();

      await GlobalsBrowser.refreshForSession(session.id);

      expect(queries.getGlobalsForDictionary).toHaveBeenCalledWith(session, 1, 'Globals');
      expect(queries.getGlobalsForDictionary).toHaveBeenCalledWith(session, 2, 'UserGlobals');
    });

    it('logging out closes every open tab of the session', async () => {
      await GlobalsBrowser.showOrUpdate(session, 'UserGlobals', 2);
      const second = mockPanel;

      GlobalsBrowser.disposeForSession(session.id);

      expect(first.dispose).toHaveBeenCalled();
      expect(second.dispose).toHaveBeenCalled();
    });
  });

  describe('the same dictionary in two sessions', () => {
    it("names each tab's session when several sessions can be logged in", async () => {
      __setConfig('gemstone', 'sessionMode', 'multiple');
      await GlobalsBrowser.showOrUpdate(makeSession(1), 'UserGlobals', 3);
      const first = mockPanel;
      await GlobalsBrowser.showOrUpdate(makeSession(2), 'UserGlobals', 3);

      expect(first.title).toBe('Globals: UserGlobals · Session 1');
      expect(mockPanel.title).toBe('Globals: UserGlobals · Session 2');
    });

    it('leaves the session out of the title when only one session can be logged in', async () => {
      __setConfig('gemstone', 'sessionMode', 'single');
      await GlobalsBrowser.showOrUpdate(session, 'UserGlobals', 3);

      expect(mockPanel.title).toBe('Globals: UserGlobals');
    });
  });

  describe('refresh after an abort', () => {
    beforeEach(async () => {
      await GlobalsBrowser.showOrUpdate(session, 'UserGlobals', 3);
      messageHandler({ command: 'ready' });
      vi.mocked(mockPanel.webview.postMessage).mockClear();
    });

    it('re-reads the open tab’s dictionary and shows the new globals', async () => {
      const fresh = [{ name: 'X', className: 'SmallInteger', oop: '18', value: '2' }];
      vi.mocked(queries.getGlobalsForDictionary).mockResolvedValue(fresh);

      await GlobalsBrowser.refreshForSession(session.id);

      expect(queries.getGlobalsForDictionary).toHaveBeenLastCalledWith(session, 3, 'UserGlobals');
      expect(mockPanel.webview.postMessage).toHaveBeenCalledWith({
        command: 'loadGlobals',
        items: fresh,
        tabId: expect.any(Number),
      });
    });

    it('shows the error in the tab when the re-read fails, instead of throwing', async () => {
      vi.mocked(queries.getGlobalsForDictionary).mockRejectedValue(
        new Error('Dictionary UserGlobals is no longer in the symbol list'),
      );

      await expect(GlobalsBrowser.refreshForSession(session.id)).resolves.toBeUndefined();
      expect(mockPanel.webview.postMessage).toHaveBeenCalledWith({
        command: 'loadError',
        message: expect.stringContaining('no longer in the symbol list'),
      });
    });

    it('does nothing for a session with no Globals tab open', async () => {
      vi.mocked(queries.getGlobalsForDictionary).mockClear();

      await GlobalsBrowser.refreshForSession(99);

      expect(queries.getGlobalsForDictionary).not.toHaveBeenCalled();
    });
  });

  describe('a re-read that finishes after its tab was closed', () => {
    it('sends nothing to the closed tab', async () => {
      await GlobalsBrowser.showOrUpdate(session, 'UserGlobals', 3);
      messageHandler({ command: 'ready' });
      vi.mocked(mockPanel.webview.postMessage).mockClear();
      let finishRead!: (rows: never[]) => void;
      vi.mocked(queries.getGlobalsForDictionary).mockReturnValue(
        new Promise((resolve) => (finishRead = resolve)),
      );

      const refreshing = GlobalsBrowser.refreshForSession(session.id);
      (vi.mocked(mockPanel.onDidDispose).mock.calls[0][0] as () => void)();
      finishRead([]);
      await refreshing;

      expect(mockPanel.webview.postMessage).not.toHaveBeenCalled();
    });
  });

  describe('two quick requests for the same dictionary', () => {
    it('open one tab, not two', async () => {
      await Promise.all([
        GlobalsBrowser.showOrUpdate(session, 'UserGlobals', 3),
        GlobalsBrowser.showOrUpdate(session, 'UserGlobals', 3),
      ]);

      expect(window.createWebviewPanel).toHaveBeenCalledTimes(1);
    });
  });

  describe('disposeForSession', () => {
    it('disposes the panel for the given session', async () => {
      await GlobalsBrowser.showOrUpdate(session, 'Globals', 1);

      GlobalsBrowser.disposeForSession(session.id);

      expect(mockPanel.dispose).toHaveBeenCalled();
    });

    it('does nothing when no panel exists for the session', () => {
      expect(() => GlobalsBrowser.disposeForSession(99)).not.toThrow();
    });

    it('leaves another session’s panel open', async () => {
      await GlobalsBrowser.showOrUpdate(session, 'Globals', 1);
      const mine = mockPanel;
      await GlobalsBrowser.showOrUpdate(makeSession(2), 'Globals', 1);
      const theirs = mockPanel;

      GlobalsBrowser.disposeForSession(session.id);

      expect(mine.dispose).toHaveBeenCalled();
      expect(theirs.dispose).not.toHaveBeenCalled();
    });
  });

  describe('inspecting a global', () => {
    const inspector = {
      reveal: vi.fn((_s: ActiveSession, _label: string) => false),
      inspect: vi.fn(async (_s: ActiveSession, _code: string, _label: string) => {}),
    };
    let tabMessage: (msg: unknown) => void;

    /** The id a tab hands its rows, read from what it sent its page. */
    function tabIdOf(panel: typeof mockPanel): number {
      const loaded = vi
        .mocked(panel.webview.postMessage)
        .mock.calls.map((c) => c[0] as { command: string; tabId?: number })
        .find((m) => m.command === 'loadGlobals');
      return loaded!.tabId!;
    }

    beforeEach(async () => {
      inspector.reveal.mockReset().mockReturnValue(false);
      inspector.inspect.mockReset().mockResolvedValue(undefined);
      GlobalsBrowser.registerCommands(inspector);
      await GlobalsBrowser.showOrUpdate(session, 'UserGlobals', 2);
      tabMessage = messageHandler;
      tabMessage({ command: 'ready' });
    });

    it('a double-click looks the global up in this tab’s dictionary, not the whole symbol list', () => {
      tabMessage({ command: 'inspectGlobal', name: 'AllUsers' });

      const code = inspector.inspect.mock.calls[0][1];
      expect(code).toContain("name = #'UserGlobals'");
      expect(code).toContain('list at: 2');
      expect(code).toMatch(/at: #'AllUsers'$/);
    });

    it('labels the inspector with the dictionary, so same-named globals get separate inspectors', () => {
      tabMessage({ command: 'inspectGlobal', name: 'AllUsers' });

      expect(inspector.inspect.mock.calls[0][2]).toBe('AllUsers (UserGlobals)');
    });

    it('inspects in the tab’s own session, even when another session’s tab was opened later', async () => {
      const other = makeSession(2);
      await GlobalsBrowser.showOrUpdate(other, 'UserGlobals', 2);

      tabMessage({ command: 'inspectGlobal', name: 'AllUsers' });

      expect(inspector.inspect.mock.calls[0][0]).toBe(session);
    });

    it('brings an inspector already open on that global forward instead of opening another', () => {
      inspector.reveal.mockReturnValue(true);

      tabMessage({ command: 'inspectGlobal', name: 'AllUsers' });

      expect(inspector.reveal).toHaveBeenCalledWith(session, 'AllUsers (UserGlobals)');
      expect(inspector.inspect).not.toHaveBeenCalled();
    });

    it('registers the right-click Inspect command', () => {
      expect(commands.registerCommand).toHaveBeenCalledWith(
        'gemstone.globals.inspect',
        expect.any(Function),
      );
    });

    it('the right-click Inspect command inspects the row’s global, in the row’s own tab', async () => {
      const first = mockPanel;
      await GlobalsBrowser.showOrUpdate(session, 'Globals', 1);
      messageHandler({ command: 'ready' });
      const command = vi
        .mocked(commands.registerCommand)
        .mock.calls.find((c) => c[0] === 'gemstone.globals.inspect')![1] as (c: unknown) => void;

      command({ webviewSection: 'globalRow', tabId: tabIdOf(first), globalName: '_remoteNil' });

      expect(inspector.inspect.mock.calls[0][1]).toContain("name = #'UserGlobals'");
      expect(inspector.inspect.mock.calls[0][1]).toMatch(/at: #'_remoteNil'$/);
    });

    it('the right-click Inspect command does nothing without a tab or a global name', () => {
      GlobalsBrowser.inspectFromContextMenu({ globalName: 'X' });
      GlobalsBrowser.inspectFromContextMenu({ tabId: tabIdOf(mockPanel) });
      GlobalsBrowser.inspectFromContextMenu(undefined);

      expect(inspector.inspect).not.toHaveBeenCalled();
    });

    it('the right-click Inspect command does nothing for a tab that has been closed', () => {
      const id = tabIdOf(mockPanel);
      (vi.mocked(mockPanel.onDidDispose).mock.calls[0][0] as () => void)();

      GlobalsBrowser.inspectFromContextMenu({ tabId: id, globalName: 'AllUsers' });

      expect(inspector.inspect).not.toHaveBeenCalled();
    });
  });

  describe('messages sent before the page is ready', () => {
    it('keeps only the latest and delivers it once the page says it is ready', async () => {
      await GlobalsBrowser.showOrUpdate(session, 'Globals', 1);
      vi.mocked(queries.getGlobalsForDictionary).mockResolvedValue([]);
      await GlobalsBrowser.showOrUpdate(session, 'Globals', 1);

      messageHandler({ command: 'ready' });

      expect(mockPanel.webview.postMessage).toHaveBeenCalledTimes(1);
      expect(mockPanel.webview.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ command: 'loadGlobals', items: [] }),
      );
    });
  });

  describe('panel disposal', () => {
    it('removes the panel from the registry when disposed', async () => {
      await GlobalsBrowser.showOrUpdate(session, 'Globals', 1);

      // Simulate VS Code disposing the panel
      const disposeHandler = vi.mocked(mockPanel.onDidDispose).mock.calls[0][0] as () => void;
      disposeHandler();

      // A new call should create a fresh panel
      vi.mocked(window.createWebviewPanel).mockClear();
      await GlobalsBrowser.showOrUpdate(session, 'Globals', 1);
      expect(window.createWebviewPanel).toHaveBeenCalledTimes(1);
    });
  });
});

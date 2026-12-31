/**
 * OmniSearchPanel session binding.
 *
 * The Spotter is a singleton bound to one GemStone session: its engine — and the providers, activation
 * and preview inside it — is built from that session's `deps`. So a second `show()` for the SAME
 * session must just refocus the open panel, while anything that points it at a DIFFERENT session must
 * REBIND it: a bare reveal would keep searching and opening against the previous session with no sign
 * anything is wrong (the reported two-session bug), and the results left on screen would still look
 * live while belonging to a session the user has left.
 *
 * Two ways in, both covered here: an explicit `show()` for another session, and the user making
 * another session active while the Spotter sits there (`onSessionSelectionChanged`).
 *
 * `OmniSearchPanel.current` is a singleton, so each test opens its own panel and the `afterEach`
 * disposes it — `panel.dispose()` is how VS Code closes a tab, and the panel's own `onDidDispose`
 * handler is what clears the singleton. Without that the suite's shuffled order would let one test's
 * live panel decide what the next one sees.
 *
 * createOmniEngine is mocked so `show()`/the constructor need no real session wiring; asserting which
 * deps it was last built from is how we prove the live panel is bound to the right session.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { OmniPanelDeps } from '../omniSearchPanel';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../omniEngine', () => ({
  createOmniEngine: vi.fn(() => ({
    prime: vi.fn(async () => {}),
    resync: vi.fn(async () => null),
    refresh: vi.fn(async () => null),
    // Present so the logout test can prove a keystroke never reaches it.
    search: vi.fn(async () => null),
    // Read for the config message a rebind sends.
    state: vi.fn(() => ({ scopeId: null, regex: false, regexAvailable: false })),
    dispose: vi.fn(),
    reloadOwed: vi.fn(() => false),
  })),
}));

import * as vscode from 'vscode';
import { OmniSearchPanel } from '../omniSearchPanel';
import { createOmniEngine } from '../omniEngine';
import { NO_SESSION_MESSAGE } from '../omniSearchShared';
import { type QuickAsk, setQuickAsk } from '../../assistant/quickAsk';

// Minimal deps: with createOmniEngine mocked, only sessionId (the identity the panel compares on) and
// the shape matter; the rest are never touched on the show()/rebind paths.
function deps(sessionId: number): OmniPanelDeps {
  return {
    sessionId,
    config: { enabledCategories: [] },
    providers: [],
    activate: vi.fn(),
    previewSource: vi.fn(() => ''),
    onError: vi.fn(),
  } as unknown as OmniPanelDeps;
}

/** Open the Spotter for `sessionId` and hand back the webview panel VS Code was asked to create. */
function open(sessionId = 1) {
  OmniSearchPanel.show(deps(sessionId));
  const created = vi.mocked(vscode.window.createWebviewPanel).mock.results;
  return created[created.length - 1].value;
}

/** The handler the panel registered for webview messages, so a test can play the user typing. */
function messagesTo(panel: { webview: { onDidReceiveMessage: { mock: { calls: unknown[][] } } } }) {
  const calls = panel.webview.onDidReceiveMessage.mock.calls;
  return calls[calls.length - 1][0] as (m: unknown) => void;
}

describe('OmniSearchPanel session binding', () => {
  let panel: ReturnType<typeof open> | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    panel = undefined;
  });
  // Closing the tab is what clears the singleton, so every test starts from no open Spotter.
  afterEach(() => panel?.dispose());

  it('refocuses the open panel when shown again for the same session', () => {
    const p = (panel = open(1));

    OmniSearchPanel.show(deps(1));

    expect(vscode.window.createWebviewPanel).toHaveBeenCalledTimes(1); // no second panel
    expect(createOmniEngine).toHaveBeenCalledTimes(1); // no needless re-prime of the same session
    expect(p.reveal).toHaveBeenCalled();
    expect(p.webview.postMessage).toHaveBeenCalledWith({ command: 'focusInput' });
    expect(p.dispose).not.toHaveBeenCalled();
  });

  it('rebinds the open panel when shown for a different session', () => {
    const p = (panel = open(1));

    // On the buggy code show() just revealed the panel with its engine still bound to session 1.
    const depsB = deps(2);
    OmniSearchPanel.show(depsB);

    expect(createOmniEngine).toHaveBeenLastCalledWith(depsB);
    // The old engine's regex search would otherwise keep session 1 busy out of sight.
    expect(vi.mocked(createOmniEngine).mock.results[0].value.dispose).toHaveBeenCalled();
    expect(vscode.window.createWebviewPanel).toHaveBeenCalledTimes(1); // the user's tab survives
    expect(p.webview.postMessage).toHaveBeenCalledWith({ command: 'reset' });
  });

  it('rebinds when the user makes another session active without touching the Spotter', () => {
    const p = (panel = open(1));
    p.webview.postMessage.mockClear();

    const depsC = deps(3);
    OmniSearchPanel.onSessionSelectionChanged(() => depsC);

    // So the panel can never answer out of a session that is no longer current.
    expect(createOmniEngine).toHaveBeenLastCalledWith(depsC);
    expect(p.webview.postMessage).toHaveBeenCalledWith({ command: 'reset' });
  });

  it('does nothing when the selection lands back on the session it is already bound to', () => {
    const p = (panel = open(3));
    p.webview.postMessage.mockClear();
    const builds = vi.mocked(createOmniEngine).mock.calls.length;

    OmniSearchPanel.onSessionSelectionChanged(() => deps(3));

    // Re-priming three image-wide GCI executes to arrive where we already are, and wiping the results
    // to show the same ones again, is exactly what the session-id comparison exists to avoid.
    expect(vi.mocked(createOmniEngine).mock.calls.length).toBe(builds);
    expect(p.webview.postMessage).not.toHaveBeenCalled();
  });

  it('drops the engine and says to log in when the last session logs out', () => {
    const p = (panel = open(1));
    const built = vi.mocked(createOmniEngine).mock.results;
    const engine = built[built.length - 1].value;
    p.webview.postMessage.mockClear();

    OmniSearchPanel.onSessionSelectionChanged(() => null);

    // Only a PINNED Spotter gets here — an unpinned one disposes on focus-out, so clicking away to log
    // out closes it first. A pinned tab is one the user asked to keep, so it stays, but it is wiped and
    // says so rather than showing the departed session's rows.
    expect(p.webview.postMessage).toHaveBeenCalledWith({ command: 'reset' });
    expect(p.webview.postMessage).toHaveBeenCalledWith({
      command: 'error',
      message: NO_SESSION_MESSAGE,
    });

    // And the engine goes with them. Wiping the screen alone left it holding the departed session's
    // primed corpora, so the next keystroke answered with rows out of a session that is gone — and
    // activating one would open a document against its dead GCI handle.
    p.webview.postMessage.mockClear();
    messagesTo(p)({ command: 'query', value: 'at:' });
    expect(engine.search).not.toHaveBeenCalled();
    expect(p.webview.postMessage).toHaveBeenCalledWith({
      command: 'error',
      message: NO_SESSION_MESSAGE,
    });
  });

  it('stops the regex search of an engine it drops at logout, and of one it closes with', () => {
    const p = (panel = open(1));
    const first = vi.mocked(createOmniEngine).mock.results[0].value;
    OmniSearchPanel.onSessionSelectionChanged(() => null);
    expect(first.dispose).toHaveBeenCalled();

    OmniSearchPanel.show(deps(2));
    const second = vi.mocked(createOmniEngine).mock.results[1].value;
    p.dispose(); // the user closes the tab
    panel = undefined;
    expect(second.dispose).toHaveBeenCalled();
  });

  it('re-binds after a logout even when the user logs back into the same session id', () => {
    panel = open(1);
    OmniSearchPanel.onSessionSelectionChanged(() => null);
    const builds = vi.mocked(createOmniEngine).mock.calls.length;

    // Comparing session ids alone would call this a no-op and leave the Spotter engine-less for good.
    const again = deps(1);
    OmniSearchPanel.onSessionSelectionChanged(() => again);

    expect(vi.mocked(createOmniEngine).mock.calls.length).toBe(builds + 1);
    expect(createOmniEngine).toHaveBeenLastCalledWith(again);
  });

  it('builds nothing on a session change when no Spotter is open', () => {
    // The docked panel is the default UI, so this hook fires on every session switch with no Spotter in
    // sight; resolving deps would build a whole provider set for a panel that does not exist.
    const resolve = vi.fn(() => deps(9));

    OmniSearchPanel.onSessionSelectionChanged(resolve);

    expect(resolve).not.toHaveBeenCalled();
  });
});

describe('OmniSearchPanel refresh', () => {
  let panel: ReturnType<typeof open> | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    panel = undefined;
  });
  afterEach(() => panel?.dispose());

  it.each([
    ['on a search tab', false],
    ['on its Settings tab, where the engine waits to reload', true],
  ])(
    'drops the cached class list when the panel’s own ⟳ is pressed %s',
    async (_tab, onSettings) => {
      // The Source and Literals scopes search through the session's cached ClassOrganizer, so a
      // refresh that rebuilt only the corpora would still miss a class created in a workspace.
      const dropClassIndex = vi.fn();
      OmniSearchPanel.show({ ...deps(1), dropClassIndex });
      const created = vi.mocked(vscode.window.createWebviewPanel).mock.results;
      const p = (panel = created[created.length - 1].value);
      const engines = vi.mocked(createOmniEngine).mock.results;
      const engine = engines[engines.length - 1].value;
      if (onSettings) {
        engine.reloadOwed.mockReturnValue(true);
        engine.refresh.mockResolvedValue(null);
      }

      messagesTo(p)({ command: 'refresh' });

      await vi.waitFor(() => expect(engine.refresh).toHaveBeenCalled());
      expect(dropClassIndex).toHaveBeenCalled();
      expect(dropClassIndex.mock.invocationCallOrder[0]).toBeLessThan(
        engine.refresh.mock.invocationCallOrder[0],
      );
    },
  );
});

describe('OmniSearchPanel failed actions', () => {
  let panel: ReturnType<typeof open> | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    panel = undefined;
  });
  afterEach(() => panel?.dispose());

  it('names the action that failed, so the view can tell a failed search from the rest', async () => {
    const p = (panel = open(1));
    const engines = vi.mocked(createOmniEngine).mock.results;
    const engine = engines[engines.length - 1].value;
    engine.search.mockRejectedValueOnce(new Error('session busy'));

    messagesTo(p)({ command: 'query', value: 'Object>>printString' });

    await vi.waitFor(() =>
      expect(p.webview.postMessage).toHaveBeenCalledWith({
        command: 'error',
        message: 'session busy',
        failed: 'query',
      }),
    );
  });
});

describe('reference rows in the Search panel', () => {
  let panel: ReturnType<typeof open> | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    panel = undefined;
  });
  afterEach(() => panel?.dispose());

  it("reads an expanded reference row's source beside the preview, rather than taking it back", async () => {
    const p = (panel = open(1));
    const built = vi.mocked(createOmniEngine).mock;
    const engine = built.results[built.results.length - 1].value;
    const panelDeps = built.calls[built.calls.length - 1][0] as OmniPanelDeps;
    engine.referenceResultFor = vi.fn(() => ({ label: 'A>>useFoo' }));

    messagesTo(p)({ command: 'previewReference', refId: 0 });

    await vi.waitFor(() =>
      expect(panelDeps.previewSource).toHaveBeenCalledWith(expect.anything(), { reference: true }),
    );
  });
});

describe('OmniSearchPanel with regex search', () => {
  let panel: ReturnType<typeof open> | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    panel = undefined;
  });
  afterEach(() => panel?.dispose());

  const lastEngine = () => {
    const engines = vi.mocked(createOmniEngine).mock.results;
    return engines[engines.length - 1].value;
  };
  const posted = (p: ReturnType<typeof open>): Array<Record<string, unknown>> =>
    p.webview.postMessage.mock.calls.map((c: unknown[]) => c[0] as Record<string, unknown>);

  it('sends the config, regex state included, and loads the corpora when the webview is ready', async () => {
    const p = (panel = open(1));
    const engine = lastEngine();
    engine.state.mockReturnValue({ scopeId: 'source', regex: true, regexAvailable: true });

    messagesTo(p)({ command: 'ready' });

    await vi.waitFor(() => expect(engine.prime).toHaveBeenCalled());
    expect(posted(p)).toContainEqual(
      expect.objectContaining({ command: 'config', regex: true, regexAvailable: true }),
    );
  });

  it('tells the webview whether regex is on, available, and for which pattern, with each answer', async () => {
    const p = (panel = open(1));
    const engine = lastEngine();
    engine.state.mockReturnValue({
      scopeId: 'source',
      regex: true,
      regexAvailable: true,
      term: 'foo.*bar',
    });
    engine.search.mockResolvedValueOnce({ rows: [], hasMore: false, exact: true, truncations: [] });

    messagesTo(p)({ command: 'query', value: 'foo.*bar' });

    await vi.waitFor(() =>
      expect(posted(p)).toContainEqual(
        expect.objectContaining({
          command: 'results',
          regex: true,
          regexAvailable: true,
          term: 'foo.*bar',
        }),
      ),
    );
  });

  it('previews a regex hit with its matches as offsets into the source, past an emoji', async () => {
    const source = 'bar\n  "😀" ^self at: 1 put: 2';
    OmniSearchPanel.show({ ...deps(1), previewSource: vi.fn(() => source) });
    const created = vi.mocked(vscode.window.createWebviewPanel).mock.results;
    const p = (panel = created[created.length - 1].value);
    const start = [...source.slice(0, source.indexOf('at: 1'))].length;
    lastEngine().resultFor = () => ({
      label: 'Foo>>bar',
      action: { kind: 'openMethod', matches: [{ start, end: start + 10 }] },
    });

    messagesTo(p)({ command: 'preview', id: 0 });

    await vi.waitFor(() => expect(posted(p).find((m) => m.command === 'preview')).toBeDefined());
    const [m] = posted(p).find((x) => x.command === 'preview')!.matches as Array<{
      start: number;
      end: number;
    }>;
    expect(source.slice(m.start, m.end)).toBe('at: 1 put:');
  });

  it('previews a row that is not a regex hit with no matches', async () => {
    const p = (panel = open(1));
    lastEngine().resultFor = () => ({ label: 'Foo>>bar', action: { kind: 'openMethod' } });

    messagesTo(p)({ command: 'preview', id: 0 });

    await vi.waitFor(() =>
      expect(posted(p).find((m) => m.command === 'preview')).toMatchObject({ matches: undefined }),
    );
  });
});

describe('the Spotter previewing a setting', () => {
  let panel: ReturnType<typeof open> | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    panel = undefined;
  });
  afterEach(() => panel?.dispose());

  it("shows the setting's details rather than source", async () => {
    const details = { key: 'gemstone.loginTimeout', value: '30', source: 'Default' };
    const previewSource = vi.fn(() => 'never read');
    const settingDetails = vi.fn(() => details);
    OmniSearchPanel.show({ ...deps(1), previewSource, settingDetails } as unknown as OmniPanelDeps);
    const created = vi.mocked(vscode.window.createWebviewPanel).mock.results;
    const p = (panel = created[created.length - 1].value);
    const engines = vi.mocked(createOmniEngine).mock.results;
    engines[engines.length - 1].value.resultFor = () => ({
      label: 'gemstone.loginTimeout',
      action: { kind: 'openSetting', key: 'gemstone.loginTimeout' },
    });

    messagesTo(p)({ command: 'preview', id: 2 });

    await vi.waitFor(() =>
      expect(p.webview.postMessage).toHaveBeenCalledWith({
        command: 'settingPreview',
        id: 2,
        setting: details,
      }),
    );
    expect(settingDetails).toHaveBeenCalledWith('gemstone.loginTimeout');
    expect(previewSource).not.toHaveBeenCalled();
  });
});

describe('the Spotter opened with text to search for', () => {
  let panel: ReturnType<typeof open> | undefined;
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => panel?.dispose());

  it('a new Spotter searches the text once its page has loaded', async () => {
    OmniSearchPanel.show(deps(1), 'printOn:');
    const created = vi.mocked(vscode.window.createWebviewPanel).mock.results;
    panel = created[created.length - 1].value;

    // Before the page loads, a message to it would be lost.
    expect(panel.webview.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ command: 'focusInput' }),
    );
    messagesTo(panel)({ command: 'ready' });

    await vi.waitFor(() =>
      expect(panel.webview.postMessage).toHaveBeenCalledWith({
        command: 'focusInput',
        seed: 'printOn:',
      }),
    );
  });

  it('a second click while the new Spotter is still loading searches the newer text', async () => {
    OmniSearchPanel.show(deps(1), 'Foo');
    const created = vi.mocked(vscode.window.createWebviewPanel).mock.results;
    panel = created[created.length - 1].value;

    OmniSearchPanel.show(deps(1), 'Bar');
    messagesTo(panel)({ command: 'ready' });

    await vi.waitFor(() =>
      expect(panel.webview.postMessage).toHaveBeenLastCalledWith({
        command: 'focusInput',
        seed: 'Bar',
      }),
    );
    expect(panel.webview.postMessage).not.toHaveBeenCalledWith({
      command: 'focusInput',
      seed: 'Foo',
    });
  });

  it('a second click while the new Spotter is still loading its data searches the newer text', async () => {
    let finishLoading: () => void = () => {};
    vi.mocked(createOmniEngine).mockImplementationOnce(
      () =>
        ({
          prime: vi.fn(() => new Promise<void>((resolve) => (finishLoading = resolve))),
          resync: vi.fn(async () => null),
          refresh: vi.fn(async () => null),
          search: vi.fn(async () => null),
          state: vi.fn(() => ({ scopeId: null, regex: false, regexAvailable: false })),
          dispose: vi.fn(),
          reloadOwed: vi.fn(() => false),
        }) as never,
    );
    OmniSearchPanel.show(deps(1), 'Foo');
    const created = vi.mocked(vscode.window.createWebviewPanel).mock.results;
    panel = created[created.length - 1].value;
    messagesTo(panel)({ command: 'ready' }); // the page is up; its data is still loading

    OmniSearchPanel.show(deps(1), 'Bar');
    finishLoading();

    await new Promise((r) => setTimeout(r, 0)); // let the ready handler finish after the load
    expect(panel.webview.postMessage).toHaveBeenLastCalledWith({
      command: 'focusInput',
      seed: 'Bar',
    });
    expect(panel.webview.postMessage).not.toHaveBeenCalledWith({
      command: 'focusInput',
      seed: 'Foo',
    });
  });

  it('an open Spotter searches the text at once', () => {
    panel = open(1);

    OmniSearchPanel.show(deps(1), 'printOn:');

    expect(panel.webview.postMessage).toHaveBeenCalledWith({
      command: 'focusInput',
      seed: 'printOn:',
    });
  });
});

describe("OmniSearchPanel — a search waiting for a user's run", () => {
  beforeEach(() => vi.clearAllMocks());

  it('tells its page when the wait starts and ends, and stops following when the tab closes', () => {
    const followers: Array<(waiting: boolean) => void> = [];
    const stopped = vi.fn();
    const d = deps(5);
    (d as { watchWaitingForRun?: unknown }).watchWaitingForRun = (
      listener: (waiting: boolean) => void,
    ) => {
      followers.push(listener);
      return stopped;
    };
    OmniSearchPanel.show(d);
    const created = vi.mocked(vscode.window.createWebviewPanel).mock.results;
    const p = created[created.length - 1].value;
    try {
      expect(followers).toHaveLength(1);
      followers[0](true);
      expect(p.webview.postMessage).toHaveBeenCalledWith({ command: 'waiting', on: true });
    } finally {
      p.dispose();
    }

    expect(stopped).toHaveBeenCalled();
  });

  it('stops following once the last session logs out', () => {
    const stopped = vi.fn();
    const d = deps(5);
    (d as { watchWaitingForRun?: unknown }).watchWaitingForRun = () => stopped;
    OmniSearchPanel.show(d);
    const created = vi.mocked(vscode.window.createWebviewPanel).mock.results;
    const p = created[created.length - 1].value;
    try {
      OmniSearchPanel.onSessionSelectionChanged(() => null);

      expect(stopped).toHaveBeenCalled();
    } finally {
      p.dispose();
    }
  });

  it('keeps the bar of a search already waiting when it rebinds to another session', async () => {
    const d = deps(5);
    OmniSearchPanel.show(d);
    const created = vi.mocked(vscode.window.createWebviewPanel).mock.results;
    const p = created[created.length - 1].value;
    const other = deps(6);
    (other as { watchWaitingForRun?: unknown }).watchWaitingForRun = (
      listener: (waiting: boolean) => void,
    ) => {
      listener(true);
      return () => {};
    };
    try {
      vi.mocked(p.webview.postMessage).mockClear();
      OmniSearchPanel.show(other);

      const sent = vi
        .mocked(p.webview.postMessage)
        .mock.calls.map(([m]: [{ command: string }]) => m.command);
      expect(sent.lastIndexOf('waiting')).toBeGreaterThan(sent.lastIndexOf('reset'));
    } finally {
      p.dispose();
    }
  });
});

describe('a quick question asked in the GemStone Search tab', () => {
  afterEach(() => setQuickAsk(undefined));

  it('stops when the tab closes, so its Claude Code process does not run on', () => {
    const stop = vi.fn();
    setQuickAsk({ ask: vi.fn(), stop } as unknown as QuickAsk);
    const panel = open();
    const page = (OmniSearchPanel as unknown as { current: object }).current;

    panel.dispose();

    expect(stop).toHaveBeenCalledWith(page);
  });
});

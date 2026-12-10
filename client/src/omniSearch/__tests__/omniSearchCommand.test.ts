import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
// Records whether each reload ran through `quietly`, which refuses without the busy notice.
const quiet = vi.hoisted(() => ({ now: false }));
// When set, collects the code sent through `defaultQueryExecutorUsing` instead of running it, or
// throws as a stone that cannot be reached would.
const stone = vi.hoisted(() => ({ sent: null as string[] | null, fails: false }));
vi.mock('../../browserQueries', async (orig) => {
  const actual = await orig<typeof import('../../browserQueries')>();
  return {
    ...actual,
    defaultQueryExecutorUsing: (session: never) =>
      stone.sent
        ? (code: string) => {
            if (stone.fails) throw new Error('the stone went away');
            stone.sent!.push(code);
            return 'ok';
          }
        : actual.defaultQueryExecutorUsing(session),
    quietly: <T>(query: () => T): T => {
      const was = quiet.now;
      quiet.now = true;
      try {
        return query();
      } finally {
        quiet.now = was;
      }
    },
  };
});
vi.mock('../../gciLog', async () => {
  const actual = await vi.importActual<typeof import('../../gciLog')>('../../gciLog');
  return { ...actual, logWarning: vi.fn() };
});

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { __resetConfig, __setConfig } from '../../__mocks__/vscode';
import { logWarning } from '../../gciLog';
import {
  buildLoggedOutContext,
  buildOmniHandlers,
  jasperSettings,
  lookupSettingDetails,
  editorSelectionSeed,
  openWithEditorSelection,
  registerOmniSearch,
  SEED_MAX_LENGTH,
  SETTINGS_SEARCH_SHOWN_KEY,
  revealPanelAfterLogin,
} from '../omniSearchCommand';
import { OMNI_VIEW_ID, OmniSearchViewProvider } from '../omniSearchViewProvider';
import { OmniSearchPanel } from '../omniSearchPanel';
import { buildSpotterDeps, buildViewContextResolver } from '../omniSearchCommand';
import { EventEmitter } from '../../__mocks__/vscode';
import { BrowserQueryError } from '../../browserQueries';
import { GCI_ERR_OP_IN_PROGRESS } from '../../gciConstants';
import { RETRY_AFTER_FREE_MS } from '../../retryWhenFree';
import { clearClassOrganizerCode } from '../../queries/classOrganizer';
import type { ActiveSession, SessionManager } from '../../sessionManager';

describe('buildOmniHandlers', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reveals a dictionary by name via the Explorer command, threading the result session', () => {
    void buildOmniHandlers().revealDictionary({
      kind: 'revealDictionary',
      sessionId: 7,
      dictName: 'V8SplitDemo',
    });

    // The result's own sessionId (7) must be passed so the reveal targets that session, not whatever
    // session is selected now — the fix for the "click after switching sessions lands in the wrong
    // session" bug. Passing a bare pane focus, or dropping the sessionId, fails here.
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'gemstone.explorer.revealDictionary',
      'V8SplitDemo',
      7,
    );
  });

  it('jumps a global to the class of its value, threading the result session', () => {
    void buildOmniHandlers().revealGlobal({
      kind: 'revealGlobal',
      sessionId: 7,
      dictName: 'Globals',
      name: 'Transcript',
      className: 'GsTerminalStream',
    });

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'gemstone.explorer.findClass',
      'GsTerminalStream',
      7,
    );
  });

  it("opens a class by its dictionary's position, or by its name when the position is unknown", async () => {
    const open = (dictIndex: number) =>
      buildOmniHandlers().openClass({
        kind: 'openClass',
        sessionId: 1,
        dictName: 'UserGlobals',
        className: 'Order',
        dictIndex,
      });

    void open(3);
    void open(0);

    await vi.waitFor(() =>
      expect(
        vi
          .mocked(vscode.commands.executeCommand)
          .mock.calls.filter((c) => c[0] === 'gemstone.openDocument'),
      ).toHaveLength(2),
    );
    const uris = vi
      .mocked(vscode.commands.executeCommand)
      .mock.calls.filter((c) => c[0] === 'gemstone.openDocument')
      .map((c) => c[1] as vscode.Uri)
      .map((u) => [u.path, u.query]);
    expect(uris).toEqual([
      ['/UserGlobals/Order/definition', 'dict=3'],
      ['/UserGlobals/Order/definition', ''],
    ]);
  });

  it('opens a method without stealing focus when preserveFocus is set (references-list open)', () => {
    void buildOmniHandlers({ preserveFocus: true, preview: false }).openMethod({
      kind: 'openMethod',
      sessionId: 1,
      dictName: 'UserGlobals',
      className: 'Foo',
      isMeta: false,
      category: 'accessing',
      selector: 'bar',
      environmentId: 0,
      dictIndex: 0,
    });

    const call = vi
      .mocked(vscode.commands.executeCommand)
      .mock.calls.find((c) => c[0] === 'gemstone.openDocument')!;
    expect(call[2]).toEqual({ preserveFocus: true, preview: false });
  });

  it("opens a regex hit with its matches, keeping the caller's own open options", async () => {
    const matches = [
      { start: 4, end: 9 },
      { start: 20, end: 41 },
    ];
    void buildOmniHandlers({ preserveFocus: true, preview: false }).openMethod({
      kind: 'openMethod',
      sessionId: 1,
      dictName: 'UserGlobals',
      className: 'Foo',
      isMeta: false,
      category: 'accessing',
      selector: 'bar',
      environmentId: 0,
      dictIndex: 0,
      matches,
    });

    await vi.waitFor(() =>
      expect(
        vi
          .mocked(vscode.commands.executeCommand)
          .mock.calls.some((c) => c[0] === 'gemstone.openDocument'),
      ).toBe(true),
    );
    const call = vi
      .mocked(vscode.commands.executeCommand)
      .mock.calls.find((c) => c[0] === 'gemstone.openDocument')!;
    expect(call[2]).toEqual({ preserveFocus: true, preview: false, matches });
  });

  it('reveals a class category via dict + path, threading the result session and position', () => {
    void buildOmniHandlers().revealCategory({
      kind: 'revealCategory',
      sessionId: 7,
      dictName: 'Globals',
      dictIndex: 1,
      category: 'Kernel-Objects',
    });

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'gemstone.explorer.revealCategory',
      'Globals',
      'Kernel-Objects',
      7,
      // the result's SymbolList position: two dictionaries can share a name
      1,
    );
  });
});

describe('revealPanelAfterLogin', () => {
  beforeEach(() => vi.clearAllMocks());

  it('sets the hasActiveSession context key before revealing, so the view is allowed to exist', async () => {
    // The context key the view's `when` clause reads must already be set when the reveal runs —
    // asserting it from inside focus() pins the ordering without restubbing executeCommand.
    let contextWasSetFirst = false;
    const provider = {
      focus: vi.fn<() => Promise<boolean>>(() => {
        contextWasSetFirst = vi
          .mocked(vscode.commands.executeCommand)
          .mock.calls.some(
            (c) => c[0] === 'setContext' && c[1] === 'gemstone.hasActiveSession' && c[2] === true,
          );
        return Promise.resolve(true);
      }),
    };

    await expect(revealPanelAfterLogin(provider)).resolves.toBe(true);

    expect(contextWasSetFirst).toBe(true);
  });

  it('reveals once and says nothing when the panel comes forward', async () => {
    const provider = { focus: vi.fn<() => Promise<boolean>>(() => Promise.resolve(true)) };

    await expect(revealPanelAfterLogin(provider)).resolves.toBe(true);

    expect(provider.focus).toHaveBeenCalledTimes(1); // the wait lives in focus(), not in a retry here
    expect(logWarning).not.toHaveBeenCalled();
  });

  it('logs instead of failing silently when the reveal never lands', async () => {
    const provider = { focus: vi.fn<() => Promise<boolean>>(() => Promise.resolve(false)) };

    await expect(revealPanelAfterLogin(provider)).resolves.toBe(false);

    expect(provider.focus).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logWarning).mock.calls[0][0]).toMatch(/did not appear after login/);
  });
});

describe('registerOmniSearch: when a login reveals the panel', () => {
  /** Drive the real registration with a stub session manager, and hand back a way to fire its
   *  selection event with a chosen number of live sessions. */
  const registerWith = (ui: string) => {
    __setConfig('gemstone.omniSearch', 'ui', ui);

    let sessionCount = 0;
    let fire: () => void = () => {};
    const sessionManager = {
      getSessions: () => Array.from({ length: sessionCount }, (_, i) => ({ id: i + 1 })),
      getSelectedSession: () => undefined,
      onDidChangeSelection: (listener: () => void) => {
        fire = listener;
        return { dispose: () => {} };
      },
    };

    const disposable = registerOmniSearch(sessionManager as never);
    // The reveal is fire-and-forget from the listener, so let its awaits settle before asserting.
    const select = async (count: number): Promise<void> => {
      sessionCount = count;
      fire();
      await Promise.resolve();
      await Promise.resolve();
    };
    const revealed = (): boolean =>
      vi
        .mocked(vscode.commands.executeCommand)
        .mock.calls.some((c) => c[0] === `${OMNI_VIEW_ID}.focus`);
    return { select, revealed, disposable };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    // focus() waits on the view resolving, which never happens under the mock; keep that wait off the
    // clock so the test does not sit out the real deadline.
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    __resetConfig();
  });

  it('reveals the panel when a session appears where there were none (a login)', async () => {
    const { select, revealed, disposable } = registerWith('panel');

    await select(1);

    expect(revealed()).toBe(true);
    disposable.dispose();
  });

  it('does not reveal when switching between sessions that already existed', async () => {
    const { select, revealed, disposable } = registerWith('panel');

    await select(2); // already logged in when the listener was wired: not a 0 -> active transition
    vi.mocked(vscode.commands.executeCommand).mockClear();
    await select(2); // a switch between the two

    expect(revealed()).toBe(false);
    disposable.dispose();
  });

  it('does not reveal the panel at all when the Spotter is the chosen UI', async () => {
    const { select, revealed, disposable } = registerWith('spotter');

    await select(1);

    expect(revealed()).toBe(false);
    disposable.dispose();
  });
});

describe('registerOmniSearch: keeping the search bound to the current session', () => {
  /** The same stub shape the reveal tests use, minus the reveal plumbing. */
  const registerWith = () => {
    let fire: () => void = () => {};
    const sessionManager = {
      getSessions: () => [{ id: 1 }, { id: 2 }],
      getSelectedSession: () => ({ id: 2 }),
      onDidChangeSelection: (listener: () => void) => {
        fire = listener;
        return { dispose: () => {} };
      },
    };
    const disposable = registerOmniSearch(sessionManager as never);
    return { fire, disposable };
  };

  beforeEach(() => vi.clearAllMocks());
  afterEach(() => __resetConfig());

  it('tells BOTH hosts when the user makes another session active', () => {
    const onView = vi
      .spyOn(OmniSearchViewProvider.prototype, 'onSessionSelectionChanged')
      .mockResolvedValue(undefined);
    const onSpotter = vi
      .spyOn(OmniSearchPanel, 'onSessionSelectionChanged')
      .mockImplementation(() => {});
    const { fire, disposable } = registerWith();

    fire();

    // Either host can be the live one (the `ui` setting decides), and each ignores the call when it has
    // nothing open — so both are always told rather than branching on the setting here.
    expect(onView).toHaveBeenCalled();
    expect(onSpotter).toHaveBeenCalled();
    onView.mockRestore();
    onSpotter.mockRestore();
    disposable.dispose();
  });

  it('registers the refresh command alongside the open command', () => {
    const { disposable } = registerWith();

    const registered = vi.mocked(vscode.commands.registerCommand).mock.calls.map((c) => c[0]);
    // Contributed as the ⟳ in the panel title bar (package.json view/title) and as a palette entry.
    expect(registered).toContain('gemstone.search.refresh');
    disposable.dispose();
  });
});

describe('registerOmniSearch: the ⟳ button', () => {
  // Senders, Class Hierarchy and the refactorings read the same cached ClassOrganizer as Search, so ⟳
  // must drop it whatever the panels do with their own reload: wait on the Settings tab, wait while
  // collapsed, or not exist at all.
  let order: string[];

  beforeEach(() => {
    vi.clearAllMocks();
    order = [];
    stone.sent = order;
    vi.spyOn(OmniSearchViewProvider.prototype, 'refresh').mockImplementation(async () => {
      order.push('docked view refreshed');
    });
    vi.spyOn(OmniSearchPanel, 'refresh').mockImplementation(
      () => void order.push('Spotter refreshed'),
    );
  });
  afterEach(() => {
    stone.sent = null;
    stone.fails = false;
    vi.restoreAllMocks();
  });

  async function pressRefresh(session: ActiveSession | undefined): Promise<void> {
    const disposable = registerOmniSearch({
      getSessions: () => (session ? [session] : []),
      getSelectedSession: () => session,
      onDidChangeSelection: () => ({ dispose: () => {} }),
      onDidFreeSession: () => ({ dispose: () => {} }),
    } as never);
    const refresh = vi
      .mocked(vscode.commands.registerCommand)
      .mock.calls.find((c) => c[0] === 'gemstone.search.refresh')![1];
    try {
      await refresh();
    } finally {
      disposable.dispose();
    }
  }
  const session = { id: 3, isLoggedOut: () => false } as unknown as ActiveSession;

  it('gets a new class organizer before refreshing, even while an open panel waits on its Settings tab', async () => {
    await pressRefresh(session);

    expect(order).toEqual([
      clearClassOrganizerCode(),
      'docked view refreshed',
      'Spotter refreshed',
    ]);
  });

  it('still refreshes both panels when the stone cannot drop the organizer, and logs why', async () => {
    stone.fails = true;

    await pressRefresh(session);

    expect(order).toEqual(['docked view refreshed', 'Spotter refreshed']);
    expect(logWarning).toHaveBeenCalledWith(expect.stringContaining('the stone went away'));
  });

  it('sends nothing to a stone when no one is logged in, and still refreshes both panels', async () => {
    await pressRefresh(undefined);

    expect(order).toEqual(['docked view refreshed', 'Spotter refreshed']);
  });
});

describe('registerOmniSearch: a GemStone Search setting changes', () => {
  beforeEach(() => vi.clearAllMocks());

  it('rebuilds the docked panel, telling it which setting changed so it keeps the other toggles', () => {
    const onConfigChanged = vi
      .spyOn(OmniSearchViewProvider.prototype, 'onConfigChanged')
      .mockImplementation(() => {});
    const sessionManager = {
      getSessions: () => [],
      getSelectedSession: () => undefined,
      onDidChangeSelection: () => ({ dispose: () => {} }),
    };
    const disposable = registerOmniSearch(sessionManager as never);
    const listener = vi
      .mocked(vscode.workspace.onDidChangeConfiguration)
      .mock.calls.at(-1)![0] as (e: { affectsConfiguration: (section: string) => boolean }) => void;
    const changed = ['gemstone.omniSearch', 'gemstone.omniSearch.maxServerScan'];

    listener({ affectsConfiguration: (s) => changed.includes(s) });

    expect(onConfigChanged).toHaveBeenCalledOnce();
    const which = onConfigChanged.mock.calls[0][0]!;
    expect(which('maxServerScan')).toBe(true);
    expect(which('regex')).toBe(false);

    listener({ affectsConfiguration: (s) => s === 'editor.fontSize' });
    expect(onConfigChanged).toHaveBeenCalledOnce();
    disposable.dispose();
    onConfigChanged.mockRestore();
  });
});

describe("registerOmniSearch: any of Jasper's settings changes", () => {
  beforeEach(() => vi.clearAllMocks());

  function listen() {
    const view = vi
      .spyOn(OmniSearchViewProvider.prototype, 'onSettingValueChanged')
      .mockImplementation(() => {});
    const spotter = vi.spyOn(OmniSearchPanel, 'onSettingValueChanged').mockImplementation(() => {});
    const sessionManager = {
      getSessions: () => [],
      getSelectedSession: () => undefined,
      onDidChangeSelection: () => ({ dispose: () => {} }),
    };
    const disposable = registerOmniSearch(sessionManager as never);
    const listener = vi
      .mocked(vscode.workspace.onDidChangeConfiguration)
      .mock.calls.at(-1)![0] as (e: { affectsConfiguration: (section: string) => boolean }) => void;
    return {
      view,
      spotter,
      listener,
      done: () => {
        disposable.dispose();
        view.mockRestore();
        spotter.mockRestore();
      },
    };
  }

  it('tells both the docked panel and the Spotter, so a setting they show is read again', () => {
    const { view, spotter, listener, done } = listen();
    jasperSettings();

    listener({ affectsConfiguration: (s) => s === 'gemstone.displayItMode' });

    expect(view).toHaveBeenCalledOnce();
    expect(spotter).toHaveBeenCalledOnce();
    done();
  });

  it("says nothing when the setting that changed is not one of Jasper's", () => {
    const { view, spotter, listener, done } = listen();

    listener({ affectsConfiguration: (s) => s === 'editor.fontSize' });

    expect(view).not.toHaveBeenCalled();
    expect(spotter).not.toHaveBeenCalled();
    done();
  });
});

describe('opening GemStone Search on the editor selection, from the gem or the right-click menu', () => {
  beforeEach(() => vi.clearAllMocks());

  it('opens GemStone Search when a session is logged in', async () => {
    await openWithEditorSelection({ getSessions: () => [{}] } as never);

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('gemstone.search', undefined);
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
  });

  it('says a login is needed, in a dialog, when no session is logged in', async () => {
    await openWithEditorSelection({ getSessions: () => [] });

    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining('logged-in GemStone session'),
      expect.objectContaining({ modal: true }),
      'Show Logins',
    );
    expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith('gemstone.search', undefined);
  });

  it('takes the user to Logins & Sessions when they choose Show Logins', async () => {
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValueOnce('Show Logins' as never);

    await openWithEditorSelection({ getSessions: () => [] });

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('gemstoneLogins.focus');
  });
});

describe('the text GemStone Search starts with when opened on the editor selection', () => {
  const window = vscode.window as { activeTextEditor: unknown };

  /** An editor showing `text` with characters `from`..`to` selected; `toLine` makes it span lines. */
  function editorWith(text: string, from: number, to: number, toLine = 0) {
    const selection = new vscode.Selection(
      new vscode.Position(0, from),
      new vscode.Position(toLine, to),
    );
    window.activeTextEditor = {
      selection,
      document: { getText: () => text.slice(from, to) },
    };
  }

  it('is the text selected in the editor', async () => {
    editorWith('anObject printOn: aStream', 9, 17);

    await openWithEditorSelection({ getSessions: () => [{}] } as never);

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('gemstone.search', 'printOn:');
  });

  it('is the selection without the spaces around it', () => {
    editorWith('a  printOn:  b', 1, 13);
    expect(editorSelectionSeed()).toBe('printOn:');
  });

  it('is nothing when nothing is selected, so the field keeps what is in it', () => {
    editorWith('anObject printOn: aStream', 4, 4);
    expect(editorSelectionSeed()).toBeUndefined();
  });

  it('is nothing for a selection over several lines', () => {
    editorWith('anObject printOn: aStream', 0, 3, 2);
    expect(editorSelectionSeed()).toBeUndefined();
  });

  it('is a selection as long as the longest class-definition selector', () => {
    const selector =
      'indexableSubclass:instVarNames:classVars:classInstVars:poolDictionaries:inDictionary:options:';
    editorWith(selector, 0, selector.length);
    expect(editorSelectionSeed()).toBe(selector);
  });

  it('is nothing for a selection longer than any name, rather than a fragment of it', () => {
    const line = 'x'.repeat(SEED_MAX_LENGTH + 1);
    editorWith(line, 0, line.length);
    expect(editorSelectionSeed()).toBeUndefined();
  });

  it('is nothing with no editor open', () => {
    expect(editorSelectionSeed()).toBeUndefined();
  });
});

describe('Search in GemStone appears on the right-click menu only for text it can search', () => {
  const window = vscode.window as { activeTextEditor: unknown };

  function select(fromLine: number, from: number, toLine: number, to: number) {
    window.activeTextEditor = {
      selection: new vscode.Selection(
        new vscode.Position(fromLine, from),
        new vscode.Position(toLine, to),
      ),
      document: { getText: () => 'printOn:' },
    };
  }

  function searchableAfterSelecting(apply: () => void): unknown {
    vi.clearAllMocks();
    const disposable = registerOmniSearch({
      getSessions: () => [],
      getSelectedSession: () => undefined,
      onDidChangeSelection: () => ({ dispose: () => {} }),
    } as never);
    const onSelectionChange = vi.mocked(vscode.window.onDidChangeTextEditorSelection).mock
      .calls[0][0] as () => void;
    apply();
    onSelectionChange();
    disposable.dispose();
    const calls = vi
      .mocked(vscode.commands.executeCommand)
      .mock.calls.filter(
        (c) => c[0] === 'setContext' && c[1] === 'gemstone.hasSearchableSelection',
      );
    return calls.at(-1)?.[2];
  }

  it('offers it for a selection on one line', () => {
    expect(searchableAfterSelecting(() => select(0, 9, 0, 17))).toBe(true);
  });

  it('hides it for a selection over several lines, which it could not search', () => {
    expect(searchableAfterSelecting(() => select(0, 0, 2, 3))).toBe(false);
  });

  it('hides it when nothing is selected', () => {
    expect(searchableAfterSelecting(() => select(0, 4, 0, 4))).toBe(false);
  });
});

describe('finding and opening Jasper settings', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => __resetConfig());

  /** The callback the real registration gave `command`. */
  const commandFor = (command: string): ((...args: unknown[]) => unknown) => {
    registerOmniSearch({
      getSessions: () => [],
      getSelectedSession: () => undefined,
      onDidChangeSelection: () => ({ dispose: () => {} }),
    } as never);
    const call = vi
      .mocked(vscode.commands.registerCommand)
      .mock.calls.find((c) => c[0] === command);
    if (!call) throw new Error(`${command} is not registered`);
    return call[1] as (...args: unknown[]) => unknown;
  };

  it("searches every one of Jasper's real settings before anyone logs in", async () => {
    const declared = (
      JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../package.json'), 'utf8')) as {
        contributes: { configuration: Array<{ properties: object }> };
      }
    ).contributes.configuration.flatMap((s) => Object.keys(s.properties));
    const { deps } = buildLoggedOutContext();
    const rows = (await deps.providers[0].search(
      '',
      { ...deps.config, maxResultsPerCategory: 1000 },
      { isCancelled: false },
    )) as Array<{ label: string }>;
    expect(declared.length).toBeGreaterThan(0);
    expect(rows.map((r) => r.label).sort()).toEqual([...declared].sort());
  });

  it("reads Jasper's manifest once, however many settings are previewed", () => {
    jasperSettings();
    vi.mocked(vscode.extensions.getExtension).mockClear();
    lookupSettingDetails('gemstone.omniSearch.matchMode');
    lookupSettingDetails('gemstone.omniSearch.previewPane');
    expect(vscode.extensions.getExtension).not.toHaveBeenCalled();
  });

  it("previews a setting's live value and where it is set", () => {
    const inspect = vi.fn(() => ({ globalValue: 'prefix' }));
    const spy = vi
      .spyOn(vscode.workspace, 'getConfiguration')
      .mockReturnValue({ inspect } as never);
    const d = lookupSettingDetails('gemstone.omniSearch.matchMode');
    spy.mockRestore();
    expect(inspect).toHaveBeenCalledWith('gemstone.omniSearch.matchMode');
    expect(d).toMatchObject({ value: '"prefix"', source: 'User', modified: true });
  });

  it('previews nothing for a key that is not one of Jasper’s settings', () => {
    expect(lookupSettingDetails('editor.fontSize')).toBeUndefined();
  });

  it('opens the Settings page narrowed to exactly the chosen setting', () => {
    void buildOmniHandlers().openSetting({ kind: 'openSetting', key: 'gemstone.loginTimeout' });
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'workbench.action.openSettings',
      '@id:gemstone.loginTimeout',
    );
  });

  it('opens the docked panel on its Settings tab from the Databases view, with the box cleared', async () => {
    const focus = vi.spyOn(OmniSearchViewProvider.prototype, 'focus').mockResolvedValue(true);
    try {
      await commandFor('gemstone.search.settings')();
      expect(focus).toHaveBeenCalledWith('', 'settings');
    } finally {
      focus.mockRestore();
    }
  });

  it('lets the panel exist before a login only once the gear asks for it, before revealing it', async () => {
    let shownFirst = false;
    const focus = vi.spyOn(OmniSearchViewProvider.prototype, 'focus').mockImplementation(() => {
      shownFirst = vi
        .mocked(vscode.commands.executeCommand)
        .mock.calls.some(
          (c) => c[0] === 'setContext' && c[1] === SETTINGS_SEARCH_SHOWN_KEY && c[2] === true,
        );
      return Promise.resolve(true);
    });
    try {
      const run = commandFor('gemstone.search.settings');
      expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith(
        'setContext',
        SETTINGS_SEARCH_SHOWN_KEY,
        true,
      );
      await run();
      expect(shownFirst).toBe(true);
    } finally {
      focus.mockRestore();
    }
  });

  it('keeps the panel out of sight until a login or the gear, as the manifest declares', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../../../package.json'), 'utf8'),
    ) as { contributes: { views: Record<string, Array<{ id: string; when?: string }>> } };
    const view = Object.values(pkg.contributes.views)
      .flat()
      .find((v) => v.id === OMNI_VIEW_ID);
    expect(view?.when).toBe(`gemstone.hasActiveSession || ${SETTINGS_SEARCH_SHOWN_KEY}`);
  });

  it("copies a right-clicked setting row's ID", async () => {
    await commandFor('gemstone.search.copySettingId')({ settingKey: 'gemstone.loginTimeout' });
    expect(vscode.env.clipboard.writeText).toHaveBeenCalledWith('gemstone.loginTimeout');
  });

  it("opens the user's settings.json at a right-clicked setting not set in the workspace", async () => {
    await commandFor('gemstone.search.openSettingJson')({ settingKey: 'gemstone.loginTimeout' });
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'workbench.action.openSettingsJson',
      { revealSetting: { key: 'gemstone.loginTimeout' } },
    );
  });

  it("opens the workspace's settings.json when the value in effect is set there", async () => {
    const inspect = vi.fn(() => ({ globalValue: 'prefix', workspaceValue: 'substring' }));
    const spy = vi
      .spyOn(vscode.workspace, 'getConfiguration')
      .mockReturnValue({ inspect } as never);
    try {
      await commandFor('gemstone.search.openSettingJson')({
        settingKey: 'gemstone.omniSearch.matchMode',
      });
    } finally {
      spy.mockRestore();
    }
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'workbench.action.openWorkspaceSettingsFile',
      { revealSetting: { key: 'gemstone.omniSearch.matchMode' } },
    );
    expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith(
      'workbench.action.openSettingsJson',
      expect.anything(),
    );
  });

  it('does nothing from the row menu when no setting was right-clicked', async () => {
    await commandFor('gemstone.search.copySettingId')(undefined);
    await commandFor('gemstone.search.openSettingJson')({});
    expect(vscode.env.clipboard.writeText).not.toHaveBeenCalled();
    expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith(
      'workbench.action.openSettingsJson',
      expect.anything(),
    );
  });
});

describe('registerOmniSearch: a corpus load a run refused', () => {
  const busy = () => new BrowserQueryError('busy', GCI_ERR_OP_IN_PROGRESS);
  let sessionBusy: boolean;
  let freed: EventEmitter<number>;
  let session: ActiveSession;
  let manager: SessionManager;
  let reloads: { host: string; sessionId: number; quiet: boolean }[];
  let registration: ReturnType<typeof registerOmniSearch>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    sessionBusy = false;
    freed = new EventEmitter<number>();
    session = {
      id: 4,
      isBusy: () => sessionBusy,
      isLoggedOut: () => false,
    } as unknown as ActiveSession;
    manager = {
      getSessions: () => [session],
      getSelectedSession: () => session,
      getSession: (id: number) => (id === session.id ? session : undefined),
      onDidChangeSelection: () => ({ dispose: () => {} }),
      onDidFreeSession: freed.event,
    } as unknown as SessionManager;
    reloads = [];
    vi.spyOn(OmniSearchViewProvider.prototype, 'onSessionSynced').mockImplementation(
      async (sessionId) => void reloads.push({ host: 'docked view', sessionId, quiet: quiet.now }),
    );
    vi.spyOn(OmniSearchPanel, 'onSessionSynced').mockImplementation(
      (sessionId) => void reloads.push({ host: 'Spotter', sessionId, quiet: quiet.now }),
    );
    registration = registerOmniSearch(manager);
  });

  afterEach(() => {
    registration.dispose();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  async function freeUp(id = session.id) {
    freed.fire(id);
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_FREE_MS);
  }

  describe.each([
    ['the docked view', async () => (await buildViewContextResolver(manager)())!.deps],
    ['the Spotter', () => Promise.resolve(buildSpotterDeps(session))],
  ])('in %s', (_host, depsFor) => {
    it('is not reported as an error, since it is loaded again once the run ends', async () => {
      const deps = await depsFor();

      expect(deps.loadRefused?.(busy())).toBe(true);
    });

    it('still reports any other load failure as an error', async () => {
      const deps = await depsFor();

      expect(deps.loadRefused?.(new BrowserQueryError('no such class'))).toBe(false);
    });

    it('is reloaded in both hosts, without the busy notice, once the session is free', async () => {
      (await depsFor()).loadRefused?.(busy());

      await freeUp();

      expect(reloads).toEqual([
        { host: 'docked view', sessionId: 4, quiet: true },
        { host: 'Spotter', sessionId: 4, quiet: true },
      ]);
    });
  });

  it('reloads nothing when no load was refused', async () => {
    await freeUp();

    expect(reloads).toEqual([]);
  });

  it('waits while the run frees the session only between its calls', async () => {
    buildSpotterDeps(session).loadRefused?.(busy());
    sessionBusy = true;

    await freeUp();

    expect(reloads).toEqual([]);
    sessionBusy = false;
    await freeUp();
    expect(reloads).toHaveLength(2);
  });

  it('reports a refused load as an error once Search is no longer registered', () => {
    const deps = buildSpotterDeps(session);
    registration.dispose();

    expect(deps.loadRefused?.(busy())).toBe(false);
  });
});

import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', async (importOriginal) => ({
  getDictionaryNames: vi.fn(() => ['UserGlobals']),
  isBusyRefusal: (await importOriginal<typeof import('../../browserQueries')>()).isBusyRefusal,
  BrowserQueryError: (await importOriginal<typeof import('../../browserQueries')>())
    .BrowserQueryError,
}));
vi.mock('../../globalsBrowser/globalsBrowser', () => ({
  GlobalsBrowser: { showOrUpdate: vi.fn(async () => {}), registerCommands: vi.fn() },
}));

import * as vscode from 'vscode';
import { GlobalsBrowser } from '../../globalsBrowser/globalsBrowser';
import { BrowserQueryError } from '../../browserQueries';
import { NbCancelledError } from '../../nbRunner';
import { GCI_ERR_OP_IN_PROGRESS } from '../../gciConstants';
import { DictItem, ExplorerController, registerGemStoneExplorer } from '../../gemstoneExplorer';
import type { SessionManager, ActiveSession } from '../../sessionManager';

/**
 * Show Globals, on a dictionary's right-click menu in the Explorer, opens the Globals
 * tab for that dictionary. The tab itself is covered in globalsBrowser.test.ts.
 */

const SESSION = { id: 1 } as ActiveSession;

function makeController(session: ActiveSession | null = SESSION): ExplorerController {
  const sessionManager = {
    getSelectedSession: () => session ?? undefined,
  } as unknown as SessionManager;
  return new ExplorerController(sessionManager);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(GlobalsBrowser.showOrUpdate).mockResolvedValue(undefined);
});

describe('Show Globals on a dictionary', () => {
  it('opens the Globals tab for the dictionary that was right-clicked', async () => {
    await makeController().showGlobals(new DictItem('UserGlobals', 3));

    expect(GlobalsBrowser.showOrUpdate).toHaveBeenCalledWith(SESSION, 'UserGlobals', 3);
  });

  it('asks for a session first, and opens nothing, when none is connected', async () => {
    await makeController(null).showGlobals(new DictItem('UserGlobals', 3));

    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      'Connect to a GemStone session first.',
    );
    expect(GlobalsBrowser.showOrUpdate).not.toHaveBeenCalled();
  });

  it('says which dictionary could not be read when the read fails', async () => {
    vi.mocked(GlobalsBrowser.showOrUpdate).mockRejectedValue(new Error('session is busy'));

    await makeController().showGlobals(new DictItem('UserGlobals', 3));

    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      'Could not read the globals of UserGlobals: session is busy',
    );
  });

  it('adds no second message when the session is busy, which has already been said', async () => {
    vi.mocked(GlobalsBrowser.showOrUpdate).mockRejectedValue(
      new BrowserQueryError(
        'Another run is still in progress on this session.',
        GCI_ERR_OP_IN_PROGRESS,
      ),
    );

    await makeController().showGlobals(new DictItem('UserGlobals', 3));

    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it('adds no message when the read was stopped', async () => {
    vi.mocked(GlobalsBrowser.showOrUpdate).mockRejectedValue(new NbCancelledError());

    await makeController().showGlobals(new DictItem('UserGlobals', 3));

    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });
});

describe('the Show Globals command', () => {
  function registeredShowGlobals(): (node?: unknown) => unknown {
    vi.mocked(vscode.window.createTreeView).mockImplementation(
      () =>
        ({
          onDidChangeVisibility: vi.fn(),
          onDidChangeCheckboxState: vi.fn(),
          onDidChangeSelection: vi.fn(),
          onDidCollapseElement: vi.fn(),
          onDidExpandElement: vi.fn(),
          reveal: vi.fn(),
          dispose: vi.fn(),
          selection: [],
        }) as never,
    );
    const context = {
      subscriptions: [] as { dispose?: () => void }[],
      globalState: { get: vi.fn(), update: vi.fn(async () => {}), keys: () => [] },
      extensionPath: '/x',
    } as unknown as vscode.ExtensionContext;
    const sessionManager = {
      getSelectedSession: () => SESSION,
      resolveSession: () => Promise.resolve(SESSION),
      onDidChangeSelection: vi.fn(() => ({ dispose: vi.fn() })),
      onDidRemoveSession: vi.fn(() => ({ dispose: vi.fn() })),
    } as unknown as SessionManager;
    registerGemStoneExplorer(context, sessionManager);
    const call = vi
      .mocked(vscode.commands.registerCommand)
      .mock.calls.find((c) => c[0] === 'gemstone.explorer.showGlobals');
    return call![1] as (node?: unknown) => unknown;
  }

  it('opens the tab for the dictionary row it was run on', async () => {
    registeredShowGlobals()(new DictItem('Globals', 1));

    await vi.waitFor(() =>
      expect(GlobalsBrowser.showOrUpdate).toHaveBeenCalledWith(SESSION, 'Globals', 1),
    );
  });

  it('does nothing when run without a dictionary row', () => {
    const run = registeredShowGlobals();
    run(undefined);
    run({ dictName: 'Globals', dictIndex: 1 });

    expect(GlobalsBrowser.showOrUpdate).not.toHaveBeenCalled();
  });
});

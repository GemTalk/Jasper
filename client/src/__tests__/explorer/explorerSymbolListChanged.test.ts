import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../browserQueries')>();
  return {
    ...real,
    getDictionaryNames: vi.fn(() => ['UserGlobals', 'Foo', 'Bar', 'Baz']),
    getClassesWithCategory: vi.fn(() => []),
    quietly: <T>(query: () => T): T => query(),
  };
});

import * as vscode from 'vscode';
import * as queries from '../../browserQueries';
import { DictItem, registerGemStoneExplorer } from '../../gemstoneExplorer';
import { SYMBOL_LIST_CHANGED_COMMAND } from '../../undo/afterUndo';
import type { SessionManager, ActiveSession } from '../../sessionManager';

/**
 * Removing or putting back a dictionary moves every dictionary after it, and the Explorer
 * names each dictionary by its position. Whoever changes the symbol list behind the
 * Explorer's back (an undo, a deleted mirror folder) sends this command.
 */

const SESSION = { id: 1 } as ActiveSession;

interface Registered {
  run: (sessionId?: number) => unknown;
  dictionaryRows: () => DictItem[];
  dictionaryPaneRedraws: () => number;
  onSymbolListChanged: ReturnType<typeof vi.fn>;
}

function registerExplorer(): Registered {
  const providers = new Map<string, vscode.TreeDataProvider<unknown>>();
  vi.mocked(vscode.window.createTreeView).mockImplementation(
    (id: string, options: { treeDataProvider: vscode.TreeDataProvider<unknown> }) => {
      providers.set(id, options.treeDataProvider);
      return {
        onDidChangeVisibility: vi.fn(),
        onDidChangeCheckboxState: vi.fn(),
        onDidChangeSelection: vi.fn(),
        onDidCollapseElement: vi.fn(),
        onDidExpandElement: vi.fn(),
        reveal: vi.fn(),
        dispose: vi.fn(),
        selection: [],
      } as never;
    },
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
  const onSymbolListChanged = vi.fn();
  registerGemStoneExplorer(context, sessionManager, undefined, onSymbolListChanged);

  const dictProvider = providers.get('gemstoneExplorerDicts')!;
  let redraws = 0;
  dictProvider.onDidChangeTreeData!(() => {
    redraws++;
  });
  const call = vi
    .mocked(vscode.commands.registerCommand)
    .mock.calls.find((c) => c[0] === SYMBOL_LIST_CHANGED_COMMAND);
  return {
    run: call![1] as (sessionId?: number) => unknown,
    dictionaryRows: () =>
      (dictProvider.getChildren() as unknown[]).filter((r): r is DictItem => r instanceof DictItem),
    dictionaryPaneRedraws: () => redraws,
    onSymbolListChanged,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('when the symbol list changes behind the GemStone Explorer', () => {
  it('redraws the Dictionaries pane, numbering each dictionary by its new position', () => {
    const explorer = registerExplorer();
    vi.mocked(queries.getDictionaryNames).mockReturnValue(['UserGlobals', 'Baz']);

    explorer.run(SESSION.id);

    expect(explorer.dictionaryPaneRedraws()).toBeGreaterThan(0);
    expect(explorer.dictionaryRows().map((d) => [d.dictName, d.dictIndex])).toEqual([
      ['UserGlobals', 1],
      ['Baz', 2],
    ]);
  });

  it('tells GemStone Search, so its dictionary and class lists are read again', () => {
    const explorer = registerExplorer();

    explorer.run(SESSION.id);

    expect(explorer.onSymbolListChanged).toHaveBeenCalledWith(SESSION.id);
  });

  it("keeps the user's place when the change was in a session it isn't showing", () => {
    const explorer = registerExplorer();

    explorer.run(SESSION.id + 1);

    expect(explorer.dictionaryPaneRedraws()).toBe(0);
    expect(explorer.onSymbolListChanged).toHaveBeenCalledWith(SESSION.id + 1);
  });
});

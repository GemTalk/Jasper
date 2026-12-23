import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

const quiet = vi.hoisted(() => ({ on: false }));
vi.mock('../gciLog', async (original) => ({
  ...(await original<typeof import('../gciLog')>()),
  logInfo: vi.fn(),
}));
vi.mock('../browserQueries', () => ({
  quietly: <T>(query: () => T): T => {
    quiet.on = true;
    try {
      return query();
    } finally {
      quiet.on = false;
    }
  },
  getAllClassNames: vi.fn(() => []),
  getDictionaryNames: vi.fn(() => []),
  getAllGlobalNames: vi.fn(() => []),
  getInstVarNames: vi.fn(() => []),
  getAllSelectors: vi.fn(() => []),
  getSelectorsStartingWith: vi.fn(() => ({ selectors: [], total: 0 })),
}));

import {
  Uri,
  CompletionItemKind,
  workspace,
  __setConfig,
  __resetConfig,
} from '../__mocks__/vscode';
import type * as vscode from 'vscode';
import { GemStoneCompletionProvider, SELECTOR_PREFIX_LIMIT } from '../gemstoneCompletionProvider';
import { SessionManager } from '../sessionManager';
import { GemStoneNotebookKernel } from '../gemstoneNotebookKernel';
import { COMPLETION_SELECTORS, SMALLTALK_LANGUAGE } from '../languageIds';
import { symbolArea } from '../symbolGuide/symbolGuide';
import {
  getAllClassNames,
  getDictionaryNames,
  getAllGlobalNames,
  getInstVarNames,
  getAllSelectors,
  getSelectorsStartingWith,
} from '../browserQueries';
import { fakeActiveSession } from './fakeActiveSession';
import { logInfo } from '../gciLog';

const mockGetAllClassNames = vi.mocked(getAllClassNames);
const mockGetInstVarNames = vi.mocked(getInstVarNames);
const mockGetAllSelectors = vi.mocked(getAllSelectors);
const mockGetDictionaryNames = vi.mocked(getDictionaryNames);
const mockGetAllGlobalNames = vi.mocked(getAllGlobalNames);
const mockGetSelectorsStartingWith = vi.mocked(getSelectorsStartingWith);

function resetQueries(): void {
  mockGetAllClassNames.mockReset().mockReturnValue([]);
  mockGetDictionaryNames.mockReset().mockReturnValue([]);
  mockGetAllGlobalNames.mockReset().mockReturnValue([]);
  mockGetInstVarNames.mockReset().mockReturnValue([]);
  mockGetAllSelectors.mockReset().mockReturnValue([]);
  mockGetSelectorsStartingWith.mockReset().mockReturnValue({ selectors: [], total: 0 });
}

// The provider subscribes to both session-lifecycle events in its constructor, so the
// listeners are captured here and can be fired by the tests that pin what they clear.
interface FakeSessions {
  manager: SessionManager;
  fireSelectionChanged(): void;
  fireSessionRemoved(): void;
}
function makeSessions(hasSession: boolean, selectedId = 1): FakeSessions {
  const listeners: { selection: (() => void)[]; removed: (() => void)[] } = {
    selection: [],
    removed: [],
  };
  const session = (id: number) =>
    fakeActiveSession({
      id,
      gci: {},
      handle: `h${id}`,
      login: { label: 'Test' },
      stoneVersion: '3.7.2',
    });
  const manager = {
    getSelectedSession: vi.fn(() => (hasSession ? session(selectedId) : undefined)),
    // Answers for any id asked for, so a test can pin which session the provider
    // looked up rather than only which one was selected.
    getSession: vi.fn((id: number) => (hasSession ? session(id) : undefined)),
    // Session 2 is logged in alongside the selected one.
    getSessions: vi.fn(() => (hasSession ? [session(selectedId), session(2)] : [])),
    onDidChangeSelection: vi.fn((l: () => void) => {
      listeners.selection.push(l);
      return { dispose: () => {} };
    }),
    onDidRemoveSession: vi.fn((l: () => void) => {
      listeners.removed.push(l);
      return { dispose: () => {} };
    }),
  } as unknown as SessionManager;
  return {
    manager,
    fireSelectionChanged: () => listeners.selection.forEach((l) => l()),
    fireSessionRemoved: () => listeners.removed.forEach((l) => l()),
  };
}
function makeSessionManager(hasSession: boolean): SessionManager {
  return makeSessions(hasSession).manager;
}

function makeDocument(uri: string, line = '') {
  return {
    uri: Uri.parse(uri),
    lineAt: vi.fn(() => ({ text: line })),
  } as unknown as vscode.TextDocument;
}

/** What the provider answers with the cursor at the end of `typed`, on the only line. */
function completionList(provider: GemStoneCompletionProvider, uri: string, typed: string) {
  return provider.provideCompletionItems(makeDocument(uri, typed), {
    line: 0,
    character: typed.length,
  } as vscode.Position);
}

function complete(provider: GemStoneCompletionProvider, uri: string, typed: string) {
  return completionList(provider, uri, typed).items;
}

const METHOD = 'gemstone://1/Globals/Array/instance/accessing/size';
const FILE = 'file:///test.tpz';

describe('GemStoneCompletionProvider', () => {
  beforeEach(resetQueries);

  describe('with no session', () => {
    it('returns empty when no session selected', () => {
      const provider = new GemStoneCompletionProvider(makeSessionManager(false));
      expect(complete(provider, METHOD, 'si')).toEqual([]);
    });
  });

  describe('class name completions', () => {
    it('offers every class, with its dictionary, before anything is typed', () => {
      mockGetAllClassNames.mockReturnValue([
        { dictIndex: 1, dictName: 'Globals', className: 'Array' },
        { dictIndex: 1, dictName: 'Globals', className: 'String' },
      ]);
      const provider = new GemStoneCompletionProvider(makeSessionManager(true));
      const result = complete(provider, FILE, '');

      const classItems = result.filter((i) => i.kind === CompletionItemKind.Class);
      expect(classItems).toHaveLength(2);
      expect(classItems[0].label).toBe('Array');
      expect(classItems[0].detail).toBe('Globals');
      expect(classItems[1].label).toBe('String');
    });

    it('deduplicates class names across dictionaries', () => {
      mockGetAllClassNames.mockReturnValue([
        { dictIndex: 1, dictName: 'Globals', className: 'Array' },
        { dictIndex: 2, dictName: 'UserGlobals', className: 'Array' },
      ]);
      const provider = new GemStoneCompletionProvider(makeSessionManager(true));
      const result = complete(provider, FILE, 'A');

      const classItems = result.filter((i) => i.kind === CompletionItemKind.Class);
      expect(classItems).toHaveLength(1);
      expect(classItems[0].label).toBe('Array');
      expect(classItems[0].detail).toBe('Globals');
    });

    it('provides class names for file:// documents', () => {
      mockGetAllClassNames.mockReturnValue([
        { dictIndex: 1, dictName: 'Globals', className: 'Array' },
      ]);
      const provider = new GemStoneCompletionProvider(makeSessionManager(true));
      const result = complete(provider, FILE, 'A');

      expect(result).toHaveLength(1);
      expect(result[0].kind).toBe(CompletionItemKind.Class);
    });

    // No selection or removal event between the two requests, so only the cache key
    // keeps the first session's list from being served to the second.
    it('serves each session its own names, even with no event between them', () => {
      mockGetAllClassNames.mockImplementation((s) => [
        { dictIndex: 1, dictName: 'Globals', className: s.id === 1 ? 'Array' : 'Bag' },
      ]);
      const sessions = makeSessions(true, 1);
      const provider = new GemStoneCompletionProvider(sessions.manager);
      const labels = () => complete(provider, FILE, '').map((i) => i.label);

      const first = labels();
      vi.mocked(sessions.manager.getSelectedSession).mockReturnValue(
        sessions.manager.getSession(2),
      );
      const second = labels();

      expect(first).toEqual(['Array']);
      expect(second).toEqual(['Bag']);
    });
  });

  describe('which session answers', () => {
    it('completes from the session a stone method was opened from, not the selected one', () => {
      const provider = new GemStoneCompletionProvider(makeSessionManager(true));

      const URI = 'gemstone://2/Globals/Array/instance/accessing/size';
      complete(provider, URI, 'A');
      complete(provider, URI, 's');

      for (const query of [
        mockGetAllClassNames,
        mockGetDictionaryNames,
        mockGetAllGlobalNames,
        mockGetInstVarNames,
        mockGetAllSelectors,
        mockGetSelectorsStartingWith,
      ]) {
        expect(query).toHaveBeenCalled();
        expect(query.mock.calls.every(([s]) => s.id === 2)).toBe(true);
      }
    });

    describe('in a notebook cell', () => {
      const CELL = 'vscode-notebook-cell:/demo.ipynb#cell1';
      const notebook = {
        getCells: () => [{ document: { uri: Uri.parse(CELL) } }],
      } as unknown as vscode.NotebookDocument;
      beforeEach(() => {
        workspace.notebookDocuments = [notebook];
      });
      afterEach(() => {
        workspace.notebookDocuments = [];
        vi.restoreAllMocks();
      });

      it('is offered in the Smalltalk cells of a notebook', () => {
        expect(COMPLETION_SELECTORS).toContainEqual({
          scheme: 'vscode-notebook-cell',
          language: SMALLTALK_LANGUAGE,
        });
      });

      it('completes from the session its kernel always runs in, not the selected one', () => {
        vi.spyOn(GemStoneNotebookKernel, 'sessionBoundTo').mockImplementation((nb) =>
          nb === notebook ? 2 : undefined,
        );
        const provider = new GemStoneCompletionProvider(makeSessionManager(true));

        complete(provider, CELL, 'A');
        complete(provider, CELL, 's');

        expect(mockGetAllClassNames.mock.calls.map(([s]) => s.id)).toEqual([2]);
        expect(mockGetSelectorsStartingWith.mock.calls.map(([s]) => s.id)).toEqual([2]);
      });

      it('completes from the selected session when its kernel follows the selection', () => {
        vi.spyOn(GemStoneNotebookKernel, 'sessionBoundTo').mockReturnValue(undefined);
        const provider = new GemStoneCompletionProvider(makeSessionManager(true));

        complete(provider, CELL, 'A');

        expect(mockGetAllClassNames.mock.calls.map(([s]) => s.id)).toEqual([1]);
      });
    });

    it('offers nothing for a stone method whose session has logged out', () => {
      const provider = new GemStoneCompletionProvider(makeSessionManager(true));

      const result = complete(provider, 'gemstone://3/Globals/Array/instance/accessing/size', 's');

      expect(result).toEqual([]);
      expect(mockGetSelectorsStartingWith).not.toHaveBeenCalled();
    });
  });

  describe('instance variable completions', () => {
    it('returns inst vars for gemstone:// documents', () => {
      mockGetAllClassNames.mockReturnValue([]);
      mockGetInstVarNames.mockReturnValue(['name', 'nickname', 'number']);
      const provider = new GemStoneCompletionProvider(makeSessionManager(true));
      const result = complete(provider, 'gemstone://1/Globals/Person/instance/accessing/name', 'n');

      const fieldItems = result.filter((i) => i.kind === CompletionItemKind.Field);
      expect(fieldItems).toHaveLength(3);
      expect(fieldItems[0].label).toBe('name');
      expect(fieldItems[0].detail).toBe('Person inst var');
      expect(fieldItems[1].label).toBe('nickname');
      expect(fieldItems[2].label).toBe('number');
    });

    it('does not provide inst vars for file:// documents', () => {
      mockGetInstVarNames.mockReturnValue(['name']);
      const provider = new GemStoneCompletionProvider(makeSessionManager(true));
      const result = complete(provider, FILE, 'n');

      const fieldItems = result.filter((i) => i.kind === CompletionItemKind.Field);
      expect(fieldItems).toHaveLength(0);
      expect(mockGetInstVarNames).not.toHaveBeenCalled();
    });
  });

  describe('selector completions', () => {
    it('returns selectors for gemstone:// documents', () => {
      mockGetAllClassNames.mockReturnValue([]);
      mockGetAllSelectors.mockReturnValue(['size', 'select:', 'sortBlock']);
      const provider = new GemStoneCompletionProvider(makeSessionManager(true));
      const result = complete(provider, METHOD, 's');

      const methodItems = result.filter((i) => i.kind === CompletionItemKind.Method);
      expect(methodItems).toHaveLength(3);
      expect(methodItems[0].label).toBe('size');
      expect(methodItems[1].label).toBe('select:');
      expect(methodItems[2].label).toBe('sortBlock');
    });

    it('does not provide selectors for file:// documents', () => {
      mockGetAllSelectors.mockReturnValue(['size']);
      const provider = new GemStoneCompletionProvider(makeSessionManager(true));
      const result = complete(provider, FILE, 's');

      const methodItems = result.filter((i) => i.kind === CompletionItemKind.Method);
      expect(methodItems).toHaveLength(0);
      expect(mockGetAllSelectors).not.toHaveBeenCalled();
    });
  });

  // A busy session would otherwise raise the Stop notice as the user types.
  it('asks the stone quietly, for every name it offers', () => {
    const quietly: boolean[] = [];
    const record =
      <T>(answer: T) =>
      () => {
        quietly.push(quiet.on);
        return answer;
      };
    mockGetAllClassNames.mockImplementation(record([]));
    mockGetDictionaryNames.mockImplementation(record([]));
    mockGetAllGlobalNames.mockImplementation(record([]));
    mockGetInstVarNames.mockImplementation(record([]));
    mockGetAllSelectors.mockImplementation(record([]));
    mockGetSelectorsStartingWith.mockImplementation(record({ selectors: [], total: 0 }));

    const provider = new GemStoneCompletionProvider(makeSessionManager(true));
    complete(provider, METHOD, 'A');
    complete(provider, METHOD, 's');

    expect(quietly).toHaveLength(6);
    expect(quietly.every(Boolean)).toBe(true);
  });

  describe('caching', () => {
    it('caches class names across calls', () => {
      mockGetAllClassNames.mockReturnValue([
        { dictIndex: 1, dictName: 'Globals', className: 'Array' },
      ]);
      const provider = new GemStoneCompletionProvider(makeSessionManager(true));
      complete(provider, FILE, 'A');
      complete(provider, FILE, 'S');

      expect(mockGetAllClassNames).toHaveBeenCalledTimes(1);
    });

    it('caches inst vars and selectors per class', () => {
      mockGetInstVarNames.mockReturnValue(['x']);
      mockGetAllSelectors.mockReturnValue(['size']);
      const provider = new GemStoneCompletionProvider(makeSessionManager(true));
      complete(provider, METHOD, 's');
      complete(provider, METHOD, 'x');

      expect(mockGetInstVarNames).toHaveBeenCalledTimes(1);
      expect(mockGetAllSelectors).toHaveBeenCalledTimes(1);
    });

    it('invalidateCache forces re-query', () => {
      mockGetAllClassNames.mockReturnValue([
        { dictIndex: 1, dictName: 'Globals', className: 'Array' },
      ]);
      const provider = new GemStoneCompletionProvider(makeSessionManager(true));
      complete(provider, FILE, 'A');
      provider.invalidateCache();
      complete(provider, FILE, 'A');

      expect(mockGetAllClassNames).toHaveBeenCalledTimes(2);
    });
  });

  describe('error handling', () => {
    it('says in the GemStone GCI output why a lookup offered nothing', () => {
      vi.mocked(logInfo).mockClear();
      mockGetAllClassNames.mockReturnValue([]);
      mockGetSelectorsStartingWith.mockImplementation(() => {
        throw new Error('The session is busy');
      });
      const provider = new GemStoneCompletionProvider(makeSessionManager(true));

      expect(complete(provider, FILE, 'al')).toEqual([]);
      expect(logInfo).toHaveBeenCalledWith(
        '[Session 1] Autocomplete could not read the method names starting with "al": The session is busy',
      );
    });

    it('says in the GemStone GCI output when the class and global names could not be read', () => {
      vi.mocked(logInfo).mockClear();
      mockGetAllClassNames.mockImplementation(() => {
        throw new Error('GCI error');
      });
      const provider = new GemStoneCompletionProvider(makeSessionManager(true));

      expect(complete(provider, FILE, 'A')).toEqual([]);
      expect(logInfo).toHaveBeenCalledWith(
        '[Session 1] Autocomplete could not read the class, dictionary or global names: GCI error',
      );
    });

    it('names the class whose methods or instance variables could not be read', () => {
      vi.mocked(logInfo).mockClear();
      mockGetAllClassNames.mockReturnValue([]);
      const fail = () => {
        throw new Error('GCI error');
      };
      mockGetInstVarNames.mockImplementation(fail);
      mockGetAllSelectors.mockImplementation(fail);
      mockGetSelectorsStartingWith.mockReturnValue({ selectors: [], total: 0 });
      const provider = new GemStoneCompletionProvider(makeSessionManager(true));

      complete(provider, METHOD, 's');

      const lines = vi.mocked(logInfo).mock.calls.map(([line]) => line);
      expect(lines).toContainEqual(expect.stringContaining('instance variables of'));
      expect(lines).toContainEqual(expect.stringContaining('methods of'));
    });

    it('returns empty when getAllClassNames throws', () => {
      mockGetAllClassNames.mockImplementation(() => {
        throw new Error('GCI error');
      });
      const provider = new GemStoneCompletionProvider(makeSessionManager(true));
      const result = complete(provider, FILE, 'A');

      expect(result).toEqual([]);
    });

    it('still offers method names when the instance variables cannot be read', () => {
      mockGetAllClassNames.mockReturnValue([
        { dictIndex: 1, dictName: 'Globals', className: 'Array' },
      ]);
      mockGetInstVarNames.mockImplementation(() => {
        throw new Error('GCI error');
      });
      mockGetAllSelectors.mockReturnValue(['size']);
      const provider = new GemStoneCompletionProvider(makeSessionManager(true));
      const result = complete(provider, METHOD, 's');

      const fieldItems = result.filter((i) => i.kind === CompletionItemKind.Field);
      const methodItems = result.filter((i) => i.kind === CompletionItemKind.Method);
      expect(fieldItems).toHaveLength(0);
      expect(methodItems).toHaveLength(1);
    });

    it("still offers instance variables when the class's methods cannot be read", () => {
      mockGetAllClassNames.mockReturnValue([
        { dictIndex: 1, dictName: 'Globals', className: 'Array' },
      ]);
      mockGetInstVarNames.mockReturnValue(['x']);
      mockGetAllSelectors.mockImplementation(() => {
        throw new Error('GCI error');
      });
      const provider = new GemStoneCompletionProvider(makeSessionManager(true));
      const result = complete(provider, METHOD, 'x');

      const fieldItems = result.filter((i) => i.kind === CompletionItemKind.Field);
      const methodItems = result.filter((i) => i.kind === CompletionItemKind.Method);
      expect(fieldItems).toHaveLength(1);
      expect(methodItems).toHaveLength(0);
    });
  });

  describe('URI parsing', () => {
    it('extracts class name from gemstone:// URI', () => {
      mockGetAllClassNames.mockReturnValue([]);
      mockGetInstVarNames.mockReturnValue(['x']);
      const provider = new GemStoneCompletionProvider(makeSessionManager(true));
      complete(provider, 'gemstone://1/Globals/MyClass/instance/accessing/foo', 'x');

      expect(mockGetInstVarNames).toHaveBeenCalledWith(expect.anything(), 'MyClass');
    });

    it('decodes percent-encoded class names', () => {
      mockGetAllClassNames.mockReturnValue([]);
      mockGetInstVarNames.mockReturnValue([]);
      const provider = new GemStoneCompletionProvider(makeSessionManager(true));
      complete(provider, 'gemstone://1/My%20Dict/My%20Class/instance/cat/sel', 'x');

      expect(mockGetInstVarNames).toHaveBeenCalledWith(expect.anything(), 'My Class');
    });

    it('handles definition URIs without class context methods', () => {
      mockGetAllClassNames.mockReturnValue([]);
      mockGetInstVarNames.mockReturnValue(['x']);
      const provider = new GemStoneCompletionProvider(makeSessionManager(true));
      complete(provider, 'gemstone://1/Globals/Array/definition', 'x');

      // Should still extract "Array" as class name
      expect(mockGetInstVarNames).toHaveBeenCalledWith(expect.anything(), 'Array');
    });
  });
});

// The caches are only correct while the image they were read from is, and the
// stone announces nothing. invalidateCache had exactly one caller in the whole client
// — the palette-only "Refresh Browser" command, named after a browser Jasper no longer
// uses — so nothing an Explorer surface could reach ever cleared them: compile a new
// method, press Refresh GemStone Explorer, and completion kept serving whatever it
// fetched on the session's first request.
describe('when the cached answers stop being true', () => {
  // These describes sit outside the file's main one, so its mock reset does not reach
  // them: without this, query calls accumulate across tests and the counts below are
  // whatever ran before them.
  beforeEach(resetQueries);

  // A capital word asks for the names, a lowercase one for the methods.
  const ask = (provider: GemStoneCompletionProvider) => {
    complete(provider, METHOD, 'A');
    complete(provider, METHOD, 's');
  };

  function primed(selectedId = 1) {
    const sessions = makeSessions(true, selectedId);
    const provider = new GemStoneCompletionProvider(sessions.manager);
    mockGetAllSelectors.mockReturnValue(['size']);
    mockGetInstVarNames.mockReturnValue(['contents']);
    mockGetAllClassNames.mockReturnValue([
      { className: 'Array', dictName: 'Globals', dictIndex: 1 },
    ]);
    ask(provider);
    // Everything is cached now, so a second request must not reach the stone at all.
    mockGetAllSelectors.mockClear();
    mockGetInstVarNames.mockClear();
    mockGetAllClassNames.mockClear();
    ask(provider);
    expect(mockGetAllSelectors).not.toHaveBeenCalled();
    expect(mockGetAllClassNames).not.toHaveBeenCalled();
    return { provider, sessions };
  }

  it('caches, so the assertions below are about invalidation and not about misses', () => {
    primed();
  });

  it('refetches one class after a compile, without dropping the name list', () => {
    const { provider } = primed();

    provider.invalidateForCompiledUri(Uri.parse('gemstone://1/Globals/Array/instance/x/y'));
    ask(provider);

    // The compiled class is re-read…
    expect(mockGetAllSelectors).toHaveBeenCalledTimes(1);
    expect(mockGetInstVarNames).toHaveBeenCalledTimes(1);
    // …and the image-wide name list, much the most expensive to refetch, is not.
    expect(mockGetAllClassNames).not.toHaveBeenCalled();
  });

  it('also drops the name list when a class DEFINITION was compiled', () => {
    const { provider } = primed();

    provider.invalidateForCompiledUri(Uri.parse('gemstone://1/Globals/Array/definition'), true);
    ask(provider);

    // A definition compile can introduce a name the list has never seen.
    expect(mockGetAllClassNames).toHaveBeenCalledTimes(1);
  });

  // The URI carries the session it belongs to in its authority, and that is the session
  // whose entry goes: with two sessions open the compile can land on the one that is NOT
  // selected, and clearing the selected session's entry instead would leave the stale
  // entry sitting in the cache behind a cache that had visibly been cleared.
  it("drops the compiled session's class, not the selected session's", () => {
    const { provider } = primed(2);

    provider.invalidateForCompiledUri(Uri.parse('gemstone://1/Globals/Array/instance/x/y'));
    ask(provider);

    // Session 2's Array was never stale, so it is still served from the cache.
    expect(mockGetAllSelectors).not.toHaveBeenCalled();
    expect(mockGetInstVarNames).not.toHaveBeenCalled();
  });

  it('leaves another class alone when one class is compiled', () => {
    const { provider } = primed();

    provider.invalidateForCompiledUri(Uri.parse('gemstone://1/Globals/Other/instance/x/y'));
    ask(provider);

    expect(mockGetAllSelectors).not.toHaveBeenCalled();
  });

  it('clears everything when the selected session changes', () => {
    const { provider, sessions } = primed();

    sessions.fireSelectionChanged();
    ask(provider);

    expect(mockGetAllClassNames).toHaveBeenCalledTimes(1);
    expect(mockGetAllSelectors).toHaveBeenCalledTimes(1);
  });

  // Also the only bound on how much these maps hold: there is no LRU and no TTL, so a
  // long session otherwise accumulated a selector array per class ever browsed.
  it('clears everything when a session is removed', () => {
    const { provider, sessions } = primed();

    sessions.fireSessionRemoved();
    ask(provider);

    expect(mockGetAllClassNames).toHaveBeenCalledTimes(1);
    expect(mockGetAllSelectors).toHaveBeenCalledTimes(1);
  });
});

// The hover and Go to Definition read class names from this list, so a hover over a capital
// word no longer reads every class name in the image each time.
describe('the class list the hover and Go to Definition read', () => {
  beforeEach(resetQueries);

  const session = (id: number) =>
    fakeActiveSession({
      id,
      gci: {},
      handle: `h${id}`,
      login: { label: 'T' },
      stoneVersion: '3.7.2',
    });
  const ARRAY_TWICE = [
    { className: 'Array', dictName: 'Globals', dictIndex: 1 },
    { className: 'Array', dictName: 'UserGlobals', dictIndex: 2 },
  ];

  it('gives every class in every dictionary it is in, reading the stone once', () => {
    const provider = new GemStoneCompletionProvider(makeSessionManager(true));
    mockGetAllClassNames.mockReturnValue(ARRAY_TWICE);

    provider.classNameEntries(session(1));

    expect(provider.classNameEntries(session(1))).toEqual(ARRAY_TWICE);
    expect(mockGetAllClassNames).toHaveBeenCalledTimes(1);
  });

  it('is the list completion already read', () => {
    const provider = new GemStoneCompletionProvider(makeSessionManager(true));
    mockGetAllClassNames.mockReturnValue(ARRAY_TWICE);
    complete(provider, METHOD, 'A');

    expect(provider.classNameEntries(session(1))).toEqual(ARRAY_TWICE);
    expect(mockGetAllClassNames).toHaveBeenCalledTimes(1);
  });

  it("reads each session's own list", () => {
    const provider = new GemStoneCompletionProvider(makeSessionManager(true));
    provider.classNameEntries(session(1));

    provider.classNameEntries(session(2));

    expect(mockGetAllClassNames.mock.calls.map(([s]) => s.id)).toEqual([1, 2]);
  });

  it('reads the list again once class names may have changed', () => {
    const provider = new GemStoneCompletionProvider(makeSessionManager(true));
    provider.classNameEntries(session(1));

    provider.invalidateNames();
    mockGetAllClassNames.mockReturnValue(ARRAY_TWICE);

    expect(provider.classNameEntries(session(1))).toEqual(ARRAY_TWICE);
    expect(mockGetAllClassNames).toHaveBeenCalledTimes(2);
  });

  // A hover over a capital word must not raise the busy notice while a run holds the session.
  it('reads the class list quietly', () => {
    const provider = new GemStoneCompletionProvider(makeSessionManager(true));
    const quietly: boolean[] = [];
    mockGetAllClassNames.mockImplementation(() => {
      quietly.push(quiet.on);
      return ARRAY_TWICE;
    });

    provider.classNameEntries(session(1));

    expect(quietly).toEqual([true]);
  });

  it('gives every class even when the dictionary or global names cannot be read', () => {
    const provider = new GemStoneCompletionProvider(makeSessionManager(true));
    mockGetAllClassNames.mockReturnValue(ARRAY_TWICE);
    mockGetAllGlobalNames.mockImplementation(() => {
      throw new Error('A global could not be read');
    });

    expect(provider.classNameEntries(session(1))).toEqual(ARRAY_TWICE);
  });

  it('reads the class names once for both itself and completion', () => {
    const provider = new GemStoneCompletionProvider(makeSessionManager(true));
    mockGetAllClassNames.mockReturnValue(ARRAY_TWICE);
    provider.classNameEntries(session(1));

    complete(provider, METHOD, 'A');

    expect(mockGetAllClassNames).toHaveBeenCalledTimes(1);
  });

  it('says nothing in the GCI output when the names cannot be read, since nobody was completing', () => {
    const provider = new GemStoneCompletionProvider(makeSessionManager(true));
    vi.mocked(logInfo).mockClear();
    mockGetAllClassNames.mockImplementation(() => {
      throw new Error('Session is busy');
    });

    provider.classNameEntries(session(1));

    expect(logInfo).not.toHaveBeenCalled();
  });

  it('gives no classes, and keeps nothing, when the names cannot be read', () => {
    const provider = new GemStoneCompletionProvider(makeSessionManager(true));
    mockGetAllClassNames.mockImplementationOnce(() => {
      throw new Error('The connection to the gem was lost');
    });

    expect(provider.classNameEntries(session(1))).toEqual([]);
    mockGetAllClassNames.mockReturnValue(ARRAY_TWICE);
    expect(provider.classNameEntries(session(1))).toEqual(ARRAY_TWICE);
  });
});

// provideCompletionItems is synchronous, so the FIRST request for a class paid
// getAllSelectors and getInstVarNames inline, on the keystroke. Selecting a class in
// the Explorer is the strongest signal its methods are about to be read, so the fetch
// moves there — off the gesture, and debounced so clicking through classes does not
// fire one per row passed through.
describe('warming a class ahead of the first request', () => {
  // These describes sit outside the file's main one, so its mock reset does not reach
  // them: without this, query calls accumulate across tests and the counts below are
  // whatever ran before them.
  beforeEach(resetQueries);

  beforeEach(() => {
    vi.useFakeTimers();
  });
  // In afterEach, not at the end of each test: a failing assertion would otherwise skip
  // the restore and leave the clock faked for whatever ran next — and within-file order
  // is shuffled (sequence.shuffle in vitest.config.ts), so WHICH describe inherited it
  // would be a per-seed lottery. useRealTimers rather than clearAllTimers, which drains
  // the pending queue but leaves the fake clock installed: it uninstalls the clock and
  // discards the queue with it, so a prime still pending cannot fire inside another test
  // — which it did, and the shuffling made it look intermittent.
  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not touch the stone on the selection itself', () => {
    const provider = new GemStoneCompletionProvider(makeSessionManager(true));

    provider.primeClass(1, 'Array');

    expect(mockGetAllSelectors).not.toHaveBeenCalled();
    expect(mockGetInstVarNames).not.toHaveBeenCalled();
  });

  it('fetches once the selection settles', () => {
    const provider = new GemStoneCompletionProvider(makeSessionManager(true));

    provider.primeClass(1, 'Array');
    vi.runAllTimers();

    expect(mockGetAllSelectors).toHaveBeenCalledWith(expect.anything(), 'Array');
    expect(mockGetInstVarNames).toHaveBeenCalledWith(expect.anything(), 'Array');
  });

  it('fetches only the class landed on when several are clicked through', () => {
    const provider = new GemStoneCompletionProvider(makeSessionManager(true));

    provider.primeClass(1, 'First');
    provider.primeClass(1, 'Second');
    provider.primeClass(1, 'Third');
    vi.runAllTimers();

    expect(mockGetAllSelectors).toHaveBeenCalledTimes(1);
    expect(mockGetAllSelectors).toHaveBeenCalledWith(expect.anything(), 'Third');
  });

  it('makes the first real request free, which is the point', () => {
    const provider = new GemStoneCompletionProvider(makeSessionManager(true));
    mockGetAllSelectors.mockReturnValue(['size']);

    provider.primeClass(1, 'Array');
    vi.runAllTimers();
    mockGetAllSelectors.mockClear();
    complete(provider, 'gemstone://1/Globals/Array/instance/a/size', 's');

    expect(mockGetAllSelectors).not.toHaveBeenCalled();
  });

  // The prime is a quarter-second behind the gesture, so the selection can have moved
  // to another session by the time it fires. It warms the session the class was
  // selected in, which is the one whose completions the user is about to ask for.
  it('warms the session it was handed, not whichever is selected when it fires', () => {
    const sessions = makeSessions(true, 1);
    const provider = new GemStoneCompletionProvider(sessions.manager);

    provider.primeClass(7, 'Array');
    vi.runAllTimers();

    expect(mockGetAllSelectors).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }), 'Array');
    expect(mockGetInstVarNames).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }), 'Array');
  });

  it('does nothing for a session that went away while the prime waited', () => {
    const sessions = makeSessions(false);
    const provider = new GemStoneCompletionProvider(sessions.manager);

    provider.primeClass(7, 'Array');
    vi.runAllTimers();

    expect(mockGetAllSelectors).not.toHaveBeenCalled();
  });

  it('drops a prime that has not fired yet when disposed', () => {
    const provider = new GemStoneCompletionProvider(makeSessionManager(true));

    provider.primeClass(1, 'Array');
    provider.dispose();
    vi.runAllTimers();

    expect(mockGetAllSelectors).not.toHaveBeenCalled();
  });
});

describe('with autocomplete turned off in settings', () => {
  const METHOD_URI = 'gemstone://1/Globals/Array/instance/accessing/size';

  beforeEach(() => {
    resetQueries();
    mockGetAllClassNames.mockReturnValue([
      { dictIndex: 1, dictName: 'Globals', className: 'Array' },
    ]);
    mockGetInstVarNames.mockReturnValue(['tally']);
    mockGetAllSelectors.mockReturnValue(['size']);
    __setConfig('gemstone', 'autoCompletion.enabled', false);
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    __resetConfig();
  });

  it('offers no suggestions and asks the stone nothing', () => {
    const provider = new GemStoneCompletionProvider(makeSessionManager(true));

    expect(complete(provider, METHOD_URI, '')).toEqual([]);
    expect(complete(provider, METHOD_URI, 'A')).toEqual([]);
    expect(complete(provider, METHOD_URI, 'si')).toEqual([]);
    expect(mockGetAllClassNames).not.toHaveBeenCalled();
    expect(mockGetSelectorsStartingWith).not.toHaveBeenCalled();
    expect(mockGetInstVarNames).not.toHaveBeenCalled();
    expect(mockGetAllSelectors).not.toHaveBeenCalled();
  });

  it('does not warm a selected class in the background', () => {
    const provider = new GemStoneCompletionProvider(makeSessionManager(true));

    provider.primeClass(1, 'Array');
    vi.runAllTimers();

    expect(mockGetInstVarNames).not.toHaveBeenCalled();
    expect(mockGetAllSelectors).not.toHaveBeenCalled();
  });

  it('cancels a warm-up already waiting when the setting is turned off', () => {
    __setConfig('gemstone', 'autoCompletion.enabled', true);
    const provider = new GemStoneCompletionProvider(makeSessionManager(true));
    provider.primeClass(1, 'Array');

    __setConfig('gemstone', 'autoCompletion.enabled', false);
    provider.primeClass(1, 'String');
    vi.runAllTimers();

    expect(mockGetAllSelectors).not.toHaveBeenCalled();
  });

  it('offers suggestions again as soon as the setting is turned back on', () => {
    const provider = new GemStoneCompletionProvider(makeSessionManager(true));
    expect(complete(provider, METHOD_URI, 'A')).toEqual([]);

    __setConfig('gemstone', 'autoCompletion.enabled', true);

    expect(complete(provider, METHOD_URI, 'A').map((i) => i.label)).toContain('Array');
    expect(complete(provider, METHOD_URI, 's').map((i) => i.label)).toContain('size');
  });
});

describe('what a word offers, by its first letter', () => {
  beforeEach(resetQueries);

  const WORKSPACE = 'untitled:Workspace';
  const labels = (items: vscode.CompletionItem[]) => items.map((i) => i.label);

  function withNames() {
    mockGetAllClassNames.mockReturnValue([
      { dictIndex: 1, dictName: 'Globals', className: 'DemoCompany' },
      { dictIndex: 1, dictName: 'Globals', className: 'UserProfile' },
    ]);
    mockGetDictionaryNames.mockReturnValue(['UserGlobals', 'Globals']);
    mockGetAllGlobalNames.mockReturnValue([
      { dictIndex: 1, dictName: 'UserGlobals', name: 'UserGlobals', className: 'SymbolDictionary' },
      { dictIndex: 1, dictName: 'Globals', name: 'Transcript', className: 'TranscriptStream' },
    ]);
    return new GemStoneCompletionProvider(makeSessionManager(true));
  }

  it('offers classes, symbol-list dictionaries and other globals for a capital, each once', () => {
    const items = complete(withNames(), WORKSPACE, '');

    expect(labels(items)).toEqual([
      'DemoCompany',
      'UserProfile',
      'UserGlobals',
      'Globals',
      'Transcript',
    ]);
    const kind = (label: string) => items.find((i) => i.label === label)?.kind;
    expect(kind('UserProfile')).toBe(CompletionItemKind.Class);
    expect(kind('UserGlobals')).toBe(CompletionItemKind.Module);
    expect(kind('Transcript')).toBe(CompletionItemKind.Variable);
    expect(items.find((i) => i.label === 'Transcript')?.detail).toBe('Globals');
  });

  it('offers only names that start with the word, letter for letter', () => {
    const provider = withNames();

    expect(labels(complete(provider, WORKSPACE, 'User'))).toEqual(['UserProfile', 'UserGlobals']);
    expect(labels(complete(provider, WORKSPACE, 'Glo'))).toEqual(['Globals']);
    expect(labels(complete(provider, WORKSPACE, 'Pro'))).toEqual([]);
    expect(labels(complete(provider, WORKSPACE, 'user'))).toEqual([]);
  });

  it('offers no method names for a capital', () => {
    complete(withNames(), WORKSPACE, 'User');

    expect(mockGetSelectorsStartingWith).not.toHaveBeenCalled();
  });

  it('offers method names, and no globals, for a lowercase word', () => {
    mockGetSelectorsStartingWith.mockReturnValue({ selectors: ['allInstances'], total: 1 });

    const items = complete(withNames(), WORKSPACE, 'x allInst');

    expect(labels(items)).toEqual(['allInstances']);
    expect(mockGetSelectorsStartingWith).toHaveBeenCalledWith(
      expect.anything(),
      'allInst',
      SELECTOR_PREFIX_LIMIT,
    );
  });

  it("offers a class's class-side methods after its name", () => {
    mockGetAllSelectors.mockReturnValue(['allInstances', 'fastAllInstances', 'new']);

    const items = complete(withNames(), WORKSPACE, 'DemoCompany allInst');

    expect(labels(items)).toEqual(['allInstances']);
    expect(mockGetAllSelectors).toHaveBeenCalledWith(expect.anything(), 'DemoCompany class');
    expect(mockGetSelectorsStartingWith).not.toHaveBeenCalled();
  });

  it('offers method names from the whole image after a global or a number', () => {
    const provider = withNames();
    complete(provider, WORKSPACE, 'Transcript sho');
    complete(provider, WORKSPACE, '3 print');

    expect(mockGetSelectorsStartingWith.mock.calls.map(([, prefix]) => prefix)).toEqual([
      'sho',
      'print',
    ]);
    expect(mockGetAllSelectors).not.toHaveBeenCalled();
  });

  it("draws each kind of name with the icon the Symbol Guide's Objects section gives it", () => {
    const ICON_OF_KIND: Record<number, string> = {
      [CompletionItemKind.Class]: 'symbol-class',
      // VS Code draws the Module kind as the same `{}` as symbol-namespace.
      [CompletionItemKind.Module]: 'symbol-namespace',
      [CompletionItemKind.Variable]: 'symbol-variable',
      [CompletionItemKind.Method]: 'symbol-method',
      [CompletionItemKind.Field]: 'symbol-field',
    };
    mockGetInstVarNames.mockReturnValue(['size']);
    mockGetSelectorsStartingWith.mockReturnValue({ selectors: ['sqrt'], total: 1 });
    const provider = withNames();
    const kinds = new Set(
      [...complete(provider, WORKSPACE, ''), ...complete(provider, METHOD, 's')].map((i) => i.kind),
    );

    const listed = symbolArea('objects').entries.map((e) => e.icon);
    expect(kinds.size).toBe(5);
    for (const k of kinds) expect(listed, String(k)).toContain(ICON_OF_KIND[k!]);
  });

  it('is asked again on every keystroke, so VS Code never narrows a list by its own rules', () => {
    const provider = withNames();

    expect(completionList(provider, WORKSPACE, '').isIncomplete).toBe(true);
    expect(completionList(provider, WORKSPACE, 'User').isIncomplete).toBe(true);
    expect(completionList(provider, WORKSPACE, 'DemoCompany new').isIncomplete).toBe(true);
    expect(completionList(provider, WORKSPACE, 'al').isIncomplete).toBe(true);
  });

  it('asks the stone again for a longer word when the answer for a shorter one was cut off', () => {
    const provider = withNames();
    mockGetSelectorsStartingWith.mockReturnValueOnce({ selectors: ['at:'], total: 5000 });
    complete(provider, WORKSPACE, 'a');

    mockGetSelectorsStartingWith.mockReturnValueOnce({ selectors: ['allInstances'], total: 1 });
    expect(labels(complete(provider, WORKSPACE, 'al'))).toEqual(['allInstances']);
    expect(mockGetSelectorsStartingWith).toHaveBeenCalledTimes(2);
  });

  it('answers a longer word from a whole answer for a shorter one, without asking the stone', () => {
    const provider = withNames();
    mockGetSelectorsStartingWith.mockReturnValue({
      selectors: ['allInstances', 'alsoThis'],
      total: 2,
    });
    complete(provider, WORKSPACE, 'al');

    const items = complete(provider, WORKSPACE, 'all');

    expect(labels(items)).toEqual(['allInstances']);
    expect(mockGetSelectorsStartingWith).toHaveBeenCalledTimes(1);
  });

  it('offers the names when nothing is typed, and asks again once a letter is', () => {
    const list = completionList(withNames(), WORKSPACE, '');

    expect(labels(list.items)).toContain('UserGlobals');
    expect(list.isIncomplete).toBe(true);
  });

  it('offers nothing for a number, and asks the stone nothing', () => {
    expect(complete(withNames(), WORKSPACE, '3')).toEqual([]);
    expect(mockGetSelectorsStartingWith).not.toHaveBeenCalled();
  });

  describe('with nothing typed after a word', () => {
    it("offers a method editor's own instance variables and methods, and no names", () => {
      mockGetInstVarNames.mockReturnValue(['size']);
      mockGetAllSelectors.mockReturnValue(['sort']);

      const items = complete(withNames(), METHOD, 'self ');

      expect(labels(items)).toEqual(['size', 'sort']);
      expect(mockGetSelectorsStartingWith).not.toHaveBeenCalled();
    });

    it('offers nothing in a Workspace, where there is no class of its own', () => {
      expect(complete(withNames(), WORKSPACE, 'anArray ')).toEqual([]);
      expect(mockGetSelectorsStartingWith).not.toHaveBeenCalled();
    });

    it('still offers names at the start of an argument', () => {
      expect(labels(complete(withNames(), WORKSPACE, 'x at: '))).toContain('UserGlobals');
    });
  });

  it("leaves the cached methods of a method's own class as they were built", () => {
    mockGetAllSelectors.mockReturnValue(['sort']);
    const provider = withNames();
    mockGetSelectorsStartingWith.mockReturnValue({ selectors: [], total: 0 });
    complete(provider, METHOD, 's');

    expect(complete(provider, METHOD, 'self ')[0].sortText).toBeUndefined();
  });

  it("lists a method's own class first in a method editor, and each name once", () => {
    mockGetInstVarNames.mockReturnValue(['size']);
    mockGetAllSelectors.mockReturnValue(['sort']);
    mockGetSelectorsStartingWith.mockReturnValue({ selectors: ['size', 'sort', 'sqrt'], total: 3 });

    const items = complete(withNames(), METHOD, 's');

    expect(labels(items)).toEqual(['size', 'sort', 'sqrt']);
    expect(items.map((i) => i.sortText)).toEqual(['0size', '0sort', '1sqrt']);
  });

  it('asks the stone again for method names after a method is compiled', () => {
    const provider = withNames();
    complete(provider, WORKSPACE, 'al');

    provider.invalidateForCompiledUri(Uri.parse('gemstone://1/Globals/Array/instance/x/y'));
    complete(provider, WORKSPACE, 'al');

    expect(mockGetSelectorsStartingWith).toHaveBeenCalledTimes(2);
  });

  it('reads the names again after a commit or abort', () => {
    const provider = withNames();
    complete(provider, WORKSPACE, 'U');

    provider.invalidateNames();
    complete(provider, WORKSPACE, 'U');

    expect(mockGetAllGlobalNames).toHaveBeenCalledTimes(2);
  });

  it('does not keep an answer the stone refused', () => {
    const provider = withNames();
    mockGetAllGlobalNames.mockImplementationOnce(() => {
      throw new Error('busy');
    });
    expect(complete(provider, WORKSPACE, 'T')).toEqual([]);

    expect(labels(complete(provider, WORKSPACE, 'T'))).toContain('Transcript');
  });
});

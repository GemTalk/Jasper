import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

vi.mock('../browserQueries', async (importOriginal) => ({
  isBusyRefusal: (await importOriginal<typeof import('../browserQueries')>()).isBusyRefusal,
  implementorsOf: vi.fn(() => []),
  getAllClassNames: vi.fn(() => []),
  quietly: vi.fn((query: () => unknown) => query()),
}));

import { Position, Range, Location, Uri, __setConfig, __resetConfig } from '../__mocks__/vscode';
import type * as vscode from 'vscode';
import { GemStoneDefinitionProvider } from '../gemstoneDefinitionProvider';
import { SelectorResolver } from '../selectorProviders';
import { SessionManager } from '../sessionManager';
import { implementorsOf, getAllClassNames, quietly } from '../browserQueries';
import { fakeActiveSession } from './fakeActiveSession';
import { GCI_ERR_OP_IN_PROGRESS } from '../gciConstants';

// Cast mock Position to vscode.Position to satisfy type checker
const pos = (line: number, char: number) => new Position(line, char) as unknown as vscode.Position;

const mockImplementorsOf = vi.mocked(implementorsOf);
const mockGetAllClassNames = vi.mocked(getAllClassNames);

const fakeSession = (id: number) =>
  fakeActiveSession({ id, gci: {}, handle: {}, login: { label: 'Test' }, stoneVersion: '3.7.2' });

// Session 1 is selected; `others` are logged in alongside it.
function makeSessionManager(hasSession: boolean, others: number[] = []) {
  const selected = hasSession ? fakeSession(1) : undefined;
  const sessions = [...(selected ? [selected] : []), ...others.map(fakeSession)];
  return {
    getSelectedSession: vi.fn(() => selected),
    getSessions: vi.fn(() => sessions),
    onDidChangeSelection: vi.fn(() => ({ dispose: () => {} })),
  } as unknown as SessionManager;
}

function makeDocument(text: string, uri = 'gemstone://1/Globals/Array/instance/accessing/size') {
  const lines = text.split('\n');
  return {
    uri: Uri.parse(uri),
    getText(range?: Range) {
      if (!range) return text;
      return lines[range.start.line].substring(range.start.character, range.end.character);
    },
    getWordRangeAtPosition(pos: Position) {
      const line = lines[pos.line] || '';
      // Simple word extraction: find word boundaries around position
      let start = pos.character;
      let end = pos.character;
      while (start > 0 && /\w/.test(line[start - 1])) start--;
      while (end < line.length && /\w/.test(line[end])) end++;
      if (start === end) return undefined;
      return new Range(new Position(pos.line, start), new Position(pos.line, end));
    },
  } as unknown as vscode.TextDocument;
}

describe('GemStoneDefinitionProvider', () => {
  beforeEach(() => {
    __resetConfig();
    mockImplementorsOf.mockReset();
    mockGetAllClassNames.mockReset();
    vi.mocked(quietly).mockClear();
    mockImplementorsOf.mockReturnValue([]);
    mockGetAllClassNames.mockReturnValue([]);
  });

  describe('with no session', () => {
    it('returns empty when no session selected', async () => {
      const provider = new GemStoneDefinitionProvider(makeSessionManager(false));
      const doc = makeDocument('self size');
      const results = await provider.provideDefinition(doc, pos(0, 5));
      expect(results).toEqual([]);
    });
  });

  describe('which session answers', () => {
    const resolver: SelectorResolver = { getSelector: vi.fn(async () => 'size') };

    it('asks the session a stone method was opened from, not the selected one', async () => {
      const provider = new GemStoneDefinitionProvider(makeSessionManager(true, [2]), resolver);
      const doc = makeDocument('self size', 'gemstone://2/Globals/Array/instance/accessing/size');

      await provider.provideDefinition(doc, pos(0, 5));

      expect(mockImplementorsOf).toHaveBeenCalled();
      expect(mockImplementorsOf.mock.calls.every(([s]) => s.id === 2)).toBe(true);
    });

    it('answers nothing for a stone method whose session has logged out', async () => {
      const provider = new GemStoneDefinitionProvider(makeSessionManager(true), resolver);
      const doc = makeDocument('self size', 'gemstone://2/Globals/Array/instance/accessing/size');

      expect(await provider.provideDefinition(doc, pos(0, 5))).toEqual([]);
      expect(mockImplementorsOf).not.toHaveBeenCalled();
    });

    it('asks the selected session from a file on disk', async () => {
      const provider = new GemStoneDefinitionProvider(makeSessionManager(true, [2]), resolver);
      const doc = makeDocument('self size', 'file:///project/kernel.gs');

      await provider.provideDefinition(doc, pos(0, 5));

      expect(mockImplementorsOf.mock.calls.every(([s]) => s.id === 1)).toBe(true);
    });
  });

  describe('selector resolution', () => {
    it('queries implementors when selector resolver returns a selector', async () => {
      mockImplementorsOf.mockReturnValue([
        {
          dictName: 'Globals',
          className: 'Array',
          isMeta: false,
          selector: 'size',
          category: 'accessing',
          environmentId: 0,
        },
      ]);
      const resolver: SelectorResolver = {
        getSelector: vi.fn(async () => 'size'),
      };
      const provider = new GemStoneDefinitionProvider(makeSessionManager(true), resolver);
      const doc = makeDocument('self size');
      const results = await provider.provideDefinition(doc, pos(0, 5));

      expect(mockImplementorsOf).toHaveBeenCalledWith(
        expect.objectContaining({ id: 1 }),
        'size',
        0,
      );
      expect(results).toHaveLength(1);
      expect(results[0]).toBeInstanceOf(Location);
      expect(results[0].uri.scheme).toBe('gemstone');
      expect(results[0].uri.authority).toBe('1');
      expect(results[0].uri.path).toContain('/Array/instance/accessing/size');
    });

    it('returns multiple locations for multiple implementors', async () => {
      mockImplementorsOf.mockReturnValue([
        {
          dictName: 'Globals',
          className: 'Array',
          isMeta: false,
          selector: 'size',
          category: 'accessing',
          environmentId: 0,
        },
        {
          dictName: 'Globals',
          className: 'String',
          isMeta: false,
          selector: 'size',
          category: 'accessing',
          environmentId: 0,
        },
      ]);
      const resolver: SelectorResolver = {
        getSelector: vi.fn(async () => 'size'),
      };
      const provider = new GemStoneDefinitionProvider(makeSessionManager(true), resolver);
      const doc = makeDocument('self size');
      const results = await provider.provideDefinition(doc, pos(0, 5));

      expect(results).toHaveLength(2);
      expect(results[0].uri.path).toContain('/Array/');
      expect(results[1].uri.path).toContain('/String/');
    });

    it('builds class-side URI for isMeta results', async () => {
      mockImplementorsOf.mockReturnValue([
        {
          dictName: 'Globals',
          className: 'Array',
          isMeta: true,
          selector: 'new',
          category: 'creation',
          environmentId: 0,
        },
      ]);
      const resolver: SelectorResolver = {
        getSelector: vi.fn(async () => 'new'),
      };
      const provider = new GemStoneDefinitionProvider(makeSessionManager(true), resolver);
      const doc = makeDocument('Array new');
      const results = await provider.provideDefinition(doc, pos(0, 6));

      expect(results[0].uri.path).toContain('/class/creation/new');
    });

    it('sweeps environments 0..maxEnvironment rather than asking the ceiling alone', async () => {
      // maxEnvironment is a CEILING. Asking environment 3 alone answered nothing for every
      // selector -- almost nothing is compiled above 0 -- so F12 did nothing at all whenever
      // the setting was raised.
      __setConfig('gemstone', 'maxEnvironment', 3);
      const resolver: SelectorResolver = {
        getSelector: vi.fn(async () => 'size'),
      };
      const provider = new GemStoneDefinitionProvider(makeSessionManager(true), resolver);
      const doc = makeDocument('self size');
      await provider.provideDefinition(doc, pos(0, 5));

      expect(mockImplementorsOf.mock.calls.map((c) => c[2])).toEqual([0, 1, 2, 3]);
    });

    it('opens an implementor found above environment 0 in that environment', async () => {
      // The row carries the environment it was found in; without it the location points at
      // the environment-0 method of the same name, or at nothing.
      __setConfig('gemstone', 'maxEnvironment', 1);
      mockImplementorsOf.mockImplementation((_session, _selector, env) =>
        env === 1
          ? [
              {
                dictName: 'Globals',
                className: 'Array',
                isMeta: false,
                selector: 'size',
                category: 'accessing',
                environmentId: 1,
              },
            ]
          : [],
      );
      const resolver: SelectorResolver = {
        getSelector: vi.fn(async () => 'size'),
      };
      const provider = new GemStoneDefinitionProvider(makeSessionManager(true), resolver);
      const doc = makeDocument('self size');
      const results = await provider.provideDefinition(doc, pos(0, 5));

      expect(results).toHaveLength(1);
      expect(results[0].uri.query).toBe('env=1');
    });

    it('handles selector resolver throwing', async () => {
      const resolver: SelectorResolver = {
        getSelector: vi.fn(async () => {
          throw new Error('LSP not ready');
        }),
      };
      mockGetAllClassNames.mockReturnValue([]);
      const provider = new GemStoneDefinitionProvider(makeSessionManager(true), resolver);
      const doc = makeDocument('foo');
      const results = await provider.provideDefinition(doc, pos(0, 0));

      // Should not throw, falls through to class name check
      expect(results).toEqual([]);
    });

    it("asks the stone for a selector's implementors once, however often it is followed", async () => {
      mockImplementorsOf.mockReturnValue([
        {
          dictName: 'Globals',
          className: 'Array',
          isMeta: false,
          selector: 'size',
          category: 'accessing',
          environmentId: 0,
        },
      ]);
      const resolver: SelectorResolver = { getSelector: vi.fn(async () => 'size') };
      const provider = new GemStoneDefinitionProvider(makeSessionManager(true), resolver);

      await provider.provideDefinition(makeDocument('self size'), pos(0, 5));
      const again = await provider.provideDefinition(makeDocument('self size'), pos(0, 5));

      expect(again.map((l) => l.uri.path)).toEqual(['/Globals/Array/instance/accessing/size']);
      expect(mockImplementorsOf).toHaveBeenCalledTimes(1);
    });

    it('asks again after a busy session turned the lookup away', async () => {
      const actual = await vi.importActual<typeof import('../browserQueries')>('../browserQueries');
      mockImplementorsOf
        .mockImplementationOnce(() => {
          throw new actual.BrowserQueryError('Session is busy', GCI_ERR_OP_IN_PROGRESS);
        })
        .mockReturnValue([
          {
            dictName: 'Globals',
            className: 'Array',
            isMeta: false,
            selector: 'size',
            category: 'accessing',
            environmentId: 0,
          },
        ]);
      const resolver: SelectorResolver = { getSelector: vi.fn(async () => 'size') };
      const provider = new GemStoneDefinitionProvider(makeSessionManager(true), resolver);

      expect(await provider.provideDefinition(makeDocument('self size'), pos(0, 5))).toEqual([]);
      const again = await provider.provideDefinition(makeDocument('self size'), pos(0, 5));

      expect(again).toHaveLength(1);
    });

    it('returns empty when selector has no implementors', async () => {
      mockImplementorsOf.mockReturnValue([]);
      const resolver: SelectorResolver = {
        getSelector: vi.fn(async () => 'nonExistentSelector'),
      };
      const provider = new GemStoneDefinitionProvider(makeSessionManager(true), resolver);
      const doc = makeDocument('self nonExistentSelector');
      const results = await provider.provideDefinition(doc, pos(0, 5));

      expect(results).toEqual([]);
    });
  });

  describe('while a background search holds the session', () => {
    const busy = () => {
      throw new Error('session busy');
    };

    it('keeps the implementors other environments found, and asks quietly', async () => {
      __setConfig('gemstone', 'maxEnvironment', 1);
      mockImplementorsOf.mockImplementation((_session, _selector, env) =>
        env === 1
          ? busy()
          : [
              {
                dictName: 'Globals',
                className: 'Array',
                isMeta: false,
                selector: 'size',
                category: 'accessing',
                environmentId: 0,
              },
            ],
      );
      const provider = new GemStoneDefinitionProvider(makeSessionManager(true), {
        getSelector: vi.fn(async () => 'size'),
      });

      const results = await provider.provideDefinition(makeDocument('self size'), pos(0, 5));

      expect(results).toHaveLength(1);
      expect(quietly).toHaveBeenCalledTimes(2);
    });

    it('answers no class, quietly, instead of failing', async () => {
      mockGetAllClassNames.mockImplementation(busy);
      const provider = new GemStoneDefinitionProvider(makeSessionManager(true), {
        getSelector: vi.fn(async () => null),
      });

      await expect(
        provider.provideDefinition(makeDocument('Array new'), pos(0, 0)),
      ).resolves.toEqual([]);
      expect(quietly).toHaveBeenCalledTimes(1);
    });
  });

  describe('class name fallback', () => {
    it('returns definition URI for uppercase word when no selector found', async () => {
      mockGetAllClassNames.mockReturnValue([
        { dictIndex: 1, dictName: 'Globals', className: 'Array' },
      ]);
      const resolver: SelectorResolver = {
        getSelector: vi.fn(async () => null),
      };
      const provider = new GemStoneDefinitionProvider(makeSessionManager(true), resolver);
      const doc = makeDocument('Array new');
      const results = await provider.provideDefinition(doc, pos(0, 0));

      expect(results).toHaveLength(1);
      expect(results[0].uri.path).toContain('/Array/definition');
    });

    it('takes every dictionary a class is in from the class list it was given, not the stone', async () => {
      const classNameEntries = vi.fn(() => [
        { dictIndex: 1, dictName: 'Globals', className: 'Array' },
        { dictIndex: 2, dictName: 'UserGlobals', className: 'Array' },
        { dictIndex: 2, dictName: 'UserGlobals', className: 'Bag' },
      ]);
      const provider = new GemStoneDefinitionProvider(makeSessionManager(true), undefined, {
        classNames: { classNameEntries },
      });

      const results = await provider.provideDefinition(makeDocument('Array new'), pos(0, 0));

      expect(results.map((r) => r.uri.path)).toEqual([
        '/Globals/Array/definition',
        '/UserGlobals/Array/definition',
      ]);
      expect(classNameEntries).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }));
      expect(mockGetAllClassNames).not.toHaveBeenCalled();
    });

    it('returns multiple locations when class exists in multiple dictionaries', async () => {
      mockGetAllClassNames.mockReturnValue([
        { dictIndex: 1, dictName: 'Globals', className: 'Array' },
        { dictIndex: 2, dictName: 'UserGlobals', className: 'Array' },
      ]);
      const provider = new GemStoneDefinitionProvider(makeSessionManager(true));
      const doc = makeDocument('Array new');
      const results = await provider.provideDefinition(doc, pos(0, 0));

      expect(results).toHaveLength(2);
      expect(results[0].uri.path).toContain('Globals');
      expect(results[1].uri.path).toContain('UserGlobals');
    });

    it('returns empty for lowercase words', async () => {
      const provider = new GemStoneDefinitionProvider(makeSessionManager(true));
      const doc = makeDocument('self size');
      const results = await provider.provideDefinition(doc, pos(0, 0));

      expect(results).toEqual([]);
    });

    it('returns empty when class name not found', async () => {
      mockGetAllClassNames.mockReturnValue([
        { dictIndex: 1, dictName: 'Globals', className: 'Array' },
      ]);
      const provider = new GemStoneDefinitionProvider(makeSessionManager(true));
      const doc = makeDocument('NoSuchClass new');
      const results = await provider.provideDefinition(doc, pos(0, 0));

      expect(results).toEqual([]);
    });

    it('works without a selector resolver', async () => {
      mockGetAllClassNames.mockReturnValue([
        { dictIndex: 1, dictName: 'Globals', className: 'Array' },
      ]);
      const provider = new GemStoneDefinitionProvider(makeSessionManager(true));
      const doc = makeDocument('Array new');
      const results = await provider.provideDefinition(doc, pos(0, 0));

      expect(results).toHaveLength(1);
      expect(results[0].uri.path).toContain('/Array/definition');
    });

    it('encodes special characters in URI', async () => {
      mockGetAllClassNames.mockReturnValue([
        { dictIndex: 1, dictName: 'My Dict', className: 'MyClass' },
      ]);
      const provider = new GemStoneDefinitionProvider(makeSessionManager(true));
      const doc = makeDocument('MyClass new');
      const results = await provider.provideDefinition(doc, pos(0, 0));

      expect(results).toHaveLength(1);
      expect(results[0].uri.toString()).toContain('My%20Dict');
    });
  });
});

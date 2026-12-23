import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

vi.mock('../browserQueries', async (importOriginal) => ({
  isBusyRefusal: (await importOriginal<typeof import('../browserQueries')>()).isBusyRefusal,
  quietly: <T>(query: () => T): T => query(),
  implementorsOf: vi.fn(() => []),
  sendersOf: vi.fn(() => []),
  getAllClassNames: vi.fn(() => []),
}));

import {
  EventEmitter,
  MarkdownString,
  Position,
  Range,
  Uri,
  __resetConfig,
} from '../__mocks__/vscode';
import type * as vscode from 'vscode';
import { getAllClassNames, implementorsOf } from '../browserQueries';
import { ImplementorsCache } from '../implementorsCache';
import { GemStoneHoverProvider } from '../gemstoneHoverProvider';
import { createSelectorLookupProviders } from '../selectorLookupProviders';
import { GemStoneDefinitionProvider } from '../gemstoneDefinitionProvider';
import { SessionManager } from '../sessionManager';
import { fakeActiveSession } from './fakeActiveSession';

const mockImplementorsOf = vi.mocked(implementorsOf);
const ARRAY_SIZE = {
  dictName: 'Globals',
  className: 'Array',
  isMeta: false,
  selector: 'size',
  category: 'accessing',
  environmentId: 0,
};

const session = fakeActiveSession({
  id: 1,
  gci: {},
  handle: {},
  login: { label: 'Test' },
  stoneVersion: '3.7.2',
});
const sessionManager = {
  getSelectedSession: () => session,
  getSessions: () => [session],
} as unknown as SessionManager;
const resolver = { getSelector: async () => 'size' };
const document = {
  uri: Uri.parse('gemstone://1/Globals/Array/instance/accessing/size'),
  getText: () => 'self size',
  getWordRangeAtPosition: () => undefined,
} as unknown as vscode.TextDocument;
const at = new Position(0, 5) as unknown as vscode.Position;
const noClasses = { classNameEntries: () => [] };

describe("a selector's implementors, shared by the hover and Go to Definition", () => {
  beforeEach(() => {
    __resetConfig();
    mockImplementorsOf.mockReset().mockReturnValue([ARRAY_SIZE]);
    vi.mocked(getAllClassNames).mockClear();
  });

  it('asks the stone once when both look at the same selector', async () => {
    const { hover, definition, disposables } = createSelectorLookupProviders(
      sessionManager,
      resolver,
      noClasses,
      new EventEmitter<void>().event,
    );

    await hover.provideHover(document, at);
    const locations = await definition.provideDefinition(document, at);
    disposables.forEach((d) => d.dispose());

    expect(locations.map((l) => l.uri.path)).toEqual(['/Globals/Array/instance/accessing/size']);
    expect(mockImplementorsOf).toHaveBeenCalledTimes(1);
  });

  it('both find a class in the class list they are given, not by reading the stone', async () => {
    const classNameEntries = vi.fn(() => [
      { dictIndex: 1, dictName: 'Globals', className: 'Array' },
    ]);
    const onClass = { getSelector: async () => null };
    const { hover, definition, disposables } = createSelectorLookupProviders(
      sessionManager,
      onClass,
      { classNameEntries },
      new EventEmitter<void>().event,
    );
    const classWord = {
      ...document,
      getText: () => 'Array',
      getWordRangeAtPosition: () => new Range(new Position(0, 0), new Position(0, 5)),
    } as unknown as vscode.TextDocument;

    const shown = await hover.provideHover(classWord, at);
    const locations = await definition.provideDefinition(classWord, at);
    disposables.forEach((d) => d.dispose());

    expect((shown!.contents as unknown as MarkdownString).value).toContain('**Array** *Globals*');
    expect(locations.map((l) => l.uri.path)).toEqual(['/Globals/Array/definition']);
    expect(classNameEntries).toHaveBeenCalledTimes(2);
    expect(getAllClassNames).not.toHaveBeenCalled();
  });

  it('stop listening for method changes once their disposables are disposed', () => {
    const release = vi.fn();
    const listen = vi.fn(() => ({ dispose: release }));
    const { disposables } = createSelectorLookupProviders(
      sessionManager,
      resolver,
      noClasses,
      listen,
    );

    disposables.forEach((d) => d.dispose());

    expect(listen).toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(listen.mock.calls.length);
  });

  it('lists a method once when the stone reports it twice', async () => {
    mockImplementorsOf.mockReturnValue([ARRAY_SIZE, { ...ARRAY_SIZE }]);
    const definition = new GemStoneDefinitionProvider(sessionManager, resolver, {
      implementors: new ImplementorsCache(() => ({ dispose() {} })),
    });

    const locations = await definition.provideDefinition(document, at);

    expect(locations).toHaveLength(1);
  });

  it('stops listening for method changes once disposed', () => {
    const release = vi.fn();
    const implementors = new ImplementorsCache(() => ({ dispose: release }));

    implementors.dispose();

    expect(release).toHaveBeenCalledTimes(1);
  });

  it('leaves a cache it was given to its owner to dispose', () => {
    const release = vi.fn();
    const implementors = new ImplementorsCache(() => ({ dispose: release }));
    const hover = new GemStoneHoverProvider(sessionManager, resolver, () => ({ dispose() {} }), {
      implementors,
    });

    hover.dispose();

    expect(release).not.toHaveBeenCalled();
  });
});

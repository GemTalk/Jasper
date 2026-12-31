import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
import * as vscode from 'vscode';
import { BookmarkStore, CodeBookmark } from '../bookmarkStore';
import { BookmarkTreeProvider } from '../bookmarkView';
import { bookmarkCommands, CommandDeps } from '../bookmarkCommands';
import { forgetBookmarkedObjects, isBookmarkedObject } from '../bookmarkedObjects';
import { buildClassDefinitionUri, buildMethodUri } from '../../gemstoneFileSystemProvider';
import type { ActiveSession } from '../../activeSession';

function memento(initial: Record<string, unknown> = {}): vscode.Memento {
  const store = new Map<string, unknown>(Object.entries(initial));
  return {
    get: <T>(key: string, d?: T) => (store.has(key) ? store.get(key) : d) as T,
    update: async (key: string, value: unknown) => void store.set(key, value),
    keys: () => [...store.keys()],
  };
}

const method: CodeBookmark = {
  kind: 'method',
  dictionary: 'UserGlobals',
  className: 'Account',
  isMeta: false,
  selector: 'deposit:',
};
const klass: CodeBookmark = { kind: 'class', dictionary: 'UserGlobals', className: 'Account' };
const session = { id: 1 } as ActiveSession;
const explorerRow = { row: 'class' };

function setUp(store = new BookmarkStore(memento())) {
  const sessions = {
    getSelectedSession: () => session,
    onDidChangeSelection: new vscode.EventEmitter<number | null>().event,
  };
  const deps = {
    store,
    view: new BookmarkTreeProvider(store, sessions),
    open: {
      session: () => session,
      locate: vi.fn(async () => ({ found: false as const, missing: 'class' as const })),
      openUri: vi.fn(),
      reveal: vi.fn(),
      inspect: vi.fn(),
      inform: vi.fn(),
      fail: vi.fn(),
    },
    explorerBookmarkFor: vi.fn((row: unknown) => (row === explorerRow ? klass : undefined)),
    activeEditorUri: vi.fn((): vscode.Uri | undefined => undefined),
    printLabel: vi.fn(async (): Promise<string> => 'an Account'),
    pin: vi.fn(() => true),
    unpin: vi.fn(),
    pick: vi.fn(),
  } satisfies CommandDeps;
  return { deps, commands: bookmarkCommands(deps) };
}

function methodUri(): vscode.Uri {
  return buildMethodUri({
    kind: 'method',
    sessionId: 1,
    dictName: 'UserGlobals',
    className: 'Account',
    isMeta: false,
    category: 'accounting',
    selector: 'deposit:',
    environmentId: 0,
  });
}

describe('adding a bookmark', () => {
  it('bookmarks the class or method of an Explorer row', async () => {
    const { deps, commands } = setUp();

    await commands['gemstone.bookmarks.add'](explorerRow);

    expect(deps.store.codeBookmarks().bookmarks).toEqual([klass]);
  });

  it('bookmarks the method of the editor it was invoked from', async () => {
    const { deps, commands } = setUp();

    await commands['gemstone.bookmarks.add'](methodUri());

    expect(deps.store.codeBookmarks().bookmarks).toEqual([method]);
  });

  it('bookmarks the method in the active editor when run from the Command Palette', async () => {
    const { deps, commands } = setUp();
    deps.activeEditorUri.mockReturnValue(methodUri());

    await commands['gemstone.bookmarks.add']();

    expect(deps.store.codeBookmarks().bookmarks).toEqual([method]);
  });

  it('bookmarks the class of the definition editor it was invoked from', async () => {
    const { deps, commands } = setUp();

    await commands['gemstone.bookmarks.add'](buildClassDefinitionUri(1, 'UserGlobals', 'Account'));

    expect(deps.store.codeBookmarks().bookmarks).toEqual([klass]);
  });

  it('says what it needs when there is nothing to bookmark', async () => {
    const { deps, commands } = setUp();

    await commands['gemstone.bookmarks.add']();

    expect(deps.open.inform).toHaveBeenCalledWith(
      'Open a method or class definition, or right-click a class or method, to bookmark it.',
    );
  });

  it('reports saved bookmarks it cannot read rather than writing over them', async () => {
    const { deps, commands } = setUp(new BookmarkStore(memento({ 'gemstone.bookmarks': 'oops' })));

    await commands['gemstone.bookmarks.add'](explorerRow);

    expect(deps.open.fail).toHaveBeenCalledWith(
      "Your saved bookmarks can't be read, so Jasper won't change them.",
    );
  });
});

describe('removing a bookmark', () => {
  it('removes a class or method from its row in the Bookmarks view', async () => {
    const { deps, commands } = setUp();
    await deps.store.addCode(method);

    await commands['gemstone.bookmarks.remove']({ kind: 'code', bookmark: method });

    expect(deps.store.codeBookmarks().bookmarks).toEqual([]);
  });

  it('removes a class or method with the filled button on its Explorer row or editor tab', async () => {
    const { deps, commands } = setUp();
    await deps.store.addCode(method);
    vi.mocked(deps.explorerBookmarkFor).mockReturnValue(method);

    await commands['gemstone.bookmarks.removeHere']({ explorerRow: true });

    expect(deps.store.codeBookmarks().bookmarks).toEqual([]);
  });

  it('removes the method a hover link names', async () => {
    const { deps, commands } = setUp();
    await deps.store.addCode(method);

    await commands['gemstone.bookmarks.remove']({ ...method });

    expect(deps.store.codeBookmarks().bookmarks).toEqual([]);
  });

  it('removes the method of the editor it was invoked from', async () => {
    const { deps, commands } = setUp();
    await deps.store.addCode(method);

    await commands['gemstone.bookmarks.remove'](methodUri());

    expect(deps.store.codeBookmarks().bookmarks).toEqual([]);
  });

  it('removes an object bookmark and lets go of its pin', async () => {
    const { deps, commands } = setUp();
    await commands['gemstone.bookmarks.toggleObject']({ session, oop: 5001n, label: 'an Account' });

    await commands['gemstone.bookmarks.remove']({
      kind: 'object',
      bookmark: { sessionId: 1, oop: 5001n, label: 'an Account' },
    });

    expect(deps.store.objectBookmarks(1)).toEqual([]);
    expect(deps.unpin).toHaveBeenCalledWith(session, 5001n);
  });
});

describe('the bookmark button on an Inspector column', () => {
  beforeEach(() => forgetBookmarkedObjects(1));

  const shown = { session, oop: 5001n, label: 'an Account' };

  it('bookmarks the column’s object for this session and pins it so clean-up never releases it', async () => {
    const { deps, commands } = setUp();

    await commands['gemstone.bookmarks.toggleObject'](shown);

    expect(deps.store.objectBookmarks(1)).toEqual([
      { sessionId: 1, oop: 5001n, label: 'an Account' },
    ]);
    expect(deps.pin).toHaveBeenCalledWith(session, 5001n);
    expect(isBookmarkedObject(1, 5001n)).toBe(true);
  });

  it('removes the bookmark when clicked again, and lets go of its pin', async () => {
    const { deps, commands } = setUp();
    await commands['gemstone.bookmarks.toggleObject'](shown);

    await commands['gemstone.bookmarks.toggleObject'](shown);

    expect(deps.store.objectBookmarks(1)).toEqual([]);
    expect(deps.unpin).toHaveBeenCalledWith(session, 5001n);
    expect(isBookmarkedObject(1, 5001n)).toBe(false);
  });

  it('lets go of the pin in the Inspector’s own session, even when another session is selected', async () => {
    const { deps, commands } = setUp();
    const other = { id: 2 } as ActiveSession;
    const inOther = { session: other, oop: 7001n, label: 'a Ledger' };
    await commands['gemstone.bookmarks.toggleObject'](inOther);

    await commands['gemstone.bookmarks.toggleObject'](inOther);

    expect(deps.unpin).toHaveBeenCalledWith(other, 7001n);
    forgetBookmarkedObjects(2);
  });

  it('labels it with the object’s printString', async () => {
    const { deps, commands } = setUp();
    deps.printLabel.mockResolvedValue('anAccount(42)');

    await commands['gemstone.bookmarks.toggleObject'](shown);

    expect(deps.store.objectBookmarks(1)[0].label).toBe('anAccount(42)');
  });

  it('labels it as the Inspector does when the printString can’t be read', async () => {
    const { deps, commands } = setUp();
    deps.printLabel.mockRejectedValue(new Error('busy'));

    await commands['gemstone.bookmarks.toggleObject']({ ...shown, label: 'Inspector label' });

    expect(deps.store.objectBookmarks(1)[0].label).toBe('Inspector label');
  });

  it('ignores a second click while the first is still bookmarking', async () => {
    const { deps, commands } = setUp();

    await Promise.all([
      commands['gemstone.bookmarks.toggleObject'](shown),
      commands['gemstone.bookmarks.toggleObject'](shown),
    ]);

    expect(deps.pin).toHaveBeenCalledOnce();
    expect(deps.store.objectBookmarks(1)).toHaveLength(1);
  });

  it('does not bookmark an object it could not pin, and says why', async () => {
    const { deps, commands } = setUp();
    deps.pin.mockImplementation(() => {
      throw new Error('session gone');
    });

    await commands['gemstone.bookmarks.toggleObject'](shown);

    expect(deps.store.objectBookmarks(1)).toEqual([]);
    expect(deps.open.fail).toHaveBeenCalledWith("Couldn't bookmark an Account: session gone");
  });

  it('never lets go of a pin it did not take, as for an immediate object', async () => {
    const { deps, commands } = setUp();
    deps.pin.mockReturnValue(false);
    await commands['gemstone.bookmarks.toggleObject'](shown);

    await commands['gemstone.bookmarks.toggleObject'](shown);

    expect(deps.unpin).not.toHaveBeenCalled();
  });

  it('does nothing when given no object', async () => {
    const { deps, commands } = setUp();

    await commands['gemstone.bookmarks.toggleObject'](undefined);

    expect(deps.store.objectBookmarks(1)).toEqual([]);
  });
});

describe('clicking a bookmark', () => {
  it('opens a bookmarked object in an Inspector', async () => {
    const { deps, commands } = setUp();
    const bookmark = { sessionId: 1, oop: 5001n, label: 'an Account' };

    await commands['gemstone.bookmarks.open']({ kind: 'object', bookmark });

    expect(deps.open.inspect).toHaveBeenCalledWith(session, 5001n, 'an Account');
  });

  it('does nothing for anything but a bookmark row', async () => {
    const { deps, commands } = setUp();

    await commands['gemstone.bookmarks.open']({ kind: 'heading' });

    expect(deps.open.inspect).not.toHaveBeenCalled();
    expect(deps.open.locate).not.toHaveBeenCalled();
  });
});

describe('the Bookmarks command', () => {
  it('lists every bookmark and opens the one picked', async () => {
    const { deps, commands } = setUp();
    await deps.store.addCode(method);
    await deps.store.addCode(klass);
    deps.pick.mockImplementation(async (items: { label: string }[]) => items[1]);

    await commands['gemstone.bookmarks.show']();

    expect(deps.pick.mock.calls[0][0].map((i: { label: string }) => i.label)).toEqual([
      'Account',
      'Account>>deposit:',
    ]);
    expect(deps.open.locate).toHaveBeenCalledWith(session, method);
  });

  it('sets the session’s objects apart under a This session separator', async () => {
    const { deps, commands } = setUp();
    await deps.store.addCode(method);
    deps.store.addObject(1, 5001n, 'an Account');

    await commands['gemstone.bookmarks.show']();

    expect(
      deps.pick.mock.calls[0][0].map((i: { label: string; kind?: number }) => [i.label, i.kind]),
    ).toEqual([
      ['Account>>deposit:', undefined],
      ['This session', vscode.QuickPickItemKind.Separator],
      ['an Account', undefined],
    ]);
    deps.store.forgetSession(1);
  });

  it('says none are set when there are none', async () => {
    const { deps, commands } = setUp();

    await commands['gemstone.bookmarks.show']();

    expect(deps.pick).not.toHaveBeenCalled();
    expect(deps.open.inform).toHaveBeenCalledWith(
      'No bookmarks yet. Add one from a class or method in the GemStone Explorer, or from an Inspector.',
    );
  });
});

import { describe, it, expect, beforeEach, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
import * as vscode from 'vscode';
import { BookmarkStore, CodeBookmark } from '../bookmarkStore';
import { BookmarkTreeProvider, bookmarkLabel } from '../bookmarkView';
import { forgetBookmarkedObjects } from '../bookmarkedObjects';

function memento(initial: Record<string, unknown> = {}): vscode.Memento {
  const store = new Map<string, unknown>(Object.entries(initial));
  return {
    get: <T>(key: string, d?: T) => (store.has(key) ? store.get(key) : d) as T,
    update: async (key: string, value: unknown) => void store.set(key, value),
    keys: () => [...store.keys()],
  };
}

function sessions(id: number | undefined) {
  const changed = new vscode.EventEmitter<number | null>();
  const state = { id };
  return {
    state,
    changed,
    getSelectedSession: () => (state.id === undefined ? undefined : ({ id: state.id } as never)),
    onDidChangeSelection: changed.event,
  };
}

const method: CodeBookmark = {
  kind: 'method',
  dictionary: 'UserGlobals',
  className: 'Account',
  isMeta: false,
  selector: 'deposit:',
};
const classSide: CodeBookmark = { ...method, isMeta: true, selector: 'new' };
const klass: CodeBookmark = { kind: 'class', dictionary: 'Globals', className: 'Account' };

describe('how a bookmark is named', () => {
  it('names a method by class and selector, the way Smalltalk writes it', () => {
    expect(bookmarkLabel(method)).toBe('Account>>deposit:');
    expect(bookmarkLabel(classSide)).toBe('Account class>>new');
  });

  it('names a class by its name alone', () => {
    expect(bookmarkLabel(klass)).toBe('Account');
  });
});

describe('the Bookmarks view', () => {
  let store: BookmarkStore;

  beforeEach(() => {
    store = new BookmarkStore(memento());
    forgetBookmarkedObjects(1);
  });

  it('lists saved bookmarks, then under a This session heading the active session’s objects', async () => {
    await store.addCode(method);
    store.addObject(1, 5001n, 'an Account');
    store.addObject(2, 6001n, 'a Ledger');
    const view = new BookmarkTreeProvider(store, sessions(1));

    const rows = view.getChildren().map((n) => view.getTreeItem(n).label);

    expect(rows).toEqual(['Account>>deposit:', 'This session', 'an Account']);
  });

  it('lists each group in alphabetical order, ignoring case', async () => {
    await store.addCode({ ...method, className: 'Zebra' });
    await store.addCode(klass);
    await store.addCode({ ...method, className: 'ledger' });
    store.addObject(1, 5001n, 'an Order');
    store.addObject(1, 5002n, 'a Ledger');
    const view = new BookmarkTreeProvider(store, sessions(1));

    const rows = view.getChildren().map((n) => view.getTreeItem(n).label);

    expect(rows).toEqual([
      'Account',
      'ledger>>deposit:',
      'Zebra>>deposit:',
      'This session',
      'a Ledger',
      'an Order',
    ]);
  });

  it('orders same-named bookmarks by their dictionary', async () => {
    await store.addCode({ ...klass, dictionary: 'UserGlobals' });
    await store.addCode({ ...klass, dictionary: 'Globals' });
    const view = new BookmarkTreeProvider(store, sessions(1));

    const dictionaries = view.getChildren().map((n) => view.getTreeItem(n).description);

    expect(dictionaries).toEqual(['Globals', 'UserGlobals']);
  });

  it('shows no heading while the session has no bookmarked objects', async () => {
    await store.addCode(method);
    const view = new BookmarkTreeProvider(store, sessions(1));

    expect(view.getChildren().map((n) => view.getTreeItem(n).label)).toEqual(['Account>>deposit:']);
  });

  it('heads the session’s objects even when nothing is saved', () => {
    store.addObject(1, 5001n, 'an Account');
    const view = new BookmarkTreeProvider(store, sessions(1));

    expect(view.getChildren().map((n) => view.getTreeItem(n).label)).toEqual([
      'This session',
      'an Account',
    ]);
  });

  it('makes the heading a plain row that opens nothing and has no menu', () => {
    store.addObject(1, 5001n, 'an Account');
    const view = new BookmarkTreeProvider(store, sessions(1));

    const heading = view.getTreeItem(view.getChildren()[0]);

    expect(heading.command).toBeUndefined();
    expect(heading.iconPath).toBeUndefined();
    expect(heading.contextValue ?? '').not.toMatch(/^gemstoneBookmark/);
    expect(heading.description).toBe('until you log out');
  });

  it('shows the dictionary beside a class or method', async () => {
    await store.addCode(method);
    const view = new BookmarkTreeProvider(store, sessions(1));

    expect(view.getTreeItem(view.getChildren()[0]).description).toBe('UserGlobals');
  });

  it('says in its tooltip that an object bookmark lasts until you log out', () => {
    store.addObject(1, 5001n, 'an Account');
    const view = new BookmarkTreeProvider(store, sessions(1));

    const item = view.getTreeItem(view.getChildren()[1]);

    expect(item.tooltip).toMatch(/until you log out/);
  });

  it('opens a bookmark when it is clicked in a session', async () => {
    await store.addCode(method);
    const view = new BookmarkTreeProvider(store, sessions(1));
    const [node] = view.getChildren();

    expect(view.getTreeItem(node).command).toMatchObject({
      command: 'gemstone.bookmarks.open',
      arguments: [node],
    });
  });

  it('still lists bookmarks with no session, but they cannot be clicked, and a note says why', async () => {
    await store.addCode(method);
    const view = new BookmarkTreeProvider(store, sessions(undefined));

    const [node] = view.getChildren();

    expect(view.getTreeItem(node).label).toBe('Account>>deposit:');
    expect(view.getTreeItem(node).command).toBeUndefined();
    expect(view.message()).toBe('Log in to open bookmarks.');
  });

  it('shows no note when there is a session, or nothing to open', () => {
    expect(new BookmarkTreeProvider(store, sessions(1)).message()).toBeUndefined();
    expect(new BookmarkTreeProvider(store, sessions(undefined)).message()).toBeUndefined();
  });

  it('says so when the saved bookmarks cannot be read', () => {
    const unreadable = new BookmarkStore(memento({ 'gemstone.bookmarks': 'oops' }));
    const view = new BookmarkTreeProvider(unreadable, sessions(1));

    expect(view.message()).toBe("Your saved bookmarks can't be read, so Jasper won't change them.");
    expect(view.unreadable()).toBe(true);
  });

  it('redraws when bookmarks change or another session is selected', async () => {
    const s = sessions(1);
    const view = new BookmarkTreeProvider(store, s);
    let redraws = 0;
    view.onDidChangeTreeData(() => redraws++);

    await store.addCode(method);
    s.state.id = 2;
    s.changed.fire(2);

    expect(redraws).toBe(2);
  });

  it('shows the bookmark icon on every bookmark', async () => {
    await store.addCode(method);
    await store.addCode(klass);
    store.addObject(1, 5001n, 'an Account');
    const view = new BookmarkTreeProvider(store, sessions(1));

    const icons = view
      .getChildren()
      .filter((n) => n.kind !== 'heading')
      .map((n) => (view.getTreeItem(n).iconPath as vscode.ThemeIcon).id);

    expect(icons).toEqual(['bookmark', 'bookmark', 'bookmark']);
  });

  it('marks code and object rows apart, so their menus differ', async () => {
    await store.addCode(method);
    store.addObject(1, 5001n, 'an Account');
    const view = new BookmarkTreeProvider(store, sessions(1));

    const values = view.getChildren().map((n) => view.getTreeItem(n).contextValue);

    expect(values).toEqual(['gemstoneBookmark', 'bookmarksHeading', 'gemstoneBookmarkObject']);
  });
});

describe('the Bookmarks view once registered', () => {
  const context = () =>
    ({ subscriptions: [] as vscode.Disposable[] }) as unknown as vscode.ExtensionContext;
  const keySet = (key: string): unknown =>
    vi
      .mocked(vscode.commands.executeCommand)
      .mock.calls.filter((c) => c[0] === 'setContext' && c[1] === key)
      .at(-1)?.[2];

  beforeEach(() => {
    vi.clearAllMocks();
    forgetBookmarkedObjects(1);
  });

  it('shows its note above the list, and redraws it as bookmarks change', async () => {
    const store = new BookmarkStore(memento());
    const view = new BookmarkTreeProvider(store, sessions(undefined));
    view.register(context());
    const tree = vi.mocked(vscode.window.createTreeView).mock.results[0].value as {
      message?: string;
    };
    const before = tree.message;

    await store.addCode(method);

    expect(before).toBeUndefined();
    expect(tree.message).toBe('Log in to open bookmarks.');
  });

  it('hides the welcome text only while the saved bookmarks cannot be read', () => {
    const unreadable = new BookmarkTreeProvider(
      new BookmarkStore(memento({ 'gemstone.bookmarks': 'garbage' })),
      sessions(1),
    );

    unreadable.register(context());

    expect(keySet('gemstone.bookmarksUnreadable')).toBe(true);
  });
});

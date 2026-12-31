import { describe, it, expect, beforeEach, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
import type * as vscode from 'vscode';
import { BookmarkStore, CodeBookmark } from '../bookmarkStore';
import { forgetBookmarkedObjects, isBookmarkedObject } from '../bookmarkedObjects';

function fakeMemento(initial: Record<string, unknown> = {}): vscode.Memento & {
  writes: number;
} {
  const store = new Map<string, unknown>(Object.entries(initial));
  const memento = {
    writes: 0,
    get: <T>(key: string, defaultValue?: T) =>
      (store.has(key) ? store.get(key) : defaultValue) as T,
    update: async (key: string, value: unknown) => {
      memento.writes++;
      store.set(key, value);
    },
    keys: () => [...store.keys()],
  };
  return memento;
}

const method: CodeBookmark = {
  kind: 'method',
  dictionary: 'UserGlobals',
  className: 'Account',
  isMeta: false,
  selector: 'deposit:',
};
const classSide: CodeBookmark = { ...method, isMeta: true, selector: 'new' };
const klass: CodeBookmark = { kind: 'class', dictionary: 'UserGlobals', className: 'Account' };

describe('saved class and method bookmarks', () => {
  let memento: ReturnType<typeof fakeMemento>;
  let store: BookmarkStore;

  beforeEach(() => {
    memento = fakeMemento();
    store = new BookmarkStore(memento);
  });

  it('starts with no bookmarks', () => {
    expect(store.codeBookmarks()).toEqual({ readable: true, bookmarks: [] });
  });

  it('lists a class or method in the order it was bookmarked', async () => {
    await store.addCode(method);
    await store.addCode(klass);

    expect(store.codeBookmarks().bookmarks).toEqual([method, klass]);
  });

  it('keeps bookmarks for a new store on the same storage, as after a restart', async () => {
    await store.addCode(method);

    expect(new BookmarkStore(memento).codeBookmarks().bookmarks).toEqual([method]);
  });

  it('bookmarks a method only once', async () => {
    await store.addCode(method);
    await store.addCode({ ...method });

    expect(store.codeBookmarks().bookmarks).toEqual([method]);
  });

  it('treats the instance and class side of a selector as different bookmarks', async () => {
    await store.addCode(method);
    await store.addCode({ ...method, isMeta: true });

    expect(store.codeBookmarks().bookmarks).toHaveLength(2);
  });

  it('removes only the bookmark asked for', async () => {
    await store.addCode(method);
    await store.addCode(classSide);

    await store.removeCode({ ...method });

    expect(store.codeBookmarks().bookmarks).toEqual([classSide]);
  });

  it('says whether a class or method is bookmarked', async () => {
    await store.addCode(method);

    expect(store.isBookmarked({ ...method })).toBe(true);
    expect(store.isBookmarked(classSide)).toBe(false);
  });

  it('tells listeners when the bookmarks change', async () => {
    let changes = 0;
    store.onDidChange(() => changes++);

    await store.addCode(method);
    await store.removeCode(method);

    expect(changes).toBe(2);
  });
});

describe('saved bookmarks that cannot be read', () => {
  const corrupt = { 'gemstone.bookmarks': 'not a list' };

  it('reports them as unreadable rather than as no bookmarks', () => {
    const store = new BookmarkStore(fakeMemento(corrupt));

    expect(store.codeBookmarks()).toEqual({ readable: false, bookmarks: [] });
  });

  it('never saves over them when a bookmark is added or removed', async () => {
    const memento = fakeMemento(corrupt);
    const store = new BookmarkStore(memento);

    await expect(store.addCode(method)).rejects.toThrow(/can't be read/);
    await expect(store.removeCode(method)).rejects.toThrow(/can't be read/);

    expect(memento.writes).toBe(0);
    expect(memento.get('gemstone.bookmarks')).toBe('not a list');
  });

  it('skips a malformed entry but keeps the good ones', () => {
    const store = new BookmarkStore(
      fakeMemento({ 'gemstone.bookmarks': [method, { kind: 'method' }, 42] }),
    );

    expect(store.codeBookmarks()).toEqual({ readable: true, bookmarks: [method] });
  });

  it('keeps an entry it cannot read when another bookmark is added or removed', async () => {
    const newer = { kind: 'package', name: 'Accounting' };
    const memento = fakeMemento({ 'gemstone.bookmarks': [newer, method] });
    const store = new BookmarkStore(memento);

    await store.addCode(klass);
    await store.removeCode(method);

    expect(memento.get('gemstone.bookmarks')).toEqual([newer, klass]);
  });
});

describe('object bookmarks, which last only for their session', () => {
  let memento: ReturnType<typeof fakeMemento>;
  let store: BookmarkStore;

  beforeEach(() => {
    memento = fakeMemento();
    store = new BookmarkStore(memento);
    forgetBookmarkedObjects(1);
    forgetBookmarkedObjects(2);
  });

  it('lists an object under the session it was bookmarked in, labelled by its printString', () => {
    store.addObject(1, 5001n, 'an Account');

    expect(store.objectBookmarks(1)).toEqual([{ sessionId: 1, oop: 5001n, label: 'an Account' }]);
    expect(store.objectBookmarks(2)).toEqual([]);
  });

  it('never writes an object bookmark to saved storage', () => {
    store.addObject(1, 5001n, 'an Account');

    expect(memento.writes).toBe(0);
  });

  it('bookmarks an object only once per session', () => {
    expect(store.addObject(1, 5001n, 'an Account')).toBe(true);
    expect(store.addObject(1, 5001n, 'an Account')).toBe(false);

    expect(store.objectBookmarks(1)).toHaveLength(1);
  });

  it('removes one object bookmark and answers whether it was there', () => {
    store.addObject(1, 5001n, 'an Account');

    expect(store.removeObject(1, 5001n)).toBe(true);
    expect(store.removeObject(1, 5001n)).toBe(false);
    expect(store.objectBookmarks(1)).toEqual([]);
  });

  it('drops every object bookmark of a session that ends, and only that session', () => {
    store.addObject(1, 5001n, 'an Account');
    store.addObject(1, 5002n, 'a Ledger');
    store.addObject(2, 5001n, 'an Account');

    expect(store.forgetSession(1)).toEqual([5001n, 5002n]);

    expect(store.objectBookmarks(1)).toEqual([]);
    expect(store.objectBookmarks(2)).toHaveLength(1);
  });

  it('marks an object as bookmarked in its session until it is removed or the session ends', () => {
    store.addObject(1, 5001n, 'a GsProcess');
    store.addObject(1, 5002n, 'a GsProcess');

    expect(isBookmarkedObject(1, 5001n)).toBe(true);
    expect(isBookmarkedObject(2, 5001n)).toBe(false);
    store.removeObject(1, 5001n);
    expect(isBookmarkedObject(1, 5001n)).toBe(false);
    store.forgetSession(1);
    expect(isBookmarkedObject(1, 5002n)).toBe(false);
  });

  it('tells listeners when object bookmarks change, but not when nothing changed', () => {
    let changes = 0;
    store.onDidChange(() => changes++);

    store.addObject(1, 5001n, 'an Account');
    store.addObject(1, 5001n, 'an Account');
    store.forgetSession(1);
    store.forgetSession(1);

    expect(changes).toBe(2);
  });
});

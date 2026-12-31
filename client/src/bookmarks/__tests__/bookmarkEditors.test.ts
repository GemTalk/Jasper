import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
import * as vscode from 'vscode';
import { window as mockWindow } from '../../__mocks__/vscode';
import { BookmarkStore, CodeBookmark } from '../bookmarkStore';
import { bookmarkForUri, isEditorBookmarked, registerBookmarkEditors } from '../bookmarkEditors';
import { buildClassDefinitionUri, buildMethodUri } from '../../gemstoneFileSystemProvider';

function memento(): vscode.Memento {
  const store = new Map<string, unknown>();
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

function methodUri(overrides: Partial<Parameters<typeof buildMethodUri>[0]> = {}): vscode.Uri {
  return buildMethodUri({
    kind: 'method',
    sessionId: 1,
    dictName: 'UserGlobals',
    className: 'Account',
    isMeta: false,
    category: 'accounting',
    selector: 'deposit:',
    environmentId: 0,
    ...overrides,
  });
}
const definitionUri = () => buildClassDefinitionUri(1, 'UserGlobals', 'Account', 2);

describe('what an editor shows, as a bookmark', () => {
  it('names the method of a method editor', () => {
    expect(bookmarkForUri(methodUri())).toEqual(method);
  });

  it('names the class of a class definition editor', () => {
    expect(bookmarkForUri(definitionUri())).toEqual(klass);
  });

  it('names nothing for a method in another method environment, which a bookmark cannot name', () => {
    expect(bookmarkForUri(methodUri({ environmentId: 1 }))).toBeUndefined();
  });

  it('names nothing for a file on disk', () => {
    expect(bookmarkForUri(vscode.Uri.file('/tmp/a.st'))).toBeUndefined();
  });
});

describe('the bookmark button on an editor’s title bar', () => {
  let store: BookmarkStore;

  const keySet = (key: string): unknown =>
    vi
      .mocked(vscode.commands.executeCommand)
      .mock.calls.filter((c) => c[0] === 'setContext' && c[1] === key)
      .at(-1)?.[2];
  const openTabs = (...uris: vscode.Uri[]) => {
    mockWindow.tabGroups.all = [
      { tabs: uris.map((uri) => ({ input: new vscode.TabInputText(uri) })) },
    ];
  };

  beforeEach(() => {
    vi.clearAllMocks();
    store = new BookmarkStore(memento());
  });

  it('names each tab by its URI’s path, as VS Code’s resourcePath does, even where its file path differs, as on Windows', async () => {
    await store.addCode(method);
    const tab = methodUri();
    Object.defineProperty(tab, 'fsPath', {
      get: () => '\\UserGlobals\\Account\\instance\\accounting\\deposit:',
    });
    openTabs(tab);

    const registration = registerBookmarkEditors(store);

    expect(keySet('gemstone.bookmarkedEditorPaths')).toEqual([
      '/UserGlobals/Account/instance/accounting/deposit:',
    ]);
    registration.dispose();
  });

  it('is offered on every open method or class definition tab, and on nothing else', () => {
    const disk = vscode.Uri.file('/tmp/a.st');
    openTabs(methodUri(), definitionUri(), disk);

    const registration = registerBookmarkEditors(store);

    expect(keySet('gemstone.bookmarkableEditorPaths')).toEqual([
      methodUri().path,
      definitionUri().path,
    ]);
    registration.dispose();
  });

  it('is filled on each open tab whose method or class is bookmarked, so every editor group shows its own', async () => {
    await store.addCode(klass);
    openTabs(methodUri(), definitionUri());

    const registration = registerBookmarkEditors(store);

    expect(keySet('gemstone.bookmarkedEditorPaths')).toEqual([definitionUri().path]);
    registration.dispose();
  });

  it('fills as soon as the bookmark is added, and empties once it is removed', async () => {
    openTabs(methodUri());
    const registration = registerBookmarkEditors(store);

    await store.addCode(method);
    const filled = keySet('gemstone.bookmarkedEditorPaths');
    await store.removeCode(method);

    expect(filled).toEqual([methodUri().path]);
    expect(keySet('gemstone.bookmarkedEditorPaths')).toEqual([]);
    registration.dispose();
  });

  it('is offered on a tab opened later', () => {
    const registration = registerBookmarkEditors(store);
    openTabs(methodUri());

    const [tabsChanged] = vi.mocked(vscode.window.tabGroups.onDidChangeTabs).mock
      .calls[0] as unknown as [() => void];
    tabsChanged();

    expect(keySet('gemstone.bookmarkableEditorPaths')).toEqual([methodUri().path]);
    registration.dispose();
  });

  it('tells the right-click menu whether the editor in front can be bookmarked, and whether it is', async () => {
    await store.addCode(method);
    mockWindow.activeTextEditor = { document: { uri: methodUri() } };

    const registration = registerBookmarkEditors(store);

    expect(keySet('gemstone.bookmarkableEditorActive')).toBe(true);
    expect(keySet('gemstone.activeEditorBookmarked')).toBe(true);
    registration.dispose();
  });

  it('offers no bookmark in the right-click menu of a file on disk', () => {
    mockWindow.activeTextEditor = { document: { uri: vscode.Uri.file('/tmp/a.st') } };

    const registration = registerBookmarkEditors(store);

    expect(keySet('gemstone.bookmarkableEditorActive')).toBe(false);
    expect(keySet('gemstone.activeEditorBookmarked')).toBe(false);
    registration.dispose();
  });

  it('follows the editor in front as it changes', () => {
    const registration = registerBookmarkEditors(store);
    mockWindow.activeTextEditor = { document: { uri: definitionUri() } };

    const [editorChanged] = vi.mocked(vscode.window.onDidChangeActiveTextEditor).mock
      .calls[0] as unknown as [() => void];
    editorChanged();

    expect(keySet('gemstone.bookmarkableEditorActive')).toBe(true);
    registration.dispose();
  });

  it('never draws a mark inside the text', () => {
    const registration = registerBookmarkEditors(store);

    expect(vi.mocked(vscode.languages.registerCodeLensProvider)).not.toHaveBeenCalled();
    registration.dispose();
  });
});

describe('whether the editor in front shows something bookmarked', () => {
  it('is true only for a bookmarked method or class', async () => {
    const store = new BookmarkStore(memento());
    await store.addCode(method);

    expect(isEditorBookmarked(store, methodUri())).toBe(true);
    expect(isEditorBookmarked(store, definitionUri())).toBe(false);
    expect(isEditorBookmarked(store, undefined)).toBe(false);
  });
});

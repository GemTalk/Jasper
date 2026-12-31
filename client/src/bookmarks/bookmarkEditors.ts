import * as vscode from 'vscode';
import { parseMethodUri, parseUri } from '../gemstoneFileSystemProvider';
import { BookmarkStore, CodeBookmark } from './bookmarkStore';

/** The method or class definition a gemstone:// editor shows, as the bookmark that would name it. */
export function bookmarkForUri(uri: vscode.Uri): CodeBookmark | undefined {
  if (uri.scheme !== 'gemstone') return undefined;
  const method = parseMethodUri(uri);
  if (method) {
    // A bookmark names no environment and opens in environment 0, so a method of another
    // environment would come back as a different method.
    if (method.diffView || method.environmentId !== 0) return undefined;
    return {
      kind: 'method',
      dictionary: method.dictName,
      className: method.className,
      isMeta: method.isMeta,
      selector: method.selector,
    };
  }
  try {
    const parsed = parseUri(uri);
    if (parsed.kind !== 'definition') return undefined;
    return { kind: 'class', dictionary: parsed.dictName, className: parsed.className };
  } catch {
    return undefined;
  }
}

export function isEditorBookmarked(store: BookmarkStore, uri: vscode.Uri | undefined): boolean {
  const bookmark = uri && bookmarkForUri(uri);
  return bookmark !== undefined && store.isBookmarked(bookmark);
}

/** The open method and class definition tabs, in every editor group. */
function openTabUris(): vscode.Uri[] {
  return vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .map((tab) => tab.input)
    .filter((input): input is vscode.TabInputText => input instanceof vscode.TabInputText)
    .map((input) => input.uri)
    .filter((uri) => bookmarkForUri(uri) !== undefined);
}

/**
 * The keys the editors' bookmark buttons and menus read. The title-bar button is per tab, as
 * `resourcePath in gemstone.bookmarkedEditorPaths`, since a key of our own is global and every
 * editor group draws its own title bar; the right-click menu is the active editor's.
 */
export function registerBookmarkEditors(store: BookmarkStore): vscode.Disposable {
  const setKey = (key: string, value: unknown): void =>
    void vscode.commands.executeCommand('setContext', key, value);
  const updateKeys = (): void => {
    const tabs = openTabUris();
    setKey(
      'gemstone.bookmarkableEditorPaths',
      tabs.map((uri) => uri.path),
    );
    setKey(
      'gemstone.bookmarkedEditorPaths',
      tabs.filter((uri) => isEditorBookmarked(store, uri)).map((uri) => uri.path),
    );
    const active = vscode.window.activeTextEditor?.document.uri;
    setKey(
      'gemstone.bookmarkableEditorActive',
      active !== undefined && bookmarkForUri(active) !== undefined,
    );
    setKey('gemstone.activeEditorBookmarked', isEditorBookmarked(store, active));
  };
  updateKeys();
  return vscode.Disposable.from(
    store.onDidChange(updateKeys),
    vscode.window.onDidChangeActiveTextEditor(updateKeys),
    vscode.window.tabGroups.onDidChangeTabs(updateKeys),
  );
}

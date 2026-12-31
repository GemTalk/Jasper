import * as vscode from 'vscode';
import type { CodeBookmark } from './bookmarkStore';

/** Where the Explorer learns what is bookmarked: the bookmark store. */
export interface BookmarkSource {
  isBookmarked(bookmark: CodeBookmark): boolean;
  onDidChange: vscode.Event<void>;
}

/**
 * Marks the Explorer's bookmarked class and method rows, given how a row names its bookmark. A
 * marked row's contextValue ends in `.bookmarked`, which turns its menu's Add Bookmark into
 * Remove Bookmark. Last, after any test token: the menus allow it there with `(\.bookmarked)?$`.
 */
export class ExplorerRowMarks {
  private source?: BookmarkSource;

  constructor(private readonly bookmarkOf: (row: unknown) => CodeBookmark | undefined) {}

  /** Mark rows from `source`, calling `redraw` whenever it changes. */
  watch(source: BookmarkSource, redraw: () => void): vscode.Disposable {
    this.source = source;
    return source.onDidChange(redraw);
  }

  mark(item: vscode.TreeItem): void {
    if (item.contextValue === undefined) return;
    const base = item.contextValue.replace(/\.bookmarked$/, '');
    const bookmark = this.bookmarkOf(item);
    const marked = bookmark !== undefined && this.source?.isBookmarked(bookmark) === true;
    item.contextValue = marked ? `${base}.bookmarked` : base;
  }
}

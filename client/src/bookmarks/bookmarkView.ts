import * as vscode from 'vscode';
import type { SessionManager } from '../sessionManager';
import { BookmarkStore, CodeBookmark, ObjectBookmark } from './bookmarkStore';
import { SYMBOLS } from '../symbolGuide/symbolGuide';

export type BookmarkNode =
  { kind: 'code'; bookmark: CodeBookmark } | { kind: 'object'; bookmark: ObjectBookmark };

/** A row of the view: a bookmark, or the heading over the session's objects. */
export type BookmarkRow = BookmarkNode | { kind: 'heading' };

export type BookmarkSessions = Pick<SessionManager, 'getSelectedSession' | 'onDidChangeSelection'>;

export function bookmarkLabel(bookmark: CodeBookmark): string {
  if (bookmark.kind === 'class') return bookmark.className;
  return `${bookmark.className}${bookmark.isMeta ? ' class' : ''}>>${bookmark.selector}`;
}

export const HEADING = 'This session';

const byName = (a: string, b: string): number =>
  a.localeCompare(b, undefined, { sensitivity: 'base' });

export class BookmarkTreeProvider implements vscode.TreeDataProvider<BookmarkRow> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly subscriptions: vscode.Disposable[];

  constructor(
    private readonly store: BookmarkStore,
    private readonly sessions: BookmarkSessions,
  ) {
    this.subscriptions = [
      store.onDidChange(() => this.changed.fire()),
      sessions.onDidChangeSelection(() => this.changed.fire()),
    ];
  }

  getChildren(): BookmarkRow[] {
    const session = this.sessions.getSelectedSession();
    const code = this.store
      .codeBookmarks()
      .bookmarks.slice()
      .sort(
        (a, b) => byName(bookmarkLabel(a), bookmarkLabel(b)) || byName(a.dictionary, b.dictionary),
      )
      .map((bookmark) => ({ kind: 'code' as const, bookmark }));
    const objects = (session ? this.store.objectBookmarks(session.id) : [])
      .slice()
      .sort((a, b) => byName(a.label, b.label))
      .map((bookmark) => ({ kind: 'object' as const, bookmark }));
    const heading = objects.length > 0 ? [{ kind: 'heading' as const }] : [];
    return [...code, ...heading, ...objects];
  }

  getTreeItem(node: BookmarkRow): vscode.TreeItem {
    if (node.kind === 'heading') {
      const heading = new vscode.TreeItem(HEADING);
      heading.description = 'until you log out';
      heading.contextValue = 'bookmarksHeading';
      return heading;
    }
    const canOpen = this.sessions.getSelectedSession() !== undefined;
    const item =
      node.kind === 'code' ? this.codeItem(node.bookmark) : this.objectItem(node.bookmark);
    if (canOpen) {
      item.command = { command: 'gemstone.bookmarks.open', title: 'Open', arguments: [node] };
    }
    return item;
  }

  unreadable(): boolean {
    return !this.store.codeBookmarks().readable;
  }

  /** The note above the list, if it needs one. */
  message(): string | undefined {
    if (this.unreadable()) {
      return "Your saved bookmarks can't be read, so Jasper won't change them.";
    }
    if (!this.sessions.getSelectedSession() && this.getChildren().length > 0) {
      return 'Log in to open bookmarks.';
    }
    return undefined;
  }

  register(context: vscode.ExtensionContext): void {
    const view = vscode.window.createTreeView('gemstoneBookmarks', { treeDataProvider: this });
    const update = (): void => {
      view.message = this.message();
      void vscode.commands.executeCommand(
        'setContext',
        'gemstone.bookmarksUnreadable',
        this.unreadable(),
      );
    };
    update();
    context.subscriptions.push(
      view,
      this.changed,
      ...this.subscriptions,
      this.onDidChangeTreeData(update),
    );
  }

  private codeItem(bookmark: CodeBookmark): vscode.TreeItem {
    const item = new vscode.TreeItem(bookmarkLabel(bookmark));
    item.description = bookmark.dictionary;
    item.tooltip = `${bookmarkLabel(bookmark)} in ${bookmark.dictionary}`;
    item.iconPath = new vscode.ThemeIcon(SYMBOLS.bookmarked.icon);
    item.contextValue = 'gemstoneBookmark';
    return item;
  }

  private objectItem(bookmark: ObjectBookmark): vscode.TreeItem {
    const item = new vscode.TreeItem(bookmark.label);
    item.tooltip = `${bookmark.label}\nKept until you log out.`;
    item.iconPath = new vscode.ThemeIcon(SYMBOLS.bookmarked.icon);
    item.contextValue = 'gemstoneBookmarkObject';
    return item;
  }
}

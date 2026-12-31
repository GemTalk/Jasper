import * as vscode from 'vscode';
import type { ActiveSession } from '../activeSession';
import { bookmarkedOops, onBookmarkedObjectsChange } from './bookmarkedObjects';

/** Keeps an Inspector page told which of its session's objects are bookmarked. */
export class ColumnBookmarks implements vscode.Disposable {
  private readonly stopWatching: () => void;

  constructor(
    private readonly sessionId: number,
    private readonly webview: Pick<vscode.Webview, 'postMessage'>,
  ) {
    this.stopWatching = onBookmarkedObjectsChange((id) => {
      if (id === sessionId) this.tellPage();
    });
  }

  tellPage(): void {
    void this.webview.postMessage({
      command: 'bookmarked',
      oops: bookmarkedOops(this.sessionId).map(String),
    });
  }

  dispose(): void {
    this.stopWatching();
  }
}

/** A column's bookmark button was clicked: bookmark its object, or remove the bookmark. */
export function toggleColumnBookmark(session: ActiveSession, oop: string, label: string): void {
  void vscode.commands.executeCommand('gemstone.bookmarks.toggleObject', {
    session,
    oop: BigInt(oop),
    label,
  });
}

import * as vscode from 'vscode';
import type { SessionManager } from '../sessionManager';
import type { ExplorerHandle } from '../gemstoneExplorer';
import { queuedNbQueryExecutorUsing } from '../browserQueries';
import { revealOrInspect } from '../inspectRouter';
import * as pins from '../exportSetPins';
import { BookmarkStore } from './bookmarkStore';
import { BookmarkTreeProvider } from './bookmarkView';
import { bookmarkCommands } from './bookmarkCommands';
import { registerBookmarkEditors } from './bookmarkEditors';
import { OpenDeps } from './openBookmark';
import { locateBookmark } from './queries/locateBookmark';
import { objectLabel } from './queries/objectLabel';

/** The Bookmarks view, its commands and the editors' buttons, saved in the user's global state. */
export function registerBookmarks(
  context: vscode.ExtensionContext,
  sessionManager: SessionManager,
  explorer: Pick<ExplorerHandle, 'bookmarkFor' | 'revealDocument' | 'watchBookmarks'>,
): void {
  const store = new BookmarkStore(context.globalState);
  const view = new BookmarkTreeProvider(store, sessionManager);
  view.register(context);

  const open: OpenDeps = {
    session: () => sessionManager.getSelectedSession(),
    locate: (session, bookmark) =>
      locateBookmark(queuedNbQueryExecutorUsing(session, 'Finding a bookmark'), bookmark),
    openUri: async (uri) => {
      const document = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(document, { preview: false });
    },
    reveal: (uri) => explorer.revealDocument(uri),
    inspect: revealOrInspect,
    inform: (message) => void vscode.window.showInformationMessage(message),
    fail: (message) => void vscode.window.showErrorMessage(message),
  };
  const handlers = bookmarkCommands({
    store,
    view,
    open,
    explorerBookmarkFor: (row) => explorer.bookmarkFor(row),
    activeEditorUri: () => vscode.window.activeTextEditor?.document.uri,
    printLabel: (session, oop) =>
      objectLabel(queuedNbQueryExecutorUsing(session, 'Reading the object'), oop),
    pin: pins.pinUnlessImmediate,
    unpin: (session, oop) => pins.unpinObjects(session, [oop]),
    pick: (items) =>
      Promise.resolve(vscode.window.showQuickPick(items, { matchOnDescription: true })),
  });

  context.subscriptions.push(
    ...Object.entries(handlers).map(([id, handler]) =>
      vscode.commands.registerCommand(id, handler),
    ),
    registerBookmarkEditors(store),
    explorer.watchBookmarks(store),
    // The session's pins went with its export set; see registerSessionTeardown.
    sessionManager.onDidRemoveSession((id) => store.forgetSession(id)),
  );
}

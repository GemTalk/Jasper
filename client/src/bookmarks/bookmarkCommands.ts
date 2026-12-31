import * as vscode from 'vscode';
import type { ActiveSession } from '../activeSession';
import { BookmarkStore, CodeBookmark } from './bookmarkStore';
import { BookmarkNode, BookmarkTreeProvider, HEADING } from './bookmarkView';
import { bookmarkForUri } from './bookmarkEditors';
import { openBookmark, OpenDeps } from './openBookmark';
import { messageOf } from '../messageOf';

export interface InspectedObject {
  session: ActiveSession;
  oop: bigint;
  label: string;
}

export interface CommandDeps {
  store: BookmarkStore;
  view: Pick<BookmarkTreeProvider, 'getChildren' | 'getTreeItem'>;
  open: OpenDeps;
  /** The class or method an Explorer row stands for. */
  explorerBookmarkFor(row: unknown): CodeBookmark | undefined;
  activeEditorUri(): vscode.Uri | undefined;
  /** The object's printString, to label its bookmark. */
  printLabel(session: ActiveSession, oop: bigint): Promise<string>;
  /** Answers false for an object that needs no pin, such as an immediate. */
  pin(session: ActiveSession, oop: bigint): boolean;
  unpin(session: ActiveSession, oop: bigint): void;
  pick<T extends vscode.QuickPickItem>(items: T[]): Promise<T | undefined>;
}

type Handler = (...args: unknown[]) => Promise<void>;

const NOTHING_TO_ADD =
  'Open a method or class definition, or right-click a class or method, to bookmark it.';
const NONE_SET =
  'No bookmarks yet. Add one from a class or method in the GemStone Explorer, or from an Inspector.';

function isInspectedObject(arg: unknown): arg is InspectedObject {
  return typeof arg === 'object' && arg !== null && 'session' in arg && 'oop' in arg;
}

function isCodeBookmarkArg(arg: unknown): arg is CodeBookmark {
  return typeof arg === 'object' && arg !== null && 'kind' in arg && 'className' in arg;
}

function isNode(arg: unknown): arg is BookmarkNode {
  return typeof arg === 'object' && arg !== null && 'bookmark' in arg;
}

export function bookmarkCommands(deps: CommandDeps): Record<string, Handler> {
  const { store, open } = deps;
  /** `${sessionId}:${oop}` of each object bookmark that holds a pin of its own. */
  const pinned = new Set<string>();
  /** The same keys, for objects whose bookmark is still being made. */
  const adding = new Set<string>();

  const codeBookmarkOf = (arg: unknown): CodeBookmark | undefined => {
    if (arg instanceof vscode.Uri) return bookmarkForUri(arg);
    if (isNode(arg)) return arg.bookmark && arg.kind === 'code' ? arg.bookmark : undefined;
    if (isCodeBookmarkArg(arg)) return arg;
    if (arg !== undefined) return deps.explorerBookmarkFor(arg);
    const uri = deps.activeEditorUri();
    return uri && bookmarkForUri(uri);
  };

  const changeSaved = async (change: () => Promise<void>): Promise<void> => {
    try {
      await change();
    } catch (e) {
      open.fail(messageOf(e));
    }
  };

  /** `session` is the bookmark's own when the caller has it; else the selected one may be. */
  const removeObject = (sessionId: number, oop: bigint, session = open.session()): void => {
    if (!store.removeObject(sessionId, oop)) return;
    if (pinned.delete(`${sessionId}:${oop}`) && session?.id === sessionId) {
      try {
        deps.unpin(session, oop);
      } catch {
        // Best effort, as every unpin is: a session already gone took its export set with it.
      }
    }
  };

  const remove = async (arg: unknown): Promise<void> => {
    if (isNode(arg) && arg.kind === 'object') {
      removeObject(arg.bookmark.sessionId, arg.bookmark.oop);
      return;
    }
    const bookmark = codeBookmarkOf(arg);
    if (bookmark) await changeSaved(() => store.removeCode(bookmark));
  };

  return {
    'gemstone.bookmarks.open': async (node) => {
      if (isNode(node)) await openBookmark(node, open);
    },

    'gemstone.bookmarks.show': async () => {
      const nodes = deps.view.getChildren();
      if (nodes.length === 0) {
        open.inform(NONE_SET);
        return;
      }
      const items = nodes.map((node): vscode.QuickPickItem & { node?: BookmarkNode } => {
        if (node.kind === 'heading') {
          return { label: HEADING, kind: vscode.QuickPickItemKind.Separator };
        }
        const item = deps.view.getTreeItem(node);
        return { label: String(item.label), description: String(item.description ?? ''), node };
      });
      const picked = await deps.pick(items);
      if (picked?.node) await openBookmark(picked.node, open);
    },

    'gemstone.bookmarks.add': async (arg) => {
      const bookmark = codeBookmarkOf(arg);
      if (!bookmark) {
        open.inform(NOTHING_TO_ADD);
        return;
      }
      await changeSaved(() => store.addCode(bookmark));
    },

    'gemstone.bookmarks.remove': remove,
    // The same removal, with the filled icon an Explorer row's or editor tab's button needs.
    'gemstone.bookmarks.removeHere': remove,

    'gemstone.bookmarks.toggleObject': async (arg) => {
      if (!isInspectedObject(arg)) return;
      const { session, oop } = arg;
      const key = `${session.id}:${oop}`;
      if (store.objectBookmarks(session.id).some((b) => b.oop === oop)) {
        removeObject(session.id, oop, session);
        return;
      }
      // A second click while the print is read would otherwise bookmark and pin it twice.
      if (adding.has(key)) return;
      adding.add(key);
      try {
        const label = await deps.printLabel(session, oop).catch(() => arg.label);
        try {
          if (deps.pin(session, oop)) pinned.add(key);
          else pinned.delete(key);
        } catch (e) {
          open.fail(`Couldn't bookmark ${label}: ${messageOf(e)}`);
          return;
        }
        store.addObject(session.id, oop, label);
      } finally {
        adding.delete(key);
      }
    },
  };
}

import type * as vscode from 'vscode';
import type { ActiveSession } from '../activeSession';
import { buildClassDefinitionUri, buildMethodUri } from '../gemstoneFileSystemProvider';
import type { CodeBookmark } from './bookmarkStore';
import type { BookmarkLocation } from './queries/locateBookmark';
import { BookmarkNode, bookmarkLabel } from './bookmarkView';

export interface OpenDeps {
  session(): ActiveSession | undefined;
  locate(session: ActiveSession, bookmark: CodeBookmark): Promise<BookmarkLocation>;
  openUri(uri: vscode.Uri): Promise<void>;
  /** Show the class or method in the GemStone Explorer. */
  reveal(uri: vscode.Uri): Promise<void>;
  inspect(session: ActiveSession, oop: bigint, label: string): void;
  inform(message: string): void;
  fail(message: string): void;
}

/**
 * Take you to a bookmark in the active session: a class or method in the GemStone Explorer (a
 * method opens as well, as clicking it there does), an object in an Inspector. Nothing opens for
 * one this session can't show.
 */
export async function openBookmark(node: BookmarkNode, deps: OpenDeps): Promise<void> {
  const session = deps.session();
  if (!session) {
    deps.inform('Log in to open bookmarks.');
    return;
  }
  if (node.kind === 'object') {
    const { sessionId, oop, label } = node.bookmark;
    if (sessionId !== session.id) deps.inform(`${label} belongs to another session.`);
    else deps.inspect(session, oop, label);
    return;
  }

  const bookmark = node.bookmark;
  const label = bookmarkLabel(bookmark);
  let where: BookmarkLocation;
  try {
    where = await deps.locate(session, bookmark);
  } catch (e) {
    deps.fail(`Couldn't open ${label}: ${e instanceof Error ? e.message : String(e)}`);
    return;
  }
  if (!where.found) {
    deps.inform(`${where.missing === 'class' ? bookmark.className : label} isn't on this stone.`);
    return;
  }
  if (bookmark.kind === 'class') {
    await deps.reveal(
      buildClassDefinitionUri(session.id, where.dictName, bookmark.className, where.dictIndex),
    );
    return;
  }
  const uri = buildMethodUri({
    kind: 'method',
    sessionId: session.id,
    dictName: where.dictName,
    dictIndex: where.dictIndex,
    className: bookmark.className,
    isMeta: bookmark.isMeta,
    // The category only labels the path; the method is found by class and selector.
    category: where.category || 'other',
    selector: bookmark.selector,
    environmentId: 0,
  });
  await deps.openUri(uri);
  await deps.reveal(uri);
}

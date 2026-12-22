import * as vscode from 'vscode';
import { ActiveSession, SessionManager } from './sessionManager';
import * as queries from './browserQueries';
import { GemStoneNotebookKernel } from './gemstoneNotebookKernel';
import type { ClassNameEntry } from './queries/getAllClassNames';
import type { ImplementorsCache } from './implementorsCache';

/** Asks the language server for the selector at a position in a document. */
export interface SelectorResolver {
  getSelector(uri: string, position: vscode.Position): Promise<string | null>;
}

/** Every class in a session, once for each dictionary that holds it. */
export interface ClassNameSource {
  classNameEntries(session: ActiveSession): ClassNameEntry[];
}

/** What the hover and Go to Definition share, so a Ctrl+hover asks the stone once. Each one
 *  left out is made for the provider alone. */
export interface SharedLookups {
  implementors?: ImplementorsCache;
  classNames?: ClassNameSource;
}

/** Asks the stone for every class name each time: what a provider uses when given no list. */
export const classNamesFromStone: ClassNameSource = {
  classNameEntries: (session) => queries.quietly(() => queries.getAllClassNames(session)),
};

/**
 * A method opened from the stone answers from the session it was opened in, and a notebook cell
 * from the session its notebook's kernel always runs in; either can differ from the selected
 * one. The language server leaves its implementors and senders to the stone.
 */
export function sessionForDocument(
  sessionManager: SessionManager,
  document: vscode.TextDocument,
): ActiveSession | undefined {
  const id =
    document.uri.scheme === 'gemstone'
      ? Number(document.uri.authority)
      : document.uri.scheme === 'vscode-notebook-cell'
        ? boundSessionOfCell(document.uri)
        : undefined;
  if (id === undefined) return sessionManager.getSelectedSession();
  return sessionManager.getSessions().find((s) => s.id === id);
}

function boundSessionOfCell(cell: vscode.Uri): number | undefined {
  const key = cell.toString();
  const notebook = vscode.workspace.notebookDocuments.find((nb) =>
    nb.getCells().some((c) => c.document.uri.toString() === key),
  );
  return notebook && GemStoneNotebookKernel.sessionBoundTo(notebook);
}

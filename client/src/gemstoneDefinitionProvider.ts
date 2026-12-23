import * as vscode from 'vscode';
import { SessionManager } from './sessionManager';
import {
  ClassNameSource,
  classNamesFromStone,
  SelectorResolver,
  SharedLookups,
  sessionForDocument,
} from './selectorProviders';
import { buildMethodUri } from './gemstoneFileSystemProvider';
import { ImplementorsCache } from './implementorsCache';

export class GemStoneDefinitionProvider implements vscode.DefinitionProvider {
  private implementors: ImplementorsCache;
  private classNames: ClassNameSource;

  /** Without a shared cache it keeps its own, which then lives as long as the provider. */
  constructor(
    private sessionManager: SessionManager,
    private selectorResolver?: SelectorResolver,
    shared: SharedLookups = {},
  ) {
    this.implementors = shared.implementors ?? new ImplementorsCache();
    this.classNames = shared.classNames ?? classNamesFromStone;
  }

  async provideDefinition(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.Location[]> {
    const session = sessionForDocument(this.sessionManager, document);
    if (!session) return [];

    // 1. Try selector via LSP
    let selector: string | null = null;
    if (this.selectorResolver) {
      try {
        selector = await this.selectorResolver.getSelector(document.uri.toString(), position);
      } catch {
        /* LSP not ready */
      }
    }

    if (selector) {
      // A Find All References search can hold the session in the background; a refusal then
      // raises no notice, and the environments that answered still give their implementors.
      const { rows } = this.implementors.lookup(session, selector);
      // Spread the row in: it carries the environment it was found in, and without that an
      // implementor above environment 0 opens the environment-0 method of the same name.
      return rows.map(
        (r) =>
          new vscode.Location(
            buildMethodUri({ kind: 'method', sessionId: session.id, ...r }),
            new vscode.Position(0, 0),
          ),
      );
    }

    // 2. Try class name (uppercase identifier)
    const wordRange = document.getWordRangeAtPosition(position);
    if (!wordRange) return [];
    const word = document.getText(wordRange);
    if (!word || word[0] !== word[0].toUpperCase() || word[0] === word[0].toLowerCase()) {
      return [];
    }

    let classNames: ReturnType<ClassNameSource['classNameEntries']>;
    try {
      classNames = this.classNames.classNameEntries(session);
    } catch {
      return [];
    }
    const classEntries = classNames.filter((e) => e.className === word);
    return classEntries.map((e) => {
      const uri = vscode.Uri.parse(
        `gemstone://${session.id}` +
          `/${encodeURIComponent(e.dictName)}` +
          `/${encodeURIComponent(e.className)}` +
          `/definition`,
      );
      return new vscode.Location(uri, new vscode.Position(0, 0));
    });
  }
}

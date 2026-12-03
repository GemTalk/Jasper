import * as vscode from 'vscode';
import { parseUri, type ParsedUri } from './gemstoneFileSystemProvider';
import type { SessionManager } from './sessionManager';

/** An editor holding text not yet compiled into its GemStone session. */
export interface UnsavedEdit {
  document: vscode.TextDocument;
  label: string;
}

// Class shapes first: a class definition can rebuild its class, and a method
// compiled before it would be left on the old class version.
const SAVE_ORDER: Record<ParsedUri['kind'], number> = {
  definition: 0,
  'new-class': 0,
  comment: 1,
  method: 2,
  'new-method': 2,
};

function labelOf(parsed: ParsedUri): string {
  switch (parsed.kind) {
    case 'definition':
      return `${parsed.className} class definition`;
    case 'new-class':
      return `new class in ${parsed.dictName}`;
    case 'comment':
      return `${parsed.className} comment`;
    case 'method':
      return `${parsed.className}${parsed.isMeta ? ' class' : ''}>>${parsed.selector}`;
    case 'new-method':
      return `new method in ${parsed.className}${parsed.isMeta ? ' class' : ''}`;
  }
}

/** The unsaved `gemstone://` editors of session `sessionId`, in the order they must be saved. */
export function unsavedEditsOn(
  sessionId: number,
  documents: readonly vscode.TextDocument[] = vscode.workspace.textDocuments,
): UnsavedEdit[] {
  return documents
    .filter(
      (d) =>
        d.isDirty && d.uri.scheme === 'gemstone' && parseInt(d.uri.authority, 10) === sessionId,
    )
    .map((document) => ({ document, parsed: parseUri(document.uri) }))
    .sort((a, b) => SAVE_ORDER[a.parsed.kind] - SAVE_ORDER[b.parsed.kind])
    .map(({ document, parsed }) => ({ document, label: labelOf(parsed) }));
}

/** "2 unsaved edits (Array>>at:, Account comment)". */
export function unsavedEditsSummary(labels: readonly string[]): string {
  const count = labels.length === 1 ? '1 unsaved edit' : `${labels.length} unsaved edits`;
  return `${count} (${labels.join(', ')})`;
}

/**
 * Save `edits` one at a time, in order. Answers where in `edits` the first that
 * would not save is (a compile error fails the save), leaving the rest unsaved.
 * Its place, not its label: two new methods in one class share a label.
 */
export async function saveEdits(edits: readonly UnsavedEdit[]): Promise<number | undefined> {
  for (const [at, edit] of edits.entries()) {
    // A save that throws stops the logout just as one that answers false does.
    const saved = await edit.document.save().then(
      (ok) => ok,
      () => false,
    );
    if (!saved) return at;
  }
  return undefined;
}

/** Puts back what {@link discardEdits} threw away. */
export type PutBack = () => Promise<void>;

/** The editor group already showing `uri`, so a revert there opens no second editor. */
function columnShowing(uri: vscode.Uri): vscode.ViewColumn | undefined {
  return vscode.window.tabGroups.all.find((group) =>
    group.tabs.some(
      (tab) =>
        tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === uri.toString(),
    ),
  )?.viewColumn;
}

/**
 * Throw away `edits` by reverting each to its stored source, while the session can
 * still serve it, so closing the tab afterwards asks nothing. Best-effort: a tab
 * that won't revert stays dirty, and its save then says the session has ended.
 * Answers how to put the text back, for a logout that GemStone refuses.
 */
export async function discardEdits(edits: readonly UnsavedEdit[]): Promise<PutBack> {
  const kept = edits.map(({ document }) => ({ document, text: document.getText() }));
  for (const { document } of edits) {
    try {
      await vscode.window.showTextDocument(document, {
        preview: false,
        viewColumn: columnShowing(document.uri),
      });
      await vscode.commands.executeCommand('workbench.action.files.revert');
    } catch {
      /* left dirty, with the user's text */
    }
  }
  return async () => {
    const edit = new vscode.WorkspaceEdit();
    for (const { document, text } of kept) {
      const range = new vscode.Range(
        document.positionAt(0),
        document.positionAt(document.getText().length),
      );
      edit.replace(document.uri, range, text);
    }
    await vscode.workspace.applyEdit(edit);
  };
}

/**
 * What to tell the user when session `sessionId` ended without a chance to ask
 * about `labels`, or undefined when it left none.
 */
export function strandedEditsMessage(
  sessionId: number,
  why: string,
  labels: readonly string[],
): string | undefined {
  if (labels.length === 0) return undefined;
  const where =
    labels.length === 1
      ? 'Its text is still in its editor tab: copy it before closing the tab if you want to keep it.'
      : 'Their text is still in the editor tabs: copy it before closing them if you want to keep it.';
  return (
    `Session ${sessionId} ended because ${why}, so Jasper could not offer to save ` +
    `${unsavedEditsSummary(labels)}. ${where}`
  );
}

/**
 * Warn, when a session is removed without its logout having asked first (it has
 * a {@link SessionManager.whyEnded} reason), about the unsaved edits it left.
 */
export function watchForStrandedEdits(
  sessions: Pick<SessionManager, 'onDidRemoveSession' | 'whyEnded'>,
  documents: () => readonly vscode.TextDocument[] = () => vscode.workspace.textDocuments,
): vscode.Disposable {
  return sessions.onDidRemoveSession((id) => {
    const why = sessions.whyEnded(id);
    if (why === undefined) return;
    const message = strandedEditsMessage(
      id,
      why,
      unsavedEditsOn(id, documents()).map((e) => e.label),
    );
    if (message) void vscode.window.showWarningMessage(message);
  });
}

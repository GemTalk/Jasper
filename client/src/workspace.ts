import * as vscode from 'vscode';
import { logInfo } from './gciLog';
import { SMALLTALK_LANGUAGE } from './languageIds';
import { nextUntitledUri } from './untitledNames';
import { SYMBOLS } from './symbolGuide/symbolGuide';

const MOD_KEY = process.platform === 'darwin' ? 'Cmd' : 'Ctrl';

/** The template's sample lines, which the walkthrough's Display It and Inspect It buttons run. */
export const DISPLAY_IT_SAMPLE = '6 * 7';
export const INSPECT_IT_SAMPLE = 'System myUserProfile';

export const WORKSPACE_TEMPLATE = `"Workspace — a scratch pad for GemStone Smalltalk.
 Put the cursor on a line (or select an expression), then evaluate it:
   Display It   <${MOD_KEY}>+<K> then <D>   show the result beside the code
   Execute It   <${MOD_KEY}>+<K> then <E>   run it, showing no result
   Inspect It   <${MOD_KEY}>+<K> then <I>   open the result in the Inspector
   Debug It     <${MOD_KEY}>+<K> then <R>   run it in the debugger
 (each is a two-keypress chord). A change is kept in the database only once it
 is committed: Commit is on your session's row in Logins & Sessions.
 To open new workspaces empty, turn off the gemstone.workspace.helpText setting."

"Display It on the next line — it shows  ${SYMBOLS.displayItResult.glyph} 42  after it. Enter inserts that, Esc dismisses it."
${DISPLAY_IT_SAMPLE}

"Inspect It on the next line — opens your user profile in the Inspector"
${INSPECT_IT_SAMPLE}
`;

/** Text documents showing in an editor tab, as URI strings. */
function openTabUris(): string[] {
  return vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .flatMap((tab) => (tab.input instanceof vscode.TabInputText ? [tab.input.uri.toString()] : []));
}

/** `Workspace`, then `Workspace 2`, … — the first with no open tab. */
export function workspaceUri(openUris: string[]): vscode.Uri {
  return nextUntitledUri('Workspace', '', openUris);
}

/**
 * Open a new GemStone Workspace scratch buffer — another each time, so several
 * can be open at once.
 *
 * Each is a *named* untitled URI (`untitled:Workspace`, `untitled:Workspace 2`,
 * …) rather than `openTextDocument({content})`. An anonymous untitled doc is
 * titled "Untitled-N" and — because it carries unsaved content — VS Code's
 * hot-exit restores it under a *fresh* number on every window reload, so the
 * buffers pile up. A named doc keeps its title across reloads. (An editable
 * buffer with content is still "dirty" — only a saved file is ever truly clean
 * — but it no longer multiplies or loses its name.)
 */
export async function openWorkspace(
  viewColumn?: vscode.ViewColumn,
): Promise<vscode.TextEditor | undefined> {
  logInfo('[Workspace] opening workspace document');
  try {
    const uri = workspaceUri(openTabUris());
    const doc = await vscode.workspace.openTextDocument(uri);
    if (doc.languageId !== SMALLTALK_LANGUAGE) {
      await vscode.languages.setTextDocumentLanguage(doc, SMALLTALK_LANGUAGE);
    }
    // Seed the template only into a fresh, empty buffer — never into a doc that
    // hot-exit just restored with the user's own content.
    const helpText = vscode.workspace
      .getConfiguration('gemstone')
      .get<boolean>('workspace.helpText', true);
    if (helpText && doc.getText().length === 0) {
      const edit = new vscode.WorkspaceEdit();
      edit.insert(uri, new vscode.Position(0, 0), WORKSPACE_TEMPLATE);
      await vscode.workspace.applyEdit(edit);
    }
    const editor = await vscode.window.showTextDocument(doc, { preview: false, viewColumn });
    logInfo('[Workspace] opened successfully');
    return editor;
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    logInfo(`[Workspace] ERROR: ${msg}`);
    return undefined;
  }
}

/** A Smalltalk comment line giving the prompt the Jasper Assistant was answering, or nothing
 *  when it was not answering one. */
export function promptComment(prompt: string | undefined): string {
  return prompt ? `"Prompt: ${prompt.replace(/\s+/g, ' ').trim().replace(/"/g, '""')}"\n` : '';
}

/** A new Workspace, `<Class> example`, holding an example the Jasper Assistant wrote for
 *  `prompt`. */
export async function openExampleWorkspace(
  className: string,
  code: string,
  prompt?: string,
): Promise<void> {
  const header =
    `"Trying ${className}, an example from the Jasper Assistant. Put the cursor on an\n` +
    ` expression, then Display It (<${MOD_KEY}>+<K> then <D>) or Inspect It (<${MOD_KEY}>+<K> then <I>).\n` +
    ` Jasper has not run this example. Make sure you understand what ${className} does before\n you run it."\n` +
    promptComment(prompt) +
    '\n';
  await openCodeWorkspace(`${className} example`, `${header}${code.trim()}\n`);
}

/** Open a new Workspace named `name` (or `name 2`, …) holding `text`. */
export async function openCodeWorkspace(name: string, text: string): Promise<void> {
  // Skip names a document still holds, not just open tabs, so the text never lands after
  // the text of one that was closed or that hot exit restored.
  const taken = [...openTabUris(), ...vscode.workspace.textDocuments.map((d) => d.uri.toString())];
  const uri = nextUntitledUri(name, '', taken);
  const doc = await vscode.workspace.openTextDocument(uri);
  if (doc.languageId !== SMALLTALK_LANGUAGE) {
    await vscode.languages.setTextDocumentLanguage(doc, SMALLTALK_LANGUAGE);
  }
  const edit = new vscode.WorkspaceEdit();
  edit.insert(uri, new vscode.Position(0, 0), text);
  await vscode.workspace.applyEdit(edit);
  await vscode.window.showTextDocument(doc, { preview: false });
}

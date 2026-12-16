import * as fs from 'fs';
import * as vscode from 'vscode';
import { JASPER_EXTENSION_ID } from './extensionId';
import { DISPLAY_IT_SAMPLE, INSPECT_IT_SAMPLE, openWorkspace } from './workspace';

export const GETTING_STARTED_WALKTHROUGH_ID = `${JASPER_EXTENSION_ID}#gemstoneGettingStarted`;

/** The walkthrough's step pages, as `resources/walkthrough/<page>.md`. */
export function walkthroughPageUri(extensionUri: vscode.Uri, page: string): vscode.Uri {
  return vscode.Uri.joinPath(extensionUri, 'resources', 'walkthrough', `${page}.md`);
}

/**
 * Open a Getting Started step's full page as a Markdown preview beside the walkthrough.
 * VS Code hides a walkthrough's detail pane when the editor is narrow, so each step's text
 * links here to keep the page reachable at any width. `page` arrives from a command link,
 * so only a bare name is accepted: never a path out of the walkthrough folder.
 */
export async function openWalkthroughPage(extensionUri: vscode.Uri, page: unknown): Promise<void> {
  const uri =
    typeof page === 'string' && /^[A-Za-z]+$/.test(page)
      ? walkthroughPageUri(extensionUri, page)
      : undefined;
  if (!uri || !fs.existsSync(uri.fsPath)) {
    void vscode.window.showErrorMessage(
      `There is no Getting Started page named "${String(page)}".`,
    );
    return;
  }
  try {
    await vscode.commands.executeCommand('markdown.showPreviewToSide', uri);
  } catch (e: unknown) {
    void vscode.window.showErrorMessage(
      `Couldn't open the Getting Started page: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

/**
 * Open the Getting Started walkthrough, at `step` when it names one, so a page can link to
 * another step. A command run from a menu may be handed something else; that opens the
 * walkthrough at its start.
 */
export function openGettingStarted(step?: unknown): Thenable<unknown> {
  const target =
    typeof step === 'string' && /^[A-Za-z]+$/.test(step)
      ? { category: GETTING_STARTED_WALKTHROUGH_ID, step }
      : GETTING_STARTED_WALKTHROUGH_ID;
  return vscode.commands.executeCommand('workbench.action.openWalkthrough', target, false);
}

const SAMPLES: Record<string, string> = {
  'gemstone.displayIt': DISPLAY_IT_SAMPLE,
  'gemstone.inspectIt': INSPECT_IT_SAMPLE,
};

function isWorkspace(editor: vscode.TextEditor): boolean {
  const uri = editor.document.uri;
  return uri.scheme === 'untitled' && /^Workspace( \d+)?$/.test(uri.path);
}

/**
 * Run Display It or Inspect It on the workspace's sample line, for the walkthrough's buttons.
 * Run directly, those commands act on the active text editor, and from the walkthrough there
 * is none, so they only said "No active text editor". This focuses a workspace on screen
 * (opening one beside the walkthrough if none is), puts the cursor on the sample line, and
 * runs the command there.
 */
export async function runWorkspaceSample(command: unknown): Promise<void> {
  const sample = typeof command === 'string' ? SAMPLES[command] : undefined;
  if (!sample) return;
  const shown = vscode.window.visibleTextEditors.filter(isWorkspace);
  const withSample = shown.find((e) => lineOf(e.document, sample) !== undefined);
  const editor = withSample
    ? await vscode.window.showTextDocument(withSample.document, withSample.viewColumn)
    : await openWorkspace(vscode.ViewColumn.Beside);
  if (!editor) return;
  const line = lineOf(editor.document, sample);
  if (line === undefined) {
    void vscode.window.showInformationMessage(
      `Put the cursor on an expression in the workspace, then try again.`,
    );
    return;
  }
  const end = editor.document.lineAt(line).range.end;
  editor.selection = new vscode.Selection(line, 0, line, end.character);
  await vscode.commands.executeCommand(command as string);
}

function lineOf(document: vscode.TextDocument, text: string): number | undefined {
  for (let i = 0; i < document.lineCount; i++) {
    if (document.lineAt(i).text.trim() === text) return i;
  }
  return undefined;
}

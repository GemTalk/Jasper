import * as crypto from 'crypto';
import * as vscode from 'vscode';
import { SYMBOL_AREAS, type SymbolAreaId } from './symbolGuide';
import { renderSymbolGuideHtml } from './symbolGuideHtml';

export const SHOW_SYMBOL_GUIDE = 'gemstone.showSymbolGuide';
export const SYMBOL_GUIDE_VIEW_TYPE = 'gemstoneSymbolGuide';

/**
 * The palette command opens the whole guide. Each area also gets
 * `gemstone.showSymbolGuide.<area>`, because a view's or panel's title-bar
 * button passes no argument to say where it was clicked.
 */
export function registerSymbolGuideCommands(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand(SHOW_SYMBOL_GUIDE, () => showSymbolGuide(context.extensionUri)),
    ...SYMBOL_AREAS.map((area) =>
      vscode.commands.registerCommand(`${SHOW_SYMBOL_GUIDE}.${area.id}`, () =>
        showSymbolGuide(context.extensionUri, area.id),
      ),
    ),
  );
}

let current: vscode.WebviewPanel | undefined;

/** Opens the Symbol Guide panel, or brings back the open one, at the area's section. */
export function showSymbolGuide(extensionUri: vscode.Uri, area?: SymbolAreaId): void {
  try {
    if (current) {
      current.reveal();
      void current.webview.postMessage({ command: 'show', area });
      return;
    }
    const codicons = vscode.Uri.joinPath(
      extensionUri,
      'node_modules',
      '@vscode',
      'codicons',
      'dist',
    );
    const panel = vscode.window.createWebviewPanel(
      SYMBOL_GUIDE_VIEW_TYPE,
      'Symbol Guide',
      // Beside, so a panel whose ? opened it stays in view next to it.
      vscode.ViewColumn.Beside,
      { enableScripts: true, enableFindWidget: true, localResourceRoots: [codicons] },
    );
    panel.webview.html = renderSymbolGuideHtml({
      codiconCssUri: panel.webview
        .asWebviewUri(vscode.Uri.joinPath(codicons, 'codicon.css'))
        .toString(),
      cspSource: panel.webview.cspSource,
      nonce: crypto.randomBytes(16).toString('hex'),
      area,
    });
    panel.onDidDispose(() => {
      current = undefined;
    });
    current = panel;
  } catch (e) {
    void vscode.window.showErrorMessage(
      `Could not open the Symbol Guide: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

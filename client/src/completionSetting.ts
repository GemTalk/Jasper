import * as vscode from 'vscode';
import type { ProvideCompletionItemsSignature } from 'vscode-languageclient';

/** Read on every request, so changing the setting takes effect without a reload. */
export function completionEnabled(): boolean {
  return vscode.workspace.getConfiguration('gemstone').get<boolean>('autoCompletion.enabled', true);
}

/**
 * `Middleware.provideCompletionItem`: the language server offers completions of its
 * own, beside the live-stone ones from `GemStoneCompletionProvider`, so the setting
 * has to stop both.
 */
export function provideCompletionItem(
  document: vscode.TextDocument,
  position: vscode.Position,
  context: vscode.CompletionContext,
  token: vscode.CancellationToken,
  next: ProvideCompletionItemsSignature,
): vscode.ProviderResult<vscode.CompletionItem[] | vscode.CompletionList> {
  if (!completionEnabled()) return [];
  return next(document, position, context, token);
}

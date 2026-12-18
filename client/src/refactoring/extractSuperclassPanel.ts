/**
 * The paginated extract-superclass preview panel. Shows every staged change (the new
 * superclass, each re-parented/reversioned class, each hoisted method) as a required row, fetches
 * further pages on demand, and applies server-side (no commit). Resolves with the apply result, or
 * undefined if cancelled or closed before applying. UI-only: the caller supplies the
 * page/apply/cleanup handlers.
 *
 * Reuses Jasper's webview convention and the shared renameMethodPanelView.js (read at runtime,
 * injected under a nonce). Every row is required (checked + disabled), so the deselected set the
 * view reports is always empty.
 */
import * as vscode from 'vscode';
import { panelEnding } from './panelEnding';
import * as crypto from 'crypto';
import {
  StartExtractSuperPreview,
  ExtractSuperPreviewPage,
  ExtractSuperApplyResult,
} from './extractSuperclassPreview';
import { renderExtractSuperPanelHtml, renderExtractSuperCards } from './extractSuperclassPanelHtml';
import { readPreviewPanelScript } from '../webviewAssets';

const panelJs = readPreviewPanelScript('renameMethodPanelView.js', 'refactoring');

export interface ExtractSuperPanelHandlers {
  loadPage: (offset: number) => Promise<ExtractSuperPreviewPage>;
  apply: (deselectedIds: string[]) => Promise<ExtractSuperApplyResult>;
  cleanup: () => void;
}

/** Show the paginated preview; resolve with the apply result, or undefined if the user
 *  cancelled or closed it before applying. `heading` names the operation + target. */
export function showExtractSuperclassPanel(
  heading: string,
  start: StartExtractSuperPreview,
  handlers: ExtractSuperPanelHandlers,
): Promise<ExtractSuperApplyResult | undefined> {
  const panel = vscode.window.createWebviewPanel(
    'gemstoneExtractSuperclass',
    heading,
    vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] },
  );

  const nonce = crypto.randomBytes(16).toString('hex');
  panel.webview.html = renderExtractSuperPanelHtml({
    heading,
    total: start.total,
    changes: start.page.changes,
    done: start.page.done,
    outOfScope: start.outOfScope,
    nonce,
    script: panelJs,
  });

  let offset = start.page.nextOffset;
  let done = start.page.done;

  return new Promise<ExtractSuperApplyResult | undefined>((resolve) => {
    const ending = panelEnding<ExtractSuperApplyResult>(panel, handlers.cleanup, resolve);

    const fetchOne = async (): Promise<boolean> => {
      const page = await ending.load(() => handlers.loadPage(offset));
      void panel.webview.postMessage({
        command: 'appendChanges',
        html: renderExtractSuperCards(page.changes),
        done: page.done,
      });
      offset = page.nextOffset;
      done = page.done;
      return done;
    };

    let loading = false;
    // Apply is one-shot per panel: `handlers.apply` creates a class and reversions a subtree
    // server-side, so a second dispatch (a double-click on Apply, or a replayed/synthetic webview
    // message that bypasses the view's own guard) would re-apply it — hitting "class already
    // exists" and surfacing a spurious failure after a real success. Cleared only in the catch
    // below, which leaves the panel open for a retry unless its tab was closed.
    let applying = false;
    panel.webview.onDidReceiveMessage((message) => {
      void (async () => {
        try {
          if (message?.command === 'loadMore' || message?.command === 'loadAll') {
            if (loading || ending.applying) return;
            if (done) {
              void panel.webview.postMessage({ command: 'busyDone' });
              return;
            }
            loading = true;
            try {
              if (message.command === 'loadAll') {
                while (!done && !ending.closed) {
                  await fetchOne();
                }
              } else {
                await fetchOne();
              }
            } finally {
              loading = false;
            }
          } else if (message?.command === 'apply') {
            if (applying || loading) return;
            applying = true;
            const deselected: string[] = Array.isArray(message.deselected)
              ? message.deselected
              : [];
            const result = await ending.apply(() => handlers.apply(deselected));
            ending.finish(result);
          } else if (message?.command === 'cancel') {
            ending.cancel();
          }
        } catch (e: unknown) {
          loading = false;
          applying = false;
          const msg = e instanceof Error ? e.message : String(e);
          ending.failed(
            () => void vscode.window.showErrorMessage(`Extract-superclass preview: ${msg}`),
          );
        }
      })();
    });
  });
}

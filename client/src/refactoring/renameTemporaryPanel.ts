/**
 * The rename-temporary/argument preview panel. Shows the single method
 * before/after; Apply is server-side (recompile the one method, no commit). It is
 * method-local and all-or-nothing, so there is no per-change selection — Apply
 * always sends an empty deselected set. Resolves with the apply result, or
 * undefined if cancelled or closed before applying. The caller supplies the page/apply/cleanup
 * handlers so this stays UI-only.
 *
 * Reuses the SHARED webview behaviour renameMethodPanelView.js. Its DOM contract
 * (li.change[data-id], #apply/#cancel/#more/#loadAll, diff toggle) is satisfied by
 * our HTML; with no `.sel` checkboxes, its deselected-id computation is always
 * empty, so Apply reports `deselected: []`.
 */
import * as vscode from 'vscode';
import { panelEnding } from './panelEnding';
import * as crypto from 'crypto';
import { StartTemporaryPreview, PreviewPage, ApplyResult } from './renameTemporaryPreview';
import { renderTemporaryPanelHtml, renderTemporaryCards } from './renameTemporaryPanelHtml';
import { readPreviewPanelScript } from '../webviewAssets';

const panelJs = readPreviewPanelScript('renameMethodPanelView.js', 'refactoring');

export interface RenameTemporaryPanelHandlers {
  loadPage: (offset: number) => Promise<PreviewPage>;
  apply: () => Promise<ApplyResult>;
  cleanup: () => void;
}

/** Show the preview; resolve with the apply result, or undefined if the user
 *  cancelled or closed it before applying. */
export function showRenameTemporaryPanel(
  oldName: string,
  newName: string,
  start: StartTemporaryPreview,
  handlers: RenameTemporaryPanelHandlers,
): Promise<ApplyResult | undefined> {
  const panel = vscode.window.createWebviewPanel(
    'gemstoneRenameTemporary',
    `Rename ${oldName} → ${newName}`,
    vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] },
  );

  const nonce = crypto.randomBytes(16).toString('hex');
  panel.webview.html = renderTemporaryPanelHtml({
    oldName,
    newName,
    total: start.total,
    changes: start.page.changes,
    done: start.page.done,
    outOfScope: start.outOfScope,
    nonce,
    script: panelJs,
  });

  let offset = start.page.nextOffset;
  let done = start.page.done;

  return new Promise<ApplyResult | undefined>((resolve) => {
    const ending = panelEnding<ApplyResult>(panel, handlers.cleanup, resolve);

    const fetchOne = async (): Promise<boolean> => {
      const page = await ending.load(() => handlers.loadPage(offset));
      offset = page.nextOffset;
      done = page.done;
      void panel.webview.postMessage({
        command: 'appendChanges',
        html: renderTemporaryCards(page.changes),
        done,
      });
      return done;
    };

    let loading = false;
    // Apply is one-shot per panel: `handlers.apply` performs the change set server-side, so a
    // second dispatch (a double-click on Apply, or a replayed webview message) would apply it a
    // second time. Cleared only in the catch below, which leaves the panel open for a retry
    // unless its tab was closed.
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
            // All-or-nothing: ignore any reported deselection and apply everything.
            const result = await ending.apply(() => handlers.apply());
            ending.finish(result);
          } else if (message?.command === 'cancel') {
            ending.cancel();
          }
        } catch (e: unknown) {
          loading = false;
          applying = false;
          const msg = e instanceof Error ? e.message : String(e);
          ending.failed(() => void vscode.window.showErrorMessage(`Rename preview: ${msg}`));
        }
      })();
    });
  });
}

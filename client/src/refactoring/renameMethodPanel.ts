/**
 * The paginated rename-method preview panel. Shows the first page of changes and fetches further
 * pages on demand ("More" / "Load all"); Apply is server-side and reports only the deselected ids
 * (so unloaded changes apply by default). Resolves with the apply result, or undefined if cancelled
 * or closed before applying. The caller supplies the page/apply/cleanup handlers so this stays
 * UI-only.
 *
 * Reuses Jasper's webview convention: DOM behaviour lives in
 * renameMethodPanelView.js (read at runtime, injected under a nonce).
 */
import * as vscode from 'vscode';
import { panelEnding } from './panelEnding';
import * as crypto from 'crypto';
import { StartPreview, PreviewPage, ApplyResult } from './renameMethodPreview';
import { renderMethodPanelHtml, renderMethodCards } from './renameMethodPanelHtml';
import { readPreviewPanelScript } from '../webviewAssets';

const panelJs = readPreviewPanelScript('renameMethodPanelView.js', 'refactoring');

export interface RenameMethodPanelHandlers {
  /** Fetch the page starting at `offset` (1-based). */
  loadPage: (offset: number) => Promise<PreviewPage>;
  /** Apply server-side, skipping `deselectedIds`; no commit. */
  apply: (deselectedIds: string[]) => Promise<ApplyResult>;
  /** Drop the preview session (called exactly once when the panel closes). */
  cleanup: () => void;
}

/** Show the paginated preview; resolve with the apply result, or undefined if the
 *  user cancelled or closed it before applying. */
export function showRenameMethodPanel(
  oldSelector: string,
  newSelector: string,
  start: StartPreview,
  handlers: RenameMethodPanelHandlers,
): Promise<ApplyResult | undefined> {
  const panel = vscode.window.createWebviewPanel(
    'gemstoneRenameMethod',
    `Rename ${oldSelector} → ${newSelector}`,
    vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] },
  );

  const nonce = crypto.randomBytes(16).toString('hex');
  panel.webview.html = renderMethodPanelHtml({
    oldSelector,
    newSelector,
    total: start.total,
    changes: start.page.changes,
    done: start.page.done,
    outOfScope: start.outOfScope,
    skippedMethods: start.skippedMethods,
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
        html: renderMethodCards(page.changes),
        done,
      });
      return done;
    };

    // One page fetch (or the load-all loop) at a time — the session can't run
    // two GCI calls at once, and overlapping clicks would otherwise collide.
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
          ending.failed(() => void vscode.window.showErrorMessage(`Rename preview: ${msg}`));
        }
      })();
    });
  });
}

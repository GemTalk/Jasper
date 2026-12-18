/**
 * The paginated rename-class preview panel. Shows the first page of changes and fetches more
 * on demand ("More" / "Load all"); Apply is server-side and reports only the deselected ids.
 * Resolves with the apply result, or undefined if cancelled or closed before applying. The caller
 * supplies the page/apply/cleanup handlers so this stays UI-only.
 *
 * Reuses the SHARED webview behaviour renameMethodPanelView.js (checkbox
 * bookkeeping, diff toggle, pagination, apply dispatch) — the DOM contract
 * (li.change[data-id], .sel checkboxes, #apply/#cancel/#more/#loadAll) is
 * identical, and structural changes render as disabled checkboxes so they are
 * never reported as deselected.
 */
import * as vscode from 'vscode';
import { panelEnding } from './panelEnding';
import * as crypto from 'crypto';
import { StartClassPreview, PreviewPage, ApplyResult } from './renameClassPreview';
import { renderClassPanelHtml, renderClassCards } from './renameClassPanelHtml';
import { readPreviewPanelScript, readWebviewScript } from '../webviewAssets';

// The row qualifier goes first: the panel script calls it as the first page and every later one
// lands, to qualify a class name a later page has made ambiguous.
const panelJs =
  readWebviewScript('rowQualifierView.js', 'refactoring') +
  '\n' +
  readPreviewPanelScript('renameMethodPanelView.js', 'refactoring');

export interface RenameClassPanelHandlers {
  loadPage: (offset: number) => Promise<PreviewPage>;
  apply: (deselectedIds: string[]) => Promise<ApplyResult>;
  cleanup: () => void;
}

/** The chosen options that affect how the preview banner describes the outcome. */
export interface RenameClassPanelOptions {
  recompileSubclasses: boolean;
  migrateInstances: boolean;
  removeOldFromHistory: boolean;
}

/** Show the paginated preview; resolve with the apply result, or undefined if the
 *  user cancelled or closed it before applying. */
export function showRenameClassPanel(
  oldName: string,
  newName: string,
  start: StartClassPreview,
  options: RenameClassPanelOptions,
  handlers: RenameClassPanelHandlers,
): Promise<ApplyResult | undefined> {
  const panel = vscode.window.createWebviewPanel(
    'gemstoneRenameClass',
    `Rename ${oldName} → ${newName}`,
    vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] },
  );

  const nonce = crypto.randomBytes(16).toString('hex');
  panel.webview.html = renderClassPanelHtml({
    oldName,
    newName,
    total: start.total,
    changes: start.page.changes,
    done: start.page.done,
    outOfScope: start.outOfScope,
    skippedMethods: start.skippedMethods,
    recompileSubclasses: options.recompileSubclasses,
    migrateInstances: options.migrateInstances,
    removeOldFromHistory: options.removeOldFromHistory,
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
        html: renderClassCards(page.changes),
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

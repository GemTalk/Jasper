/**
 * The paginated inline-method preview panel. Shows the required core change
 * (the rewritten caller) plus, when the inlined call was the target's last sender,
 * a deselectable removal of the now-unused target. Fetches further pages on demand
 * and applies server-side reporting only the DESELECTED ids (so the core recompile,
 * whose checkbox is disabled, always applies; the removal is unchecked by default and
 * applies only when the user ticks it — a method deletion is opt-in, never automatic).
 * Resolves with the apply result, or undefined if cancelled or closed before applying. UI-only: the
 * caller supplies the page/apply/cleanup handlers.
 *
 * Reuses Jasper's webview convention and the shared renameMethodPanelView.js (read
 * at runtime, injected under a nonce) for checkbox/diff/pagination/apply behaviour.
 */
import * as vscode from 'vscode';
import { panelEnding } from './panelEnding';
import * as crypto from 'crypto';
import { StartInlinePreview, PreviewPage, ApplyResult } from './inlineMethodPreview';
import { renderInlinePanelHtml, renderInlineCards } from './inlineMethodPanelHtml';
import { readPreviewPanelScript } from '../webviewAssets';

const panelJs = readPreviewPanelScript('renameMethodPanelView.js', 'refactoring');

/** The one leading change (the rewritten caller) is always required. */
const CORE_COUNT = 1;

export interface InlineMethodPanelHandlers {
  /** Fetch the page starting at `offset` (1-based). */
  loadPage: (offset: number) => Promise<PreviewPage>;
  /** Apply server-side, skipping `deselectedIds` (the removal only); no commit. */
  apply: (deselectedIds: string[]) => Promise<ApplyResult>;
  /** Drop the preview session (called exactly once when the panel closes). */
  cleanup: () => void;
}

/** Show the paginated preview; resolve with the apply result, or undefined if the
 *  user cancelled or closed it before applying. */
export function showInlineMethodPanel(
  targetSelector: string,
  start: StartInlinePreview,
  handlers: InlineMethodPanelHandlers,
): Promise<ApplyResult | undefined> {
  const panel = vscode.window.createWebviewPanel(
    'gemstoneInlineMethod',
    `Inline ${targetSelector}`,
    vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] },
  );

  const nonce = crypto.randomBytes(16).toString('hex');
  panel.webview.html = renderInlinePanelHtml({
    targetSelector,
    total: start.total,
    coreCount: CORE_COUNT,
    lastSender: start.lastSender,
    changes: start.page.changes,
    done: start.page.done,
    outOfScope: start.outOfScope,
    nonce,
    script: panelJs,
  });

  let offset = start.page.nextOffset;
  let done = start.page.done;
  let loaded = start.page.changes.length;

  return new Promise<ApplyResult | undefined>((resolve) => {
    const ending = panelEnding<ApplyResult>(panel, handlers.cleanup, resolve);

    const fetchOne = async (): Promise<boolean> => {
      const page = await ending.load(() => handlers.loadPage(offset));
      void panel.webview.postMessage({
        command: 'appendChanges',
        html: renderInlineCards(page.changes, loaded, CORE_COUNT),
        done: page.done,
      });
      offset = page.nextOffset;
      done = page.done;
      loaded += page.changes.length;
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
          ending.failed(() => void vscode.window.showErrorMessage(`Inline preview: ${msg}`));
        }
      })();
    });
  });
}

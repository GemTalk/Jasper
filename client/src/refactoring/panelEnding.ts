/**
 * How a refactoring preview panel ends: once, with cleanup, on Apply, Cancel or a closed tab.
 *
 * The panel's Cancel can't stop an apply that has started; stopping one part-way is left to the
 * progress notification's Cancel, on purpose. So while one runs, Cancel is ignored
 * and a closed tab waits for the apply: the caller gets the real result, and arms Undo,
 * auto-commits and refreshes as after any apply. A closed tab also waits for a page being
 * loaded, since dropping the preview while either call holds the session is refused.
 */
import * as vscode from 'vscode';

export interface PanelEnding<T> {
  /** Ends the panel with `result` (undefined = nothing applied). Later calls do nothing. */
  finish(result: T | undefined): void;
  /** The user's Cancel: closes the panel, unless an apply is running. */
  cancel(): void;
  /** Runs the apply, holding off Cancel and the tab's close until it returns. */
  apply<R extends T>(run: () => Promise<R>): Promise<R>;
  /** Loads a page, holding off the tab's close until it returns. */
  load<R>(run: () => Promise<R>): Promise<R>;
  /** After an error: lets the panel be used again, or, if its tab was closed meanwhile (its
   *  webview is gone then), ends it as cancelled once nothing holds the session. */
  recover(): void;
  /** After an error: shows it, unless it only came from a page load on a closed tab, then
   *  recovers. */
  failed(showError: () => void): void;
  /** An apply is running. */
  readonly applying: boolean;
  /** The user closed the tab. */
  readonly closed: boolean;
  /** The panel has ended: its result is resolved and `cleanup` has run. Stronger than `closed`. */
  readonly settled: boolean;
}

export function panelEnding<T>(
  panel: vscode.WebviewPanel,
  cleanup: () => void,
  resolve: (result: T | undefined) => void,
): PanelEnding<T> {
  let settled = false;
  let closed = false;
  let applyRunning = false;
  let applyFailed = false;
  let loadsRunning = 0;
  const sessionFree = (): boolean => !applyRunning && loadsRunning === 0;

  const ending: PanelEnding<T> = {
    finish(result) {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
      if (!closed) panel.dispose();
    },
    cancel() {
      if (!applyRunning) panel.dispose();
    },
    async apply(run) {
      applyRunning = true;
      try {
        return await run();
      } catch (e) {
        applyFailed = true;
        throw e;
      } finally {
        applyRunning = false;
      }
    },
    async load(run) {
      loadsRunning++;
      try {
        return await run();
      } finally {
        loadsRunning--;
        if (closed && sessionFree()) ending.finish(undefined);
      }
    },
    recover() {
      if (closed) {
        if (sessionFree()) ending.finish(undefined);
      } else if (!applyRunning) {
        void panel.webview.postMessage({ command: 'busyDone' });
      }
    },
    failed(showError) {
      if (!closed || applyFailed) showError();
      applyFailed = false;
      ending.recover();
    },
    get applying() {
      return applyRunning;
    },
    get closed() {
      return closed;
    },
    get settled() {
      return settled;
    },
  };

  panel.onDidDispose(() => {
    closed = true;
    if (sessionFree()) ending.finish(undefined);
  });
  return ending;
}

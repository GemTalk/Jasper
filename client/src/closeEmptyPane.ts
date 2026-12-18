import * as vscode from 'vscode';

/** Back-off for closing a pane whose last tab was just closed: the close is asynchronous, so the
 *  pane can still report the tab for a tick or two. */
const RETRY_DELAYS_MS = [0, 32, 128, 512, 1000];

/**
 * Close the pane at `column` once its tabs are gone, for a tab VS Code restored and we then closed.
 * VS Code closes an emptied pane only when its last tab closes in ordinary use, not while the
 * window is still opening, so without this the pane stays, blank.
 *
 * Polls because the tab closes are VS Code's own, with no promise to await. Gives up when the pane
 * is gone, still holds a tab after the back-off (it may be the user's), or `stillMeant` says
 * `column` no longer names the pane it was read for. `stillMeant` is asked before the first look
 * too, not only between retries, because the caller may itself have been waiting.
 */
export async function closeEmptyPane(
  column: vscode.ViewColumn | undefined,
  stillMeant: () => boolean = () => true,
): Promise<void> {
  if (column === undefined) return;
  for (const delayMs of RETRY_DELAYS_MS) {
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    if (!stillMeant()) return;
    const group = vscode.window.tabGroups.all.find((g) => g.viewColumn === column);
    if (!group) return;
    if (group.tabs.length > 0) continue;
    try {
      await vscode.window.tabGroups.close(group);
    } catch {
      // VS Code closed it first.
    }
    return;
  }
}

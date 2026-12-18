import * as vscode from 'vscode';
import * as queries from '../browserQueries';
import { messageOf } from '../messageOf';
import { ActiveSession } from '../sessionManager';

export interface ClassPickItem extends vscode.QuickPickItem {
  entry: queries.ClassNameEntry;
}

/**
 * Run `fn` behind a modal progress notification, surfacing any thrown error as
 * an error message. Returns `undefined` when the work failed. `fn` may be
 * synchronous — the notification still shows for the duration of the call.
 */
export async function withLoadingProgress<T>(
  title: string,
  failLabel: string,
  fn: () => T,
): Promise<T | undefined> {
  try {
    return await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title, cancellable: false },
      () => Promise.resolve(fn()),
    );
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    vscode.window.showErrorMessage(`${failLabel}: ${msg}`);
    return undefined;
  }
}

/**
 * Load every class name without blocking VS Code. A load that runs long shows a notification with
 * Cancel. Returns `undefined` when the load failed (the error is already surfaced to the user),
 * was cancelled, or was refused because the session is busy (the runner has already said what holds it).
 */
export async function loadAllClassNames(
  session: ActiveSession,
): Promise<queries.ClassNameEntry[] | undefined> {
  try {
    return await queries.getAllClassNamesAsync(session);
  } catch (e: unknown) {
    if (queries.isQuietEnding(e)) return undefined;
    void vscode.window.showErrorMessage(`Failed to load classes: ${messageOf(e)}`);
    return undefined;
  }
}

/**
 * Load the full class list and map it to quick-pick items, sorted by class name, then dictionary
 * name. Returns `undefined` when the load didn't finish (see {@link loadAllClassNames}).
 */
export async function loadClassPickItems(
  session: ActiveSession,
): Promise<ClassPickItem[] | undefined> {
  const entries = await loadAllClassNames(session);
  if (!entries) return undefined;

  // The stone answers dictionary by dictionary, unsorted within each.
  const { compare } = new Intl.Collator();
  const sorted = [...entries].sort(
    (a, b) =>
      compare(a.className, b.className) ||
      compare(a.dictName, b.dictName) ||
      a.dictIndex - b.dictIndex,
  );
  return sorted.map((e) => ({
    label: e.className,
    description: e.dictName,
    entry: e,
  }));
}

/** Show the class list to pick from; `undefined` when it failed to load or was dismissed. */
export async function pickClass(session: ActiveSession): Promise<ClassPickItem | undefined> {
  const items = await loadClassPickItems(session);
  if (!items) return undefined;
  return await vscode.window.showQuickPick(items, {
    placeHolder: 'Type to find a class…',
    matchOnDescription: true,
  });
}

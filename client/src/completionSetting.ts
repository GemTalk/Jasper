import * as vscode from 'vscode';
import type { ProvideCompletionItemsSignature } from 'vscode-languageclient';

/** Read on every request, so changing the setting takes effect without a reload. */
export function completionEnabled(): boolean {
  return vscode.workspace.getConfiguration('gemstone').get<boolean>('autoCompletion.enabled', true);
}

/**
 * `Middleware.provideCompletionItem`: the language server offers completions of its
 * own, beside the live-stone ones from `GemStoneCompletionProvider`, so the setting
 * has to stop both. While a session answers for the document, the stone's method names
 * replace the server's fixed list of common ones, which would repeat them and offer
 * methods the receiver doesn't have. The server's variables, pseudo-variables and
 * constants stay, and with no session its whole list is all there is.
 */
export function completionMiddleware(hasSession: (document: vscode.TextDocument) => boolean) {
  return (
    document: vscode.TextDocument,
    position: vscode.Position,
    context: vscode.CompletionContext,
    token: vscode.CancellationToken,
    next: ProvideCompletionItemsSignature,
  ): vscode.ProviderResult<vscode.CompletionItem[] | vscode.CompletionList> => {
    if (!completionEnabled()) return [];
    const result = next(document, position, context, token);
    if (!hasSession(document)) return result;
    return Promise.resolve(result).then(withoutMethodNames);
  };
}

function withoutMethodNames(
  result: vscode.CompletionItem[] | vscode.CompletionList | null | undefined,
): vscode.CompletionItem[] | vscode.CompletionList | null | undefined {
  if (!result) return result;
  const others = (items: vscode.CompletionItem[]) =>
    items.filter((i) => i.kind !== vscode.CompletionItemKind.Method);
  return Array.isArray(result)
    ? others(result)
    : new vscode.CompletionList(others(result.items), result.isIncomplete);
}

/** Languages whose `editor.wordBasedSuggestions` Jasper turned off, so only those are turned back on. */
const TURNED_OFF_KEY = 'gemstone.wordSuggestionsTurnedOff';

/** `editor.wordBasedSuggestions` for one language, in the user's settings. */
export interface WordSuggestionSettings {
  read(languageId: string): unknown;
  write(languageId: string, value: 'off' | undefined): Thenable<void>;
}

export const userSettings: WordSuggestionSettings = {
  read: (languageId) =>
    vscode.workspace.getConfiguration('editor', { languageId }).inspect('wordBasedSuggestions')
      ?.globalLanguageValue,
  write: async (languageId, value) => {
    const target = vscode.ConfigurationTarget.Global;
    await vscode.workspace
      .getConfiguration('editor', { languageId })
      .update('wordBasedSuggestions', value, target, true);
    if (value !== undefined) return;
    // Removing the last key leaves an empty `"[languageId]": {}` behind in settings.json.
    const block = `[${languageId}]`;
    const root = vscode.workspace.getConfiguration('');
    const left = root.inspect<object>(block)?.globalValue;
    if (left && Object.keys(left).length === 0) await root.update(block, undefined, target);
  },
};

/** Settings Sync copies the `off` Jasper writes to the user's other machines, so the record
 *  of writing it goes too: without it, turning autocomplete on over there would take that
 *  `off` for the user's own and leave it. */
export function syncWordSuggestionRecordAcrossMachines(globalState: {
  setKeysForSync(keys: readonly string[]): void;
}): void {
  globalState.setKeysForSync([TURNED_OFF_KEY]);
}

/**
 * VS Code's own word suggestions follow the autocomplete setting in `languages`: an
 * extension can't hide them, so turning autocomplete off writes them off in the user's
 * settings, and turning it on removes that again. A value the user set themselves is
 * left alone either way, and so is one changed since Jasper wrote it.
 */
export async function syncWordSuggestions(
  memento: vscode.Memento,
  languages: readonly string[],
  settings: WordSuggestionSettings = userSettings,
): Promise<void> {
  const enabled = completionEnabled();
  const turnedOff = new Set(memento.get<string[]>(TURNED_OFF_KEY, []));
  const failed: string[] = [];
  for (const language of languages) {
    const current = settings.read(language);
    try {
      if (!enabled && current === undefined) {
        await settings.write(language, 'off');
        turnedOff.add(language);
      } else if (enabled && turnedOff.has(language)) {
        if (current === 'off') await settings.write(language, undefined);
        turnedOff.delete(language);
      }
    } catch (e) {
      failed.push(`${language}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  await memento.update(TURNED_OFF_KEY, [...turnedOff]);
  if (failed.length > 0) {
    void vscode.window.showWarningMessage(
      `Jasper could not turn VS Code's word suggestions ${enabled ? 'back on' : 'off'} (${failed.join('; ')}). Set editor.wordBasedSuggestions yourself to match.`,
    );
  }
}

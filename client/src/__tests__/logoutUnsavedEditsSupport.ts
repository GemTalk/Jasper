// Helpers for the logging-out-with-unsaved-edits integration tests: VS Code's Save is
// stood in for by writing through Jasper's own file system provider, as VS Code does.
import * as vscode from 'vscode';
import { Uri } from '../__mocks__/vscode';
import type { ActiveSession } from '../activeSession';
import type { SessionManager } from '../sessionManager';
import { GemStoneFileSystemProvider } from '../gemstoneFileSystemProvider';

export const CLS = 'LogoutUnsavedEditsDemo';

/** A dirty editor whose Save writes through `provider`, then goes clean, as VS Code's does. */
export function editorSavingThrough(
  provider: GemStoneFileSystemProvider,
  uri: string,
  text: string,
): vscode.TextDocument {
  const parsed = Uri.parse(uri);
  const editor = {
    uri: parsed,
    isDirty: true,
    save: async () => {
      try {
        provider.writeFile(parsed, new TextEncoder().encode(text), {
          create: false,
          overwrite: true,
        });
        editor.isDirty = false;
        return true;
      } catch {
        return false;
      }
    },
  };
  return editor as unknown as vscode.TextDocument;
}

/** A provider that serves only `session`, the harness's own guarded one. */
export function providerFor(session: ActiveSession): GemStoneFileSystemProvider {
  return new GemStoneFileSystemProvider({
    getSessions: () => [session],
    getSession: (id: number) => (id === session.id ? session : undefined),
  } as unknown as SessionManager);
}

export const definitionUri = (session: ActiveSession) =>
  `gemstone://${session.id}/UserGlobals/${CLS}/definition/${CLS}`;
export const methodUri = (session: ActiveSession, selector: string) =>
  `gemstone://${session.id}/UserGlobals/${CLS}/instance/demo/${selector}`;
export const definitionWith = (instVars: string) =>
  `Object subclass: '${CLS}' instVarNames: #(${instVars}) classVars: #() ` +
  'classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals';

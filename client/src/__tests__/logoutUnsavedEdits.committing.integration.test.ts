// Save, Commit & Log Out against a real stone: the edits compile through Jasper's own
// file system provider, then a real commit lands, on the harness's guarded session,
// whose commit the harness rolls back afterwards.
import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('vscode-languageclient/node', () => ({
  LanguageClient: class {},
  TransportKind: { ipc: 0 },
}));

import * as vscode from 'vscode';
import * as q from '../browserQueries';
import type { ActiveSession } from '../activeSession';
import { confirmLogoutWithUncommittedChanges, SAVE_COMMIT_AND_LOG_OUT } from '../extension';
import { saveEdits, unsavedEditsOn } from '../unsavedSessionEdits';
import { testActiveSession } from './testActiveSession';
import { useIntegrationTest } from './useIntegrationTest';
import {
  CLS,
  definitionUri,
  definitionWith,
  editorSavingThrough,
  methodUri,
  providerFor,
} from './logoutUnsavedEditsSupport';

describe('Save, Commit & Log Out (integration)', () => {
  let session: ActiveSession;

  useIntegrationTest(
    (testContext) => {
      session = testActiveSession(testContext.gciLibrary, testContext.session);
    },
    { allowedCommits: 1 },
  );

  it('saves the class definition, then its method, then commits them', async () => {
    q.compileClassDefinition(session, definitionWith(''));
    const provider = providerFor(session);
    const method = editorSavingThrough(provider, methodUri(session, 'count'), 'count\n\t^count');
    const definition = editorSavingThrough(
      provider,
      definitionUri(session),
      definitionWith('count'),
    );
    const edits = unsavedEditsOn(session.id, [method, definition]);
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(
      SAVE_COMMIT_AND_LOG_OUT as unknown as vscode.MessageItem,
    );
    vi.mocked(vscode.window.showErrorMessage).mockReset();
    const commit = vi.fn(() => session.GciTsCommit());

    const decision = await confirmLogoutWithUncommittedChanges(
      session.id,
      'test login',
      true,
      commit,
      true,
      false,
      { labels: edits.map((e) => e.label), save: async () => (await saveEdits(edits))?.label },
    );

    expect(decision).toBe('proceed');
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    expect(commit.mock.results[0].value).toMatchObject({ success: true });
    expect(session.executeAndFetchString('System needsCommit printString')).toBe('false');
    expect(
      session.executeAndFetchString(
        `((UserGlobals at: #${CLS}) compiledMethodAt: #count) notNil printString`,
      ),
    ).toBe('true');
  }, 30_000);
});

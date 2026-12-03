// Logging out with unsaved method and class tabs, against a real stone: the saves
// compile through Jasper's own file system provider, and a stopped gem is a real one.
// VS Code itself is the mock: its Save is stood in for by writing through the provider,
// as VS Code does when a tab is saved.
import { describe, it, expect, onTestFinished, vi, beforeEach } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('vscode-languageclient/node', () => ({
  LanguageClient: class {},
  TransportKind: { ipc: 0 },
}));

import * as vscode from 'vscode';
import { Uri } from '../__mocks__/vscode';
import * as q from '../browserQueries';
import type { ActiveSession } from '../activeSession';
import { SessionManager } from '../sessionManager';
import { confirmLogoutWithUncommittedChanges, SAVE_COMMIT_AND_LOG_OUT } from '../extension';
import {
  saveEdits,
  strandedEditsMessage,
  unsavedEditsOn,
  watchForStrandedEdits,
} from '../unsavedSessionEdits';
import {
  listStoneSessions,
  stopStoneSession,
  type TransientLogin,
} from '../stoneSessions/stoneSessions';
import { STOP_SESSION, stopStoneSessionCommand } from '../stoneSessions/stoneSessionsView';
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
import { endGemAfterTest, waitUntilSinceLogin } from './leftoverGem';
import { reportedSerialOf, reportedTransientLogin } from './sessionGateClient';

describe('logging out with unsaved edits (integration)', () => {
  let session: ActiveSession;

  useIntegrationTest(
    (testContext) => {
      session = testActiveSession(testContext.gciLibrary, testContext.session);
    },
    { sessions: 4 },
  );

  beforeEach(() => {
    vi.mocked(vscode.window.showWarningMessage).mockReset();
    vi.mocked(vscode.window.showErrorMessage).mockReset();
  });

  // Compiled the other way round, the method would name an instance variable its
  // class does not have yet.
  it('saves a class definition before a method that uses what it adds', async () => {
    q.compileClassDefinition(session, definitionWith(''));
    const provider = providerFor(session);
    const method = editorSavingThrough(provider, methodUri(session, 'count'), 'count\n\t^count');
    const definition = editorSavingThrough(
      provider,
      definitionUri(session),
      definitionWith('count'),
    );

    const failed = await saveEdits(unsavedEditsOn(session.id, [method, definition]));

    expect(failed).toBeUndefined();
    expect(
      session.executeAndFetchString(
        `((${CLS} instVarNames includes: #count) and: [(${CLS} compiledMethodAt: #count) notNil]) printString`,
      ),
    ).toBe('true');
  }, 30_000);

  it('stays logged in, committing nothing, when a tab does not compile', async () => {
    q.compileClassDefinition(session, definitionWith(''));
    const provider = providerFor(session);
    const broken = editorSavingThrough(provider, methodUri(session, 'broken'), 'broken\n\t^ ( 1 +');
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(
      SAVE_COMMIT_AND_LOG_OUT as unknown as vscode.MessageItem,
    );
    const edits = unsavedEditsOn(session.id, [broken]);
    const commit = vi.fn();

    const decision = await confirmLogoutWithUncommittedChanges(
      session.id,
      'test login',
      false,
      commit,
      true,
      false,
      { labels: edits.map((e) => e.label), save: async () => (await saveEdits(edits))?.label },
    );

    expect(decision).toBe('cancel');
    expect(commit).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining(`${CLS}>>broken could not be saved, so nothing was committed`),
    );
    expect(session.executeAndFetchString(`(${CLS} includesSelector: #broken) printString`)).toBe(
      'false',
    );
    // The failed save leaves the tab unsaved, so its text stays, and a second logout names it.
    expect(broken.isDirty).toBe(true);
    expect(unsavedEditsOn(session.id, [broken]).map((e) => e.label)).toEqual([`${CLS}>>broken`]);
  }, 30_000);

  // The session ends without a chance to ask, so the user is told why, and the tab stays.
  it("says why when a session's gem is stopped from Session Processes", async () => {
    const manager = new SessionManager();
    const own = manager.login(session.login, process.env.VITE_GEMSTONE_GCI_LIBRARY_PATH!);
    const loggedInAt = Date.now();
    const serial = Number(reportedSerialOf(own));
    endGemAfterTest(() => session, own);
    const unsaved = {
      uri: Uri.parse(methodUri(own, 'size')),
      isDirty: true,
    } as unknown as vscode.TextDocument;
    const watching = watchForStrandedEdits(manager, () => [unsaved]);
    onTestFinished(() => watching.dispose());
    const loginAs: TransientLogin = () => {
      const { session: other, err } = reportedTransientLogin(session);
      if (!other) throw new Error(`Login failed: ${err.message}`);
      return { session: other, logout: () => void other.logout() };
    };
    const list = listStoneSessions(loginAs);
    if (list.kind !== 'sessions') throw new Error(`Expected sessions, got ${list.kind}`);
    const row = list.sessions.find((s) => s.serial === serial)!;
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(
      STOP_SESSION as unknown as vscode.MessageItem,
    );
    // A gem stopped just after it logs in sometimes misses the stop and stays on the
    // stone (#852), and Stop Session then reports it stuck and logs nothing out.
    await waitUntilSinceLogin(loggedInAt, 1_000);

    await stopStoneSessionCommand(
      {
        stoneSession: row,
        jasperSession: own,
        canKill: false,
        loginUser: 'DataCurator',
        through: session,
      },
      {
        stop: stopStoneSession,
        kill: vi.fn(),
        transientLogin: () => loginAs,
        logout: (id, why) => manager.logout(id, true, why),
        refresh: vi.fn(),
      },
    );

    expect(manager.getSession(own.id)).toBeUndefined();
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      strandedEditsMessage(own.id, 'its gem was stopped from Session Processes', [`${CLS}>>size`]),
    );
  }, 60_000);
});

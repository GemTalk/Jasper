// The less common ways a session with unsaved tabs ends, against real sessions on a real
// stone: its database stopping, a session outside a transaction, a run that ignores
// Force Stop, and two sessions at once. VS Code's dialogs are captured, not shown.
import { describe, it, expect, onTestFinished, vi, beforeEach } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('vscode-languageclient/node', () => ({
  LanguageClient: class {},
  TransportKind: { ipc: 0 },
}));

import * as vscode from 'vscode';
import { Uri, __setConfig, __resetConfig } from '../__mocks__/vscode';
import * as q from '../browserQueries';
import type { ActiveSession } from '../activeSession';
import { SessionManager } from '../sessionManager';
import { decideLogout, logOutAsking, STOP_AND_LOG_OUT } from '../extension';
import {
  strandedEditsMessage,
  unsavedEditsOn,
  watchForStrandedEdits,
} from '../unsavedSessionEdits';
import { testActiveSession } from './testActiveSession';
import { useIntegrationTest } from './useIntegrationTest';
import { endGemAfterTest } from './leftoverGem';
import { forceStopSupport, ignoresEverything } from './forceStopSupport';

/** An unsaved editor on `selector` of Object, in `session`. */
const unsavedOn = (session: ActiveSession, selector: string) =>
  ({
    uri: Uri.parse(`gemstone://${session.id}/Globals/Object/instance/demo/${selector}`),
    isDirty: true,
    save: vi.fn(async () => true),
  }) as unknown as vscode.TextDocument;

/**
 * Answer each question by what it asks, not by its place in line: a stop or a logout
 * can raise warnings of its own in between, and an answer handed to the wrong
 * question would only look like a failure of this code.
 */
function answer(byTitle: Record<string, string | undefined>): void {
  vi.mocked(vscode.window.showWarningMessage).mockImplementation((async (title: string) => {
    const key = Object.keys(byTitle).find((start) => title.startsWith(start));
    return key === undefined ? undefined : byTitle[key];
  }) as unknown as typeof vscode.window.showWarningMessage);
}

/** The logout's own question: the one that names the unsaved edits. */
function logoutQuestion(): [string, { detail?: string }, ...string[]] {
  const call = vi
    .mocked(vscode.window.showWarningMessage)
    .mock.calls.find(([title]) => /unsaved edit/.test(title));
  if (!call) throw new Error('The logout never asked about the unsaved edits.');
  return call as unknown as [string, { detail?: string }, ...string[]];
}

describe('ending a session with unsaved tabs, the less common ways (integration)', () => {
  let harness: ActiveSession;
  useIntegrationTest(
    (testContext) => {
      harness = testActiveSession(testContext.gciLibrary, testContext.session);
    },
    { sessions: 4 },
  );

  beforeEach(() => {
    vi.mocked(vscode.window.showWarningMessage).mockReset();
    vi.mocked(vscode.window.showErrorMessage).mockReset();
  });

  function manager(): SessionManager {
    __setConfig('gemstone', 'sessionMode', 'multiple');
    onTestFinished(() => __resetConfig());
    return new SessionManager();
  }

  function loggedIn(m: SessionManager): ActiveSession {
    const own = m.login(harness.login, process.env.VITE_GEMSTONE_GCI_LIBRARY_PATH!);
    endGemAfterTest(() => harness, own);
    return own;
  }

  // Stopping a database logs its sessions out together, asking nothing.
  it("tells the user about each session's unsaved tab when its database is stopped", async () => {
    const m = manager();
    const a = loggedIn(m);
    const b = loggedIn(m);
    const docs = [unsavedOn(a, 'alpha'), unsavedOn(b, 'beta')];
    const watching = watchForStrandedEdits(m, () => docs);
    onTestFinished(() => watching.dispose());

    await m.logoutAll([a.id, b.id], 'its database was stopped');

    expect(m.getSession(a.id)).toBeUndefined();
    expect(m.getSession(b.id)).toBeUndefined();
    const warned = vi.mocked(vscode.window.showWarningMessage).mock.calls.map(([w]) => w);
    expect(warned).toEqual(
      expect.arrayContaining([
        strandedEditsMessage(a.id, 'its database was stopped', ['Object>>alpha']),
        strandedEditsMessage(b.id, 'its database was stopped', ['Object>>beta']),
      ]),
    );
  }, 60_000);

  // A save would compile, but nothing outside a transaction can be committed.
  it('offers no save to a session outside a transaction, and says why', async () => {
    const m = manager();
    const own = loggedIn(m);
    onTestFinished(async () => void (await m.logout(own.id)));
    m.setTransactionMode(own.id, 'manualBegin');
    expect(own.inTransaction).toBe(false);
    answer({});

    const decided = await decideLogout(
      own,
      m,
      (s) => q.sessionNeedsCommit(s),
      (s) => ({
        labels: unsavedEditsOn(s.id, [unsavedOn(own, 'alpha')]).map((e) => e.label),
        save: vi.fn(),
      }),
    );

    expect(decided.logOut).toBe(false);
    const [title, options, ...buttons] = logoutQuestion();
    expect(title).toContain('1 unsaved edit (Object>>alpha)');
    expect(buttons).toEqual(['Logout Anyway']);
    expect(options.detail).toContain('not in a transaction');
  }, 30_000);

  const { stopAndAbandon } = forceStopSupport(() => harness);

  // Saving compiles on the session, which the run still holds; reverting reads through it.
  it('neither saves nor reverts the tabs when the run ignores Force Stop', async () => {
    const m = manager();
    const own = loggedIn(m);
    await stopAndAbandon(own, ignoresEverything);
    // Otherwise the logout has no run to ask about, and this tests nothing.
    expect(m.hasRun(own.id)).toBe(true);
    const tab = unsavedOn(own, 'alpha');
    const edits = {
      of: vi.fn((id: number) => unsavedEditsOn(id, [tab])),
      save: vi.fn(),
      discard: vi.fn(async () => async () => {}),
    };
    answer({ 'A run is still going': STOP_AND_LOG_OUT, Session: 'Logout Anyway' });

    const loggedOut = await logOutAsking(own, m, (s) => q.sessionNeedsCommit(s), edits);

    expect(loggedOut).toBe(true);
    const [title, options, ...buttons] = logoutQuestion();
    expect(title).toContain('1 unsaved edit (Object>>alpha)');
    expect(buttons).toEqual(['Logout Anyway']);
    expect(options.detail).toContain('its edit cannot be saved or committed');
    expect(edits.save).not.toHaveBeenCalled();
    expect(edits.discard).not.toHaveBeenCalled();
    expect(m.getSession(own.id)).toBeUndefined();
  }, 60_000);

  it("names only the logged-out session's tabs, and discards only those", async () => {
    const m = manager();
    const a = loggedIn(m);
    const b = loggedIn(m);
    onTestFinished(async () => void (await m.logout(b.id)));
    const tabs = [unsavedOn(a, 'alpha'), unsavedOn(b, 'beta')];
    const edits = {
      of: vi.fn((id: number) => unsavedEditsOn(id, tabs)),
      save: vi.fn(),
      discard: vi.fn(async () => async () => {}),
    };
    answer({ Session: 'Logout Anyway' });

    await logOutAsking(a, m, (s) => q.sessionNeedsCommit(s), edits);

    expect(logoutQuestion()[0]).toContain('1 unsaved edit (Object>>alpha)');
    expect(logoutQuestion()[0]).not.toContain('beta');
    expect(edits.discard).toHaveBeenCalledWith([expect.objectContaining({ document: tabs[0] })]);
    expect(m.getSession(a.id)).toBeUndefined();
    expect(m.getSession(b.id)).toBe(b);
  }, 60_000);
});

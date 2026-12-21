import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const configValues: Record<string, unknown> = {};

vi.mock('vscode', () => ({
  commands: { executeCommand: vi.fn() },
  // A real emitter, not a pair of spies: SessionManager announces a transaction-
  // state change through one, and a stub `event` that never registers the
  // listener makes "did it announce?" untestable.
  EventEmitter: class<T> {
    private listeners: Array<(e: T) => void> = [];
    event = (listener: (e: T) => void) => {
      this.listeners.push(listener);
      return { dispose: () => {} };
    };
    fire = (data: T) => {
      for (const listener of this.listeners) listener(data);
    };
    dispose = vi.fn();
  },
  window: {
    showQuickPick: vi.fn(),
    showInformationMessage: vi.fn(),
    showWarningMessage: vi.fn(),
    withProgress: vi.fn(async (_opts: unknown, task: () => Promise<unknown>) => await task()),
  },
  ProgressLocation: { Notification: 15 },
  workspace: {
    getConfiguration: vi.fn(() => ({
      get: vi.fn((key: string, defaultValue?: unknown) => configValues[key] ?? defaultValue),
    })),
  },
}));

let pingErrNumber = 0;
// What the stone answers the `System transactionMode … System inTransaction …
// System needsCommit` probe with. `autoBegin true` is GemStone's default and what
// almost every stone hands out; a test that wants the manualBegin case sets this
// before logging in. A third word answers `needsCommit`; left off, it stays unknown.
let transactionStateAnswer = 'autoBegin true';
// The transcript-sink install (run at login) executes a doit via
// executeAndFetchString; capture the calls so tests can assert on them. The
// transaction-state probe goes through the same call, and is answered from
// `transactionStateAnswer` so a test can say which mode the stone handed out; a
// mode switch answers the mode it was asked for, unless `switchAnswer` says else.
let switchAnswer: string | undefined;
function stoneAnswer(..._args: unknown[]): string {
  const code = typeof _args[1] === 'string' ? _args[1] : '';
  if (code.includes('System transactionMode asString,')) return transactionStateAnswer;
  const switchTo = /System transactionMode: #(\w+)\./.exec(code);
  if (switchTo) return switchAnswer ?? switchTo[1];
  // Force Stop's arming, answering the session's number on the stone and its
  // login's serial number.
  if (code.includes('enableSignaledGemStoneSessionError')) return '42 7';
  return 'installed';
}
// Restored in beforeEach: a test that swaps the implementation must not leave
// every later test talking to its stone.
const executeAndFetchStringMock = vi.fn(stoneAnswer);
// The liveness ping (GciTsFetchSize on nil) and the logout itself — the only two
// GCI calls a logout has any reason to make. Spied so a test can assert how many
// times they cross to the gem.
const gciTsFetchSize = vi.fn((..._args: unknown[]) => ({
  result: pingErrNumber ? -1n : 0n,
  err: { number: pingErrNumber, message: pingErrNumber ? 'boom' : '' },
}));
const gciLogout = vi.fn(
  (
    ..._args: unknown[]
  ): { sessionFreed: boolean; failure?: { number: number; message: string } } => ({
    sessionFreed: true,
  }),
);
// login() aborts once after setup to drop the session-method-policy's spurious
// write; capture those calls so tests can assert on them.
const gciTsBegin = vi.fn((..._args: unknown[]) => ({
  success: true,
  err: { number: 0, message: '' },
}));
const gciTsCommit = vi.fn((..._args: unknown[]) => ({
  success: true,
  err: { number: 0, message: '' },
}));
const gciTsAbort = vi.fn((..._args: unknown[]) => ({
  success: true,
  err: { number: 0, message: '' },
}));
const gciTsLogin = vi.fn((..._args: unknown[]) => ({
  session: {},
  err: { number: 0, message: '' },
}));

// What libgcits reports for a wrong password (captured from 3.7.5).
const REFUSED_PASSWORD = {
  number: 4051,
  message: 'Login failed:  the userId/password combination is invalid or expired.',
};

function expectRefusedPassword(error: unknown): void {
  expect(error).toBeInstanceOf(GciLibraryError);
  expect((error as GciLibraryError).number).toBe(REFUSED_PASSWORD.number);
  expect((error as GciLibraryError).message).toMatch(
    /user name or password is wrong.*\(GemStone error 4051: the userId\/password combination/,
  );
}

// Non-blocking login controls (loginAsync). `supportsNb` picks the nb vs
// blocking path; `nbLoginStarts` simulates GciTsNbLogin failing to start; the
// GciTsNbLoginFinished sequence is consumed one per poll (0 pending, 1 done,
// -1 failed), defaulting to done once exhausted.
let supportsNb = false;
let nbLoginStarts = true;
let nbFinishedSequence: Array<{ result: number; err?: { number: number; message: string } }> = [];
const gciTsNbLogin = vi.fn((..._args: unknown[]) => ({
  session: nbLoginStarts ? {} : null,
  loginPollSocket: 3,
}));
const gciTsNbLoginFinished = vi.fn(() => {
  const next = nbFinishedSequence.shift() ?? { result: 1 };
  return {
    result: next.result,
    executedSessionInit: false,
    err: next.err ?? { number: 0, message: '' },
  };
});

vi.mock('../gciLibrary', () => ({
  GciLibrary: class {
    GciTsLogin(...args: unknown[]) {
      return gciTsLogin(...(args as []));
    }
    GciTsVersion() {
      return { version: '3.7.2' };
    }
    GciTsFetchSize(...args: unknown[]) {
      return gciTsFetchSize(...(args as []));
    }
    executeAndFetchString(...args: unknown[]) {
      return executeAndFetchStringMock(...(args as []));
    }
    GciTsNbExecute() {
      return { success: true, err: { number: 0, message: '' } };
    }
    GciTsAbort(...args: unknown[]) {
      return gciTsAbort(...(args as []));
    }
    GciTsBegin(...args: unknown[]) {
      return gciTsBegin(...(args as []));
    }
    GciTsCommit(...args: unknown[]) {
      return gciTsCommit(...(args as []));
    }
    logout(...args: unknown[]) {
      return gciLogout(...(args as []));
    }
    supportsNonBlockingLogin() {
      return supportsNb;
    }
    GciTsNbLogin(...args: unknown[]) {
      return gciTsNbLogin(...(args as []));
    }
    GciTsNbLoginFinished(...args: unknown[]) {
      return gciTsNbLoginFinished(...(args as []));
    }
  },
}));

vi.mock('../gciLog', () => ({
  logInfo: vi.fn(),
  logError: vi.fn(),
}));

vi.mock('../nbRunner', async (orig) => {
  const runner = await orig<typeof import('../nbRunner')>();
  return {
    ...runner,
    stopCallsOn: vi.fn(async () => {}),
    isRunning: vi.fn(runner.isRunning),
    stoppedRunHolds: vi.fn(runner.stoppedRunHolds),
  };
});

import * as vscode from 'vscode';
import { SessionManager, evaluateLoginPolicy } from '../sessionManager';
import { DEFAULT_LOGIN, loginLabel } from '../loginTypes';
import { GciLibraryError } from '../gciLibraryError';
import { isRunning, stopCallsOn, stoppedRunHolds } from '../nbRunner';
import { FORCE_STOP_WAIT_MS } from '../forceStop';
import { startNonBlockingCall } from './fakeActiveSession';
import type { ActiveSession } from '../activeSession';

describe('evaluateLoginPolicy', () => {
  it('allows the first login regardless of mode', () => {
    expect(evaluateLoginPolicy('single', 0)).toBeNull();
    expect(evaluateLoginPolicy('multiple', 0)).toBeNull();
  });

  it('blocks a second login in single mode', () => {
    expect(evaluateLoginPolicy('single', 1)).toMatch(/Only one GemStone session/);
  });

  it('treats an unrecognized/unset mode as single', () => {
    expect(evaluateLoginPolicy('', 1)).toMatch(/Only one GemStone session/);
  });

  it('allows concurrent sessions in multiple mode', () => {
    expect(evaluateLoginPolicy('multiple', 1)).toBeNull();
  });
});

describe('SessionManager', () => {
  let manager: SessionManager;

  beforeEach(() => {
    vi.clearAllMocks();
    for (const k of Object.keys(configValues)) delete configValues[k];
    pingErrNumber = 0;
    supportsNb = false;
    nbLoginStarts = true;
    nbFinishedSequence = [];
    transactionStateAnswer = 'autoBegin true';
    switchAnswer = undefined;
    executeAndFetchStringMock.mockImplementation(stoneAnswer);
    manager = new SessionManager();
  });

  it('allows a first login', () => {
    const session = manager.login({ ...DEFAULT_LOGIN, label: 'Test' }, '/mock/lib');
    expect(session.id).toBe(1);
  });

  it('installs the server-side Transcript sink at login', () => {
    manager.login({ ...DEFAULT_LOGIN, label: 'Test' }, '/mock/lib');

    const installCall = executeAndFetchStringMock.mock.calls.find(
      (c) => typeof c[1] === 'string' && c[1].includes('JasperTranscriptSink'),
    );
    expect(installCall).toBeDefined();
    expect(installCall![1]).toContain('TranscriptStream_SessionStream');
  });

  it('still logs in when the Transcript sink install fails', () => {
    executeAndFetchStringMock.mockImplementationOnce(() => {
      throw GciLibraryError.withMessage('no compile privilege');
    });

    const session = manager.login({ ...DEFAULT_LOGIN, label: 'Test' }, '/mock/lib');

    expect(session.id).toBe(1);
  });

  it('aborts the fresh session after login to drop the spurious session-method-policy write', () => {
    manager.login({ ...DEFAULT_LOGIN, label: 'Test' }, '/mock/lib');

    const loggedIn = gciTsLogin.mock.results.at(-1)!.value.session;
    expect(gciTsAbort.mock.calls.at(-1)![0]).toBe(loggedIn);
  });

  it('still completes login when the post-login abort fails', () => {
    gciTsAbort.mockReturnValueOnce({ success: false, err: { number: 1, message: 'boom' } });

    const session = manager.login({ ...DEFAULT_LOGIN, label: 'Test' }, '/mock/lib');

    expect(session.id).toBe(1);
  });

  describe('the transaction mode the stone hands out at login', () => {
    const armCall = () =>
      executeAndFetchStringMock.mock.calls.find(
        (c) => typeof c[1] === 'string' && c[1].includes('#GemAutoServiceSigAbort'),
      );

    it('is read rather than assumed', () => {
      transactionStateAnswer = 'manualBegin false';

      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Test' }, '/mock/lib');

      expect(session.transactionMode).toBe('manualBegin');
      expect(session.inTransaction).toBe(false);
    });

    // STN_GEM_INITIAL_TRANSACTION_MODE can hand out manualBegin, and such a
    // session is outside a transaction from its first moment — pinning a commit
    // record the stone will come asking for. Waiting for the user to switch modes
    // by hand would leave it to be force-aborted (3031) with every cache
    // reinitialized, which is the very thing this feature promises it is not.
    it('arms the gem’s own SigAbort servicing when that mode is manualBegin', () => {
      transactionStateAnswer = 'manualBegin false';

      manager.login({ ...DEFAULT_LOGIN, label: 'Test' }, '/mock/lib');

      expect(armCall()![1]).toContain('#GemAutoServiceSigAbort put: true');
    });

    it('does not arm it for the autoBegin session almost everyone gets', () => {
      // autoBegin is never outside a transaction, so the stone never signals it —
      // and a round trip that can only be a no-op is one not to spend at login.
      manager.login({ ...DEFAULT_LOGIN, label: 'Test' }, '/mock/lib');

      expect(armCall()).toBeUndefined();
    });

    it('still logs in when the arming fails', () => {
      transactionStateAnswer = 'manualBegin false';
      executeAndFetchStringMock.mockImplementation((..._args: unknown[]) => {
        if (typeof _args[1] === 'string' && _args[1].includes('#GemAutoServiceSigAbort')) {
          throw GciLibraryError.withMessage('no privilege');
        }
        return typeof _args[1] === 'string' && _args[1].includes('System transactionMode asString,')
          ? transactionStateAnswer
          : 'installed';
      });

      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Test' }, '/mock/lib');

      expect(session.id).toBe(1);
      expect(session.transactionMode).toBe('manualBegin');
    });
  });

  describe('arming the gem’s SigAbort servicing', () => {
    const armCalls = () =>
      executeAndFetchStringMock.mock.calls.filter(
        (c) => typeof c[1] === 'string' && c[1].includes('#GemAutoServiceSigAbort put: true'),
      ).length;

    // One failed attempt must not leave the session unarmed for the rest of its
    // life, open to the very force-abort (3031) arming exists to prevent.
    it('retries on the next read after a failed attempt, and marks success', () => {
      transactionStateAnswer = 'manualBegin false';
      let failArm = true;
      executeAndFetchStringMock.mockImplementation((...args: unknown[]) => {
        if (failArm && typeof args[1] === 'string' && args[1].includes('#GemAutoServiceSigAbort')) {
          throw GciLibraryError.withMessage('busy');
        }
        return stoneAnswer(...args);
      });
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Test' }, '/mock/lib');
      expect(session.sigAbortArmed).toBeUndefined();

      failArm = false;
      manager.refreshTransactionState(session.id);

      expect(session.sigAbortArmed).toBe(true);
    });

    // The option is never disarmed, so a session armed once stays armed.
    it('does not arm again after a manualBegin → autoBegin → manualBegin round trip', () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Test' }, '/mock/lib');
      transactionStateAnswer = 'manualBegin false';
      manager.setTransactionMode(session.id, 'manualBegin');
      transactionStateAnswer = 'autoBegin true';
      manager.setTransactionMode(session.id, 'autoBegin');
      transactionStateAnswer = 'manualBegin false';
      manager.setTransactionMode(session.id, 'manualBegin');

      expect(armCalls()).toBe(1);
    });

    it('does not arm again on every read while the session stays in manualBegin', () => {
      transactionStateAnswer = 'manualBegin false';
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Test' }, '/mock/lib');
      manager.refreshTransactionState(session.id);
      manager.refreshTransactionState(session.id);

      expect(armCalls()).toBe(1);
    });
  });

  describe('switching the transaction mode', () => {
    it('sends the doit queries/transactionMode owns, and re-reads what the stone reached', () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Test' }, '/mock/lib');
      transactionStateAnswer = 'manualBegin false';

      manager.setTransactionMode(session.id, 'manualBegin');

      const switchCall = executeAndFetchStringMock.mock.calls.find(
        (c) => typeof c[1] === 'string' && c[1].includes('System transactionMode: #manualBegin'),
      );
      expect(switchCall).toBeDefined();
      expect(session.transactionMode).toBe('manualBegin');
      expect(session.inTransaction).toBe(false);
    });

    it('arms the gem’s SigAbort servicing on the way into manualBegin', () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Test' }, '/mock/lib');
      transactionStateAnswer = 'manualBegin false';

      manager.setTransactionMode(session.id, 'manualBegin');

      expect(
        executeAndFetchStringMock.mock.calls.some(
          (c) => typeof c[1] === 'string' && c[1].includes('#GemAutoServiceSigAbort put: true'),
        ),
      ).toBe(true);
    });

    // A switch the stone did not carry out must not be announced as done: the
    // caller shows an error instead of a toast naming the old mode.
    it('throws when the stone reports a different mode afterwards, having re-read it', () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Test' }, '/mock/lib');
      switchAnswer = 'autoBegin';

      expect(() => manager.setTransactionMode(session.id, 'manualBegin')).toThrow(
        'the stone reports autoBegin after the switch, not manualBegin',
      );
      expect(session.transactionMode).toBe('autoBegin');
    });

    it('announces the change so every surface that draws it redraws together', () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Test' }, '/mock/lib');
      const seen: number[] = [];
      manager.onDidChangeTransactionState((id) => seen.push(id));
      transactionStateAnswer = 'manualBegin false';

      manager.setTransactionMode(session.id, 'manualBegin');

      expect(seen).toEqual([session.id]);
    });

    // Under manualBegin a commit or abort drops the session out of its
    // transaction and nothing starts another one, so the cached state is stale
    // the moment the call returns — which is what leaves a row offering Commit
    // where only Begin can work.
    it.each<[string, (m: SessionManager, id: number) => unknown, boolean]>([
      ['begin', (m, id) => m.begin(id), true],
      ['commit', (m, id) => m.commit(id), false],
      ['abort', (m, id) => m.abort(id), false],
    ])('re-reads the state after %s, so the row stops describing the old one', (_n, act, after) => {
      transactionStateAnswer = `manualBegin ${!after}`;
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Test' }, '/mock/lib');
      const seen: number[] = [];
      manager.onDidChangeTransactionState((id) => seen.push(id));
      transactionStateAnswer = `manualBegin ${after}`;

      act(manager, session.id);

      expect(session.inTransaction).toBe(after);
      expect(seen).toEqual([session.id]);
    });

    it('says nothing when the state did not actually move', () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Test' }, '/mock/lib');
      const seen: number[] = [];
      manager.onDidChangeTransactionState((id) => seen.push(id));

      // The stone keeps answering autoBegin/true: a redraw here would be noise.
      manager.refreshTransactionState(session.id);

      expect(seen).toEqual([]);
    });

    it('leaves the state as it is while a call is still running', () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Test' }, '/mock/lib');
      startNonBlockingCall(session);
      executeAndFetchStringMock.mockClear();

      manager.refreshTransactionState(session.id);

      expect(executeAndFetchStringMock).not.toHaveBeenCalled();
    });

    // In autoBegin, saving a method changes neither the mode nor the
    // in-transaction state, so uncommitted changes are the only thing that moved.
    it('announces uncommitted changes appearing and going, even when nothing else moved', () => {
      transactionStateAnswer = 'autoBegin true false';
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Test' }, '/mock/lib');
      const seen: number[] = [];
      manager.onDidChangeTransactionState((id) => seen.push(id));

      transactionStateAnswer = 'autoBegin true true';
      manager.refreshTransactionState(session.id);
      expect(session.needsCommit).toBe(true);

      transactionStateAnswer = 'autoBegin true false';
      manager.refreshTransactionState(session.id);
      expect(session.needsCommit).toBe(false);

      expect(seen).toEqual([session.id, session.id]);
    });

    it('keeps the last known uncommitted-changes answer when the stone’s reply is unreadable', () => {
      transactionStateAnswer = 'autoBegin true true';
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Test' }, '/mock/lib');

      transactionStateAnswer = 'autoBegin true nil';
      manager.refreshTransactionState(session.id);

      expect(session.needsCommit).toBe(true);
    });
  });

  it('still completes login when the post-login abort throws', () => {
    gciTsAbort.mockImplementationOnce(() => {
      throw new Error('gci down');
    });

    const session = manager.login({ ...DEFAULT_LOGIN, label: 'Test' }, '/mock/lib');

    expect(session.id).toBe(1);
  });

  it('rejects a second login in single mode (the default)', () => {
    manager.login({ ...DEFAULT_LOGIN, label: 'First' }, '/mock/lib');
    expect(() => manager.login({ ...DEFAULT_LOGIN, label: 'Second' }, '/mock/lib')).toThrow(
      'Only one GemStone session is allowed at a time',
    );
  });

  it('allows multiple sessions in multiple mode', () => {
    configValues['sessionMode'] = 'multiple';
    manager.login({ ...DEFAULT_LOGIN, label: 'First' }, '/mock/lib');
    const session2 = manager.login({ ...DEFAULT_LOGIN, label: 'Second' }, '/mock/lib');
    expect(session2.id).toBe(2);
  });

  it('allows login again after logging out', async () => {
    const session = manager.login({ ...DEFAULT_LOGIN, label: 'First' }, '/mock/lib');
    await manager.logout(session.id);
    const session2 = manager.login({ ...DEFAULT_LOGIN, label: 'Second' }, '/mock/lib');
    expect(session2.id).toBe(2);
  });

  // What logging out of the CURRENT session leaves selected decides whether the
  // palette's Commit and Abort have a session to act in at all, or have to ask.
  describe('logout hands the selection on', () => {
    const loginN = (n: number) => {
      configValues['sessionMode'] = 'multiple';
      return Array.from({ length: n }, (_, i) =>
        manager.login({ ...DEFAULT_LOGIN, label: `Session ${i + 1}` }, '/mock/lib'),
      );
    };

    it('makes the remaining session current when the last one standing is unambiguous', async () => {
      const [first, second] = loginN(2);
      manager.selectSession(first.id);

      await manager.logout(first.id);

      expect(manager.getSelectedSession()?.id).toBe(second.id);
    });

    // Three logged in, the MIDDLE one current: the session worked in before it
    // and "the next one along" give different answers here, which is what makes
    // this the case worth having. Leaving nothing current would mean every "act
    // in the current session" command had nothing to act in.
    it('promotes the session worked in before, not the next one along', async () => {
      const [first, second, third] = loginN(3);
      manager.selectSession(second.id);

      await manager.logout(second.id);

      expect(manager.getSelectedSession()?.id).toBe(first.id);
      expect(manager.getSelectedSession()?.id).not.toBe(third.id);
    });

    // The case that decided the rule: work in 1, switch to 2, switch to 3, log 3
    // out. "Oldest still logged in" hands the window to session 1 — a stone the
    // user last touched hours ago; the session they were actually cycling
    // through is 2.
    it('promotes the most recently worked in session, not the oldest', async () => {
      const [first, second, third] = loginN(3);
      manager.selectSession(second.id);
      manager.selectSession(third.id);

      await manager.logout(third.id);

      expect(manager.getSelectedSession()?.id).toBe(second.id);
      expect(manager.getSelectedSession()?.id).not.toBe(first.id);
    });

    // Logging out the promoted session falls back another step rather than
    // stopping at the one just handed over.
    it('walks further back when the promoted session is logged out in turn', async () => {
      const [first, second, third, fourth] = loginN(4);
      manager.selectSession(third.id);
      manager.selectSession(second.id);
      manager.selectSession(fourth.id);

      await manager.logout(fourth.id);
      expect(manager.getSelectedSession()?.id).toBe(second.id);

      await manager.logout(second.id);

      expect(manager.getSelectedSession()?.id).toBe(third.id);
      expect(manager.getSelectedSession()?.id).not.toBe(first.id);
    });

    // The risk "most recently worked in" carries that login order does not: a
    // remembered session can be gone by the time it would be promoted. Session 2
    // is the one worked in before the current one, and it is logged out in the
    // background first — so promoting it would hand the window a dead handle: a
    // GCI call that fails quietly, then `Session not found`.
    it('skips a remembered session that has since been logged out', async () => {
      const [first, second, third, fourth] = loginN(4);
      manager.selectSession(third.id);
      manager.selectSession(second.id);
      manager.selectSession(fourth.id);

      await manager.logout(second.id);
      await manager.logout(fourth.id);

      expect(manager.getSelectedSession()?.id).toBe(third.id);
      expect(manager.getSelectedSession()?.id).not.toBe(first.id);
    });

    // Nothing was ever switched between — login makes a session current only
    // when it is the first one — so there is no "before this" to go back to.
    it('falls back to the oldest when no session was ever switched to', async () => {
      const [first, second] = loginN(3);
      await manager.logout(first.id);

      expect(manager.getSelectedSession()?.id).toBe(second.id);
    });

    it('leaves nothing current when the last session goes', async () => {
      const [only] = loginN(1);
      await manager.logout(only.id);

      expect(manager.getSelectedSession()).toBeUndefined();
    });

    // `gemstone.hasActiveSession` is what withholds GemStone: Commit and
    // GemStone: Abort from the Command Palette, and those commands now read the
    // current session with no picker behind them — so a key left true over a
    // window with nothing logged in would put back a palette entry that can only
    // report that there is nothing to commit.
    const contextCalls = () =>
      vi
        .mocked(vscode.commands.executeCommand)
        .mock.calls.filter(
          ([cmd, key]) => cmd === 'setContext' && key === 'gemstone.hasActiveSession',
        );

    // The window has just changed which stone Display It / Execute It / a
    // notebook cell will run in, and none of those asks first.
    it('says which session it promoted', async () => {
      const [first, second] = loginN(2);
      manager.selectSession(second.id);

      await manager.logout(second.id);

      expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
        expect.stringContaining(`Session ${first.id}`),
      );
      expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
        expect.stringContaining('is now the current session'),
      );
    });

    it('says nothing when the session logged out was not the current one', async () => {
      const [first, second] = loginN(3);
      manager.selectSession(first.id);

      await manager.logout(second.id);

      expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
    });

    it('turns hasActiveSession off when the last session goes', async () => {
      const [only] = loginN(1);
      await manager.logout(only.id);

      expect(contextCalls().at(-1)?.[2]).toBe(false);
    });

    it('leaves hasActiveSession on when a session remains to be promoted', async () => {
      const [first] = loginN(3);
      manager.selectSession(first.id);

      await manager.logout(first.id);

      expect(contextCalls().at(-1)?.[2]).toBe(true);
    });

    it('keeps the current session when a background session is logged out', async () => {
      const [first, second] = loginN(3);
      manager.selectSession(first.id);

      await manager.logout(second.id);

      expect(manager.getSelectedSession()?.id).toBe(first.id);
    });

    // Reported from a running window: log in 1, 2 and 3, make 2 current, log 3
    // out — and session 1 became current. Logging out a session that is NOT the
    // current one must not move the selection at all, whatever the promotion rule
    // is, so the case is pinned with the newest session going and the MIDDLE one
    // current, which is where a promotion that fired by mistake would land on 1.
    it('leaves the current session alone when the newest is logged out from under it', async () => {
      const [first, second, third] = loginN(3);
      manager.selectSession(second.id);

      await manager.logout(third.id);

      expect(manager.getSelectedSession()?.id).toBe(second.id);
      expect(manager.getSelectedSession()?.id).not.toBe(first.id);
      expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
    });

    // Deciding which session to promote must not cost a trip to a gem. "Still
    // logged in" is answered from the manager's own session map, not by asking
    // the stone — a liveness ping (GciTsFetchSize, what `ping()` uses) would put
    // a network round trip per candidate in the middle of a logout, on the path
    // that Display It and a notebook cell are waiting on. The logout itself is
    // the one call that has to happen.
    it('promotes without a round trip to any gem', async () => {
      const [, second, third] = loginN(3);
      manager.selectSession(second.id);
      manager.selectSession(third.id);
      vi.clearAllMocks();

      await manager.logout(third.id);

      expect(manager.getSelectedSession()?.id).toBe(second.id);
      expect(gciLogout).toHaveBeenCalledTimes(1);
      expect(gciTsFetchSize).not.toHaveBeenCalled();
      expect(executeAndFetchStringMock).not.toHaveBeenCalled();
      expect(gciTsAbort).not.toHaveBeenCalled();
    });

    // The same for the fallback arm, which walks every remaining session to find
    // the lowest id — reading ids off the map, not asking any of them anything.
    it('falls back to the oldest without a round trip to any gem', async () => {
      const [first] = loginN(3);
      vi.clearAllMocks();

      await manager.logout(first.id);

      expect(gciLogout).toHaveBeenCalledTimes(1);
      expect(gciTsFetchSize).not.toHaveBeenCalled();
      expect(executeAndFetchStringMock).not.toHaveBeenCalled();
    });

    // White box, because nothing on the public surface can put a logged-out
    // session into the remembered order: `logout` is the only path that removes
    // one and it prunes as it goes. What is pinned is the backstop behind that —
    // a future removal path that forgets to prune must not hand the window a
    // session that has gone, and must not leave the entry behind to be looked up
    // again on the next logout either.
    const rememberedOrder = (m: SessionManager) =>
      (m as unknown as { selectionOrder: number[] }).selectionOrder;

    it('discards a logged-out session from the remembered order instead of stepping over it', async () => {
      const [first, second, third] = loginN(3);
      manager.selectSession(first.id);
      manager.selectSession(second.id);
      manager.selectSession(third.id);
      // Session 2 leaves without the order hearing about it.
      const sessions = (manager as unknown as { sessions: Map<number, unknown> }).sessions;
      sessions.delete(second.id);

      await manager.logout(third.id);

      expect(manager.getSelectedSession()?.id).toBe(first.id);
      expect(rememberedOrder(manager)).toEqual([first.id]);
    });
  });

  // A logout is refused while a worker thread owns the session. Dropping the
  // session anyway would leave its gem running with nothing to reach it.
  /** Whether the code the gem was asked to run includes `fragment`. */
  const ran = (fragment: string): boolean =>
    executeAndFetchStringMock.mock.calls.some((args) => String(args[1]).includes(fragment));

  describe('a logout refused while a call runs', () => {
    const refused = { sessionFreed: false };
    const freed = { sessionFreed: true };

    it('ends the gem from a second login, stops the calls, and logs out', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Busy' }, '/mock/lib');
      gciLogout.mockReturnValueOnce(refused);

      await manager.logout(session.id);

      expect(ran('descriptionOfSessionSerialNum: 7')).toBe(true);
      expect(vi.mocked(stopCallsOn).mock.calls[0][0]).toBe(session);
      expect(manager.getSession(session.id)).toBeUndefined();
    });

    it('keeps the session when the logout is refused again, saying how to end it', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Busy' }, '/mock/lib');
      // The session's logout, the second login's, and the session's again.
      gciLogout
        .mockReturnValueOnce(refused)
        .mockReturnValueOnce(freed)
        .mockReturnValueOnce(refused);
      const removed = vi.fn();
      manager.onDidRemoveSession(removed);

      const logout = manager.logout(session.id);

      await expect(logout).rejects.toThrow(/The session is still open\..*System stopSession: 42/);
      expect(manager.getSession(session.id)).toBe(session);
      expect(manager.getSelectedSession()).toBe(session);
      expect(removed).not.toHaveBeenCalled();
    });

    // The session is still open, so a later logout must not inherit this reason.
    it('forgets the reason it was given when the logout is refused', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Busy' }, '/mock/lib');
      gciLogout
        .mockReturnValueOnce(refused)
        .mockReturnValueOnce(freed)
        .mockReturnValueOnce(refused);

      await expect(manager.logout(session.id, false, 'its gem was ended')).rejects.toThrow();

      expect(manager.whyEnded(session.id)).toBeUndefined();
    });

    it('lets a second logout of the session join the first', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Busy' }, '/mock/lib');
      gciLogout.mockReturnValueOnce(refused);
      const removed = vi.fn();
      manager.onDidRemoveSession(removed);

      const first = manager.logout(session.id);
      const second = manager.logout(session.id);

      expect(await first).toBe(true);
      expect(await second).toBe(false);
      expect(stopCallsOn).toHaveBeenCalledTimes(1);
      expect(removed).toHaveBeenCalledTimes(1);
    });

    it('reports that a session already logged out needed no logout', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Gone' }, '/mock/lib');
      await manager.logout(session.id);

      const again = await manager.logout(session.id);

      expect(again).toBe(false);
    });

    it('fails a joined logout when the logout it joined fails', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Busy' }, '/mock/lib');
      gciLogout
        .mockReturnValueOnce(refused)
        .mockReturnValueOnce(freed)
        .mockReturnValueOnce(refused);

      const first = manager.logout(session.id);
      const second = manager.logout(session.id);

      await expect(first).rejects.toThrow('The session is still open.');
      await expect(second).rejects.toThrow('The session is still open.');
    });

    it('does not stop calls on a session that logs out at once', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Idle' }, '/mock/lib');

      await manager.logout(session.id);

      expect(stopCallsOn).not.toHaveBeenCalled();
      expect(vscode.window.withProgress).not.toHaveBeenCalled();
      expect(ran('System sendSignal:')).toBe(false);
    });
  });

  // GemStone 3.7.6 refuses a logout without saying why (GemStone bug 52223),
  // which reads as a session already gone while its gem is still logged in.
  describe('a logout GemStone fails without a refusal', () => {
    it('ends the gem if it is still on the server', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Unexplained' }, '/mock/lib');
      gciLogout.mockReturnValueOnce({ sessionFreed: true, failure: { number: 0, message: '' } });

      await expect(manager.logout(session.id)).resolves.toBe(true);

      expect(ran('descriptionOfSessionSerialNum: 7')).toBe(true);
      expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
      expect(manager.getSession(session.id)).toBeUndefined();
    });

    // The gem may be gone: a logout failed with no error number doesn't say.
    it('says only that the gem may be left when the user may not check', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Unprivileged' }, '/mock/lib');
      gciLogout.mockReturnValueOnce({ sessionFreed: true, failure: { number: 0, message: '' } });
      executeAndFetchStringMock.mockImplementation((...args: unknown[]) => {
        if (String(args[1]).includes('descriptionOfSessionSerialNum:')) {
          throw GciLibraryError.fromGciError({ number: 2151, message: 'no privilege' });
        }
        return stoneAnswer(...args);
      });

      await manager.logout(session.id);

      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        expect.stringMatching(
          /may still be on the server\. Checking for it needs the SessionAccess and SystemControl privileges.* If it is still there, an administrator can end it with: System stopSession: 42$/,
        ),
      );
    });

    it('says only that the gem may be left when the check fails', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Stone gone' }, '/mock/lib');
      gciLogout.mockReturnValueOnce({ sessionFreed: true, failure: { number: 0, message: '' } });
      executeAndFetchStringMock.mockImplementation((...args: unknown[]) => {
        if (String(args[1]).includes('descriptionOfSessionSerialNum:')) {
          throw new Error('stone not running');
        }
        return stoneAnswer(...args);
      });

      await manager.logout(session.id);

      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        expect.stringMatching(
          /may still be on the server\. Jasper could not check for it \(stone not running\)\. If it is still there, an administrator can end it with: System stopSession: 42$/,
        ),
      );
    });

    it('leaves the server alone after a logout GemStone confirmed', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Clean' }, '/mock/lib');

      await manager.logout(session.id);

      expect(ran('descriptionOfSessionSerialNum:')).toBe(false);
    });

    // The check logs in again, which blocks until a stone it can't reach times out.
    it('leaves the server alone after a logout that failed with an error number', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Unreachable' }, '/mock/lib');
      gciLogout.mockReturnValueOnce({
        sessionFreed: true,
        failure: { number: 4147, message: 'network error' },
      });

      await manager.logout(session.id);

      expect(ran('descriptionOfSessionSerialNum:')).toBe(false);
      expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
      expect(manager.getSession(session.id)).toBeUndefined();
    });
  });

  // A gem whose run has resumed a soft break keeps running after its logout, so
  // the run is stopped first: with the stop, then Force Stop, then on the server.
  describe('a logout with a run still on the session', () => {
    afterEach(() => {
      vi.mocked(isRunning).mockReset();
      vi.mocked(stoppedRunHolds).mockReset();
      vi.useRealTimers();
    });

    /** A session with a run on it that `holds` answers for, once stopped. */
    function busySession(holds: () => boolean) {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Busy' }, '/mock/lib');
      vi.mocked(isRunning).mockReturnValue(true);
      vi.mocked(stoppedRunHolds).mockImplementation(holds);
      return session;
    }

    /** Log out, letting Force Stop's wait run out. */
    async function logOutPastForceStop(id: number): Promise<void> {
      vi.useFakeTimers();
      const logout = manager.logout(id);
      await vi.advanceTimersByTimeAsync(FORCE_STOP_WAIT_MS + 500);
      await logout;
    }

    it('stops the run first, showing progress that names the session', async () => {
      const session = busySession(() => false);
      let progressShownWhileStopping = false;
      vi.mocked(stopCallsOn).mockImplementationOnce(async () => {
        progressShownWhileStopping = vi.mocked(vscode.window.withProgress).mock.calls.length === 1;
        expect(gciLogout).not.toHaveBeenCalled();
      });

      await manager.logout(session.id);

      expect(progressShownWhileStopping).toBe(true);
      expect(vi.mocked(vscode.window.withProgress).mock.calls[0][0].title).toContain(
        loginLabel(session.login),
      );
      expect(ran('System sendSignal:')).toBe(false);
      expect(manager.getSession(session.id)).toBeUndefined();
    });

    it('force-stops a run that ignores the stop, then logs out', async () => {
      // Held when stopped, and when Force Stop looks; free once signalled.
      let looks = 0;
      const session = busySession(() => ++looks <= 2);

      await manager.logout(session.id);

      expect(ran('System sendSignal: 1 to: 42')).toBe(true);
      expect(ran('System stopSession:')).toBe(false);
      expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
      expect(manager.getSession(session.id)).toBeUndefined();
    });

    it('ends a run that ignores Force Stop too, once logged out', async () => {
      const session = busySession(() => true);

      await logOutPastForceStop(session.id);

      expect(ran('System sendSignal: 1 to: 42')).toBe(true);
      expect(ran('descriptionOfSessionSerialNum: 7')).toBe(true);
      expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
      expect(manager.getSession(session.id)).toBeUndefined();
    });

    it('says what is left running, and how to end it, when the user may not end it', async () => {
      const session = busySession(() => true);
      executeAndFetchStringMock.mockImplementation((...args: unknown[]) => {
        if (String(args[1]).includes('System stopSession:')) {
          throw GciLibraryError.fromGciError({ number: 2151, message: 'no privilege' });
        }
        return stoneAnswer(...args);
      });

      await logOutPastForceStop(session.id);

      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        expect.stringMatching(
          /^Session \d+ is logged out, but its run .* still running on the server\. .*SessionAccess and SystemControl privileges.*System stopSession: 42$/,
        ),
      );
      expect(manager.getSession(session.id)).toBeUndefined();
    });

    it('says what is left running when only a second logout got through', async () => {
      const session = busySession(() => true);
      executeAndFetchStringMock.mockImplementation((...args: unknown[]) => {
        if (String(args[1]).includes('System stopSession:')) {
          throw GciLibraryError.fromGciError({ number: 2151, message: 'no privilege' });
        }
        return stoneAnswer(...args);
      });
      // Force Stop's own login, then the session's refused logout; every later one
      // goes through, the session's second logout included.
      gciLogout.mockReturnValueOnce({ sessionFreed: true }).mockReturnValueOnce({
        sessionFreed: false,
      });

      await logOutPastForceStop(session.id);

      expect(gciLogout.mock.calls.length).toBeGreaterThanOrEqual(3);
      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        expect.stringMatching(/still running on the server\..*System stopSession: 42$/),
      );
      expect(manager.getSession(session.id)).toBeUndefined();
    });

    it('says what is left running when ending it fails for another reason', async () => {
      const session = busySession(() => true);
      executeAndFetchStringMock.mockImplementation((...args: unknown[]) => {
        if (String(args[1]).includes('System stopSession:')) throw new Error('connection lost');
        return stoneAnswer(...args);
      });

      await logOutPastForceStop(session.id);

      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        expect.stringMatching(/could not be ended \(connection lost\)\..*System stopSession: 42$/),
      );
    });

    it('still logs out, and ends the run on the server, when Force Stop cannot be sent', async () => {
      const session = busySession(() => true);
      executeAndFetchStringMock.mockImplementation((...args: unknown[]) => {
        if (String(args[1]).includes('System sendSignal:')) throw new Error('login refused');
        return stoneAnswer(...args);
      });

      await manager.logout(session.id);

      expect(ran('descriptionOfSessionSerialNum: 7')).toBe(true);
      expect(manager.getSession(session.id)).toBeUndefined();
    });
  });

  // The Log Out command stops the run before checking for uncommitted changes,
  // which the run would otherwise block; the logout then must not stop it again.
  describe('stopping the run before the logout', () => {
    afterEach(() => {
      vi.mocked(isRunning).mockReset();
      vi.mocked(stoppedRunHolds).mockReset();
      vi.useRealTimers();
    });

    const signals = (): number =>
      executeAndFetchStringMock.mock.calls.filter((args) =>
        String(args[1]).includes('System sendSignal:'),
      ).length;

    it('does nothing for an idle session', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Idle' }, '/mock/lib');

      expect(await manager.stopRun(session.id)).toBe(false);
      expect(stopCallsOn).not.toHaveBeenCalled();
    });

    it('answers false once Force Stop has freed the session', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Busy' }, '/mock/lib');
      // Held when asked, when stopped, and when Force Stop looks; free once signalled.
      let looks = 0;
      vi.mocked(stoppedRunHolds).mockImplementation(() => ++looks <= 3);

      expect(await manager.stopRun(session.id)).toBe(false);
      expect(signals()).toBe(1);
    });

    it('does not stop again a run the Log Out command found ignoring every stop', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Busy' }, '/mock/lib');
      vi.mocked(stoppedRunHolds).mockReturnValue(true);
      vi.useFakeTimers();
      const stopping = manager.stopRun(session.id);
      await vi.advanceTimersByTimeAsync(FORCE_STOP_WAIT_MS + 500);
      expect(await stopping).toBe(true);
      vi.useRealTimers();

      await manager.logout(session.id, true);

      expect(signals()).toBe(1);
      expect(ran('descriptionOfSessionSerialNum: 7')).toBe(true);
      expect(manager.getSession(session.id)).toBeUndefined();
    });

    it('does not end a run that has ended by itself since', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Busy' }, '/mock/lib');
      vi.mocked(stoppedRunHolds).mockReturnValue(true);
      vi.useFakeTimers();
      const stopping = manager.stopRun(session.id);
      await vi.advanceTimersByTimeAsync(FORCE_STOP_WAIT_MS + 500);
      await stopping;
      vi.useRealTimers();
      vi.mocked(stoppedRunHolds).mockReturnValue(false);
      vi.mocked(isRunning).mockReturnValue(false);

      await manager.logout(session.id, true);

      expect(ran('System stopSession:')).toBe(false);
      expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    });

    // The user cancelled at the uncommitted-changes question, then the run ended
    // and another one started.
    it('stops a later run again after a logout that was not carried out', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Busy' }, '/mock/lib');
      vi.mocked(stoppedRunHolds).mockReturnValue(true);
      vi.useFakeTimers();
      const stopping = manager.stopRun(session.id);
      await vi.advanceTimersByTimeAsync(FORCE_STOP_WAIT_MS + 500);
      expect(await stopping).toBe(true);
      vi.useRealTimers();
      vi.mocked(stoppedRunHolds).mockReturnValue(false);
      vi.mocked(isRunning).mockReturnValue(true);
      vi.mocked(stopCallsOn).mockClear();

      await manager.logout(session.id);

      expect(stopCallsOn).toHaveBeenCalledWith(session);
      expect(ran('System stopSession:')).toBe(false);
      expect(manager.getSession(session.id)).toBeUndefined();
    });
  });

  describe('closing the window with a run still on a session', () => {
    afterEach(() => {
      vi.mocked(isRunning).mockReset();
      vi.mocked(stoppedRunHolds).mockReset();
    });

    it('signals the run, logs out, and ends the gem, without waiting', () => {
      manager.login({ ...DEFAULT_LOGIN, label: 'Busy' }, '/mock/lib');
      vi.mocked(stoppedRunHolds).mockReturnValue(true);

      manager.dispose();

      expect(ran('System sendSignal: 1 to: 42')).toBe(true);
      expect(ran('descriptionOfSessionSerialNum: 7')).toBe(true);
    });

    it('touches nothing else for an idle session', () => {
      manager.login({ ...DEFAULT_LOGIN, label: 'Idle' }, '/mock/lib');
      vi.mocked(stoppedRunHolds).mockReturnValue(false);
      vi.mocked(isRunning).mockReturnValue(false);

      manager.dispose();

      expect(ran('System sendSignal:')).toBe(false);
      expect(ran('System stopSession:')).toBe(false);
    });
  });

  // Stopping a stone logs out every session on it at once. Logged out one by
  // one, the first to go could make current another that is leaving too.
  describe('logging several sessions out together', () => {
    // Refuse `times` logouts of the session from the `index`th login (0-based),
    // matched by its handle rather than by call order, which other logouts in
    // the same run can interleave with.
    const refuseLogoutOf = (index: number, times: number) => {
      const handle = gciTsLogin.mock.results[index].value.session;
      let left = times;
      gciLogout.mockImplementation((h: unknown) => ({
        sessionFreed: !(h === handle && left-- > 0),
      }));
    };
    afterEach(() => gciLogout.mockImplementation(() => ({ sessionFreed: true })));
    const notices = () =>
      vi
        .mocked(vscode.window.showInformationMessage)
        .mock.calls.map(([m]) => m)
        .filter((m) => m.includes('is now the current session'));
    const loginN = (n: number) => {
      configValues['sessionMode'] = 'multiple';
      return Array.from({ length: n }, (_, i) =>
        manager.login({ ...DEFAULT_LOGIN, label: `Session ${i + 1}` }, '/mock/lib'),
      );
    };
    // Worked in 3, then 2, then 1: 1 is current and 2 is next in line.
    const threeWorkedIn = () => {
      const [a, b, c] = loginN(3);
      manager.selectSession(c.id);
      manager.selectSession(b.id);
      manager.selectSession(a.id);
      vi.mocked(vscode.window.showInformationMessage).mockClear();
      return [a, b, c];
    };

    it('makes current only the session that stays, once', async () => {
      const [a, b, c] = threeWorkedIn();
      const madeCurrent: (number | null)[] = [];
      manager.onDidChangeSelection((id) => madeCurrent.push(id));

      await manager.logoutAll([a.id, b.id]);

      expect(madeCurrent).toEqual([c.id]);
      expect(notices()).toEqual([expect.stringContaining(`Session ${c.id} —`)]);
    });

    it('does not make a leaving session current while its logout waits on a run', async () => {
      const [a, b, c] = threeWorkedIn();
      // b is refused once, and waits for its run to stop.
      refuseLogoutOf(1, 1);
      let currentWhileWaiting: number | undefined;
      vi.mocked(stopCallsOn).mockImplementationOnce(async () => {
        currentWhileWaiting = manager.getSelectedSession()?.id;
      });

      await manager.logoutAll([a.id, b.id]);

      expect(currentWhileWaiting).toBe(c.id);
      expect(manager.getSession(b.id)).toBeUndefined();
    });

    // A command run meanwhile must not find the window claiming a current session
    // it no longer has.
    it('says there is no current session while only leaving sessions remain', async () => {
      const [a, b] = loginN(2);
      manager.selectSession(a.id);
      vi.mocked(vscode.commands.executeCommand).mockClear();
      const madeCurrent: (number | null)[] = [];
      manager.onDidChangeSelection((id) => madeCurrent.push(id));
      // b is refused once, and waits for its run to stop.
      refuseLogoutOf(1, 1);
      let whileWaiting: { current: unknown; announced: (number | null)[]; context: unknown[] } = {
        current: 'unread',
        announced: [],
        context: [],
      };
      vi.mocked(stopCallsOn).mockImplementationOnce(async () => {
        whileWaiting = {
          current: manager.getSelectedSession(),
          announced: [...madeCurrent],
          context: vi.mocked(vscode.commands.executeCommand).mock.calls.slice(),
        };
      });

      await manager.logoutAll([a.id, b.id]);

      expect(whileWaiting.current).toBeUndefined();
      expect(whileWaiting.announced).toEqual([null]);
      expect(whileWaiting.context).toContainEqual([
        'setContext',
        'gemstone.hasActiveSession',
        false,
      ]);
    });

    it('makes a leaving session current when its logout is refused and nothing else stays', async () => {
      const [a, b] = loginN(2);
      manager.selectSession(a.id);
      vi.mocked(vscode.window.showInformationMessage).mockClear();
      // b is refused every time, so it stays.
      refuseLogoutOf(1, Infinity);

      const outcomes = await manager.logoutAll([a.id, b.id]);

      expect(outcomes.map((o) => o.status)).toEqual(['fulfilled', 'rejected']);
      expect(manager.getSelectedSession()?.id).toBe(b.id);
      expect(notices()).toEqual([expect.stringContaining(`Session ${b.id} —`)]);
    });

    it('leaves nothing current, said once, when every session goes', async () => {
      const [a, b] = loginN(2);
      manager.selectSession(a.id);
      vi.mocked(vscode.commands.executeCommand).mockClear();
      const madeCurrent: (number | null)[] = [];
      manager.onDidChangeSelection((id) => madeCurrent.push(id));

      await manager.logoutAll([a.id, b.id]);

      expect(manager.getSelectedSession()).toBeUndefined();
      expect(madeCurrent).toEqual([null]);
      expect(
        vi
          .mocked(vscode.commands.executeCommand)
          .mock.calls.filter(
            ([cmd, key]) => cmd === 'setContext' && key === 'gemstone.hasActiveSession',
          ),
      ).toEqual([['setContext', 'gemstone.hasActiveSession', false]]);
    });

    it('leaves the current session alone when it is not one of them', async () => {
      const [a, b, c] = threeWorkedIn();
      manager.selectSession(c.id);
      vi.mocked(vscode.window.showInformationMessage).mockClear();

      await manager.logoutAll([a.id, b.id]);

      expect(manager.getSelectedSession()?.id).toBe(c.id);
      expect(notices()).toEqual([]);
    });

    it('makes the session that stays current, not one a refused logout kept', async () => {
      const [a, b, c] = threeWorkedIn();
      refuseLogoutOf(1, Infinity);

      const outcomes = await manager.logoutAll([a.id, b.id]);

      expect(outcomes.map((o) => o.status)).toEqual(['fulfilled', 'rejected']);
      expect(manager.getSession(b.id)).toBe(b);
      expect(manager.getSelectedSession()?.id).toBe(c.id);
      expect(notices()).toEqual([expect.stringContaining(`Session ${c.id} —`)]);
    });

    // A session still marked as leaving could never be made current again.
    it('lets a session its logout kept be made current by a later logout', async () => {
      const [a, b, c] = threeWorkedIn();
      refuseLogoutOf(1, Infinity);
      await manager.logoutAll([a.id, b.id]);

      await manager.logout(c.id);

      expect(manager.getSelectedSession()?.id).toBe(b.id);
    });

    it('answers false for a session that is already gone, and changes nothing else', async () => {
      const [a, b] = loginN(2);
      manager.selectSession(a.id);
      await manager.logout(b.id);
      vi.mocked(vscode.window.showInformationMessage).mockClear();
      const madeCurrent: (number | null)[] = [];
      manager.onDidChangeSelection((id) => madeCurrent.push(id));

      const outcomes = await manager.logoutAll([b.id, 999]);

      expect(outcomes).toEqual([
        { status: 'fulfilled', value: false },
        { status: 'fulfilled', value: false },
      ]);
      expect(manager.getSelectedSession()?.id).toBe(a.id);
      expect(madeCurrent).toEqual([]);
      expect(notices()).toEqual([]);
    });

    it('does nothing for no sessions', async () => {
      const [a] = loginN(1);
      manager.selectSession(a.id);
      vi.mocked(vscode.commands.executeCommand).mockClear();
      const madeCurrent: (number | null)[] = [];
      manager.onDidChangeSelection((id) => madeCurrent.push(id));

      expect(await manager.logoutAll([])).toEqual([]);

      expect(madeCurrent).toEqual([]);
      expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
    });

    it('announces the removal of each of them, and of no other', async () => {
      const [a, b] = threeWorkedIn();
      const removed: number[] = [];
      manager.onDidRemoveSession((id) => removed.push(id));

      await manager.logoutAll([a.id, b.id]);

      expect(removed).toEqual([a.id, b.id]);
    });

    // Two stones stopped one after the other: the second group finishing must
    // not free the first group's sessions to be made current.
    it('keeps an earlier group’s sessions out of reach while a later group finishes', async () => {
      const [s1, s2, s3, s4] = loginN(4);
      for (const s of [s4, s3, s2, s1]) manager.selectSession(s.id);
      const madeCurrent: (number | null)[] = [];
      manager.onDidChangeSelection((id) => madeCurrent.push(id));
      // s2 is refused once, so the first group stays open until its run stops.
      refuseLogoutOf(1, 1);
      let releaseRun!: () => void;
      vi.mocked(stopCallsOn).mockImplementationOnce(
        () => new Promise<void>((resolve) => (releaseRun = resolve)),
      );

      const first = manager.logoutAll([s1.id, s2.id]);
      await vi.waitFor(() => expect(stopCallsOn).toHaveBeenCalled());
      await manager.logoutAll([s3.id]);
      // The last session that stays goes too, while s2 is still leaving.
      await manager.logout(s4.id);
      releaseRun();
      await first;

      expect(madeCurrent).not.toContain(s2.id);
      expect(madeCurrent.at(-1)).toBeNull();
      expect(manager.getSessions()).toEqual([]);
    });

    // The window has no current session while only leaving ones remain, so a
    // login made then is the only session that stays.
    describe('a login made while they are leaving', () => {
      // a and b are leaving, b waiting on its run; `refusals` decides whether
      // b's retry is refused too. Logs c in while b waits.
      const loginWhileLeaving = async (refusals: number) => {
        const [a, b] = loginN(2);
        manager.selectSession(a.id);
        refuseLogoutOf(1, refusals);
        let c: ReturnType<typeof manager.login> | undefined;
        let currentAfterLogin: number | undefined;
        vi.mocked(stopCallsOn).mockImplementationOnce(async () => {
          c = manager.login({ ...DEFAULT_LOGIN, label: 'Fresh' }, '/mock/lib');
          currentAfterLogin = manager.getSelectedSession()?.id;
        });
        vi.mocked(vscode.window.showInformationMessage).mockClear();
        const outcomes = await manager.logoutAll([a.id, b.id]);
        return { a, b, c: c!, currentAfterLogin, outcomes };
      };

      it('is made current at once', async () => {
        const { c, currentAfterLogin } = await loginWhileLeaving(1);

        expect(currentAfterLogin).toBe(c.id);
        expect(manager.getSelectedSession()?.id).toBe(c.id);
      });

      it('stays current when a leaving session’s logout is refused', async () => {
        const { b, c, outcomes } = await loginWhileLeaving(Infinity);

        expect(outcomes.map((o) => o.status)).toEqual(['fulfilled', 'rejected']);
        expect(manager.getSession(b.id)).toBe(b);
        expect(manager.getSelectedSession()?.id).toBe(c.id);
        expect(notices()).toEqual([]);
      });

      it('hands the window to the session a refused logout kept, once it goes', async () => {
        const { b, c } = await loginWhileLeaving(Infinity);

        await manager.logout(c.id);

        expect(manager.getSelectedSession()?.id).toBe(b.id);
      });
    });

    it('leaves the current session current when another login arrives', () => {
      const [a] = loginN(1);

      manager.login({ ...DEFAULT_LOGIN, label: 'Second' }, '/mock/lib');

      expect(manager.getSelectedSession()?.id).toBe(a.id);
    });

    // Sessions never switched between leave no order to go by, only their ids.
    it('falls back past a leaving session to the lowest one that stays', async () => {
      const [a, b, c] = loginN(3);
      expect(manager.getSelectedSession()?.id).toBe(a.id);

      await manager.logoutAll([a.id, b.id]);

      expect(manager.getSelectedSession()?.id).toBe(c.id);
    });
  });

  // Everything that tears a session down on its removal — its panels, its
  // breakpoints, its tabs — counts on these two facts to never wait on the gem.
  describe('announcing a removal', () => {
    it('comes only once the session is out of the manager and logged out', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Gone' }, '/mock/lib');
      let seen: { registered: unknown; call: string } | undefined;
      manager.onDidRemoveSession((id) => {
        let call: string;
        try {
          session.GciTsAbort();
          call = 'reached GemStone';
        } catch (e) {
          call = e instanceof Error ? e.message : String(e);
        }
        seen = { registered: manager.getSession(id), call };
      });
      gciTsAbort.mockClear();

      await manager.logout(session.id);

      expect(seen).toEqual({ registered: undefined, call: 'The GemStone session is logged out.' });
      expect(gciTsAbort).not.toHaveBeenCalled();
    });
  });

  // Whoever hears a removal may have to tell the user why their unsaved edits
  // could not be offered for saving.
  describe('saying why a session ended', () => {
    it('gives the reason its logout was given, by the time the removal is heard', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Killed' }, '/mock/lib');
      let heard: string | undefined;
      manager.onDidRemoveSession((id) => (heard = manager.whyEnded(id)));

      await manager.logout(session.id, false, 'its gem was ended');

      expect(heard).toBe('its gem was ended');
    });

    it('gives each session logged out together the same reason', async () => {
      configValues['sessionMode'] = 'multiple';
      const a = manager.login({ ...DEFAULT_LOGIN, label: 'A' }, '/mock/lib');
      const b = manager.login({ ...DEFAULT_LOGIN, label: 'B' }, '/mock/lib');
      const heard: Record<number, string | undefined> = {};
      manager.onDidRemoveSession((id) => (heard[id] = manager.whyEnded(id)));

      await manager.logoutAll([a.id, b.id], 'its database is being stopped');

      expect(heard).toEqual({
        [a.id]: 'its database is being stopped',
        [b.id]: 'its database is being stopped',
      });
    });

    // The Logout command asked about everything first, so there is nothing to explain.
    it('gives no reason for a logout given none', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Plain' }, '/mock/lib');
      let heard: string | undefined = 'unset';
      manager.onDidRemoveSession((id) => (heard = manager.whyEnded(id)));

      await manager.logout(session.id);

      expect(heard).toBeUndefined();
    });

    // Only the removal's listeners need it, and a window can log out many sessions.
    it('forgets the reason once the removal has been heard', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Killed' }, '/mock/lib');

      await manager.logout(session.id, false, 'its gem was ended');

      expect(manager.whyEnded(session.id)).toBeUndefined();
    });
  });

  // A tab VS Code restores after a reload names a session of the window before it,
  // whose number a new login here can take.
  describe('telling a session that ended here from one before a reload', () => {
    it('says a session logged out in this window ended here', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Done' }, '/mock/lib');
      expect(manager.endedHere(session.id)).toBe(false);

      await manager.logout(session.id);

      expect(manager.endedHere(session.id)).toBe(true);
    });

    it('does not claim a session number this window never gave out', () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Live' }, '/mock/lib');

      expect(manager.endedHere(session.id + 1)).toBe(false);
    });
  });

  describe('announcing a session becoming free', () => {
    it('names the session that stopped being busy', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Busy' }, '/mock/lib');
      const freed: number[] = [];
      manager.onDidFreeSession((id) => freed.push(id));
      startNonBlockingCall(session);

      session.forgetUncollectedCall();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(freed).toEqual([session.id]);
    });

    it('tells listeners only once the call that freed the session has returned', () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Busy' }, '/mock/lib');
      const freed: number[] = [];
      manager.onDidFreeSession((id) => freed.push(id));
      startNonBlockingCall(session);

      session.forgetUncollectedCall();

      expect(freed).toEqual([]);
    });
  });

  describe('announcing that the gem aborted a session by itself', () => {
    const autoAbort = { result: 0n, err: { number: 3007, message: 'TransactionBacklog' } };

    it('names the session, once for the reports one task hears', async () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Idle' }, '/mock/lib');
      const aborted: number[] = [];
      manager.onDidGemAutoAbort((id) => aborted.push(id));
      gciTsFetchSize.mockReturnValueOnce(autoAbort).mockReturnValueOnce(autoAbort);

      session.GciTsFetchSize(1n);
      session.GciTsFetchSize(1n);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(aborted).toEqual([session.id]);
    });

    it('tells listeners only once the call that heard it has returned', () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'Idle' }, '/mock/lib');
      const aborted: number[] = [];
      manager.onDidGemAutoAbort((id) => aborted.push(id));
      gciTsFetchSize.mockReturnValueOnce(autoAbort);

      session.GciTsFetchSize(1n);

      expect(aborted).toEqual([]);
    });
  });

  // The property the palette's Commit and Abort are built on: they read the
  // current session directly, with no picker behind them, because a window with
  // any session logged in always HAS a current one. That is held up by two
  // separate branches in two files (login makes itself current when none is;
  // logout promotes a surviving session), so pin the property itself — a later
  // "deselect", or a crash-cleanup path that drops a session without re-electing
  // one, would put a QuickPick back in the middle of a Commit.
  describe('a window with sessions always has a current one', () => {
    const invariantHolds = () =>
      manager.getSessions().length === 0 || manager.getSelectedSession() !== undefined;

    it('holds through every order of logging three sessions out', async () => {
      configValues['sessionMode'] = 'multiple';
      // Each permutation of the logout order, over a fresh set of logins.
      const orders = [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
      ];
      for (const order of orders) {
        const ids = [1, 2, 3].map(
          (n) => manager.login({ ...DEFAULT_LOGIN, label: `S${n}` }, '/mock/lib').id,
        );
        expect(invariantHolds(), 'after logging in').toBe(true);
        for (const which of order) {
          await manager.logout(ids[which]);
          expect(invariantHolds(), `after logging out ${ids[which]} of ${ids}`).toBe(true);
        }
        expect(manager.getSessions()).toHaveLength(0);
        expect(manager.getSelectedSession()).toBeUndefined();
      }
    });

    // Same orders, but each session is made current just before it goes — so the
    // remembered selection order is exercised with its entries removed in every
    // order, which is the way "promote the most recently worked in" could reach
    // a session that is no longer logged in.
    it('holds through every logout order when each session is worked in first', async () => {
      configValues['sessionMode'] = 'multiple';
      const orders = [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
      ];
      for (const order of orders) {
        const ids = [1, 2, 3].map(
          (n) => manager.login({ ...DEFAULT_LOGIN, label: `S${n}` }, '/mock/lib').id,
        );
        for (const which of order) {
          manager.selectSession(ids[which]);
          await manager.logout(ids[which]);
          expect(invariantHolds(), `after logging out ${ids[which]} of ${ids}`).toBe(true);
          const current = manager.getSelectedSession();
          expect(current === undefined || manager.getSession(current.id) !== undefined).toBe(true);
        }
      }
    });

    it('holds when a session is logged out and another logged in again', async () => {
      configValues['sessionMode'] = 'multiple';
      const first = manager.login({ ...DEFAULT_LOGIN, label: 'First' }, '/mock/lib');
      const second = manager.login({ ...DEFAULT_LOGIN, label: 'Second' }, '/mock/lib');
      await manager.logout(first.id);
      expect(invariantHolds()).toBe(true);

      manager.login({ ...DEFAULT_LOGIN, label: 'Third' }, '/mock/lib');
      expect(invariantHolds()).toBe(true);

      await manager.logout(second.id);
      expect(invariantHolds()).toBe(true);
    });
  });

  describe('resolveSession', () => {
    const twoSessions = () => {
      configValues['sessionMode'] = 'multiple';
      manager.login({ ...DEFAULT_LOGIN, label: 'One' }, '/mock/lib');
      const second = manager.login({ ...DEFAULT_LOGIN, label: 'Two' }, '/mock/lib');
      manager.selectSession(second.id);
      return second;
    };

    it('uses the selected session without asking', async () => {
      const selected = twoSessions();

      const resolved = await manager.resolveSession();

      expect(resolved?.id).toBe(selected.id);
      expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
    });

    it('asks anyway under alwaysAsk, for a command a wrong stone would cost', async () => {
      const selected = twoSessions();
      vi.mocked(vscode.window.showQuickPick).mockResolvedValue({
        label: 'One',
        session: manager.getSessions()[0],
      } as unknown as vscode.QuickPickItem);

      const resolved = await manager.resolveSession({ alwaysAsk: true });

      expect(vscode.window.showQuickPick).toHaveBeenCalled();
      expect(resolved?.id).not.toBe(selected.id);
    });

    it('leads with the selected session, marked, so Enter keeps it', async () => {
      const selected = twoSessions();
      vi.mocked(vscode.window.showQuickPick).mockResolvedValue(undefined);

      await manager.resolveSession({ alwaysAsk: true });

      const items = vi.mocked(vscode.window.showQuickPick).mock.calls[0][0] as unknown as {
        description: string;
        session: { id: number };
      }[];
      expect(items[0].session.id).toBe(selected.id);
      expect(items[0].description).toContain('current');
    });

    it('asks nothing when only one session is logged in, however it is called', async () => {
      const only = manager.login({ ...DEFAULT_LOGIN, label: 'One' }, '/mock/lib');

      const resolved = await manager.resolveSession({ alwaysAsk: true });

      expect(resolved?.id).toBe(only.id);
      expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
    });

    it("carries the caller's wording into the prompt", async () => {
      twoSessions();
      vi.mocked(vscode.window.showQuickPick).mockResolvedValue(undefined);

      await manager.resolveSession({ alwaysAsk: true, placeHolder: 'file into' });

      expect(vscode.window.showQuickPick).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ placeHolder: 'file into' }),
      );
    });
  });

  describe('ping', () => {
    it('reports success when the round-trip returns cleanly', () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'First' }, '/mock/lib');
      expect(manager.ping(session.id)).toEqual({ success: true, err: { number: 0, message: '' } });
    });

    it('reports failure when the gem returns an error', () => {
      const session = manager.login({ ...DEFAULT_LOGIN, label: 'First' }, '/mock/lib');
      pingErrNumber = 4100;
      const result = manager.ping(session.id);
      expect(result.success).toBe(false);
      expect(result.err.number).toBe(4100);
    });

    it('throws for an unknown session id', () => {
      expect(() => manager.ping(999)).toThrow('Session not found');
    });
  });

  describe('loginAsync', () => {
    const testLogin = () => ({ ...DEFAULT_LOGIN, label: 'Test' });

    it('logs in over the non-blocking path when the library supports it', async () => {
      supportsNb = true;
      nbFinishedSequence = [{ result: 0 }, { result: 0 }];

      const session = await manager.loginAsync(testLogin(), '/mock/lib');

      expect(session.id).toBe(1);
      expect(session.stoneVersion).toBe('3.7.2');
      expect(gciTsNbLogin).toHaveBeenCalledOnce();
      expect(gciTsNbLoginFinished.mock.calls.length).toBeGreaterThanOrEqual(3);
      expect(gciTsLogin).not.toHaveBeenCalled();
    });

    it('falls back to the blocking login when non-blocking is unsupported', async () => {
      supportsNb = false;

      const session = await manager.loginAsync(testLogin(), '/mock/lib');

      expect(session.id).toBe(1);
      expect(gciTsLogin).toHaveBeenCalledOnce();
      expect(gciTsNbLogin).not.toHaveBeenCalled();
    });

    it('rejects a failed non-blocking login with the explained failure and its GemStone error number', async () => {
      supportsNb = true;
      nbFinishedSequence = [{ result: 0 }, { result: -1, err: REFUSED_PASSWORD }];

      expectRefusedPassword(await manager.loginAsync(testLogin(), '/mock/lib').catch((e) => e));
    });

    it('rejects a failed blocking login with the explained failure and its GemStone error number', async () => {
      supportsNb = false;
      gciTsLogin.mockReturnValueOnce({ session: null as never, err: REFUSED_PASSWORD });

      expectRefusedPassword(await manager.loginAsync(testLogin(), '/mock/lib').catch((e) => e));
    });

    it('rejects when a non-blocking login cannot be started', async () => {
      supportsNb = true;
      nbLoginStarts = false;

      await expect(manager.loginAsync(testLogin(), '/mock/lib')).rejects.toThrow(/could not start/);
    });

    it('counts an in-flight async login against the single-session cap', async () => {
      supportsNb = true;

      const pending = manager.loginAsync(testLogin(), '/mock/lib');

      expect(() => manager.login(testLogin(), '/mock/lib')).toThrow(/Only one GemStone session/);

      await pending;
    });

    it('frees the pending slot after a failed async login so a retry is allowed', async () => {
      supportsNb = true;
      nbLoginStarts = false;

      await expect(manager.loginAsync(testLogin(), '/mock/lib')).rejects.toThrow();

      supportsNb = false;
      const session = await manager.loginAsync(testLogin(), '/mock/lib');
      expect(session.id).toBe(1);
    });
  });

  describe('loginTransient', () => {
    it('throws the explained failure and its GemStone error number when the stone refuses it', () => {
      const through = {
        transientLogin: () => ({ session: undefined, err: REFUSED_PASSWORD }),
      } as unknown as ActiveSession;

      let thrown: unknown;
      try {
        manager.loginTransient({ ...DEFAULT_LOGIN, label: 'Test' }, through);
      } catch (e) {
        thrown = e;
      }
      expectRefusedPassword(thrown);
    });
  });
});

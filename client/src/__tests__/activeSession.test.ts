import { describe, it, expect, vi } from 'vitest';
import type { GemStoneLogin } from '../loginTypes';
import { ActiveSession } from '../activeSession';
import type { GciLibrary } from '../gciLibrary';
import { GCI_ERR_OP_IN_PROGRESS, OOP_ILLEGAL, SOFT_BREAK_ERROR } from '../gciConstants';
import { ERR_GEM_AUTO_ABORT } from '../queries/transactionMode';
import { SETTLE_DELAY_TIMER } from '../delayTimerAfterBreak';
import { GciLibraryError, SESSION_BUSY_MESSAGE } from '../gciLibraryError';
import { fakeActiveSession, sessionOn, startNonBlockingCall } from './fakeActiveSession';

const login: GemStoneLogin = {
  label: '',
  version: '3.7.5',
  gem_host: 'gemhost',
  stone: 'gs64stone',
  gs_user: 'DataCurator',
  gs_password: 'swordfish',
  netldi: 'gs64ldi',
  host_user: '',
  host_password: '',
};

function libraryWhoseLoginAnswers(result: {
  session: unknown;
  err: { number: number; message: string };
}) {
  return {
    GciTsLogin: vi.fn(() => result),
    logout: vi.fn((_session: unknown) => ({ sessionFreed: true })),
  };
}

describe('a transient login', () => {
  it('logs in on the same library with the given credentials', () => {
    const gci = libraryWhoseLoginAnswers({ session: {}, err: { number: 0, message: '' } });
    const session = sessionOn(gci);

    session.transientLogin({ ...login, gs_user: 'SystemUser', gs_password: 'secret' });

    expect(gci.GciTsLogin).toHaveBeenCalledWith(
      '!tcp@gemhost#server!gs64stone',
      null,
      null,
      false,
      '!tcp@gemhost#netldi:gs64ldi#task!gemnetobject',
      'SystemUser',
      'secret',
      0,
      0,
    );
  });

  it('answers an unregistered session on the new login', () => {
    const newHandle = {};
    const gci = libraryWhoseLoginAnswers({ session: newHandle, err: { number: 0, message: '' } });
    const session = sessionOn(gci);
    const systemUser = { ...login, gs_user: 'SystemUser' };

    const transient = session.transientLogin(systemUser).session!;
    // Logging out is the only way left to observe which handle the session holds.
    transient.logout();

    expect(transient.id).toBeLessThan(0);
    expect(gci.logout.mock.calls[0][0]).toBe(newHandle);
    expect(transient.login).toBe(systemUser);
    expect(transient.stoneVersion).toBe(session.stoneVersion);
  });

  it('gives every transient login an id of its own', () => {
    const session = sessionOn(
      libraryWhoseLoginAnswers({ session: {}, err: { number: 0, message: '' } }),
    );

    const first = session.transientLogin(login).session!;
    const second = session.transientLogin(login).session!;

    expect(first.id).toBeLessThan(0);
    expect(second.id).toBeLessThan(0);
    expect(second.id).not.toBe(first.id);
  });

  it("answers GemStone's error and no session when the login is refused", () => {
    const err = { number: 4051, message: 'Login denied' };
    const session = sessionOn(libraryWhoseLoginAnswers({ session: null, err }));

    const refused = session.transientLogin(login);

    expect(refused.session).toBeUndefined();
    expect(refused.err).toBe(err);
  });
});

describe('the connection a session names', () => {
  it('is the same for every session built on one login, whatever their ids', () => {
    const handle = {};

    expect(fakeActiveSession({ id: 1, handle }).connection).toBe(
      fakeActiveSession({ id: 2, handle }).connection,
    );
  });

  it('differs between two logins, even with the same id', () => {
    expect(fakeActiveSession({ id: 1, handle: {} }).connection).not.toBe(
      fakeActiveSession({ id: 1, handle: {} }).connection,
    );
  });

  it('is never the handle, which GemStone would accept', () => {
    const handle = {};

    expect(fakeActiveSession({ handle }).connection).not.toBe(handle);
  });

  it("is a transient login's own", () => {
    const handle = {};
    const session = sessionOn(
      libraryWhoseLoginAnswers({ session: handle, err: { number: 0, message: '' } }),
    );

    const transient = session.transientLogin(login).session!;

    expect(transient.connection).toBe(fakeActiveSession({ handle }).connection);
    expect(transient.connection).not.toBe(session.connection);
  });

  it('stays the same once the session logs out', () => {
    const session = fakeActiveSession({
      handle: {},
      gci: { logout: () => ({ sessionFreed: true }) },
    });
    const before = session.connection;

    session.logout();

    expect(session.connection).toBe(before);
  });

  it.each([null, undefined, 'h', 7])('refuses %s as a login handle', (handle) => {
    expect(() => new ActiveSession(1, {} as GciLibrary, handle, login, '3.7.5')).toThrow(TypeError);
  });
});

const noError = { number: 0, message: '' };

/**
 * A fake GCI library that records every call by name. By default it answers only
 * whether a logout freed the session.
 */
function recordingLibrary(
  answer: (name: string) => unknown = (name) =>
    name === 'logout' ? { sessionFreed: true } : undefined,
) {
  const calls: string[] = [];
  const gci = new Proxy(
    {},
    {
      get:
        (_target, name) =>
        (..._args: unknown[]) => {
          calls.push(String(name));
          return answer(String(name));
        },
    },
  );
  return { gci, calls };
}

const libraryLevelMembers = [
  'constructor',
  'transientLogin',
  'GciTsOopIsSpecial',
  'GciTsVersion',
  'isAvailable',
  'isLoggedOut',
];
// Private helpers that only read or change the busy counts, for callers that
// have already checked the session.
const busyBookkeeping = ['hasCallOutstanding', 'noticeIfFreed'];
// Private helpers run first by calls that then check the session themselves.
const beforeTheCall = ['settleDelayTimer', 'runSettleDelayTimer'];
const membersThatNeedTheSession = Object.getOwnPropertyNames(ActiveSession.prototype).filter(
  (name) =>
    !libraryLevelMembers.includes(name) &&
    !busyBookkeeping.includes(name) &&
    !beforeTheCall.includes(name),
);

describe('logging a session out', () => {
  it('logs out its own handle', () => {
    const handle = {};
    const gci = { logout: vi.fn((_session: unknown) => ({ sessionFreed: true })) };
    const session = fakeActiveSession({ gci, handle });

    session.logout();

    expect(gci.logout.mock.calls[0][0]).toBe(handle);
  });

  it('answers whether the logout freed the session', () => {
    const freed = fakeActiveSession({ gci: { logout: () => ({ sessionFreed: true }) } });
    const refused = fakeActiveSession({ gci: { logout: () => ({ sessionFreed: false }) } });

    const answers = [freed.logout(), refused.logout()];

    expect(answers).toEqual([true, false]);
  });

  it('refuses calls once the logout frees the session', () => {
    const { gci, calls } = recordingLibrary();
    const session = sessionOn(gci);
    session.logout();
    calls.length = 0;

    const fetch = () => session.GciTsFetchSize(1n);

    expect(fetch).toThrow('The GemStone session is logged out.');
    expect(calls).toEqual([]);
  });

  it('says whether it has been logged out', () => {
    const gci = { logout: vi.fn((_session: unknown) => ({ sessionFreed: true })) };
    const session = fakeActiveSession({ gci, handle: {} });
    expect(session.isLoggedOut()).toBe(false);

    session.logout();

    expect(session.isLoggedOut()).toBe(true);
  });

  // GciLibrary.logout needs it to read GemStone 3.7.6's unexplained refusal.
  it('tells the library whether one of its calls is running on a worker thread', async () => {
    let finish: (value: { result: bigint; err: object }) => void = () => {};
    const gci = {
      logout: vi.fn((_session: unknown, _ownCallRunning: boolean) => ({ sessionFreed: false })),
      GciTsPerformAsync: vi.fn(
        () =>
          new Promise<{ result: bigint; err: object }>((resolve) => {
            finish = resolve;
          }),
      ),
    };
    const session = sessionOn(gci);
    const call = session.GciTsPerformAsync(1n, 1n, null, [], 0, 0);

    session.logout();
    finish({ result: 1n, err: {} });
    await call;
    session.logout();

    expect(gci.logout.mock.calls.map(([, ownCallRunning]) => ownCallRunning)).toEqual([
      true,
      false,
    ]);
  });

  it("keeps GemStone's error from a failed logout, and clears it after one that succeeds", () => {
    const failure = { number: GCI_ERR_OP_IN_PROGRESS, message: 'operation in progress' };
    const gci = {
      logout: vi
        .fn((_session: unknown): object => ({ sessionFreed: false, failure }))
        .mockReturnValueOnce({ sessionFreed: false, failure })
        .mockReturnValueOnce({ sessionFreed: true }),
    };
    const session = sessionOn(gci);

    session.logout();
    const afterFailure = session.lastLogoutFailure;
    session.logout();

    expect(afterFailure).toBe(failure);
    expect(session.lastLogoutFailure).toBeUndefined();
  });

  it('keeps the session usable when the logout leaves it alive', () => {
    const gci = {
      logout: vi.fn((_session: unknown) => ({ sessionFreed: false })),
      GciTsFetchSize: vi.fn((_session: unknown, _obj: bigint) => 3n),
    };
    const session = sessionOn(gci);
    session.logout();

    const size = session.GciTsFetchSize(1n);

    expect(size).toBe(3n);
  });

  it.each(membersThatNeedTheSession)(
    'refuses a call that needs the session once it is logged out (%s)',
    async (name) => {
      const { gci, calls } = recordingLibrary();
      const session = sessionOn(gci);
      session.logout();
      calls.length = 0;

      const call = async () => (session as unknown as Record<string, () => unknown>)[name]();

      await expect(call()).rejects.toThrow('The GemStone session is logged out.');
      expect(calls).toEqual([]);
    },
  );

  it('rejects instead of throwing for a call that answers a promise', async () => {
    const session = sessionOn(recordingLibrary().gci);
    session.logout();

    const continued = session.GciTsContinueWithAsync(1n, 1n, null, 0);

    await expect(continued).rejects.toThrow('The GemStone session is logged out.');
  });

  it('still answers library-level calls once logged out', () => {
    const { gci, calls } = recordingLibrary();
    const session = sessionOn(gci);
    session.logout();
    calls.length = 0;

    session.GciTsOopIsSpecial(1n);
    session.GciTsVersion();
    // eslint-disable-next-line no-restricted-syntax -- the pass-through itself is under test, not a capability skip
    session.isAvailable('GciTsNbPoll');

    expect(calls).toEqual(['GciTsOopIsSpecial', 'GciTsVersion', 'isAvailable']);
  });

  it('can still open a transient login once logged out', () => {
    const gci = libraryWhoseLoginAnswers({ session: {}, err: noError });
    const session = sessionOn(gci);
    session.logout();

    const transient = session.transientLogin(login);

    expect(transient.session).toBeDefined();
  });
});

describe('telling listeners the session is free', () => {
  it('stays quiet when a worker call settles after the logout got through', async () => {
    let settle: (value: unknown) => void = () => undefined;
    const gci = {
      GciTsPerformAsync: () => new Promise((resolve) => (settle = resolve)),
      logout: () => ({ sessionFreed: true }),
    };
    const session = fakeActiveSession({ gci, handle: {} });
    const listener = vi.fn();
    session.onFreed(listener);
    const call = session.GciTsPerformAsync(1n, 1n, 'wait', [], 0, 0);
    session.logout();

    settle({ result: 1n, err: { number: 0, message: '' } });
    await call;

    expect(listener).not.toHaveBeenCalled();
  });

  it('can tell a listener on a later task, outside the call that freed the session', async () => {
    let settle: (value: unknown) => void = () => undefined;
    const gci = { GciTsPerformAsync: () => new Promise((resolve) => (settle = resolve)) };
    const session = fakeActiveSession({ gci, handle: {} });
    const listener = vi.fn();
    session.onFreedLater(listener);
    const call = session.GciTsPerformAsync(1n, 1n, 'wait', [], 0, 0);

    settle({ result: 1n, err: { number: 0, message: '' } });
    await call;
    expect(listener).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 0));

    expect(listener).toHaveBeenCalledOnce();
  });
});

describe('hearing that the gem aborted the session by itself', () => {
  const autoAbort = { number: 3007, message: 'TransactionBacklog' };

  it('hears it from a call that answers the error', () => {
    const gci = { GciTsFetchSize: () => ({ result: 0n, err: autoAbort }) };
    const session = sessionOn(gci);
    const listener = vi.fn();
    session.onGemAutoAbort(listener);

    session.GciTsFetchSize(1n);

    expect(listener).toHaveBeenCalledOnce();
  });

  it('hears it from a call that throws it, and still throws', () => {
    const gci = {
      executeAndFetchString: () => {
        throw GciLibraryError.fromGciError({ number: 3008, message: 'LostOt' });
      },
    };
    const session = sessionOn(gci);
    const listener = vi.fn();
    session.onGemAutoAbort(listener);

    const call = () => session.executeAndFetchString('nil');

    expect(call).toThrow(GciLibraryError);
    expect(listener).toHaveBeenCalledOnce();
  });

  it('hears it from a call on a worker thread', async () => {
    const gci = {
      GciTsPerformAsync: () => Promise.resolve({ result: 0n, err: autoAbort }),
    };
    const session = sessionOn(gci);
    const listener = vi.fn();
    session.onGemAutoAbort(listener);

    await session.GciTsPerformAsync(1n, 1n, 'size', [], 0, 0);

    expect(listener).toHaveBeenCalledOnce();
  });

  it('hears nothing from any other answer or error', () => {
    const gci = {
      GciTsFetchSize: () => ({ result: 0n, err: { number: 2010, message: 'dnu' } }),
      executeAndFetchString: () => {
        throw GciLibraryError.fromGciError({ number: 2010, message: 'dnu' });
      },
    };
    const session = sessionOn(gci);
    const listener = vi.fn();
    session.onGemAutoAbort(listener);

    session.GciTsFetchSize(1n);
    expect(() => session.executeAndFetchString('nil')).toThrow();

    expect(listener).not.toHaveBeenCalled();
  });
});

// Even a call GemStone refuses holds the session for an instant while it is refused, and a poll
// or read landing in that instant crashes the process. Only never sending it is safe.
describe('a call that would overlap another one on the session', () => {
  const answered = { result: 1n, success: true, err: { number: 0, message: '' } };
  const startsAndCollects = {
    GciTsNbExecute: () => ({ success: true, err: { number: 0 } }),
    GciTsNbResult: () => ({ result: 7n, err: { number: 0 } }),
  };

  it.each([
    [
      'a message send',
      'GciTsPerformAsync',
      (s: ActiveSession) => s.GciTsPerformAsync(1n, 1n, 'wait', [], 0, 0),
    ],
    [
      'a resume',
      'GciTsContinueWithAsync',
      (s: ActiveSession) => s.GciTsContinueWithAsync(1n, 1n, null, 0),
    ],
    ['a stack clear', 'GciTsClearStackAsync', (s: ActiveSession) => s.GciTsClearStackAsync(1n)],
  ] as const)(
    'never reaches GemStone from another thread while a non-blocking result is unread (%s)',
    async (_what, name, send) => {
      const native = vi.fn(() => Promise.resolve(answered));
      const session = sessionOn({ ...startsAndCollects, [name]: native });
      startNonBlockingCall(session);

      const { err } = await send(session);

      expect(err).toMatchObject({ number: GCI_ERR_OP_IN_PROGRESS, message: SESSION_BUSY_MESSAGE });
      expect(native).not.toHaveBeenCalled();
    },
  );

  it('goes to GemStone from another thread once the non-blocking result is read', async () => {
    const session = sessionOn({
      ...startsAndCollects,
      GciTsPerformAsync: () => Promise.resolve(answered),
    });
    startNonBlockingCall(session);
    session.GciTsNbResult();

    const { err } = await session.GciTsPerformAsync(1n, 1n, 'wait', [], 0, 0);

    expect(err.number).toBe(0);
  });

  it('leaves the unread non-blocking result to be collected after it is refused', async () => {
    const session = sessionOn(startsAndCollects);
    startNonBlockingCall(session);
    await session.GciTsPerformAsync(1n, 1n, 'wait', [], 0, 0);

    const { result } = session.GciTsNbResult();

    expect(result).toBe(7n);
    expect(session.isBusy()).toBe(false);
  });

  it('never starts a non-blocking call while a call on another thread is running', () => {
    const start = vi.fn(() => ({ success: true, err: { number: 0 } }));
    const session = sessionOn({
      GciTsNbExecute: start,
      GciTsPerformAsync: () => new Promise(() => undefined),
    });
    void session.GciTsPerformAsync(1n, 1n, 'wait', [], 0, 0);

    const { success, err } = session.GciTsNbExecute('1', 1n, 1n, 1n, 0, 0);

    expect(success).toBe(false);
    expect(err).toMatchObject({ number: GCI_ERR_OP_IN_PROGRESS, message: SESSION_BUSY_MESSAGE });
    expect(start).not.toHaveBeenCalled();
  });
});

describe("putting the gem's timer right after a break, before GemStone 3.7.5", () => {
  const noError = { number: 0, message: '' };

  function library() {
    return {
      GciTsBreak: vi.fn(() => ({ success: true, err: noError })),
      execute: vi.fn((_session: unknown, _code: string) => 0x14n),
      executeAndFetchString: vi.fn((_session: unknown, _code: string) => 'ok'),
      GciTsFetchSize: vi.fn(() => ({ result: 0n, err: noError })),
      GciTsNbExecute: vi.fn(() => ({ success: true, err: noError })),
      GciTsNbResult: vi.fn(() => ({ result: 0x14n, err: noError })),
    };
  }

  it('puts it right before the first code run after the break, and only then', () => {
    const gci = library();
    const session = sessionOn(gci, { stoneVersion: '3.6.2' });

    session.GciTsBreak(false);
    session.executeAndFetchString('1');
    session.executeAndFetchString('2');

    expect(gci.execute).toHaveBeenCalledExactlyOnceWith(expect.anything(), SETTLE_DELAY_TIMER);
    expect(gci.execute.mock.invocationCallOrder[0]).toBeLessThan(
      gci.executeAndFetchString.mock.invocationCallOrder[0],
    );
  });

  /** Answers every call with success, recording its name. */
  function answeringLibrary() {
    const success = { result: 0x14n, success: true, err: noError, sessionFreed: true };
    return recordingLibrary((name) => {
      if (name === 'execute') return 0x14n;
      return name.endsWith('Async') ? Promise.resolve(success) : success;
    });
  }

  // Found by name, so a code-running call added later is checked too.
  const membersThatRunCode = Object.getOwnPropertyNames(ActiveSession.prototype).filter((name) =>
    /Execute|Perform|ContinueWith|ClearStack|^execute/.test(name),
  );

  it('finds every call that runs code', () => {
    expect(membersThatRunCode).toHaveLength(12);
  });

  it.each(membersThatRunCode)('puts it right before %s runs code', async (name) => {
    const { gci, calls } = answeringLibrary();
    const session = sessionOn(gci, { stoneVersion: '3.6.2' });
    session.GciTsBreak(false);
    calls.length = 0;

    await (session as unknown as Record<string, () => unknown>)[name]();

    expect(calls).toEqual(['execute', name]);
  });

  it('refuses a call after a logout as before, logging no failure to put it right', () => {
    const { gci } = answeringLibrary();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const session = sessionOn(gci, { stoneVersion: '3.6.2' });
    session.GciTsBreak(false);
    session.logout();

    const call = () => session.executeAndFetchString('1');

    expect(call).toThrow('The GemStone session is logged out.');
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  it.each(['3.6.8', '3.7.2', '3.7.4.3'])('puts it right on GemStone %s too', (stoneVersion) => {
    const gci = library();
    const session = sessionOn(gci, { stoneVersion });

    session.GciTsBreak(false);
    session.executeAndFetchString('1');

    expect(gci.execute).toHaveBeenCalledOnce();
  });

  it.each(['3.7.5', '3.7.6'])(
    'adds no call on GemStone %s, whose timer a break leaves alone',
    (stoneVersion) => {
      const gci = library();
      const session = sessionOn(gci, { stoneVersion });

      session.GciTsBreak(false);
      session.executeAndFetchString('1');

      expect(gci.execute).not.toHaveBeenCalled();
    },
  );

  it('makes no extra call after a break that was not sent', () => {
    const gci = library();
    gci.GciTsBreak.mockReturnValueOnce({ success: false, err: { number: 4100, message: 'lost' } });
    const session = sessionOn(gci, { stoneVersion: '3.6.2' });

    session.GciTsBreak(false);
    session.executeAndFetchString('1');

    expect(gci.execute).not.toHaveBeenCalled();
  });

  it('leaves it to the next code run while calls only read objects', () => {
    const gci = library();
    const session = sessionOn(gci, { stoneVersion: '3.6.2' });

    session.GciTsBreak(false);
    session.GciTsFetchSize(1n);
    expect(gci.execute).not.toHaveBeenCalled();
    session.executeAndFetchString('1');

    expect(gci.execute).toHaveBeenCalledOnce();
  });

  it('waits until the stopped call is collected, since its stop may send the break again', () => {
    const gci = library();
    const session = sessionOn(gci, { stoneVersion: '3.6.2' });
    startNonBlockingCall(session);

    session.GciTsBreak(false);
    session.executeAndFetchString('refused by GemStone while the call is out');
    expect(gci.execute).not.toHaveBeenCalled();
    session.GciTsNbResult();
    session.executeAndFetchString('1');

    expect(gci.execute).toHaveBeenCalledOnce();
  });

  it('is put right by whichever wrap of the login runs code next', () => {
    const gci = library();
    const handle = {};
    const stopping = sessionOn(gci, { handle, stoneVersion: '3.6.2' });
    const running = sessionOn(gci, { handle, stoneVersion: '3.6.2' });

    stopping.GciTsBreak(false);
    running.executeAndFetchString('1');

    expect(gci.execute).toHaveBeenCalledOnce();
  });

  function refusedOnce(gci: ReturnType<typeof library>, errorNumber: number) {
    gci.execute.mockImplementationOnce(() => {
      throw GciLibraryError.fromGciError({ number: errorNumber, message: 'interrupted' });
    });
  }

  it('tries again at the next code run when GemStone refuses it as busy', () => {
    const gci = library();
    refusedOnce(gci, GCI_ERR_OP_IN_PROGRESS);
    const session = sessionOn(gci, { stoneVersion: '3.6.2' });

    session.GciTsBreak(false);
    session.executeAndFetchString('1');
    session.executeAndFetchString('2');
    session.executeAndFetchString('3');

    expect(gci.execute).toHaveBeenCalledTimes(2);
    expect(gci.executeAndFetchString).toHaveBeenCalledTimes(3);
  });

  it('tries again at once when GemStone hands it a soft break, which it reports only once', () => {
    const gci = library();
    refusedOnce(gci, SOFT_BREAK_ERROR);
    const session = sessionOn(gci, { stoneVersion: '3.6.2' });

    session.GciTsBreak(false);
    session.executeAndFetchString('1');
    session.executeAndFetchString('2');

    expect(gci.execute).toHaveBeenCalledTimes(2);
    expect(gci.execute.mock.invocationCallOrder[1]).toBeLessThan(
      gci.executeAndFetchString.mock.invocationCallOrder[0],
    );
  });

  it('reports an automatic abort handed to it in place of the call, and tries again next time', () => {
    const gci = library();
    refusedOnce(gci, ERR_GEM_AUTO_ABORT);
    const session = sessionOn(gci, { stoneVersion: '3.6.2' });
    session.GciTsBreak(false);

    const first = () => session.executeAndFetchString('1');

    expect(first).toThrow(expect.objectContaining({ number: ERR_GEM_AUTO_ABORT }));
    expect(gci.executeAndFetchString).not.toHaveBeenCalled();
    session.executeAndFetchString('2');
    expect(gci.execute).toHaveBeenCalledTimes(2);
    expect(gci.executeAndFetchString).toHaveBeenCalledOnce();
  });

  /** A library whose timer correction is handed an automatic abort; every other call succeeds. */
  function abortingLibrary() {
    return recordingLibrary((called) => {
      if (called === 'execute') {
        throw GciLibraryError.fromGciError({ number: ERR_GEM_AUTO_ABORT, message: 'aborted' });
      }
      const success = { result: 0x14n, success: true, bytesReturned: 2, data: 'ok', err: noError };
      return called.endsWith('Async') ? Promise.resolve(success) : success;
    });
  }

  // What each kind of call answers when it did not run.
  const notRun = (name: string) =>
    /ClearStack|Nb/.test(name)
      ? { success: false }
      : /FetchBytes/.test(name)
        ? { bytesReturned: -1, data: '' }
        : { result: OOP_ILLEGAL };

  const membersThatRunUserCode = membersThatRunCode.filter(
    (name) => name.startsWith('GciTs') && !name.includes('ClearStack'),
  );

  it.each(membersThatRunUserCode)(
    '%s answers an automatic abort handed to the correction as its error, without running',
    async (name) => {
      const { gci, calls } = abortingLibrary();
      const session = sessionOn(gci, { stoneVersion: '3.6.2' });
      session.GciTsBreak(false);
      calls.length = 0;

      const answer = await (session as unknown as Record<string, () => unknown>)[name]();

      expect(answer).toMatchObject({ ...notRun(name), err: { number: ERR_GEM_AUTO_ABORT } });
      expect(calls).toEqual(['execute']);
    },
  );

  it.each(['GciTsClearStack', 'GciTsClearStackAsync'])(
    '%s still clears the stopped process when the correction is handed an automatic abort',
    async (name) => {
      const { gci, calls } = abortingLibrary();
      const session = sessionOn(gci, { stoneVersion: '3.6.2' });
      session.GciTsBreak(false);
      calls.length = 0;

      const answer = await (session as unknown as Record<string, (p: bigint) => unknown>)[name](1n);

      expect(answer).toMatchObject({ success: true });
      expect(calls).toEqual(['execute', name]);
    },
  );

  it('logs a failure to put it right, and still makes the call', () => {
    const gci = library();
    gci.execute.mockImplementation(() => {
      throw GciLibraryError.withMessage('no such method');
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const session = sessionOn(gci, { stoneVersion: '3.6.2' });

    session.GciTsBreak(false);
    const answer = session.executeAndFetchString('1');

    expect(answer).toBe('ok');
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });
});

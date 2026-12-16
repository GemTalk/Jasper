import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../gciLog', async (orig) => ({
  ...(await orig()),
  logError: vi.fn(),
  logInfo: vi.fn(),
}));

import {
  executeFetchStringNb,
  loadRowanProjectNb,
  BrowserQueryError,
  StoppedByBreakError,
} from '../browserQueries';
import type { ActiveSession } from '../sessionManager';
import { logError, logInfo } from '../gciLog';
import { NbSessionBusyError } from '../nbRunner';
import { SOFT_BREAK_ERROR } from '../gciConstants';
import { fakeActiveSession, startNonBlockingCall } from './fakeActiveSession';

// A fake session whose gci implements just the non-blocking execute path:
// start (NbExecute) → poll ready (NbPoll) → result oop (NbResult) → string
// contents (FetchChars). Overrides let each test break one link in the chain.
function fakeSession(overrides: Record<string, unknown> = {}): ActiveSession {
  return fakeActiveSession({
    id: -1,
    handle: { fake: true },
    login: { stone: 'test-stone' },
    gci: {
      utf8ClassOop: vi.fn(() => 7n),
      GciTsNbExecute: vi.fn(() => ({ success: true, err: { number: 0 } })),
      isAvailable: vi.fn(() => true),
      GciTsNbPoll: vi.fn(() => ({ result: 1, err: { number: 0 } })),
      GciTsNbResult: vi.fn(() => ({ result: 42n, err: { number: 0 } })),
      GciTsFetchChars: vi.fn(() => ({ bytesReturned: 5n, data: 'OK\tX', err: { number: 0 } })),
      ...overrides,
    },
  });
}

describe('executeFetchStringNb', () => {
  beforeEach(() => {
    vi.mocked(logError).mockClear();
    vi.mocked(logInfo).mockClear();
  });

  it('starts the code non-blocking and returns the result string verbatim', async () => {
    const nbExecute = vi.fn((_session: unknown, _code: string) => ({
      success: true,
      err: { number: 0 },
    }));
    const session = fakeSession({ GciTsNbExecute: nbExecute });

    const result = await executeFetchStringNb(session, 'test', '3 + 4 printString');

    expect(result).toBe('OK\tX');
    expect(nbExecute.mock.calls[0][1]).toBe('3 + 4 printString');
  });

  it('refuses to start while the session is busy with another call', async () => {
    const nbExecute = vi.fn(() => ({ success: true, err: { number: 0 } }));
    const session = fakeSession({ GciTsNbExecute: nbExecute });
    startNonBlockingCall(session);
    nbExecute.mockClear();

    // A call nothing is running any more: what a stopped run leaves behind.
    await expect(executeFetchStringNb(session, 'test', 'code')).rejects.toBeInstanceOf(
      NbSessionBusyError,
    );
    expect(nbExecute).not.toHaveBeenCalled();
  });

  it('rejects when the execution cannot start', async () => {
    const session = fakeSession({
      GciTsNbExecute: vi.fn(() => ({ success: false, err: { number: 4051, message: 'no start' } })),
    });

    await expect(executeFetchStringNb(session, 'test', 'code')).rejects.toThrow('no start');
  });

  it('surfaces a GemStone error from the completed call', async () => {
    const session = fakeSession({
      GciTsNbResult: vi.fn(() => ({ result: 0n, err: { number: 2318, message: 'boom' } })),
    });

    await expect(executeFetchStringNb(session, 'test', 'code')).rejects.toThrow(BrowserQueryError);
  });

  it("marks a Break that answers the caller's own stop as the stop", async () => {
    let stopped = false;
    const session = fakeSession({
      GciTsNbPoll: vi.fn(() => ({ result: stopped ? 1 : 0, err: { number: 0 } })),
      GciTsBreak: vi.fn(() => {
        stopped = true;
        return { result: 0, err: { number: 0 } };
      }),
      GciTsNbResult: vi.fn(() => ({
        result: 0n,
        err: { number: SOFT_BREAK_ERROR, message: 'a Break occurred', context: 0x4242n },
      })),
      GciTsClearStackAsync: vi.fn(async () => ({ success: true, err: { number: 0 } })),
      GciTsReleaseObjs: vi.fn(() => ({ success: true, err: { number: 0 } })),
    });

    const run = executeFetchStringNb(session, 'test', 'code', undefined, true, (cancel) =>
      cancel(),
    );

    await expect(run).rejects.toBeInstanceOf(StoppedByBreakError);
    // A stop the user asked for is no error.
    expect(logError).not.toHaveBeenCalled();
    expect(logInfo).toHaveBeenCalledWith(expect.stringContaining('Stopped: a Break occurred'));
  });

  it('leaves a Break nobody asked for as an ordinary error', async () => {
    const session = fakeSession({
      GciTsNbResult: vi.fn(() => ({
        result: 0n,
        err: { number: SOFT_BREAK_ERROR, message: 'a Break occurred', context: 0x4242n },
      })),
    });

    const run = executeFetchStringNb(session, 'test', 'code');

    await expect(run).rejects.toThrow(BrowserQueryError);
    await expect(run).rejects.not.toBeInstanceOf(StoppedByBreakError);
    expect(logError).toHaveBeenCalled();
    expect(logInfo).not.toHaveBeenCalledWith(expect.stringContaining('Stopped:'));
  });
});

describe('loadRowanProjectNb', () => {
  it('runs the standard load Smalltalk and parses the OK result', async () => {
    const nbExecute = vi.fn((_session: unknown, _code: string) => ({
      success: true,
      err: { number: 0 },
    }));
    const session = fakeSession({
      GciTsNbExecute: nbExecute,
      GciTsFetchChars: vi.fn(() => ({
        bytesReturned: 11n,
        data: 'OK\tSeaside3',
        err: { number: 0 },
      })),
    });

    const result = await loadRowanProjectNb(session, '/r/spec.ston', '/r', 'Loading…');

    expect(result).toEqual({ success: true, detail: 'Seaside3' });
    const code = nbExecute.mock.calls[0][1];
    expect(code).toContain("projectFromUrl: 'file:/r/spec.ston'");
    expect(code).toContain("diskUrl: 'file:/r'");
    expect(code).toContain('resolved load');
    expect(code).toContain('System commitTransaction');
  });

  it('parses a load failure into an unsuccessful result', async () => {
    const session = fakeSession({
      GciTsFetchChars: vi.fn(() => ({ bytesReturned: 9n, data: 'ERR\tnope', err: { number: 0 } })),
    });

    const result = await loadRowanProjectNb(session, '/r/spec.ston', '/r', 'Loading…');

    expect(result).toEqual({ success: false, detail: 'nope' });
  });
});

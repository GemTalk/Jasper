/**
 * regexSearchUsing: how the host turns the stone's answer, or its failure, into what the engine shows,
 * and how Cancel reaches the stone. The GCI call is faked; regexSearch.integration.test.ts runs it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

const mocks = vi.hoisted(() => ({
  executeFetchStringAsync: vi.fn(),
  stoppedRunHolds: vi.fn(() => false),
}));

vi.mock('../../nbRunner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../nbRunner')>()),
  stoppedRunHolds: mocks.stoppedRunHolds,
}));

vi.mock('../../browserQueries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../browserQueries')>()),
  executeFetchStringAsync: mocks.executeFetchStringAsync,
}));

import { regexSearchUsing } from '../omniSearchCommand';
import { REGEX_STOP_WAIT_MS } from '../searchReads';
import { BrowserQueryError } from '../../browserQueries';
import { NbCancelledError } from '../../nbRunner';
import { GCI_ERR_OP_IN_PROGRESS } from '../../gciConstants';
import type { ActiveSession } from '../../sessionManager';

const session = { id: 7 } as unknown as ActiveSession;
const ROW = 'UserGlobals\tFoo\t0\tbar\tfixture\t0';

beforeEach(() => {
  mocks.executeFetchStringAsync.mockReset();
  mocks.stoppedRunHolds.mockReset().mockReturnValue(false);
});

describe('regexSearchUsing', () => {
  it('answers the rows as Source results of this session', async () => {
    mocks.executeFetchStringAsync.mockResolvedValue(`0\t2\t900\t1\t4\n3-5,8-9\n${ROW}\n`);

    const outcome = await regexSearchUsing(session)('ba.', true, 200).outcome;

    expect(outcome).toMatchObject({
      kind: 'results',
      skipped: 2,
      failed: 4,
      truncated: true,
      wholeMethods: false,
    });
    if (outcome.kind !== 'results') throw new Error('unreachable');
    expect(outcome.results).toHaveLength(1);
    expect(outcome.results[0]).toMatchObject({
      categoryId: 'source',
      label: 'Foo>>bar',
      action: {
        kind: 'openMethod',
        sessionId: 7,
        className: 'Foo',
        selector: 'bar',
        matches: [
          { start: 2, end: 5 },
          { start: 7, end: 9 },
        ],
      },
    });
  });

  it('sends the pattern, Aa and the limit to the stone without blocking, with a title for the progress notice', async () => {
    mocks.executeFetchStringAsync.mockResolvedValue('0\t0\t1\t0\t0\n\n');

    await regexSearchUsing(session)('printOn:', false, 1234).outcome;

    const [s, code, title] = mocks.executeFetchStringAsync.mock.calls[0];
    expect(s).toBe(session);
    expect(code).toContain(
      "GsRegexSourceSearch pattern: 'printOn:' ignoreCase: false limit: 1234.",
    );
    expect(title).toBe('GemStone Search: searching method source…');
  });

  it("refuses a pattern the stone refused, giving the stone's reason", async () => {
    mocks.executeFetchStringAsync.mockResolvedValue('#error\tcounted repetition is not supported');

    const outcome = await regexSearchUsing(session)('a{3}', false, 200).outcome;

    expect(outcome).toEqual({
      kind: 'refused',
      message: "This pattern can't be used: counted repetition is not supported",
    });
  });

  it('refuses, saying what to do, when the session is busy with another run', async () => {
    mocks.executeFetchStringAsync.mockRejectedValue(
      new BrowserQueryError('busy', GCI_ERR_OP_IN_PROGRESS),
    );

    const outcome = await regexSearchUsing(session)('a', false, 200).outcome;

    expect(outcome).toEqual({
      kind: 'refused',
      message: 'The session is busy with another run. Wait for it or stop it, then press Enter.',
    });
  });

  it('answers cancelled when the stone was stopped', async () => {
    mocks.executeFetchStringAsync.mockRejectedValue(new NbCancelledError());

    expect(await regexSearchUsing(session)('a', false, 200).outcome).toEqual({ kind: 'cancelled' });
  });

  it('passes any other failure on', async () => {
    mocks.executeFetchStringAsync.mockRejectedValue(new BrowserQueryError('session lost', 4100));

    await expect(regexSearchUsing(session)('a', false, 200).outcome).rejects.toThrow(
      'session lost',
    );
  });

  it("cancels its own call on the stone, through that call's own canceller", async () => {
    const stopThisCall = vi.fn();
    let finish!: (s: string) => void;
    mocks.executeFetchStringAsync.mockImplementation(
      (_s: unknown, _code: string, _title: string, onStart: (c: () => void) => void) => {
        onStart(stopThisCall);
        return new Promise<string>((resolve) => (finish = resolve));
      },
    );
    const run = regexSearchUsing(session)('(a+)+b', false, 200);
    await vi.waitFor(() => expect(mocks.executeFetchStringAsync).toHaveBeenCalled());

    void run.cancel();
    finish('0\t0\t1\t0\t0\n\n');

    expect(stopThisCall).toHaveBeenCalledTimes(1);
    expect(await run.outcome).toEqual({ kind: 'cancelled' });
  });

  it('never reaches the stone when cancelled before it started', async () => {
    mocks.executeFetchStringAsync.mockResolvedValue('0\t0\t1\t0\t0\n\n');
    const run = regexSearchUsing(session)('a', false, 200);

    void run.cancel();

    expect(await run.outcome).toEqual({ kind: 'cancelled' });
    expect(mocks.executeFetchStringAsync).not.toHaveBeenCalled();
  });

  // Replacing a search cancels it, but the stone holds the session until it answers the soft break;
  // a search started at once was refused as busy by the one it had just replaced.
  it('starts a search only after the one before it has settled', async () => {
    let finishFirst!: (s: string) => void;
    mocks.executeFetchStringAsync
      .mockImplementationOnce(() => new Promise<string>((resolve) => (finishFirst = resolve)))
      .mockResolvedValueOnce('0\t0\t1\t0\t0\n\n');
    const search = regexSearchUsing(session);
    const first = search('(a+)+b', false, 200);
    await vi.waitFor(() => expect(mocks.executeFetchStringAsync).toHaveBeenCalledTimes(1));

    void first.cancel();
    const second = search('b', false, 200);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mocks.executeFetchStringAsync).toHaveBeenCalledTimes(1);

    finishFirst('0\t0\t1\t0\t0\n\n');
    expect(await second.outcome).toMatchObject({ kind: 'results' });
    expect(mocks.executeFetchStringAsync).toHaveBeenCalledTimes(2);
  });

  // Turning .* off runs a plain search on the same session straight after: it must not be refused as
  // busy by the regex search it just stopped.
  it('settles a cancel only once the stone has let go of the session', async () => {
    let finish!: (s: string) => void;
    mocks.executeFetchStringAsync.mockImplementation(
      (_s: unknown, _code: string, _title: string, onStart: (c: () => void) => void) => {
        onStart(() => finish('0\t0\t1\t0\t0\n\n'));
        return new Promise<string>((resolve) => (finish = resolve));
      },
    );
    const run = regexSearchUsing(session)('(a+)+b', false, 200);
    await vi.waitFor(() => expect(mocks.executeFetchStringAsync).toHaveBeenCalled());
    mocks.stoppedRunHolds.mockReturnValue(true);

    let settled = false;
    const stopping = Promise.resolve(run.cancel()).then(() => (settled = true));
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(settled).toBe(false);

    mocks.stoppedRunHolds.mockReturnValue(false);
    await stopping;
    expect(settled).toBe(true);
  });

  it("stops waiting for another run's stopped search to let go as soon as it is cancelled", async () => {
    mocks.stoppedRunHolds.mockReturnValue(true);
    const run = regexSearchUsing(session)('(a+)+b', false, 200);
    await new Promise((resolve) => setTimeout(resolve, 150));

    void run.cancel();
    const outcome = await Promise.race([
      run.outcome,
      new Promise((resolve) => setTimeout(() => resolve('still waiting'), 1000)),
    ]);

    expect(outcome).toEqual({ kind: 'cancelled' });
    expect(mocks.executeFetchStringAsync).not.toHaveBeenCalled();
  });

  it('starts anyway once the stopped run has held the session for REGEX_STOP_WAIT_MS', async () => {
    vi.useFakeTimers();
    try {
      mocks.stoppedRunHolds.mockReturnValue(true);
      mocks.executeFetchStringAsync.mockResolvedValue('0\t0\t1\t0\t0\n\n');
      const run = regexSearchUsing(session)('a', false, 200);

      await vi.advanceTimersByTimeAsync(REGEX_STOP_WAIT_MS - 500);
      expect(mocks.executeFetchStringAsync).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);

      expect(mocks.executeFetchStringAsync).toHaveBeenCalled();
      await run.outcome;
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts the next search even when the one before it failed', async () => {
    mocks.executeFetchStringAsync
      .mockRejectedValueOnce(new Error('lost the stone'))
      .mockResolvedValueOnce('0\t0\t1\t0\t0\n\n');
    const runner = regexSearchUsing(session);
    const first = runner('a', false, 200);
    const second = runner('b', false, 200);

    await expect(first.outcome).rejects.toThrow('lost the stone');
    expect(await second.outcome).toMatchObject({ kind: 'results' });
  });

  it('stops its call on the stone at once when cancelled while the call was starting', async () => {
    const stopCall = vi.fn();
    let started!: () => void;
    const gate = new Promise<void>((resolve) => (started = resolve));
    mocks.executeFetchStringAsync.mockImplementation(
      async (_s: unknown, _code: string, _title: string, onStart: (c: () => void) => void) => {
        await gate;
        onStart(stopCall);
        throw new NbCancelledError();
      },
    );
    const run = regexSearchUsing(session)('(a+)+b', false, 200);
    await vi.waitFor(() => expect(mocks.executeFetchStringAsync).toHaveBeenCalled());

    void run.cancel();
    started();

    expect(await run.outcome).toEqual({ kind: 'cancelled' });
    expect(stopCall).toHaveBeenCalledOnce();
  });

  it('settles a cancel even when its search had already failed', async () => {
    mocks.executeFetchStringAsync.mockRejectedValue(new Error('lost the stone'));
    const run = regexSearchUsing(session)('a', false, 200);
    await expect(run.outcome).rejects.toThrow('lost the stone');

    await expect(run.cancel()).resolves.toBeUndefined();
  });
});

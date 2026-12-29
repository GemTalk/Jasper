/**
 * sourceSearchUsing: GemStone Search's Source search, run without blocking VS Code. The GCI call and
 * the wait for a user's run are faked; sourceSearch.integration.test.ts runs them against a stone.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

const mocks = vi.hoisted(() => ({
  executeFetchStringAsync: vi.fn(),
  defaultQueryExecutorUsing: vi.fn(),
  waitForRunToEnd: vi.fn(),
  stoppedRunHolds: vi.fn(() => false),
  runHolds: vi.fn(() => false),
  reads: [] as string[],
}));

vi.mock('../../nbRunner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../nbRunner')>()),
  stoppedRunHolds: mocks.stoppedRunHolds,
  runHolds: mocks.runHolds,
}));

vi.mock('../../browserQueries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../browserQueries')>()),
  executeFetchStringAsync: mocks.executeFetchStringAsync,
  defaultQueryExecutorUsing: mocks.defaultQueryExecutorUsing,
  waitForRunToEnd: mocks.waitForRunToEnd,
  queuedNbQueryExecutorUsing: () => async (code: string) => {
    mocks.reads.push(code);
    return '';
  },
}));

import { buildProviders, regexSearchUsing, sourceSearchUsing } from '../omniSearchCommand';
import { searchWaitingFor } from '../searchReads';
import { OMNI_DEFAULTS } from '../omniConfig';
import { BrowserQueryError, type ClickWait } from '../../browserQueries';
import { NbCancelledError } from '../../nbRunner';
import { GCI_ERR_OP_IN_PROGRESS } from '../../gciConstants';
import type { ActiveSession } from '../../sessionManager';
import { NEVER_CANCELLED, OmniStoppedError, type OmniCancel } from '../omniTypes';

const ROW = 'UserGlobals\tFoo\t0\tbar\tfixture\t0';
const wanted: OmniCancel = { isCancelled: false };
let session: ActiveSession;
let nextId = 100;

/** A call held back until the test answers it, and whether its Cancel reached it. */
function heldCall() {
  let answer!: (raw: string) => void;
  let fail!: (e: unknown) => void;
  const call = { stopped: false, answer: (raw = '') => answer(raw), fail: (e: unknown) => fail(e) };
  mocks.executeFetchStringAsync.mockImplementationOnce(
    (_s: unknown, _code: string, _title: string, onCancel?: (cancel: () => void) => void) =>
      new Promise((resolve, reject) => {
        answer = resolve;
        fail = reject;
        onCancel?.(() => {
          call.stopped = true;
          reject(new NbCancelledError());
        });
      }),
  );
  return call;
}

/** A user's run holding the session: a search started meanwhile waits until `end`. */
function runHolding() {
  let resolveEnds!: () => void;
  const ends = new Promise<void>((resolve) => (resolveEnds = resolve));
  mocks.runHolds.mockReturnValue(true);
  const end = () => {
    mocks.runHolds.mockReturnValue(false);
    resolveEnds();
  };
  mocks.waitForRunToEnd.mockImplementation(async (_s: unknown, click: ClickWait) => {
    click.onWaitForRun();
    await new Promise<void>((resolve, reject) => {
      if (click.withdraw.isCancellationRequested) reject(new NbCancelledError());
      click.withdraw.onCancellationRequested(() => reject(new NbCancelledError()));
      void ends.then(resolve);
    });
  });
  return { end };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.reads = [];
  session = { id: nextId++ } as unknown as ActiveSession;
  mocks.stoppedRunHolds.mockReturnValue(false);
  mocks.runHolds.mockReturnValue(false);
  mocks.waitForRunToEnd.mockResolvedValue(undefined);
});

describe('GemStone Search source search', () => {
  it('answers the methods the stone finds, read without a call that blocks VS Code', async () => {
    mocks.executeFetchStringAsync.mockResolvedValue(`${ROW}\n`);

    const rows = await sourceSearchUsing(session)('bar', true, 'substring', wanted);

    expect(rows).toEqual([
      expect.objectContaining({ className: 'Foo', selector: 'bar', dictName: 'UserGlobals' }),
    ]);
    expect(mocks.defaultQueryExecutorUsing).not.toHaveBeenCalled();
    const [s, code, title] = mocks.executeFetchStringAsync.mock.calls[0];
    expect(s).toBe(session);
    expect(code).toContain("'bar'");
    expect(title).toBe('GemStone Search: searching method source…');
  });

  it('stops a search still running when a newer one starts, and sends the newer one only once the stone lets go', async () => {
    const search = sourceSearchUsing(session);
    const first = heldCall();
    const older = search('ba', true, 'substring', wanted);
    await settle();
    mocks.executeFetchStringAsync.mockResolvedValue(`${ROW}\n`);

    const newer = search('bar', true, 'substring', wanted);

    await expect(older).resolves.toEqual([]);
    expect(first.stopped).toBe(true);
    await expect(newer).resolves.toHaveLength(1);
    expect(mocks.executeFetchStringAsync).toHaveBeenCalledTimes(2);
  });

  it("waits for a user's run, then searches, with only the latest search waiting", async () => {
    const run = runHolding();
    mocks.executeFetchStringAsync.mockResolvedValue(`${ROW}\n`);
    const search = sourceSearchUsing(session);

    const older = search('ba', true, 'substring', wanted);
    await settle();
    const newer = search('bar', true, 'substring', wanted);
    await settle();
    await expect(older).resolves.toEqual([]);
    expect(mocks.executeFetchStringAsync).not.toHaveBeenCalled();
    run.end();

    await expect(newer).resolves.toHaveLength(1);
    expect(mocks.executeFetchStringAsync).toHaveBeenCalledTimes(1);
    expect(mocks.executeFetchStringAsync.mock.calls[0][1]).toContain("'bar'");
  });

  it('sends nothing for a search Search no longer wants once the run ends', async () => {
    const run = runHolding();
    const token = { isCancelled: false };

    const pending = sourceSearchUsing(session)('bar', true, 'substring', token);
    await settle();
    token.isCancelled = true;
    run.end();

    await expect(pending).resolves.toEqual([]);
    expect(mocks.executeFetchStringAsync).not.toHaveBeenCalled();
  });

  it('passes a busy refusal on, for the results list to say the session is busy', async () => {
    mocks.executeFetchStringAsync.mockRejectedValue(
      new BrowserQueryError('busy', GCI_ERR_OP_IN_PROGRESS),
    );

    await expect(
      sourceSearchUsing(session)('bar', true, 'substring', wanted),
    ).rejects.toMatchObject({
      gciErrorNumber: GCI_ERR_OP_IN_PROGRESS,
    });
  });

  it("makes a regex search wait for a user's run too, rather than be refused", async () => {
    const run = runHolding();
    mocks.executeFetchStringAsync.mockResolvedValue('0\t0\t1\t0\t0\n\n');

    const outcome = regexSearchUsing(session)('ba.', true, 200).outcome;
    await settle();
    expect(mocks.executeFetchStringAsync).not.toHaveBeenCalled();
    run.end();

    await expect(outcome).resolves.toMatchObject({ kind: 'results' });
  });

  it("says when a search starts waiting for a user's run and when it stops, for Search's progress bar", async () => {
    const run = runHolding();
    mocks.executeFetchStringAsync.mockResolvedValue(`${ROW}\n`);
    const said: boolean[] = [];
    const stop = searchWaitingFor(session)((waiting) => said.push(waiting));

    const pending = sourceSearchUsing(session)('bar', true, 'substring', wanted);
    await settle();
    expect(said).toEqual([true]);
    run.end();
    await pending;

    expect(said).toEqual([true, false]);
    stop();
  });

  it('says the wait is over when a waiting search is replaced, and the newer one waits in its place', async () => {
    runHolding();
    const said: boolean[] = [];
    searchWaitingFor(session)((waiting) => said.push(waiting));
    const search = sourceSearchUsing(session);

    const older = search('ba', true, 'substring', wanted);
    await settle();
    void search('bar', true, 'substring', wanted);
    await older;
    await settle();

    expect(said).toEqual([true, false, true]);
  });

  it('takes back a waiting search the moment Search moves on, ending its wait and its bar', async () => {
    runHolding();
    const said: boolean[] = [];
    searchWaitingFor(session)((waiting) => said.push(waiting));
    let supersede!: () => void;
    const token = {
      isCancelled: false,
      onCancelled: (listener: () => void) => {
        supersede = () => {
          token.isCancelled = true;
          listener();
        };
        return () => {};
      },
    };

    const pending = sourceSearchUsing(session)('bar', true, 'substring', token);
    await settle();
    supersede();

    await expect(pending).resolves.toEqual([]);
    expect(said).toEqual([true, false]);
    expect(mocks.executeFetchStringAsync).not.toHaveBeenCalled();
  });

  it('shares one queue with the regex search, so a regex search stopping never refuses it', async () => {
    const regex = heldCall();
    const regexRun = regexSearchUsing(session)('ba.', true, 200);
    await settle();
    mocks.executeFetchStringAsync.mockResolvedValue(`${ROW}\n`);
    const stopping = regexRun.cancel();

    const rows = sourceSearchUsing(session)('bar', true, 'substring', wanted);

    expect(regex.stopped).toBe(true);
    await stopping;
    await expect(rows).resolves.toHaveLength(1);
  });

  it('says the search stopped when the user presses Cancel on its notice, rather than that nothing matched', async () => {
    const call = heldCall();
    const pending = sourceSearchUsing(session)('bar', true, 'substring', wanted);
    await settle();

    call.fail(new NbCancelledError());

    await expect(pending).rejects.toBeInstanceOf(OmniStoppedError);
  });

  it("lets Search's own Source search finish before its other reads, without the bar, rather than waiting on it as a run", async () => {
    const call = heldCall();
    const said: boolean[] = [];
    searchWaitingFor(session)((waiting) => said.push(waiting));
    void sourceSearchUsing(session)('bar', true, 'substring', wanted);
    await settle();
    mocks.waitForRunToEnd.mockClear();

    const methods = buildProviders(session, ['methods'])[0].search(
      'printStr',
      { ...OMNI_DEFAULTS, methodMinQueryLength: 3 },
      NEVER_CANCELLED,
    );
    await settle();
    expect(mocks.waitForRunToEnd).not.toHaveBeenCalled();
    expect(mocks.reads).toEqual([]);
    call.answer(`${ROW}\n`);
    await methods;

    expect(mocks.reads).toHaveLength(1);
    expect(said).toEqual([]);
  });
});

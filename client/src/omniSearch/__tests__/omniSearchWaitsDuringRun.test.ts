/**
 * While a user's run holds the session, every query GemStone Search makes, on whichever tab, waits
 * for the run with Search's progress bar and then answers, rather than being refused. Nothing is sent
 * meanwhile, and nothing goes through a call that blocks VS Code. The GCI side is faked: the wait for
 * the run, and the non-blocking reader the waiting query then uses.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

const fake = vi.hoisted(() => ({
  reads: [] as string[],
  reply: '',
  readFails: undefined as Error | undefined,
  runWaits: [] as unknown[],
  run: undefined as { ends: Promise<void>; end: () => void } | undefined,
  logWarning: vi.fn(),
}));

vi.mock('../../gciLog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../gciLog')>()),
  logWarning: fake.logWarning,
}));

vi.mock('../../nbRunner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../nbRunner')>()),
  runHolds: () => fake.run !== undefined,
}));

vi.mock('../../browserQueries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../browserQueries')>();
  const blocking = () => {
    throw new Error('a call that blocks VS Code');
  };
  return {
    ...actual,
    defaultQueryExecutorUsing: () => blocking,
    getMethodSource: blocking,
    getClassDefinition: blocking,
    queuedNbQueryExecutorUsing:
      (_s: unknown, _t: unknown, _c: unknown, opts?: { runWait?: unknown }) =>
      async (code: string) => {
        fake.runWaits.push(opts?.runWait);
        fake.reads.push(code);
        if (fake.readFails) throw fake.readFails;
        return fake.reply;
      },
    waitForRunToEnd: async (
      _s: unknown,
      click: { withdraw: import('vscode').CancellationToken; onWaitForRun: () => void },
    ) => {
      const run = fake.run;
      if (!run) return;
      click.onWaitForRun();
      await new Promise<void>((resolve, reject) => {
        const withdrawn = () => reject(new NbCancelledError());
        if (click.withdraw.isCancellationRequested) withdrawn();
        click.withdraw.onCancellationRequested(withdrawn);
        void run.ends.then(resolve);
      });
    },
  };
});

import { OMNI_DEFAULTS } from '../omniConfig';
import { NEVER_CANCELLED, OmniCancel, OmniResult, OmniStoppedError } from '../omniTypes';
import { NbCancelledError } from '../../nbRunner';
import { buildPreviewSource, buildProviders } from '../omniSearchCommand';
import { searchWaitingFor } from '../searchReads';
import type { ActiveSession } from '../../sessionManager';

let session: ActiveSession;
let nextId = 500;
const cfg = { ...OMNI_DEFAULTS, methodMinQueryLength: 3 };

function startRun() {
  let end!: () => void;
  const ends = new Promise<void>((resolve) => (end = resolve));
  fake.run = {
    ends,
    end: () => {
      fake.run = undefined;
      end();
    },
  };
  return fake.run;
}

const providerFor = (id: string) => buildProviders(session, [id])[0];

/** A search's token, and the move that supersedes it. */
function supersedable() {
  let superseded = false;
  const listeners: Array<() => void> = [];
  const token: OmniCancel = {
    get isCancelled() {
      return superseded;
    },
    onCancelled: (listener) => {
      listeners.push(listener);
      return () => {};
    },
  };
  return {
    token,
    supersede: () => {
      superseded = true;
      for (const listener of listeners) listener();
    },
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const METHOD = {
  action: {
    kind: 'openMethod',
    className: 'Object',
    isMeta: false,
    selector: 'printString',
    environmentId: 0,
    dictIndex: 1,
    dictName: 'Globals',
  },
} as unknown as OmniResult;
const CLASS = {
  action: { kind: 'openClass', className: 'Object', dictIndex: 1 },
} as unknown as OmniResult;

beforeEach(() => {
  session = { id: nextId++ } as unknown as ActiveSession;
  fake.reads = [];
  fake.reply = '';
  fake.readFails = undefined;
  fake.runWaits = [];
  fake.run = undefined;
  fake.logWarning.mockClear();
});

describe('GemStone Search while a run holds the session', () => {
  it.each([
    ['a method-name search', () => providerFor('methods').search('printStr', cfg, NEVER_CANCELLED)],
    [
      'a pasted method reference',
      () => providerFor('methods').search('Object>>printString', cfg, NEVER_CANCELLED),
    ],
    [
      "a search inside one class's methods",
      () => providerFor('methods').search('Object>>pri', cfg, NEVER_CANCELLED),
    ],
    [
      'a symbol literal search',
      () => providerFor('literals').search('#printString', cfg, NEVER_CANCELLED),
    ],
    [
      'a string literal search',
      () => providerFor('literals').search("'abc'", cfg, NEVER_CANCELLED),
    ],
    [
      'a class category search',
      () => providerFor('categories').search('Kern', cfg, NEVER_CANCELLED),
    ],
    [
      'folding a compiled class into the class list',
      () =>
        providerFor('classes').applyChange?.({ kind: 'class', className: 'Foo' }, NEVER_CANCELLED),
    ],
    [
      'loading the class list when Search opens',
      () => providerFor('classes').prime?.(NEVER_CANCELLED),
    ],
    [
      'loading the globals when Search opens',
      () => providerFor('globals').prime?.(NEVER_CANCELLED),
    ],
    [
      'loading the dictionaries when Search opens',
      () => providerFor('dictionaries').prime?.(NEVER_CANCELLED),
    ],
    ["the preview pane's method source", () => buildPreviewSource(session)(METHOD)],
    ["the preview pane's class definition", () => buildPreviewSource(session)(CLASS)],
  ])('%s waits for the run, with the progress bar, then answers', async (_what, act) => {
    const run = startRun();
    const bar: boolean[] = [];
    const stop = searchWaitingFor(session)((on) => bar.push(on));

    const answer = Promise.resolve(act());
    await settle();
    expect(fake.reads).toEqual([]);
    expect(bar).toEqual([true]);
    run.end();

    await answer;
    expect(fake.reads.length).toBeGreaterThan(0);
    expect(bar).toEqual([true, false]);
    stop();
  });

  it('takes back a waiting search the moment Search moves on, sending nothing', async () => {
    startRun();
    const bar: boolean[] = [];
    searchWaitingFor(session)((on) => bar.push(on));
    let supersede!: () => void;
    const token: OmniCancel = {
      get isCancelled() {
        return superseded;
      },
      onCancelled: (listener) => {
        supersede = listener;
        return () => {};
      },
    };
    let superseded = false;

    const answer = providerFor('methods').search('printStr', cfg, token);
    await settle();
    superseded = true;
    supersede();

    await Promise.resolve(answer).catch(() => undefined);
    expect(fake.reads).toEqual([]);
    expect(bar).toEqual([true, false]);
  });

  it('keeps the bar on while any search still waits, even as the one before it is taken back', async () => {
    const run = startRun();
    const bar: boolean[] = [];
    searchWaitingFor(session)((on) => bar.push(on));
    let supersede!: () => void;
    let superseded = false;
    const older: OmniCancel = {
      get isCancelled() {
        return superseded;
      },
      onCancelled: (listener) => {
        supersede = listener;
        return () => {};
      },
    };

    const first = Promise.resolve(providerFor('methods').search('printSt', cfg, older));
    await settle();
    const preview = buildPreviewSource(session)(METHOD);
    const second = Promise.resolve(providerFor('methods').search('printStr', cfg, NEVER_CANCELLED));
    superseded = true;
    supersede();
    await first.catch(() => undefined);
    await settle();
    expect(bar.at(-1)).toBe(true);
    run.end();
    await Promise.all([second, preview]);

    expect(bar.at(-1)).toBe(false);
    expect(bar.filter((on) => !on)).toHaveLength(1);
  });

  it('answers at once, with no bar, when no run holds the session', async () => {
    const bar: boolean[] = [];
    searchWaitingFor(session)((on) => bar.push(on));

    await providerFor('methods').search('printStr', cfg, NEVER_CANCELLED);

    expect(fake.reads).toHaveLength(1);
    expect(bar).toEqual([]);
  });

  it.each([
    [
      'a method-name search',
      'Globals\tObject\t0\tprintString\tprinting\t0',
      () => providerFor('methods').search('printStr', cfg, NEVER_CANCELLED),
    ],
    [
      'a symbol literal search',
      'Globals\tObject\t0\tprintString\tprinting\t0',
      () => providerFor('literals').search('#printString', cfg, NEVER_CANCELLED),
    ],
    [
      'a class category search',
      '1\tGlobals\tKernel-Objects',
      () => providerFor('categories').search('Kern', cfg, NEVER_CANCELLED),
    ],
  ])('%s that waited for a run answers with what the stone sent', async (_what, reply, act) => {
    const run = startRun();
    fake.reply = reply;
    const answer = Promise.resolve(act());
    await settle();
    run.end();

    expect(await answer).not.toHaveLength(0);
  });

  it('the preview pane shows the source the stone sent once the run ends', async () => {
    const run = startRun();
    fake.reply = 'printString\n  ^self printStringOf: 1';
    const answer = buildPreviewSource(session)(METHOD);
    await settle();
    run.end();

    expect(await answer).toContain('printStringOf:');
  });

  it('only the latest preview waits: one the user has moved past is taken back, sending nothing', async () => {
    const run = startRun();
    const bar: boolean[] = [];
    searchWaitingFor(session)((on) => bar.push(on));
    const preview = buildPreviewSource(session);

    const older = preview(METHOD);
    await settle();
    const newer = preview(CLASS);
    await expect(older).rejects.toBeInstanceOf(NbCancelledError);
    run.end();
    await newer;

    expect(fake.reads).toHaveLength(1);
    expect(bar).toEqual([true, false]);
  });

  it("waits for a reference row's source beside the preview, neither taking the other back", async () => {
    const run = startRun();
    const preview = buildPreviewSource(session);

    const firstRow = preview(METHOD, { reference: true });
    const secondRow = preview(CLASS, { reference: true });
    const pane = preview(METHOD);
    await settle();
    run.end();

    await expect(Promise.all([firstRow, secondRow, pane])).resolves.toHaveLength(3);
    expect(fake.reads).toHaveLength(3);
  });

  it("never lets a step's code read wait for a run, even one that takes the session before its turn", async () => {
    await buildPreviewSource(session)(METHOD, { ifFree: true });
    await buildPreviewSource(session)(CLASS);

    expect(fake.runWaits[0]).toBeUndefined();
    expect(fake.runWaits[1]).toBeDefined();
  });

  it("reads a step's code at once, without waiting, only while no run holds the session", async () => {
    startRun();

    await expect(buildPreviewSource(session)(METHOD, { ifFree: true })).rejects.toBeInstanceOf(
      NbCancelledError,
    );

    expect(fake.reads).toEqual([]);
  });

  it("says the search stopped when the user presses Cancel on a slow read's notice", async () => {
    fake.readFails = new NbCancelledError();

    await expect(
      Promise.resolve(providerFor('methods').search('printStr', cfg, NEVER_CANCELLED)),
    ).rejects.toBeInstanceOf(OmniStoppedError);
  });

  it('a Literals search taken back mid-wait logs nothing', async () => {
    startRun();
    const { token, supersede } = supersedable();

    const answer = Promise.resolve(providerFor('literals').search('#printString', cfg, token));
    await settle();
    supersede();
    await answer.catch(() => undefined);

    expect(fake.logWarning).not.toHaveBeenCalled();
  });

  it('a page that starts following while a search waits shows the bar at once', async () => {
    const run = startRun();
    const answer = Promise.resolve(providerFor('methods').search('printStr', cfg, NEVER_CANCELLED));
    await settle();

    const bar: boolean[] = [];
    searchWaitingFor(session)((on) => bar.push(on));

    expect(bar).toEqual([true]);
    run.end();
    await answer;
  });
});

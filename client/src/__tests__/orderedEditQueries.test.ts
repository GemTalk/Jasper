import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../gciLog', async (orig) => ({
  ...(await orig()),
  logError: vi.fn(),
  logInfo: vi.fn(),
}));

import * as vscode from 'vscode';
import {
  executeFetchStringNb,
  orderedEditNbQueryExecutorUsing,
  queuedNbQueryExecutorUsing,
} from '../browserQueries';
import { NbCancelledError, setRunInProgressHandler } from '../nbRunner';
import type { ActiveSession } from '../sessionManager';
import { fakeActiveSession } from './fakeActiveSession';

let nextId = -2000;

/**
 * A session whose user run (Execute It) goes on until `endRun`, and whose
 * edits answer at once. `sent` lists the code of every call started, in order.
 */
function sessionWithRun() {
  let runEnded = false;
  let editsAnswer = true;
  const sent: string[] = [];
  const session: ActiveSession = fakeActiveSession({
    id: nextId--,
    handle: { fake: true },
    login: { stone: 'test-stone' },
    gci: {
      utf8ClassOop: vi.fn(() => 7n),
      GciTsNbExecute: vi.fn((_h: unknown, code: string) => {
        sent.push(code);
        return { success: true, err: { number: 0 } };
      }),
      isAvailable: vi.fn(() => true),
      // Answers for the call in progress, the last one sent.
      GciTsNbPoll: vi.fn(() => ({
        result: (sent.length === 1 ? runEnded : editsAnswer) ? 1 : 0,
        err: { number: 0 },
      })),
      GciTsNbResult: vi.fn(() => ({ result: 42n, err: { number: 0 } })),
      fetchStringAndRelease: vi.fn(() => 'ok'),
    },
  });
  const run = executeFetchStringNb(session, 'Execute It', 'the user run', undefined, true);
  run.catch(() => {});
  return {
    session,
    sent,
    endRun: () => {
      runEnded = true;
    },
    /** Hold every call after the run until {@link answerEdits}. */
    holdEdits: () => {
      editsAnswer = false;
    },
    answerEdits: () => {
      editsAnswer = true;
    },
  };
}

interface ShownNotice {
  title: string;
  cancellable: boolean;
  cancel: () => void;
  closed: boolean;
}

/** Records each progress notification shown, with a Cancel the test can press. */
function recordNotices(): ShownNotice[] {
  const shown: ShownNotice[] = [];
  vi.mocked(vscode.window.withProgress).mockImplementation((async (
    opts: { title?: string; cancellable?: boolean },
    task: (progress: unknown, token: vscode.CancellationToken) => Promise<unknown>,
  ) => {
    const listeners: Array<() => void> = [];
    const token = {
      isCancellationRequested: false,
      onCancellationRequested: (l: () => void) => {
        listeners.push(l);
        return { dispose: () => {} };
      },
    };
    const notice: ShownNotice = {
      title: opts.title ?? '',
      cancellable: opts.cancellable === true,
      cancel: () => {
        token.isCancellationRequested = true;
        for (const l of listeners) l();
      },
      closed: false,
    };
    shown.push(notice);
    try {
      return await task({ report: vi.fn() }, token as unknown as vscode.CancellationToken);
    } finally {
      notice.closed = true;
    }
  }) as never);
  return shown;
}

describe('an edit made while a run holds the session', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setRunInProgressHandler(vi.fn());
  });
  afterEach(() => {
    setRunInProgressHandler(undefined);
    vi.mocked(vscode.window.withProgress).mockReset();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('is not refused: it is sent once the run ends', async () => {
    recordNotices();
    const { session, sent, endRun } = sessionWithRun();
    const edit = orderedEditNbQueryExecutorUsing(session, 'GemStone: Changing the object…');

    const result = edit('the edit');
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent).toEqual(['the user run']);

    endRun();
    await vi.advanceTimersByTimeAsync(1000);

    await expect(result).resolves.toBe('ok');
    expect(sent).toEqual(['the user run', 'the edit']);
  });

  it('shows that it is waiting, with a Cancel, until it is sent', async () => {
    const shown = recordNotices();
    const { session, endRun } = sessionWithRun();
    const edit = orderedEditNbQueryExecutorUsing(session, 'GemStone: Changing the object…');

    const result = edit('the edit');
    await vi.advanceTimersByTimeAsync(100);
    expect(shown).toHaveLength(1);
    expect(shown[0].title).toMatch(/waiting/i);
    expect(shown[0].cancellable).toBe(true);
    expect(shown[0].closed).toBe(false);

    endRun();
    await vi.advanceTimersByTimeAsync(1000);
    await result;
    expect(shown[0].closed).toBe(true);
  });

  it('closes that notice as soon as it is sent, not when it finishes', async () => {
    const shown = recordNotices();
    const { session, sent, endRun, holdEdits, answerEdits } = sessionWithRun();
    const edit = orderedEditNbQueryExecutorUsing(session, 'GemStone: Changing the object…');

    const result = edit('the edit');
    await vi.advanceTimersByTimeAsync(100);
    holdEdits();
    endRun();
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toEqual(['the user run', 'the edit']);
    expect(shown[0].closed).toBe(true);

    answerEdits();
    await vi.advanceTimersByTimeAsync(1000);
    await expect(result).resolves.toBe('ok');
  });

  it('does not hold up a read made while it waits: the read is answered by the run as before', async () => {
    recordNotices();
    const { session, endRun } = sessionWithRun();
    const edit = orderedEditNbQueryExecutorUsing(session, 'GemStone: Changing the object…');
    const read = queuedNbQueryExecutorUsing(session, 'GemStone: Reading…');

    const editing = edit('the edit');
    const reading = read('the read');
    reading.catch(() => {});
    await vi.advanceTimersByTimeAsync(100);

    await expect(reading).rejects.toThrow(/busy|in progress/i);
    endRun();
    await vi.advanceTimersByTimeAsync(1000);
    await expect(editing).resolves.toBe('ok');
  });

  it('is taken out of the queue by that Cancel, never sent, while the edit behind it still goes', async () => {
    const shown = recordNotices();
    const { session, sent, endRun } = sessionWithRun();
    const edit = orderedEditNbQueryExecutorUsing(session, 'GemStone: Changing the object…');

    const first = edit('first edit');
    first.catch(() => {});
    const second = edit('second edit');
    await vi.advanceTimersByTimeAsync(100);
    shown[0].cancel();
    await vi.advanceTimersByTimeAsync(100);

    await expect(first).rejects.toBeInstanceOf(NbCancelledError);
    endRun();
    await vi.advanceTimersByTimeAsync(1000);

    await expect(second).resolves.toBe('ok');
    expect(sent).toEqual(['the user run', 'second edit']);
  });

  it('is sent after the edits made before it, in the order they were made', async () => {
    recordNotices();
    const { session, sent, endRun } = sessionWithRun();
    const edit = orderedEditNbQueryExecutorUsing(session, 'GemStone: Changing the object…');

    const results = [edit('one'), edit('two'), edit('three')];
    await vi.advanceTimersByTimeAsync(500);
    endRun();
    await vi.advanceTimersByTimeAsync(1000);

    await Promise.all(results);
    expect(sent).toEqual(['the user run', 'one', 'two', 'three']);
  });

  it('waits without a notice when made quietly, for clean-up the user did not ask for', async () => {
    const shown = recordNotices();
    const { session, sent, endRun } = sessionWithRun();
    const release = orderedEditNbQueryExecutorUsing(session, 'GemStone: Releasing…', {
      quiet: true,
    });

    const result = release('the release');
    await vi.advanceTimersByTimeAsync(500);
    endRun();
    await vi.advanceTimersByTimeAsync(1000);

    await expect(result).resolves.toBe('ok');
    expect(shown).toHaveLength(0);
    expect(sent).toEqual(['the user run', 'the release']);
  });
});

describe('an edit made while nothing holds the session', () => {
  afterEach(() => {
    setRunInProgressHandler(undefined);
    vi.mocked(vscode.window.withProgress).mockReset();
    vi.useRealTimers();
  });

  it('is waited for, briefly and without the run notice, by a read made while it runs', async () => {
    vi.useFakeTimers();
    const runNotice = vi.fn();
    setRunInProgressHandler(runNotice);
    recordNotices();
    const { session, sent, endRun, holdEdits, answerEdits } = sessionWithRun();
    holdEdits();
    endRun();
    await vi.advanceTimersByTimeAsync(1000);
    answerEdits();
    await vi.advanceTimersByTimeAsync(1000);
    const edit = orderedEditNbQueryExecutorUsing(session, 'GemStone: Changing the object…');
    const read = queuedNbQueryExecutorUsing(session, 'GemStone: Reading…');

    holdEdits();
    const editing = edit('the edit');
    const reading = read('the read');
    await vi.advanceTimersByTimeAsync(50);
    answerEdits();
    await vi.advanceTimersByTimeAsync(1000);

    await expect(editing).resolves.toBe('ok');
    await expect(reading).resolves.toBe('ok');
    expect(sent).toEqual(['the user run', 'the edit', 'the read']);
    expect(runNotice).not.toHaveBeenCalled();
  });

  it('is sent at once, with no waiting notice', async () => {
    const shown = recordNotices();
    const { session, sent, endRun } = sessionWithRun();
    endRun();
    await vi.waitFor(() => expect(session.isBusy()).toBe(false));
    const edit = orderedEditNbQueryExecutorUsing(session, 'GemStone: Changing the object…');

    await expect(edit('the edit')).resolves.toBe('ok');
    expect(sent).toEqual(['the user run', 'the edit']);
    expect(shown).toHaveLength(0);
  });
});

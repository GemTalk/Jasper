import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../transcriptChannel', async (orig) => {
  const actual = await orig<typeof import('../transcriptChannel')>();
  return { ...actual, appendTranscriptOutput: vi.fn(actual.appendTranscriptOutput) };
});

import * as vscode from 'vscode';
import type { ActiveSession } from '../activeSession';
import { OOP_ILLEGAL } from '../gciConstants';
import { fetchCellResult } from '../notebookCellResult';
import { LATE_COLLECT_LIMIT_MS, NbCancelledError, stoppedRunHolds } from '../nbRunner';
import { installTranscriptSink } from '../transcriptSink';
import { appendTranscriptOutput } from '../transcriptChannel';
import * as queries from '../browserQueries';
import { CONTINUE_FLAGS } from '../debugger/conditionalBreakpoints';
import { clearStack } from '../debugger/debugQueries';
import { evalSmalltalk, type OpenCellDebugger } from '../smalltalkNotebookController';
import { testActiveSession } from './testActiveSession';
import { useIntegrationTest } from './useIntegrationTest';

interface Stop {
  gsProcess: bigint;
  message: string;
}

/** A debugger that resumes the stopped process at once, as the user pressing Resume. */
function resumingDebugger(stops: Stop[]): OpenCellDebugger {
  return (session, gsProcess, message) => {
    stops.push({ gsProcess, message });
    return {
      result: Promise.resolve().then(() => {
        const { result, err } = session.GciTsContinueWith(
          gsProcess,
          OOP_ILLEGAL,
          null,
          CONTINUE_FLAGS,
        );
        if (err.number !== 0) throw new Error(err.message);
        return fetchCellResult(session, result);
      }),
      close: () => {},
    };
  };
}

/** A debugger that waits until it is closed, then terminates the process, as Terminate does. */
function waitingDebugger(stops: Stop[]): OpenCellDebugger & { closeAll: () => void } {
  const closers: (() => void)[] = [];
  const open: OpenCellDebugger = (session, gsProcess, message) => {
    stops.push({ gsProcess, message });
    let close = (): void => {};
    const result = new Promise<string>((_resolve, reject) => {
      close = () => {
        void clearStack(session, gsProcess).then(() => reject(new NbCancelledError()));
      };
    });
    closers.push(close);
    return { result, close };
  };
  return Object.assign(open, { closeAll: () => closers.forEach((c) => c()) });
}

// Captured before any test fakes the clock: the gem runs on real time.
const realSetTimeout = globalThis.setTimeout;
const realSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => realSetTimeout(resolve, ms));

/**
 * Move the faked clock along in small steps, with real time in between for the gem to answer,
 * until `done` holds or `realMs` of real time has passed. Answers whether `done` held.
 */
async function fakeClockUntil(done: () => boolean, realMs: number): Promise<boolean> {
  const giveUpAt = Date.now() + realMs;
  while (!done()) {
    if (Date.now() > giveUpAt) return false;
    await vi.advanceTimersByTimeAsync(50);
    await realSleep(20);
  }
  return true;
}

describe('debugging a Smalltalk notebook cell (integration)', () => {
  let session: ActiveSession;
  const CLASS = 'JasperNotebookCellDebugTest';
  const SOURCE = 'twice: n\n  | r |\n  r := n * 2.\n  ^ r';

  useIntegrationTest((testContext) => {
    session = testActiveSession(testContext.gciLibrary, testContext.session);
  });

  afterEach(() => {
    try {
      queries.clearAllBreaks(session, CLASS, false, 'twice:');
    } catch {
      // The class only exists in the breakpoint tests.
    }
  });

  function armBreakpointInTwice(): void {
    queries.compileClassDefinition(
      session,
      `Object subclass: '${CLASS}' instVarNames: #() classVars: #() classInstVars: #() ` +
        `poolDictionaries: #() inDictionary: UserGlobals options: #()`,
    );
    queries.compileMethod(session, CLASS, false, 'test', SOURCE);
    const offsets = queries.getSourceOffsets(session, CLASS, false, 'twice:', 0);
    const at = SOURCE.indexOf('n * 2');
    const stepPoint = offsets.findIndex((offset) => offset - 1 >= at) + 1;
    queries.setBreakAtStepPoint(session, CLASS, false, 'twice:', stepPoint, 0);
  }

  it('stops at self halt, and the cell shows its result once the debugger resumes it', async () => {
    const stops: Stop[] = [];

    const answer = await evalSmalltalk(
      session,
      '| x | x := 4. self halt. x + 1',
      undefined,
      resumingDebugger(stops),
    );

    expect(stops).toHaveLength(1);
    expect(stops[0].message).toContain('Halt');
    expect(answer).toBe('5');
  }, 30_000);

  it('stops at self pause, and resumes to the result', async () => {
    const stops: Stop[] = [];

    const answer = await evalSmalltalk(
      session,
      'self pause. 3',
      undefined,
      resumingDebugger(stops),
    );

    expect(stops).toHaveLength(1);
    expect(answer).toBe('3');
  }, 30_000);

  it('stops at a breakpoint in a method the cell calls', async () => {
    armBreakpointInTwice();
    const stops: Stop[] = [];

    const answer = await evalSmalltalk(
      session,
      `${CLASS} new twice: 21`,
      undefined,
      resumingDebugger(stops),
    );

    expect(stops).toHaveLength(1);
    expect(stops[0].message).toMatch(/breakpoint/i);
    expect(answer).toBe('42');
  }, 30_000);

  // Each Transcript write pauses the cell and resumes it; the resume must keep
  // debugging on, or every breakpoint after the first write is skipped.
  it('still stops at a breakpoint reached after the cell writes to the Transcript', async () => {
    // Each test's abort undoes the sink, so it is installed here, where the write needs it.
    expect(installTranscriptSink(session)).toBe(true);
    armBreakpointInTwice();
    vi.mocked(appendTranscriptOutput).mockClear();
    const stops: Stop[] = [];

    const answer = await evalSmalltalk(
      session,
      `Transcript show: 'before'. ${CLASS} new twice: 5`,
      undefined,
      resumingDebugger(stops),
    );

    expect(vi.mocked(appendTranscriptOutput).mock.calls.join('')).toContain('before');
    expect(stops).toHaveLength(1);
    expect(answer).toBe('10');
  }, 30_000);

  it('reports an ordinary error inline and opens no debugger', async () => {
    const stops: Stop[] = [];

    const answer = await evalSmalltalk(session, '1/0', undefined, resumingDebugger(stops));

    expect(stops).toHaveLength(0);
    expect(answer).toMatch(/^Error: ZeroDivide/);
  }, 30_000);

  it('reports a Break the cell raises itself inline, as an error, and opens no debugger', async () => {
    const stops: Stop[] = [];

    const answer = await evalSmalltalk(
      session,
      'Break new signal. 42',
      undefined,
      resumingDebugger(stops),
    );

    expect(stops).toHaveLength(0);
    expect(answer).toMatch(/^Error: Break/);
  }, 30_000);

  it("answers the cell's own stop during a wait as a stop the user asked for, opening no debugger", async () => {
    // The kernel shows a cell whose stop was pressed as "Stopped.", whatever it answered.
    const stops: Stop[] = [];
    let stop: (() => void) | undefined;
    let stopRequested: () => boolean = () => false;

    const run = evalSmalltalk(
      session,
      '(Delay forSeconds: 20) wait. 42',
      (cancel, requested) => {
        stop = cancel;
        stopRequested = requested;
      },
      resumingDebugger(stops),
    );
    await vi.waitFor(() => expect(stop).toBeDefined(), { timeout: 10_000 });
    // A soft break sent before the gem has started the call is lost.
    await new Promise((resolve) => setTimeout(resolve, 300));
    stop!();

    await expect(run).resolves.toMatch(/^Error: Break/);
    expect(stopRequested()).toBe(true);
    expect(stops).toHaveLength(0);
    await expect(evalSmalltalk(session, '3 + 4')).resolves.toBe('7');
  }, 30_000);

  it('ends the cell as stopped when its debugger is closed, and leaves the session usable', async () => {
    const stops: Stop[] = [];
    const debuggerUnderTest = waitingDebugger(stops);

    const run = evalSmalltalk(session, 'self halt. 3', undefined, debuggerUnderTest);
    await vi.waitFor(() => expect(stops).toHaveLength(1), { timeout: 10_000 });
    debuggerUnderTest.closeAll();

    await expect(run).rejects.toBeInstanceOf(NbCancelledError);
    await expect(evalSmalltalk(session, '3 + 4')).resolves.toBe('7');
  }, 30_000);

  it("closes the debugger when the cell's own stop is pressed while it is paused", async () => {
    const stops: Stop[] = [];
    const debuggerUnderTest = waitingDebugger(stops);
    let stop: (() => void) | undefined;
    let stopRequested: () => boolean = () => false;

    const run = evalSmalltalk(
      session,
      'self halt. 3',
      (cancel, requested) => {
        stop = cancel;
        stopRequested = requested;
      },
      debuggerUnderTest,
    );
    await vi.waitFor(() => expect(stops).toHaveLength(1), { timeout: 10_000 });
    stop!();

    await expect(run).rejects.toBeInstanceOf(NbCancelledError);
    expect(stopRequested()).toBe(true);
    await expect(evalSmalltalk(session, '3 + 4')).resolves.toBe('7');
  }, 30_000);

  // A cell's Stop closes its Debugger once: VS Code passes only the first press on.
  it("closes the cell's Debugger once a step the user stopped ends, even after the runner has stopped polling for it", async () => {
    // Only the runner's clock is faked, so its 5-minute polling limit passes in moments;
    // the loop ignores the soft break and runs 40s of real time on the gem.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const createPanel = vi.mocked(vscode.window.createWebviewPanel);
    createPanel.mockClear();
    let settled = false;
    try {
      let stopCell: (() => void) | undefined;
      const run = evalSmalltalk(
        session,
        '| end | self halt. end := Time millisecondClockValue + 40000. ' +
          '[[Time millisecondClockValue < end] whileTrue: [(Delay forMilliseconds: 50) wait]] ' +
          'on: Break do: [:e | e resume]. 42',
        (cancel) => (stopCell = cancel),
      );
      run.then(
        () => (settled = true),
        () => (settled = true),
      );
      expect(await fakeClockUntil(() => createPanel.mock.results.length > 0, 15_000)).toBe(true);
      const panel = createPanel.mock.results[0].value;
      const send = panel.webview.onDidReceiveMessage.mock.calls[0][0];
      const stepsShown = (): number =>
        panel.webview.postMessage.mock.calls.filter(
          ([m]: [{ command: string }]) => m.command === 'init',
        ).length;
      send({ command: 'ready' });

      // Step over until a step stays busy: that one runs the loop. The others answer in
      // milliseconds; 5s leaves room for a slow machine.
      let loopStepping = false;
      for (let i = 0; i < 10 && !loopStepping; i++) {
        const shown = stepsShown();
        send({ command: 'stepOver', level: 1 });
        loopStepping = !(await fakeClockUntil(() => stepsShown() > shown, 5000));
      }
      expect(loopStepping).toBe(true);

      stopCell!();
      await vi.advanceTimersByTimeAsync(LATE_COLLECT_LIMIT_MS + 60_000);
      expect(stoppedRunHolds(session)).toBe(true); // still looping on the gem
      expect(panel.dispose).not.toHaveBeenCalled();

      expect(await fakeClockUntil(() => panel.dispose.mock.calls.length > 0, 60_000)).toBe(true);
      expect(await fakeClockUntil(() => settled, 15_000)).toBe(true);
      await expect(run).rejects.toBeInstanceOf(NbCancelledError);
    } finally {
      // Hand the session back to the next test, whatever happened above.
      stoppedRunHolds(session);
      await fakeClockUntil(() => settled, 15_000);
      vi.useRealTimers();
    }
  }, 120_000);
});

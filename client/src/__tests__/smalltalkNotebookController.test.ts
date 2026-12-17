import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

vi.mock('../gciLog', () => ({
  logError: vi.fn(),
  logInfo: vi.fn(),
  logWarning: vi.fn(),
}));
// Call-through spy, so a test can read the options a cell hands the runner.
vi.mock('../nbRunner', async (orig) => {
  const actual = await orig<typeof import('../nbRunner')>();
  return { ...actual, runNbCall: vi.fn(actual.runNbCall) };
});
vi.mock('../debugger/conditionalBreakpoints', async (orig) => {
  const actual = await orig<typeof import('../debugger/conditionalBreakpoints')>();
  return { ...actual, resolveBreakpointStop: vi.fn(actual.resolveBreakpointStop) };
});
vi.mock('../debugger/debuggerPanel', () => ({
  DebuggerPanel: { create: vi.fn(() => ({ close: vi.fn() })) },
}));

import {
  notebooks,
  workspace,
  NotebookControllerAffinity,
  EventEmitter,
} from '../__mocks__/vscode';
import {
  SmalltalkNotebookController,
  SMALLTALK_CONTROLLER_ID,
  SMALLTALK_CONTROLLER_LABEL,
} from '../smalltalkNotebookController';
import { GEMSTONE_NOTEBOOK_TYPE } from '../gemstoneNotebookKernel';
import { MAX_CELL_RESULT } from '../notebookCellResult';
import {
  NbCancelledError,
  forgetSession,
  runNbCall,
  setRunInProgressHandler,
  setStillRunningHandler,
  type NbRunOptions,
} from '../nbRunner';
import { SESSION_BUSY_MESSAGE } from '../gciLibraryError';
import { SessionManager } from '../sessionManager';
import { SMALLTALK_LANGUAGE } from '../languageIds';
import { DebuggerPanel } from '../debugger/debuggerPanel';
import { resolveBreakpointStop } from '../debugger/conditionalBreakpoints';
import {
  GCI_ERR_OP_IN_PROGRESS,
  GCI_PERFORM_FLAG_ENABLE_DEBUG,
  GCI_PERFORM_FLAG_INTERPRETED,
} from '../gciConstants';
import {
  _resetAutoCommitStateForTests,
  registerSessionAutoCommit,
} from '../autoCommit/autoCommitState';
import { setAutoCommitFailureHandler } from '../autoCommit/autoCommitRunner';
import { fakeActiveSession, startNonBlockingCall } from './fakeActiveSession';
import type { ActiveSession } from '../activeSession';

// Cells run on the non-blocking execute path in clientForwarder mode. The mock
// gci covers that path: NbExecute starts the doit, NbPoll reports ready,
// NbResult yields the result oop, FetchUtf8 reads its string. The transcript
// sink's start/end/drain calls go through executeAndFetchString.
function makeGci(overrides: Record<string, unknown> = {}) {
  return {
    GciTsNbExecute: vi.fn((..._args: unknown[]) => ({
      success: true,
      err: { number: 0, message: '' },
    })),
    isAvailable: vi.fn(() => true),
    GciTsNbPoll: vi.fn(() => ({ result: 1, err: { number: 0 } })),
    GciTsNbResult: vi.fn(() => ({ result: 200n, err: { number: 0, message: '', context: 0x14n } })),
    GciTsFetchUtf8: vi.fn(() => ({ data: '7', err: { number: 0 } })),
    executeAndFetchString: vi.fn((..._args: unknown[]) => ''),
    // Auto-commit's one call (issue #254) — unreached unless a test arms the session.
    GciTsCommit: vi.fn(() => ({ success: true, err: { number: 0, message: '' } })),
    ...overrides,
  };
}

const madeSessions: ActiveSession[] = [];

function makeSession(gci = makeGci()) {
  const session = fakeActiveSession({
    id: 1,
    gci,
    handle: {},
    login: { label: 'Test' },
    stoneVersion: '3.7.2',
  });
  madeSessions.push(session);
  return session;
}

/** Stop the runner polling for whatever a test left running on its sessions. */
function forgetMadeSessions(): void {
  for (const session of madeSessions.splice(0)) forgetSession(session);
}

function makeSessionManager(session: ReturnType<typeof makeSession> | undefined) {
  return {
    resolveSession: vi.fn(async () => session),
    getSelectedSession: vi.fn(() => undefined),
    getSessions: vi.fn(() => []),
    onDidChangeSelection: vi.fn(() => ({ dispose: () => {} })),
    onDidAddSession: vi.fn(() => ({ dispose: () => {} })),
    onDidRemoveSession: vi.fn(() => ({ dispose: () => {} })),
  } as unknown as SessionManager;
}

function makeCell(source: string, notebookUri = 'file:///tmp/demo.ipynb') {
  return {
    document: { getText: () => source, languageId: SMALLTALK_LANGUAGE },
    notebook: { uri: { toString: () => notebookUri } },
  };
}

function lastController() {
  const results = notebooks.createNotebookController.mock.results;
  return results[results.length - 1].value;
}

function executionAt(index: number) {
  return lastController().createNotebookCellExecution.mock.results[index].value;
}

/** The text of the cell's last output. */
function outputText(execution: ReturnType<typeof executionAt>): string {
  return new TextDecoder().decode(execution.replaceOutput.mock.lastCall[0][0].items[0].data);
}

async function runCells(cells: unknown[]) {
  await lastController().executeHandler(cells);
}

describe('SmalltalkNotebookController', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetAutoCommitStateForTests();
    setAutoCommitFailureHandler(undefined);
  });

  it('registers a controller for the jupyter-notebook type with smalltalk cells', () => {
    const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession()));
    expect(notebooks.createNotebookController).toHaveBeenCalledWith(
      SMALLTALK_CONTROLLER_ID,
      GEMSTONE_NOTEBOOK_TYPE,
      SMALLTALK_CONTROLLER_LABEL,
    );
    const mock = lastController();
    expect(mock.supportedLanguages).toEqual([SMALLTALK_LANGUAGE]);
    expect(mock.supportsExecutionOrder).toBe(true);
    ctrl.dispose();
  });

  // Each cell is an independent doit through wrapCellCode: block-wrapped,
  // stack-guarded, the print of the last statement's value.
  it('executes a cell as a guarded doit and shows the printed result', async () => {
    const gci = makeGci();
    const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(gci)));

    await runCells([makeCell('3 + 4')]);

    expect(gci.GciTsNbExecute).toHaveBeenCalledTimes(1);
    const code = gci.GciTsNbExecute.mock.calls[0][1] as string;
    expect(code).toContain('([3 + 4] value)');
    expect(code).toContain('PrintStream printingOn: String new maxSize: 100001');
    expect(code).toContain('on: AlmostOutOfStack');
    expect(code).toContain('on: AbstractException');

    const execution = executionAt(0);
    expect(execution.end).toHaveBeenCalledWith(true, expect.any(Number));
    const item = execution.replaceOutput.mock.calls[0][0][0].items[0];
    expect(item.mime).toBe('text/plain');
    expect(new TextDecoder().decode(item.data)).toBe('7');
    // The limit Python cells use too.
    expect(gci.GciTsFetchUtf8).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      MAX_CELL_RESULT,
    );
    ctrl.dispose();
  });

  it('starts clientForwarder mode for the wrapped cell it runs, and ends it after', async () => {
    const gci = makeGci();
    const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(gci)));

    await runCells([makeCell("Transcript show: 'hi'. 3 + 4")]);

    const sent = gci.GciTsNbExecute.mock.calls[0][1] as string;
    const sinkCalls = gci.executeAndFetchString.mock.calls
      .map((c) => c[1] as string)
      .filter((code) => code.includes('ClientForwarderMode'));
    expect(sinkCalls).toHaveLength(2);
    expect(sinkCalls[0]).toContain(
      `jasperStartClientForwarderModeFor: '${sent.replace(/'/g, "''")}'`,
    );
    expect(sinkCalls[1]).toContain('jasperEndClientForwarderMode');
    ctrl.dispose();
  });

  // After the runner stops waiting, the `finally`'s end is refused while the cell is still
  // being collected; the runner calls this hook once it has been (when is
  // nbRunner.test.ts's to pin).
  it('ends clientForwarder mode once a stopped cell is collected', async () => {
    const gci = makeGci();
    const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(gci)));
    await runCells([makeCell('3 + 4')]);
    const opts = vi.mocked(runNbCall).mock.lastCall![3] as NbRunOptions;
    gci.executeAndFetchString.mockClear();

    opts.onAbandonedCollected!();

    const sent = gci.executeAndFetchString.mock.calls.map((c) => c[1] as string);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('jasperEndClientForwarderMode');
    ctrl.dispose();
  });

  it('ends with an error output when the doit reports an inline error', async () => {
    const gci = makeGci({
      GciTsFetchUtf8: vi.fn(() => ({
        data: 'Error: ZeroDivide — attempt to divide 1 by zero',
        err: { number: 0 },
      })),
    });
    const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(gci)));

    await runCells([makeCell('1 / 0')]);

    const execution = executionAt(0);
    expect(execution.end).toHaveBeenCalledWith(false, expect.any(Number));
    const item = execution.replaceOutput.mock.calls[0][0][0].items[0];
    expect(item.mime).toBe('application/vnd.code.notebook.error');
    expect(new TextDecoder().decode(item.data)).toContain('ZeroDivide');
    ctrl.dispose();
  });

  it('runs the cell with debugging on, interpreted so the debugger can step it', async () => {
    const gci = makeGci();
    const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(gci)));

    await runCells([makeCell('3 + 4')]);

    expect(gci.GciTsNbExecute.mock.calls[0][5]).toBe(
      GCI_PERFORM_FLAG_ENABLE_DEBUG | GCI_PERFORM_FLAG_INTERPRETED,
    );
    ctrl.dispose();
  });

  describe('a cell that reaches a halt', () => {
    const halted = (errorNumber = 2709) => {
      const GciTsClearStackAsync = vi.fn((_handle: unknown, _gsProcess: bigint) => ({
        success: true,
        err: { number: 0 },
      }));
      const gci = makeGci({
        GciTsNbResult: vi.fn(() => ({
          result: 0n,
          err: { number: errorNumber, message: `a stop (error ${errorNumber})`, context: 0x99n },
        })),
        GciTsFetchUtf8: vi.fn(() => ({ data: '3', err: { number: 0 } })),
        GciTsClearStackAsync,
      });
      return { ...gci, GciTsClearStackAsync };
    };
    const debuggerCallbacks = () => {
      const call = vi.mocked(DebuggerPanel.create).mock.lastCall!;
      return { onComplete: call[3]!, onCleared: call[4]! };
    };

    it('opens the debugger on the halted process, and shows the result it resumes to', async () => {
      const gci = halted();
      const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(gci)));
      const running = runCells([makeCell('self halt. 3')]);
      await vi.waitFor(() => expect(DebuggerPanel.create).toHaveBeenCalled());

      // The panel calls these two in turn as it completes and closes.
      const commits = debuggerCallbacks().onComplete(0x55n);
      debuggerCallbacks().onCleared();
      await running;

      expect(vi.mocked(DebuggerPanel.create).mock.lastCall![1]).toBe(0x99n);
      expect(commits).toBe(true);
      expect(executionAt(0).end).toHaveBeenCalledWith(true, expect.any(Number));
      expect(outputText(executionAt(0))).toBe('3');
      ctrl.dispose();
    });

    // The panel disposes as onComplete returns, and the clear that starts holds
    // the session on a worker thread: the result must be read before, and the
    // cell (whose kernel makes a call as it ends) may only end after.
    it('reads the result inside onComplete, and ends the cell only once the clear is done', async () => {
      const gci = halted();
      const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(gci)));
      const running = runCells([makeCell('self halt. 3')]);
      await vi.waitFor(() => expect(DebuggerPanel.create).toHaveBeenCalled());

      debuggerCallbacks().onComplete(0x55n);
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(gci.GciTsFetchUtf8).toHaveBeenCalledWith(expect.anything(), 0x55n, expect.anything());
      expect(executionAt(0).end).not.toHaveBeenCalled();
      debuggerCallbacks().onCleared();
      await running;
      ctrl.dispose();
    });

    // As for a cell that never halted: an error answer is not auto-committed.
    it('tells the debugger not to commit when the resumed cell answers an error', async () => {
      const gci = halted();
      gci.GciTsFetchUtf8.mockReturnValue({
        data: 'Error: ZeroDivide - divide by zero',
        err: { number: 0 },
      });
      const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(gci)));
      const running = runCells([makeCell('self halt. 1/0')]);
      await vi.waitFor(() => expect(DebuggerPanel.create).toHaveBeenCalled());

      const commits = debuggerCallbacks().onComplete(0x55n);
      debuggerCallbacks().onCleared();
      await running;

      expect(commits).toBe(false);
      expect(executionAt(0).end).toHaveBeenCalledWith(false, expect.any(Number));
      ctrl.dispose();
    });

    // The gem can reach the halt before it acts on the break the Cancel sent.
    it('opens no debugger when the cell was stopped before it halted', async () => {
      vi.mocked(runNbCall).mockImplementationOnce(async (_session, _start, _settle, opts) => {
        opts?.onStart?.(vi.fn(), () => true);
        return { gsProcess: 0x99n, message: 'a Halt occurred (error 2709)' };
      });
      const gci = halted();
      const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(gci)));

      await runCells([makeCell('self halt. 3')]);

      expect(DebuggerPanel.create).not.toHaveBeenCalled();
      expect(gci.GciTsClearStackAsync.mock.calls[0][1]).toBe(0x99n);
      expect(outputText(executionAt(0))).toBe('Stopped.');
      ctrl.dispose();
    });

    it("closes the debugger when the cell's own stop is pressed while it is paused", async () => {
      const close = vi.fn();
      vi.mocked(DebuggerPanel.create).mockReturnValueOnce({ close } as never);
      const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(halted())));

      const running = runCells([makeCell('self halt. 3')]);
      await vi.waitFor(() => expect(DebuggerPanel.create).toHaveBeenCalled());

      executionAt(0).stop.cancel();
      // The panel answers a close by clearing the process, then calling onCleared.
      debuggerCallbacks().onCleared();
      await running;

      expect(close).toHaveBeenCalledTimes(1);
      expect(outputText(executionAt(0))).toBe('Stopped.');
      ctrl.dispose();
    });

    it('releases the halted process and fails the cell when the debugger cannot open', async () => {
      vi.mocked(DebuggerPanel.create).mockImplementationOnce(() => {
        throw new Error('no editor column');
      });
      const gci = halted();
      const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(gci)));

      await runCells([makeCell('self halt. 3')]);

      expect(gci.GciTsClearStackAsync.mock.calls[0][1]).toBe(0x99n);
      expect(executionAt(0).end).toHaveBeenCalledWith(false, expect.any(Number));
      expect(outputText(executionAt(0))).toContain('no editor column');
      ctrl.dispose();
    });

    it('releases the process when the user cancels while breakpoint rules are applied', async () => {
      vi.mocked(resolveBreakpointStop).mockResolvedValueOnce({
        kind: 'stopped',
        message: 'Method breakpoint encountered',
        context: 0x77n,
        errorNumber: 6005,
        cancelled: true,
      });
      const gci = halted(6005);
      const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(gci)));

      await runCells([makeCell('Foo new bar')]);

      expect(gci.GciTsClearStackAsync.mock.calls[0][1]).toBe(0x77n);
      expect(DebuggerPanel.create).not.toHaveBeenCalled();
      expect(outputText(executionAt(0))).toBe('Stopped.');
      ctrl.dispose();
    });

    // As the cell's own stop does: a run the user ended stops the cells after it.
    it('ends the cell as Stopped, and runs no more cells, when the debugger is closed', async () => {
      const gci = halted();
      const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(gci)));

      const running = runCells([makeCell('self halt. 3'), makeCell('4')]);
      await vi.waitFor(() => expect(DebuggerPanel.create).toHaveBeenCalled());
      debuggerCallbacks().onCleared();
      await running;

      const execution = executionAt(0);
      expect(execution.end).toHaveBeenCalledWith(undefined, expect.any(Number));
      const item = execution.replaceOutput.mock.lastCall[0][0].items[0];
      expect(new TextDecoder().decode(item.data)).toBe('Stopped.');
      expect(gci.GciTsNbExecute).toHaveBeenCalledTimes(1);
      ctrl.dispose();
    });
  });

  it('clears the stopped process when an error escapes the cell wrapper', async () => {
    // wrapCellCode reports ordinary errors inline and passes only halts on, so
    // any other non-zero err here escaped it -- possibly raised inside a
    // Transcript write, where the process holds the session's Transcript
    // semaphore. Left suspended it leaks and keeps that semaphore.
    const clearStack = vi.fn((_handle: unknown, _gsProcess: bigint) => ({
      success: true,
      err: { number: 0 },
    }));
    const gci = makeGci({
      GciTsNbResult: vi.fn(() => ({
        result: 0n,
        err: { number: 2010, message: 'an error past the cell wrapper', context: 0x99n },
      })),
      GciTsClearStackAsync: clearStack,
    });
    const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(gci)));

    await runCells([makeCell('Transcript nextPutAll: brokenPrintString')]);

    expect(clearStack).toHaveBeenCalledTimes(1);
    expect(clearStack.mock.calls[0][1]).toBe(0x99n);
    // A clean-up that writes to the Transcript while clientForwarder mode is on
    // stops at that write, as Execute It's release found.
    const endCall = gci.executeAndFetchString.mock.calls.findIndex((c) =>
      String(c[1]).includes('jasperEndClientForwarderMode'),
    );
    expect(gci.executeAndFetchString.mock.invocationCallOrder[endCall]).toBeLessThan(
      clearStack.mock.invocationCallOrder[0],
    );
    expect(executionAt(0).end).toHaveBeenCalledWith(false, expect.any(Number));
    ctrl.dispose();
  });

  it('reports the cell failed only once the clear is done, so the next cell finds the session free', async () => {
    // The clear runs the process's ensure: blocks on a worker thread; a cell
    // started meanwhile would be refused.
    let finish: (v: unknown) => void = () => {};
    const clearStack = vi.fn(() => new Promise((resolve) => (finish = resolve)));
    const gci = makeGci({
      GciTsNbResult: vi.fn(() => ({
        result: 0n,
        err: { number: 2010, message: 'an error past the cell wrapper', context: 0x99n },
      })),
      GciTsClearStackAsync: clearStack,
    });
    const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(gci)));

    const running = runCells([makeCell('Transcript nextPutAll: brokenPrintString')]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(clearStack).toHaveBeenCalled();
    expect(executionAt(0).end).not.toHaveBeenCalled();

    finish({ success: true, err: { number: 0 } });
    await running;
    expect(executionAt(0).end).toHaveBeenCalledWith(false, expect.any(Number));
    ctrl.dispose();
  });

  // Each end is a blocking round trip; the clean-up ends it before the clear, and the
  // cell's own end after must not send it again.
  it.each([
    ['an error escapes the cell wrapper', 2010],
    ['a breakpoint stop is cancelled while its rules are applied', 6005],
  ])('ends clientForwarder mode once when %s', async (_case, errorNumber) => {
    vi.mocked(resolveBreakpointStop).mockResolvedValueOnce({
      kind: 'stopped',
      message: 'Method breakpoint encountered',
      context: 0x77n,
      errorNumber: 6005,
      cancelled: true,
    });
    const gci = makeGci({
      GciTsNbResult: vi.fn(() => ({
        result: 0n,
        err: { number: errorNumber, message: 'a stop', context: 0x99n },
      })),
      GciTsClearStackAsync: vi.fn(() => ({ success: true, err: { number: 0 } })),
    });
    const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(gci)));

    await runCells([makeCell('Foo new bar')]);

    const ends = gci.executeAndFetchString.mock.calls.filter((c) =>
      String(c[1]).includes('jasperEndClientForwarderMode'),
    );
    expect(ends).toHaveLength(1);
    ctrl.dispose();
  });

  // The runner can stop waiting while the settle loop is still collecting the call:
  // the `finally`'s end is then refused, and the loop's own end, before its clear,
  // must still be sent.
  it('ends clientForwarder mode before a clean-up even after an earlier end was refused', async () => {
    let settleLater: ((signal: AbortSignal) => Promise<unknown>) | undefined;
    vi.mocked(runNbCall).mockImplementationOnce(async (_session, start, settle) => {
      start();
      settleLater = settle as typeof settleLater;
      throw new NbCancelledError();
    });
    const clearStack = vi.fn((_handle: unknown, _gsProcess: bigint) => ({
      success: true,
      err: { number: 0 },
    }));
    let refuse = true;
    const gci = makeGci({
      executeAndFetchString: vi.fn((..._args: unknown[]) => {
        if (refuse && String(_args[1]).includes('jasperEndClientForwarderMode')) {
          refuse = false;
          throw new Error('the session is busy');
        }
        return '';
      }),
      GciTsNbResult: vi.fn(() => ({
        result: 0n,
        err: { number: 2010, message: 'an error past the cell wrapper', context: 0x99n },
      })),
      GciTsClearStackAsync: clearStack,
    });
    const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(gci)));

    await runCells([makeCell('Foo new bar')]);
    await settleLater!(new AbortController().signal).catch(() => {});

    const ends = gci.executeAndFetchString.mock.calls
      .map((c, i) => ({
        code: String(c[1]),
        order: gci.executeAndFetchString.mock.invocationCallOrder[i],
      }))
      .filter((c) => c.code.includes('jasperEndClientForwarderMode'));
    expect(ends).toHaveLength(2);
    expect(clearStack).toHaveBeenCalledTimes(1);
    expect(ends[1].order).toBeLessThan(clearStack.mock.invocationCallOrder[0]);
    ctrl.dispose();
  });

  it('does not clear a stack it has no context for', async () => {
    const clearStack = vi.fn((_handle: unknown, _gsProcess: bigint) => ({
      success: true,
      err: { number: 0 },
    }));
    const gci = makeGci({
      GciTsNbResult: vi.fn(() => ({
        result: 0n,
        err: { number: 2010, message: 'an error past the cell wrapper', context: 0n },
      })),
      GciTsClearStackAsync: clearStack,
    });
    const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(gci)));

    await runCells([makeCell('nil foo')]);

    expect(clearStack).not.toHaveBeenCalled();
    ctrl.dispose();
  });

  describe('Run All on a busy session', () => {
    const stillRunning = vi.fn();
    const runInProgress = vi.fn();
    beforeEach(() => {
      setStillRunningHandler(stillRunning);
      setRunInProgressHandler(runInProgress);
      onTestFinished(() => {
        setStillRunningHandler(undefined);
        setRunInProgressHandler(undefined);
        forgetMadeSessions();
      });
    });

    const cells = () => [makeCell('3 + 4'), makeCell('5 + 6'), makeCell('7 + 8')];

    function expectOnlyTheFirstCellRefused(gci: ReturnType<typeof makeGci>) {
      expect(lastController().createNotebookCellExecution).toHaveBeenCalledTimes(1);
      expect(gci.GciTsNbExecute).not.toHaveBeenCalled();
      expect(executionAt(0).end).toHaveBeenCalledWith(false, expect.any(Number));
    }

    it('stops at the first cell while a call nothing polls still holds the session, and offers to stop it', async () => {
      const gci = makeGci();
      const session = makeSession(gci);
      startNonBlockingCall(session);
      vi.mocked(gci.GciTsNbExecute).mockClear();
      const ctrl = new SmalltalkNotebookController(makeSessionManager(session));

      await runCells(cells());

      expectOnlyTheFirstCellRefused(gci);
      expect(stillRunning).toHaveBeenCalledWith(session);
      ctrl.dispose();
    });

    it('stops at the first cell while another run is still going, and offers to stop it', async () => {
      const gci = makeGci({
        GciTsNbPoll: vi.fn(() => ({ result: 0, err: { number: 0 } })),
        GciTsCallInProgress: vi.fn(() => ({ result: 0, err: { number: 0 } })),
      });
      const session = makeSession(gci);
      let cancelOther: (() => void) | undefined;
      const other = runNbCall(
        session,
        () => session.GciTsNbExecute('nil', 0n, 0n, 0n, 0, 0),
        () => 'done',
        { suppressNotification: true, onStart: (c) => (cancelOther = c) },
      ).catch(() => undefined);
      vi.mocked(gci.GciTsNbExecute).mockClear();
      vi.mocked(runNbCall).mockClear();
      const ctrl = new SmalltalkNotebookController(makeSessionManager(session));

      await runCells(cells());

      expectOnlyTheFirstCellRefused(gci);
      expect(runInProgress).toHaveBeenCalledWith(session);
      cancelOther?.();
      vi.mocked(gci.GciTsNbPoll).mockReturnValue({ result: 1, err: { number: 0 } });
      await other;
      ctrl.dispose();
    });

    it('stops at the first cell while a call on a worker thread holds the session', async () => {
      const gci = makeGci();
      const session = makeSession(gci);
      vi.spyOn(session, 'isBusy').mockReturnValue(true);
      const ctrl = new SmalltalkNotebookController(makeSessionManager(session));

      await runCells(cells());

      expectOnlyTheFirstCellRefused(gci);
      ctrl.dispose();
    });

    it('stops at the first cell when GemStone itself refuses the start as busy', async () => {
      const gci = makeGci({
        GciTsNbExecute: vi.fn(() => ({
          success: false,
          err: { number: GCI_ERR_OP_IN_PROGRESS, message: 'operation in progress' },
        })),
      });
      const session = makeSession(gci);
      const ctrl = new SmalltalkNotebookController(makeSessionManager(session));

      await runCells(cells());

      expect(lastController().createNotebookCellExecution).toHaveBeenCalledTimes(1);
      expect(gci.GciTsNbExecute).toHaveBeenCalledTimes(1);
      const item = executionAt(0).replaceOutput.mock.calls[0][0][0].items[0];
      expect(JSON.parse(new TextDecoder().decode(item.data)).message).toBe(SESSION_BUSY_MESSAGE);
      ctrl.dispose();
    });
  });

  describe('a cell stopped while a stopped cell is still being collected', () => {
    // Cell A is stopped but the gem is slow to let go, so the runner collects it in
    // the background and cell B waits for the session. The user then stops B too.
    // A stop sent in the same instant as B's code can be ignored by the gem (#851),
    // so B must never be sent at all.
    async function stopWhileWaiting() {
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.clearAllTimers();
        vi.useRealTimers();
        forgetMadeSessions();
      });
      const breaks = vi.fn(() => ({ success: true, err: { number: 0 } }));
      const gci = makeGci({
        GciTsNbPoll: vi.fn(() => ({ result: 0, err: { number: 0 } })),
        GciTsBreak: breaks,
        GciTsCallInProgress: vi.fn(() => ({ result: 0, err: { number: 0 } })),
      });
      const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(gci)));
      onTestFinished(() => ctrl.dispose());

      const cellA = runCells([makeCell('[true] whileTrue')]);
      await vi.advanceTimersByTimeAsync(0);
      executionAt(0).stop.cancel();
      executionAt(0).stop.cancel(); // the second press stops waiting for A at once
      await cellA;

      const cellB = runCells([makeCell('3 + 4')]);
      await vi.advanceTimersByTimeAsync(100);
      // Only A's code has gone out: B is waiting for the session.
      expect(gci.GciTsNbExecute).toHaveBeenCalledTimes(1);
      return { gci, breaks, cellB };
    }

    const forwardingStarts = (gci: ReturnType<typeof makeGci>) =>
      gci.executeAndFetchString.mock.calls.filter((c) =>
        String(c[1]).includes('jasperStartClientForwarderModeFor:'),
      ).length;

    it('never sends the stopped cell, nor a stop after it', async () => {
      const { gci, breaks, cellB } = await stopWhileWaiting();
      executionAt(1).stop.cancel();
      const breaksBeforeRelease = breaks.mock.calls.length;
      const startsBeforeRelease = forwardingStarts(gci);

      gci.GciTsNbPoll.mockReturnValue({ result: 1, err: { number: 0 } }); // A finally ends
      await vi.advanceTimersByTimeAsync(500);
      await cellB;

      expect(gci.GciTsNbExecute).toHaveBeenCalledTimes(1);
      expect(breaks).toHaveBeenCalledTimes(breaksBeforeRelease);
      expect(forwardingStarts(gci)).toBe(startsBeforeRelease);
      expect(outputText(executionAt(1))).toBe('Stopped.');
      expect(executionAt(1).end).toHaveBeenCalledWith(undefined, expect.any(Number));
    });

    it('still runs the waiting cell once the session is free, when nobody stopped it', async () => {
      const { gci, cellB } = await stopWhileWaiting();

      gci.GciTsNbPoll.mockReturnValue({ result: 1, err: { number: 0 } });
      await vi.advanceTimersByTimeAsync(500);
      await cellB;

      expect(gci.GciTsNbExecute).toHaveBeenCalledTimes(2);
      expect(outputText(executionAt(1))).toBe('7');
    });
  });

  it('fails the cell without executing when no session is active', async () => {
    const ctrl = new SmalltalkNotebookController(makeSessionManager(undefined));
    await runCells([makeCell('3 + 4')]);

    const execution = executionAt(0);
    expect(execution.end).toHaveBeenCalledWith(false, expect.any(Number));
    const item = execution.replaceOutput.mock.calls[0][0][0].items[0];
    expect(new TextDecoder().decode(item.data)).toContain('No GemStone session');
    ctrl.dispose();
  });

  it('increments executionOrder independently of other kernels', async () => {
    const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession()));
    await runCells([makeCell('1'), makeCell('2')]);
    expect(executionAt(0).executionOrder).toBe(1);
    expect(executionAt(1).executionOrder).toBe(2);
    ctrl.dispose();
  });

  it('dispose releases the controller', () => {
    const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession()));
    const mock = lastController();
    ctrl.dispose();
    expect(mock.dispose).toHaveBeenCalled();
  });

  // A cell is a doit by another route, so it commits on an armed session exactly as Do It in
  // the editor does (issue #254) — a notebook that quietly did not would be the odd one out.
  describe('auto-commit', () => {
    it('commits a cell that ran, on an armed session', async () => {
      const gci = makeGci();
      registerSessionAutoCommit(1, true);
      const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(gci)));

      await runCells([makeCell('UserGlobals at: #x put: 42')]);

      expect(gci.GciTsCommit).toHaveBeenCalledTimes(1);
      ctrl.dispose();
    });

    it('commits once per cell, not once per notebook run', async () => {
      const gci = makeGci();
      registerSessionAutoCommit(1, true);
      const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(gci)));

      await runCells([makeCell('1'), makeCell('2')]);

      expect(gci.GciTsCommit).toHaveBeenCalledTimes(2);
      ctrl.dispose();
    });

    // The usual shape of a failure: wrapExecuteCode's handler answers the error inline, err 0,
    // possibly after the cell already wrote something.
    it('commits nothing when the cell raised an ordinary error', async () => {
      const gci = makeGci({
        GciTsFetchUtf8: vi.fn(() => ({
          data: 'Error: MessageNotUnderstood - a UndefinedObject does not understand #foo',
          err: { number: 0 },
        })),
      });
      registerSessionAutoCommit(1, true);
      const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(gci)));

      await runCells([makeCell('UserGlobals at: #x put: 1. nil foo')]);

      expect(gci.GciTsCommit).not.toHaveBeenCalled();
      ctrl.dispose();
    });

    it('commits nothing when the cell raised past the handlers', async () => {
      const gci = makeGci({
        GciTsNbResult: vi.fn(() => ({
          result: 0n,
          err: { number: 2003, message: 'doesNotUnderstand', context: 0x14n },
        })),
      });
      registerSessionAutoCommit(1, true);
      const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(gci)));

      await runCells([makeCell('nil foo')]);

      expect(gci.GciTsCommit).not.toHaveBeenCalled();
      ctrl.dispose();
    });

    it('commits nothing on a session that never armed it', async () => {
      const gci = makeGci();
      const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession(gci)));

      await runCells([makeCell('1')]);

      expect(gci.GciTsCommit).not.toHaveBeenCalled();
      ctrl.dispose();
    });
  });

  describe('default kernel for Smalltalk notebooks', () => {
    function makeNotebook(languages: string[], notebookType = GEMSTONE_NOTEBOOK_TYPE) {
      return {
        notebookType,
        getCells: () => [
          { kind: 1, document: { languageId: 'markdown' } },
          ...languages.map((languageId) => ({ kind: 2, document: { languageId } })),
        ],
      };
    }

    function openNotebook(doc: ReturnType<typeof makeNotebook>) {
      const listener = vi.mocked(workspace.onDidOpenNotebookDocument).mock.calls.at(-1)![0] as (
        d: unknown,
      ) => void;
      listener(doc);
    }

    it('prefers itself for a notebook whose code cells are all Smalltalk', () => {
      const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession()));
      const doc = makeNotebook([SMALLTALK_LANGUAGE, SMALLTALK_LANGUAGE]);
      openNotebook(doc);
      expect(lastController().updateNotebookAffinity).toHaveBeenCalledWith(
        doc,
        NotebookControllerAffinity.Preferred,
      );
      ctrl.dispose();
    });

    it('leaves a mixed-language or non-Jupyter notebook alone', () => {
      const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession()));
      openNotebook(makeNotebook([SMALLTALK_LANGUAGE, 'python']));
      openNotebook(makeNotebook([]));
      openNotebook(makeNotebook([SMALLTALK_LANGUAGE], 'interactive'));
      expect(lastController().updateNotebookAffinity).not.toHaveBeenCalled();
      ctrl.dispose();
    });

    it('prefers itself for a Smalltalk notebook already open at activation', () => {
      const doc = makeNotebook([SMALLTALK_LANGUAGE]);
      workspace.notebookDocuments.push(doc);
      try {
        const ctrl = new SmalltalkNotebookController(makeSessionManager(makeSession()));
        expect(lastController().updateNotebookAffinity).toHaveBeenCalledWith(
          doc,
          NotebookControllerAffinity.Preferred,
        );
        ctrl.dispose();
      } finally {
        workspace.notebookDocuments.length = 0;
      }
    });
  });

  describe('kernel label names the active session', () => {
    const LOGIN = { gs_user: 'DataCurator', stone: 'gs64stone', gem_host: 'localhost' };

    function makeSwitchableSessionManager() {
      const selection = new EventEmitter<number | null>();
      let active: { id: number; login: typeof LOGIN } | undefined;
      const manager = {
        resolveSession: vi.fn(async () => active),
        getSelectedSession: () => active,
        getSessions: () => (active ? [active] : []),
        onDidChangeSelection: selection.event,
        onDidAddSession: vi.fn(() => ({ dispose: () => {} })),
        onDidRemoveSession: vi.fn(() => ({ dispose: () => {} })),
      } as unknown as SessionManager;
      const select = (id: number | undefined) => {
        active = id === undefined ? undefined : { id, login: LOGIN };
        selection.fire(id ?? null);
      };
      return { manager, select };
    }

    it('shows the active session, and follows it when it changes', () => {
      const { manager, select } = makeSwitchableSessionManager();
      const ctrl = new SmalltalkNotebookController(manager);
      const mock = lastController();
      expect(mock.label).toBe(SMALLTALK_CONTROLLER_LABEL);

      select(3);
      expect(mock.label).toBe(
        `${SMALLTALK_CONTROLLER_LABEL} · active Session 3 · DataCurator on gs64stone (localhost)`,
      );
      select(undefined);
      expect(mock.label).toBe(SMALLTALK_CONTROLLER_LABEL);
      ctrl.dispose();
    });

    // VS Code's extension host sends a controller's label on a microtask but an
    // affinity change at once (extHostNotebookKernels). The toolbar redraws on
    // the affinity change and reads whatever label it has by then, so the label
    // must reach VS Code first or the notebook keeps showing the old session.
    it('sends the new label to VS Code before the affinity change that redraws it', async () => {
      const sent: string[] = [];
      let label = '';
      const controller = {
        ...notebooks.createNotebookController('probe', GEMSTONE_NOTEBOOK_TYPE, 'probe'),
        get label() {
          return label;
        },
        set label(value: string) {
          label = value;
          void Promise.resolve().then(() => sent.push(`label: ${value}`));
        },
        updateNotebookAffinity: vi.fn(() => sent.push(`affinity (label is: ${label})`)),
      };
      notebooks.createNotebookController.mockReturnValueOnce(controller);
      const { manager, select } = makeSwitchableSessionManager();
      const ctrl = new SmalltalkNotebookController(manager);
      const onSelected = vi.mocked(controller.onDidChangeSelectedNotebooks).mock
        .calls[0][0] as (e: { notebook: unknown; selected: boolean }) => void;
      onSelected({ notebook: { notebookType: 'other', getCells: () => [] }, selected: true });
      await new Promise((resolve) => setTimeout(resolve, 0));
      sent.length = 0;

      select(3);
      await new Promise((resolve) => setTimeout(resolve, 0));

      const newLabel = `${SMALLTALK_CONTROLLER_LABEL} · active Session 3 · DataCurator on gs64stone (localhost)`;
      expect(sent).toEqual([`label: ${newLabel}`, `affinity (label is: ${newLabel})`]);
      ctrl.dispose();
    });

    it('re-applies affinity on the notebooks it serves so their toolbar redraws', () => {
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const { manager, select } = makeSwitchableSessionManager();
      const ctrl = new SmalltalkNotebookController(manager);
      const mock = lastController();
      const onSelected = vi.mocked(mock.onDidChangeSelectedNotebooks).mock.calls[0][0] as (e: {
        notebook: unknown;
        selected: boolean;
      }) => void;
      const doc = { notebookType: 'other', getCells: () => [] };
      onSelected({ notebook: doc, selected: true });
      vi.runAllTimers();
      mock.updateNotebookAffinity.mockClear();

      select(3);
      // Not yet: the label has to reach VS Code first, or the redraw shows the old one.
      expect(mock.updateNotebookAffinity).not.toHaveBeenCalled();
      vi.runAllTimers();
      // Its own affinity, Default: re-sending Preferred would make this kernel
      // the suggested one for a notebook the user only picked it for once.
      expect(mock.updateNotebookAffinity).toHaveBeenCalledWith(
        doc,
        NotebookControllerAffinity.Default,
      );
      expect(mock.updateNotebookAffinity).not.toHaveBeenCalledWith(
        doc,
        NotebookControllerAffinity.Preferred,
      );

      onSelected({ notebook: doc, selected: false });
      mock.updateNotebookAffinity.mockClear();
      select(4);
      vi.runAllTimers();
      expect(mock.updateNotebookAffinity).not.toHaveBeenCalled();
      ctrl.dispose();
    });
    it('keeps a Smalltalk notebook Preferred through a redraw, even after it moves to another kernel', () => {
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const { manager, select } = makeSwitchableSessionManager();
      const ctrl = new SmalltalkNotebookController(manager);
      const mock = lastController();
      const onSelected = vi.mocked(mock.onDidChangeSelectedNotebooks).mock.calls[0][0] as (e: {
        notebook: unknown;
        selected: boolean;
      }) => void;
      const onOpen = vi.mocked(workspace.onDidOpenNotebookDocument).mock.calls.at(-1)![0] as (
        d: unknown,
      ) => void;
      const doc = {
        notebookType: GEMSTONE_NOTEBOOK_TYPE,
        getCells: () => [
          { kind: 2, document: { languageId: SMALLTALK_LANGUAGE, getText: () => '3 + 4' } },
        ],
      };
      onOpen(doc);
      onSelected({ notebook: doc, selected: true });
      onSelected({ notebook: doc, selected: false });
      vi.runAllTimers();
      mock.updateNotebookAffinity.mockClear();

      select(3);
      vi.runAllTimers();

      expect(mock.updateNotebookAffinity).toHaveBeenCalledWith(
        doc,
        NotebookControllerAffinity.Preferred,
      );
      ctrl.dispose();
    });
  });

  describe('kernel lifecycle', () => {
    const LOGIN = { gs_user: 'DataCurator', stone: 'gs64stone', gem_host: 'localhost' };

    function managerWith(active: { id: number; login: typeof LOGIN } | undefined) {
      const selection = new EventEmitter<number | null>();
      const manager = {
        resolveSession: vi.fn(async () => active),
        getSelectedSession: () => active,
        getSessions: () => (active ? [active] : []),
        onDidChangeSelection: selection.event,
        onDidAddSession: vi.fn(() => ({ dispose: () => {} })),
        onDidRemoveSession: vi.fn(() => ({ dispose: () => {} })),
      } as unknown as SessionManager;
      return { manager, fire: () => selection.fire(active?.id ?? null) };
    }

    function selectedListener(mock: ReturnType<typeof lastController>) {
      return vi.mocked(mock.onDidChangeSelectedNotebooks).mock.calls[0][0] as (e: {
        notebook: unknown;
        selected: boolean;
      }) => void;
    }

    it('names the session at once when built while one is already active', () => {
      const ctrl = new SmalltalkNotebookController(managerWith({ id: 7, login: LOGIN }).manager);
      expect(lastController().label).toBe(
        `${SMALLTALK_CONTROLLER_LABEL} · active Session 7 · DataCurator on gs64stone (localhost)`,
      );
      ctrl.dispose();
    });

    it('forgets a closed notebook, so a later session change leaves it alone', () => {
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const { manager, fire } = managerWith({ id: 7, login: LOGIN });
      const ctrl = new SmalltalkNotebookController(manager);
      const mock = lastController();
      const doc = { notebookType: 'other', getCells: () => [] };
      selectedListener(mock)({ notebook: doc, selected: true });
      const onClose = vi.mocked(workspace.onDidCloseNotebookDocument).mock.calls.at(-1)![0] as (
        d: unknown,
      ) => void;
      onClose(doc);
      mock.updateNotebookAffinity.mockClear();

      fire();
      vi.runAllTimers();

      expect(mock.updateNotebookAffinity).not.toHaveBeenCalled();
      ctrl.dispose();
    });

    it('sends nothing to a controller disposed before its redraw nudge ran', () => {
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const { manager, fire } = managerWith({ id: 7, login: LOGIN });
      const ctrl = new SmalltalkNotebookController(manager);
      const mock = lastController();
      selectedListener(mock)({
        notebook: { notebookType: 'other', getCells: () => [] },
        selected: true,
      });
      vi.runAllTimers();
      mock.updateNotebookAffinity.mockClear();

      fire();
      ctrl.dispose();
      vi.runAllTimers();

      expect(mock.updateNotebookAffinity).not.toHaveBeenCalled();
    });

    it('releases every listener it registered when disposed', () => {
      const unsubscribe = vi.fn();
      const subscribe = vi.fn(() => ({ dispose: unsubscribe }));
      const manager = {
        getSelectedSession: () => undefined,
        onDidChangeSelection: subscribe,
        onDidAddSession: subscribe,
        onDidRemoveSession: subscribe,
      } as unknown as SessionManager;
      vi.mocked(workspace.onDidOpenNotebookDocument).mockReturnValueOnce({ dispose: unsubscribe });
      vi.mocked(workspace.onDidCloseNotebookDocument).mockReturnValueOnce({ dispose: unsubscribe });

      const ctrl = new SmalltalkNotebookController(manager);
      const mock = lastController();
      vi.mocked(mock.onDidChangeSelectedNotebooks).mock.results[0].value.dispose = unsubscribe;
      ctrl.dispose();

      // three session events + selected-notebooks + close + open
      expect(unsubscribe).toHaveBeenCalledTimes(6);
      expect(mock.dispose).toHaveBeenCalled();
    });
  });
});

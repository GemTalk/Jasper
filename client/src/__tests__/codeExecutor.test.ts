import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

vi.mock('../gciLog', () => ({
  logError: vi.fn(),
  logInfo: vi.fn(),
  logWarning: vi.fn(),
}));

vi.mock('../transcriptChannel', () => ({
  appendTranscript: vi.fn(),
  appendTranscriptOutput: vi.fn(),
  showTranscript: vi.fn(),
}));

vi.mock('../socketPoll', () => ({
  pollReadable: vi.fn(() => 1),
}));

vi.mock('../debugger/debuggerPanel', () => ({
  DebuggerPanel: { create: vi.fn(), owns: vi.fn(() => false) },
}));

vi.mock('../enhancedInspector/enhancedInspector', () => ({
  EnhancedInspector: { create: vi.fn() },
}));

// Call-through spies, so a test can read the options a caller hands the runner.
vi.mock('../nbRunner', async (orig) => {
  const actual = await orig<typeof import('../nbRunner')>();
  return {
    ...actual,
    pollNbToCompletion: vi.fn(actual.pollNbToCompletion),
    whenSessionFree: vi.fn(actual.whenSessionFree),
    clearInBackground: vi.fn(actual.clearInBackground),
    sayRunInProgress: vi.fn(),
  };
});
vi.mock('../basicInspector/basicInspector', () => ({
  BasicInspector: { create: vi.fn(), revealRoot: vi.fn(() => false) },
}));

vi.mock('../debugger/logpointChannel', () => ({
  appendLogpoint: vi.fn(),
  showLogpointChannel: vi.fn(),
}));

import { CodeExecutor } from '../codeExecutor';
import { logError } from '../gciLog';
import { GciLibraryError } from '../gciLibraryError';
import {
  pollNbToCompletion,
  whenSessionFree,
  clearInBackground,
  forgetSession,
  NbSessionBusyError,
  setRunInProgressHandler,
  cancelRunOn,
  type NbRunOptions,
} from '../nbRunner';
import { DebuggerPanel } from '../debugger/debuggerPanel';
import { EnhancedInspector } from '../enhancedInspector/enhancedInspector';
import { BasicInspector } from '../basicInspector/basicInspector';
import { SessionManager, ActiveSession } from '../sessionManager';
import {
  _resetAutoCommitStateForTests,
  registerSessionAutoCommit,
  setAutoCommitStatus,
} from '../autoCommit/autoCommitState';
import { setAutoCommitFailureHandler } from '../autoCommit/autoCommitRunner';
import * as vscode from 'vscode';
import { __resetConfig, __setConfig } from '../__mocks__/vscode';
import { appendTranscript, appendTranscriptOutput, showTranscript } from '../transcriptChannel';
import { pollReadable } from '../socketPoll';
import { appendLogpoint, showLogpointChannel } from '../debugger/logpointChannel';
import { NbCancelledError, keepProcessesWhere } from '../nbRunner';
import {
  GCI_PERFORM_FLAG_ENABLE_DEBUG,
  GCI_PERFORM_FLAG_SINGLE_STEP,
  GCI_PERFORM_FLAG_INTERPRETED,
} from '../gciConstants';
import {
  BREAKPOINT_ERROR,
  DECISION,
  setBreakpointRuleSource,
  type BreakpointRuleSource,
} from '../debugger/conditionalBreakpoints';
import { fakeActiveSession } from './fakeActiveSession';
import { resultPrintExpr } from '../queries/resultPrint';
import { sameObject } from './support/sameObject';
import {
  fakeSkipLoopGci,
  hitsBreakpoint,
  type ScriptedResume,
  TRANSCRIPT_TEXT,
} from './fakeSkipLoopGci';

/** Set the gemstone.displayItMode setting for the current test. */
function setDisplayItMode(mode: 'overlay' | 'insert'): void {
  vscode.workspace.getConfiguration('gemstone').update('displayItMode', mode);
}

const OOP_NIL = 0x14n;

// ── Helpers ──────────────────────────────────────────────────

function makeGci(overrides: Record<string, unknown> = {}) {
  return {
    utf8ClassOop: vi.fn(() => 100n),
    GciTsNbExecute: vi.fn((): Record<string, unknown> => ({
      success: true,
      err: { number: 0, message: '' },
    })),
    GciTsNbPoll: vi.fn(() => ({ result: 1, err: { number: 0 } })),
    // The poll checks the session is still there to answer; -1 would mean it is gone.
    GciTsCallInProgress: vi.fn(() => ({ result: 0, err: { number: 0 } })),
    isAvailable: vi.fn(() => true),
    GciTsSocket: vi.fn(() => ({ fd: 7, err: { number: 0 } })),
    GciTsNbResult: vi.fn((): Record<string, unknown> => ({
      result: 200n,
      err: { number: 0, message: '', context: OOP_NIL },
    })),
    GciTsPerformFetchBytes: vi.fn(() => ({ data: '42', err: { number: 0 } })),
    // Transcript sink start/end/drain calls (see transcriptSink.ts) also go through
    // executeAndFetchString; default them to an empty buffer so tests that don't
    // care about transcript output don't have to configure this mock at all.
    executeAndFetchString: vi.fn((_handle: unknown, code: string) => {
      if (code.includes('ClientForwarderMode') || code.includes('jasperDrain')) return '';
      return expect.unreachable(
        'executeAndFetchString mock not configured for this test -- call ' +
          'printResultAs(gci, ...) before triggering Display It.',
      );
    }),
    GciTsClearStackAsync: vi.fn(),
    GciTsObjExists: vi.fn(() => false),
    GciTsFetchClass: vi.fn(() => ({ result: 0n, err: { number: 0 } })),
    // Auto-commit's one call (issue #254) — never reached unless a test arms the session.
    GciTsCommit: vi.fn(() => ({ success: true, err: { number: 0, message: '' } })),
    ...overrides,
  };
}

/** Makes Display It's print of the result answer `text`. */
function printResultAs(gci: ReturnType<typeof makeGci>, text: string): void {
  (gci.executeAndFetchString as Mock).mockImplementation((_h: unknown, code: string) =>
    code.includes('PrintStream printingOn:') ? text : '',
  );
}

/** The Smalltalk calls `gci` was asked to evaluate with executeAndFetchString. */
function evaluated(gci: ReturnType<typeof makeGci>): string[] {
  return (gci.executeAndFetchString as Mock).mock.calls.map((c) => c[1] as string);
}

function makeSession(gci = makeGci(), handle: unknown = {}): ActiveSession {
  return fakeActiveSession({
    id: 1,
    gci,
    handle,
    login: { label: 'Test', gs_user: 'DataCurator' },
    stoneVersion: '3.7.2',
  });
}

function makeSessionManager(session?: ActiveSession): SessionManager {
  const s = session ?? makeSession();
  return {
    resolveSession: vi.fn(async () => s),
    getSessions: vi.fn(() => [s]),
    getSession: vi.fn(() => s),
    // The executor re-reads the session's transaction state once an execution
    // finishes, since user code is free to commit, begin, or change the mode.
    refreshTransactionState: vi.fn(),
  } as unknown as SessionManager;
}

function makeEditor(text: string, selection?: vscode.Selection) {
  const lines = text.split('\n');
  return {
    document: {
      uri: vscode.Uri.file('/workspace/test.st'),
      getText: vi.fn(() => text),
      lineAt: vi.fn((line: number) => ({
        range: {
          start: new vscode.Position(line, 0),
          end: new vscode.Position(line, (lines[line] || '').length),
        },
        text: lines[line] || '',
      })),
      lineCount: lines.length,
      offsetAt: vi.fn((pos: vscode.Position) => {
        let offset = 0;
        for (let i = 0; i < pos.line && i < lines.length; i++) {
          offset += lines[i].length + 1;
        }
        return offset + pos.character;
      }),
      positionAt: vi.fn((offset: number) => {
        let remaining = offset;
        for (let i = 0; i < lines.length; i++) {
          if (remaining <= lines[i].length) {
            return new vscode.Position(i, remaining);
          }
          remaining -= lines[i].length + 1;
        }
        return new vscode.Position(lines.length - 1, (lines[lines.length - 1] || '').length);
      }),
    },
    selection:
      selection ??
      new vscode.Selection(new vscode.Position(0, 0), new vscode.Position(0, text.length)),
    edit: vi.fn(async (cb: (builder: { insert: (...args: unknown[]) => void }) => void) => {
      cb({ insert: vi.fn() });
      return true;
    }),
    setDecorations: vi.fn(),
  };
}

function setActiveEditor(
  editor: ReturnType<typeof makeEditor> | ReturnType<typeof makeMutableEditor> | undefined,
): void {
  (vscode.window as unknown as Record<string, unknown>).activeTextEditor = editor;
}

/**
 * Make the next run on `gci` raise an error, and keep its
 * modal Debug prompt open until `close`: the executor still holds the session,
 * though the runner no longer counts the run.
 */
function holdErrorPromptOpen(gci: ReturnType<typeof makeGci>): { close: () => void } {
  gci.GciTsNbResult.mockReturnValueOnce({
    result: 0x01n,
    err: { number: 2003, message: 'a UndefinedObject does not understand #foo', context: 0x123n },
  });
  let close: () => void = () => {};
  vi.mocked(vscode.window.showErrorMessage).mockImplementationOnce(
    () => new Promise((resolve) => (close = () => resolve(undefined))),
  );
  return { close: () => close() };
}

/**
 * An editor whose underlying document text grows when `edit()` inserts.
 * Use this when a test depends on `offsetAt` / `positionAt` reflecting the
 * post-insertion document — e.g. assertions about the selection placed over
 * inserted Display It output.
 */
function makeMutableEditor(initialText: string, selection?: vscode.Selection) {
  let text = initialText;
  const linesOf = (s: string) => s.split('\n');

  const document = {
    uri: vscode.Uri.file('/workspace/test.st'),
    getText: vi.fn(() => text),
    lineAt: vi.fn((line: number) => {
      const lines = linesOf(text);
      return {
        range: {
          start: new vscode.Position(line, 0),
          end: new vscode.Position(line, (lines[line] || '').length),
        },
        text: lines[line] || '',
      };
    }),
    get lineCount() {
      return linesOf(text).length;
    },
    offsetAt: vi.fn((pos: vscode.Position) => {
      const lines = linesOf(text);
      let offset = 0;
      for (let i = 0; i < pos.line && i < lines.length; i++) {
        offset += lines[i].length + 1;
      }
      return offset + pos.character;
    }),
    positionAt: vi.fn((offset: number) => {
      const lines = linesOf(text);
      let remaining = offset;
      for (let i = 0; i < lines.length; i++) {
        if (remaining <= lines[i].length) {
          return new vscode.Position(i, remaining);
        }
        remaining -= lines[i].length + 1;
      }
      return new vscode.Position(lines.length - 1, (lines[lines.length - 1] || '').length);
    }),
  };

  return {
    document,
    selection:
      selection ??
      new vscode.Selection(new vscode.Position(0, 0), new vscode.Position(0, initialText.length)),
    edit: vi.fn(
      async (
        cb: (builder: { insert: (pos: vscode.Position, newText: string) => void }) => void,
      ) => {
        cb({
          insert: (pos: vscode.Position, newText: string) => {
            const off = document.offsetAt(pos);
            text = text.slice(0, off) + newText + text.slice(off);
          },
        });
        return true;
      },
    ),
    setDecorations: vi.fn(),
  };
}

/** Return the most recently created mock DiagnosticCollection. */
function lastDiagCollection() {
  const results = vi.mocked(vscode.languages.createDiagnosticCollection).mock.results;
  return results[results.length - 1].value;
}

/**
 * No breakpoint carries a rule. The executor then skips the rule machinery
 * entirely, which is what every test here that is not about rules wants — see
 * the `conditional breakpoints` describe below for the ones that are.
 */
const NO_CONDITIONS = { breakpointRulesFor: () => [] };

/** An executor whose runs consult `rules`, as `activate` wires them. */
function executorWith(sessionManager: SessionManager, rules: BreakpointRuleSource): CodeExecutor {
  setBreakpointRuleSource(rules);
  return new CodeExecutor(sessionManager);
}

// ── Tests ────────────────────────────────────────────────────

describe('CodeExecutor', () => {
  let executor: CodeExecutor;
  let session: ActiveSession;
  let gci: ReturnType<typeof makeGci>;
  const handle = {};

  let sessionManager: SessionManager;

  beforeEach(() => {
    vi.clearAllMocks();
    __resetConfig();
    _resetAutoCommitStateForTests();
    setAutoCommitFailureHandler(undefined);
    gci = makeGci();
    session = makeSession(gci);
    // Every test's session has the same id, and a call one test stopped is still
    // tracked for it by the runner, as for a real session until logout.
    forgetSession(session);
    sessionManager = makeSessionManager(session);
    executor = executorWith(sessionManager, NO_CONDITIONS);
  });

  afterEach(() => {
    setRunInProgressHandler(undefined);
  });

  describe('inspecting in a given session', () => {
    it('runs in the session it was given, not the selected one', async () => {
      const otherGci = makeGci();
      // A refused start ends the inspection there; what matters is where it was sent.
      otherGci.GciTsNbExecute.mockReturnValue({
        success: false,
        err: { number: 2203, message: 'operation in progress' },
      });
      const other = fakeActiveSession({
        id: 2,
        gci: otherGci,
        handle: {},
        login: { label: 'Other', gs_user: 'DataCurator' },
        stoneVersion: '3.7.2',
      });
      forgetSession(other);

      await executor.inspectExpressionIn(other, 'UserGlobals at: #X', 'X (UserGlobals)');

      expect(otherGci.GciTsNbExecute).toHaveBeenCalledOnce();
      expect(otherGci.GciTsNbExecute.mock.calls[0]).toContain('UserGlobals at: #X');
      expect(gci.GciTsNbExecute).not.toHaveBeenCalled();
      expect(sessionManager.resolveSession).not.toHaveBeenCalled();
    });

    it('brings back the Inspector already open on the object it looks up', async () => {
      vi.mocked(BasicInspector.revealRoot).mockReturnValueOnce(true);

      await executor.inspectExpressionIn(session, 'Foo', 'Foo (UserGlobals)');

      expect(BasicInspector.revealRoot).toHaveBeenCalledWith(session, 200n);
      expect(BasicInspector.create).not.toHaveBeenCalled();
    });

    it('opens an Inspector when none is open on the object it looks up, whatever their names', async () => {
      vi.mocked(BasicInspector.revealRoot).mockReturnValueOnce(false);

      await executor.inspectExpressionIn(session, 'Foo', 'Foo (UserGlobals)');

      expect(BasicInspector.create).toHaveBeenCalledWith(session, 200n, 'Foo (UserGlobals)');
    });

    it("leaves the active editor's selection alone, since the code did not come from it", async () => {
      const editor = makeEditor('unrelated text');
      setActiveEditor(editor);

      await executor.inspectExpressionIn(session, 'Foo', 'Foo (UserGlobals)');

      expect(editor.setDecorations).not.toHaveBeenCalled();
    });
  });

  // ── Auto-commit (issue #254) ───────────────────────────────

  /**
   * A completed execution is real work the session did on the server, so an armed session
   * commits it — the same reading a compiled method gets. Debug It is the exception and the
   * reason this is worth pinning: it stops on its first statement BY DESIGN, and the
   * execution is still in flight in the debugger, so there is nothing finished to commit.
   */
  describe('auto-commit', () => {
    const runIt = async (code = '3 + 4') => {
      printResultAs(gci, '7');
      setActiveEditor(makeEditor(code));
    };

    it('commits after Execute It on an armed session', async () => {
      registerSessionAutoCommit(1, true);
      await runIt();

      await executor.executeIt();

      expect(gci.GciTsCommit).toHaveBeenCalledTimes(1);
    });

    it('commits after Display It too', async () => {
      registerSessionAutoCommit(1, true);
      await runIt();

      await executor.displayIt();

      expect(gci.GciTsCommit).toHaveBeenCalledTimes(1);
    });

    it('does NOT commit after Debug It — the execution is still suspended', async () => {
      registerSessionAutoCommit(1, true);
      await runIt();

      await executor.debugIt();

      expect(gci.GciTsCommit).not.toHaveBeenCalled();
    });

    it('commits nothing when the code failed to run', async () => {
      registerSessionAutoCommit(1, true);
      (gci.GciTsNbExecute as Mock).mockReturnValue({
        success: false,
        err: { number: 1001, message: 'parse error (line 1)', context: OOP_NIL },
      });
      setActiveEditor(makeEditor('3 +'));

      await executor.executeIt();

      expect(gci.GciTsCommit).not.toHaveBeenCalled();
    });

    it('commits nothing on a session that never armed it', async () => {
      await runIt();

      await executor.executeIt();

      expect(gci.GciTsCommit).not.toHaveBeenCalled();
    });

    it('commits nothing once a previous commit has failed', async () => {
      registerSessionAutoCommit(1, true);
      setAutoCommitStatus(1, 'failed');
      await runIt();

      await executor.executeIt();

      expect(gci.GciTsCommit).not.toHaveBeenCalled();
    });
  });

  // ── Syntax error diagnostics ───────────────────────────────

  describe('syntax error diagnostics', () => {
    it('shows a diagnostic when GciTsNbExecute fails with a compile error', async () => {
      (gci.GciTsNbExecute as Mock).mockReturnValue({
        success: false,
        err: {
          number: 1001,
          message:
            'a CompileError occurred (error 1001), expected expression, near source character 250',
        },
      });

      const editor = makeEditor('!!! bad syntax');
      setActiveEditor(editor);

      await executor.executeIt();

      const dc = lastDiagCollection();
      expect(dc.set).toHaveBeenCalled();
      const [uri, diags] = dc.set.mock.calls[0];
      expect(uri.toString()).toBe(editor.document.uri.toString());
      expect(diags).toHaveLength(1);
      expect(diags[0].message).toContain('CompileError');
      expect(diags[0].source).toBe('GemStone');
    });

    it('shows no diagnostic when GemStone refuses the start because the session is busy', async () => {
      (gci.GciTsNbExecute as Mock).mockReturnValue({
        success: false,
        err: { number: 2203, message: 'operation in progress' },
      });
      setActiveEditor(makeEditor('3 + 4'));

      await executor.executeIt();

      expect(lastDiagCollection().set).not.toHaveBeenCalled();
      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
      expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
        expect.stringContaining('has not finished yet'),
      );
    });

    it('lets the next run start after GemStone refuses one because the session is busy', async () => {
      (gci.GciTsNbExecute as Mock).mockReturnValueOnce({
        success: false,
        err: { number: 2203, message: 'operation in progress' },
      });
      printResultAs(gci, '7');
      setActiveEditor(makeEditor('3 + 4'));
      await executor.executeIt();

      await executor.executeIt();

      expect(gci.GciTsNbExecute).toHaveBeenCalledTimes(2);
    });

    it('extracts character offset from error and maps to user code position', async () => {
      // The code executes verbatim (no wrapper), so GemStone's 1-based source
      // character offsets map straight onto the user's selection.
      (gci.GciTsNbExecute as Mock).mockReturnValue({
        success: false,
        err: {
          number: 1001,
          message: 'a CompileError occurred (error 1001), near source character 5',
        },
      });

      const editor = makeEditor('abcdefghij');
      setActiveEditor(editor);

      await executor.executeIt();

      const dc = lastDiagCollection();
      const [, diags] = dc.set.mock.calls[0];
      // Character 5 (0-based: 4) in user code → column 4 on line 0
      expect(diags[0].range.start.line).toBe(0);
      expect(diags[0].range.start.character).toBe(4);
    });

    it('highlights entire selection when no offset found in error message', async () => {
      (gci.GciTsNbExecute as Mock).mockReturnValue({
        success: false,
        err: {
          number: 1001,
          message: 'some generic error with no position info',
        },
      });

      const code = 'bad code here';
      const sel = new vscode.Selection(new vscode.Position(2, 5), new vscode.Position(2, 18));
      const editor = makeEditor('line0\nline1\n     bad code here\nline3', sel);
      editor.document.getText = vi.fn(() => code);
      setActiveEditor(editor);

      await executor.executeIt();

      const dc = lastDiagCollection();
      const [, diags] = dc.set.mock.calls[0];
      expect(diags[0].range.start.line).toBe(2);
      expect(diags[0].range.start.character).toBe(5);
      expect(diags[0].range.end.line).toBe(2);
      expect(diags[0].range.end.character).toBe(18);
    });

    it('clears diagnostics on successful execution', async () => {
      printResultAs(gci, '7');

      const editor = makeEditor('3 + 4');
      setActiveEditor(editor);

      await executor.executeIt();

      const dc = lastDiagCollection();
      expect(dc.delete).toHaveBeenCalledWith(editor.document.uri);
    });

    it('shows diagnostic for runtime errors (non-debuggable)', async () => {
      (gci.GciTsNbResult as Mock).mockReturnValue({
        result: 0x01n,
        err: {
          number: 2003,
          message: 'a UndefinedObject does not understand #foo',
          context: OOP_NIL,
        },
      });

      const editor = makeEditor('nil foo');
      setActiveEditor(editor);

      await executor.executeIt();

      const dc = lastDiagCollection();
      expect(dc.set).toHaveBeenCalled();
      const [, diags] = dc.set.mock.calls[0];
      expect(diags[0].message).toContain('does not understand');
    });

    it('maps multi-line code offset to correct editor line', async () => {
      const code = '| x |\nx := 42.\nx foo';
      // 'foo' starts at offset 18 in user code: "| x |\n" (6) + "x := 42.\n" (9) + "x " (2) + "f" = 17; 1-based = 18
      (gci.GciTsNbExecute as Mock).mockReturnValue({
        success: false,
        err: {
          number: 1001,
          message: 'near source character 18',
        },
      });

      // Selection starts at line 3
      const sel = new vscode.Selection(new vscode.Position(3, 0), new vscode.Position(5, 5));
      const editor = makeEditor('line0\nline1\nline2\n| x |\nx := 42.\nx foo', sel);
      editor.document.getText = vi.fn(() => code);
      setActiveEditor(editor);

      await executor.executeIt();

      const dc = lastDiagCollection();
      const [, diags] = dc.set.mock.calls[0];
      // 'foo' is at offset 17 (0-based) in user code, which is line 2 col 2
      // Editor line = selection start (3) + 2 = 5
      expect(diags[0].range.start.line).toBe(5);
      expect(diags[0].range.start.character).toBe(2);
    });

    it('registers cleanup listener that clears diagnostics on document edit', async () => {
      (gci.GciTsNbExecute as Mock).mockReturnValue({
        success: false,
        err: { number: 1001, message: 'compile error' },
      });

      const editor = makeEditor('bad');
      setActiveEditor(editor);

      await executor.executeIt();

      expect(vscode.workspace.onDidChangeTextDocument).toHaveBeenCalled();
    });
  });

  // ── Execute It / Display It basic flow ─────────────────────

  describe('executeIt', () => {
    it('does not print the result, which it never shows', async () => {
      setActiveEditor(makeEditor('3 + 4'));

      await executor.executeIt();

      expect(evaluated(gci).filter((c) => /printString|printOn:/.test(c))).toEqual([]);
    });

    it('sends user code with single quotes unescaped to GemStone', async () => {
      const code = "UserGlobals at: #'James' put: 'Foster'.";
      const editor = makeEditor(code);
      setActiveEditor(editor);

      await executor.executeIt();

      const wrappedCode = (gci.GciTsNbExecute as Mock).mock.calls[0][1] as string;
      expect(wrappedCode).toContain("UserGlobals at: #'James' put: 'Foster'.");
      expect(wrappedCode).not.toContain("''James''");
      expect(wrappedCode).not.toContain("''Foster''");
    });

    // User code can commit, begin or switch modes on its own, so the status bar
    // and session rows must hear about the state it left behind.
    it('re-reads the session’s transaction state once the execution finishes', async () => {
      setActiveEditor(makeEditor('System beginTransaction'));

      await executor.executeIt();

      expect(sessionManager.refreshTransactionState).toHaveBeenCalledWith(session.id);
    });

    it.each(['executeIt', 'displayIt', 'inspectIt'] as const)(
      '%s starts clientForwarder mode for the exact code it runs, and ends it after',
      async (command) => {
        setActiveEditor(makeEditor("Transcript show: 'hi'. 3 + 4"));

        await executor[command]();

        const sent = (gci.GciTsNbExecute as Mock).mock.calls[0][1] as string;
        const sinkCalls = (gci.executeAndFetchString as Mock).mock.calls
          .map((c) => c[1] as string)
          .filter((code) => code.includes('ClientForwarderMode'));
        expect(sinkCalls).toHaveLength(2);
        expect(sinkCalls[0]).toContain(
          `jasperStartClientForwarderModeFor: '${sent.replace(/'/g, "''")}'`,
        );
        expect(sinkCalls[1]).toContain('jasperEndClientForwarderMode');
      },
    );

    // A run still on the session makes GemStone refuse the start, and its message
    // names a GCI condition, not anything the user did.
    it.each(['executeIt', 'displayIt', 'inspectIt'] as const)(
      '%s starts nothing while a stopped run holds the session, leaving the telling to its Force Stop notice',
      async (command) => {
        setActiveEditor(makeEditor('3 + 4'));
        vi.mocked(whenSessionFree).mockImplementationOnce(() => {
          throw new NbSessionBusyError();
        });

        await executor[command]();

        expect(gci.GciTsNbExecute).not.toHaveBeenCalled();
        expect(gci.executeAndFetchString).not.toHaveBeenCalled();
        expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
      },
    );

    it.each(['executeIt', 'displayIt', 'inspectIt'] as const)(
      '%s starts nothing while another run holds the session, leaving the telling to its notice',
      async (command) => {
        setActiveEditor(makeEditor('3 + 4'));
        vi.mocked(whenSessionFree).mockImplementationOnce(() => {
          throw new NbSessionBusyError('Another run is still in progress on this session.');
        });

        await executor[command]();

        expect(gci.GciTsNbExecute).not.toHaveBeenCalled();
        expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
      },
    );

    // A stopped call still being drained: a GCI call made now would be refused, or,
    // while a worker owns the session, could kill the process.
    it.each(['executeIt', 'displayIt', 'inspectIt'] as const)(
      '%s waits for a stopped call to be drained before its first GCI call',
      async (command) => {
        setActiveEditor(makeEditor('3 + 4'));
        let drained: (() => void) | undefined;
        vi.mocked(whenSessionFree).mockImplementationOnce(
          (_session, start) =>
            new Promise((resolve) => {
              drained = () => resolve(start());
            }),
        );
        const gciCallsBefore = Object.values(gci).filter(
          (f) => typeof f === 'function' && 'mock' in f && (f as Mock).mock.calls.length > 0,
        ).length;

        const running = executor[command]();
        await new Promise((r) => setTimeout(r, 0));

        const gciCallsDuring = Object.values(gci).filter(
          (f) => typeof f === 'function' && 'mock' in f && (f as Mock).mock.calls.length > 0,
        ).length;
        expect(gciCallsDuring).toBe(gciCallsBefore);
        drained!();
        await running;
        expect(gci.GciTsNbExecute).toHaveBeenCalled();
      },
    );

    it('executeWithDebugger rejects while a stopped run is still finishing, and starts nothing', async () => {
      vi.mocked(whenSessionFree).mockImplementationOnce(() => {
        throw new NbSessionBusyError();
      });

      await expect(executor.executeWithDebugger(session, '3 + 4', 'test')).rejects.toBeInstanceOf(
        NbSessionBusyError,
      );
      expect(gci.GciTsNbExecute).not.toHaveBeenCalled();
    });

    // After the runner stops waiting, the `finally`'s end is refused while the call is
    // still being collected; the runner calls this hook once it has been. When
    // it runs is nbRunner.test.ts's to pin; here, that each caller hands one
    // over and that it ends the mode.
    it.each(['executeIt', 'displayIt', 'inspectIt'] as const)(
      '%s ends clientForwarder mode once a stopped call is collected',
      async (command) => {
        setActiveEditor(makeEditor('3 + 4'));
        await executor[command]();
        const opts = vi.mocked(pollNbToCompletion).mock.lastCall![2] as NbRunOptions;
        (gci.executeAndFetchString as Mock).mockClear();

        opts.onAbandonedCollected!();

        const sent = (gci.executeAndFetchString as Mock).mock.calls.map((c) => c[1] as string);
        expect(sent).toHaveLength(1);
        expect(sent[0]).toContain('jasperEndClientForwarderMode');
      },
    );

    it('ends clientForwarder mode even when the execution errors', async () => {
      (gci.GciTsNbResult as Mock).mockReturnValue({
        result: 0x01n,
        err: {
          number: 2003,
          message: 'a UndefinedObject does not understand #foo',
          context: OOP_NIL,
        },
      });
      setActiveEditor(makeEditor('nil foo'));

      await executor.executeIt();

      const sinkCalls = (gci.executeAndFetchString as Mock).mock.calls.map((c) => c[1] as string);
      expect(sinkCalls.at(-1)).toContain('jasperEndClientForwarderMode');
    });

    it('streams a mid-execution Transcript write to the channel and resumes to the result', async () => {
      // First NbResult: a forwarder send (error 2336) carrying 'live text';
      // ContinueWithAsync then completes with the real result.
      (gci.GciTsNbResult as Mock).mockReturnValue({
        result: 0x01n,
        err: {
          number: 2336,
          context: 0x999n,
          argCount: 4,
          args: [0x10n, 0x11n, 0x12n, 0x13n],
          message: 'clientForwarderSend',
        },
      });
      (gci as Record<string, unknown>).GciTsOopToI64 = vi.fn(() => ({
        success: true,
        value: 2n,
        err: { number: 0 },
      }));
      (gci as Record<string, unknown>).GciTsFetchUtf8 = vi.fn((_h: unknown, oop: bigint) =>
        oop === 0x12n
          ? { data: 'nextPutAll:', err: { number: 0 } }
          : { data: 'live text', err: { number: 0 } },
      );
      (gci as Record<string, unknown>).GciTsFetchOops = vi.fn(() => ({
        result: 1,
        oops: [0x77n],
        err: { number: 0 },
      }));
      (gci as Record<string, unknown>).GciTsContinueWithAsync = vi.fn(async () => ({
        result: 200n,
        err: { number: 0, context: 0n },
      }));
      setActiveEditor(makeEditor("Transcript show: 'live text'. 3 + 4"));

      await executor.executeIt();

      expect(appendTranscriptOutput).toHaveBeenCalledWith('live text');
      expect((gci as Record<string, unknown>).GciTsContinueWithAsync).toHaveBeenCalledTimes(1);
      // Resumed with the run's own debug flags. With 0, every breakpoint after
      // the first Transcript write was disarmed for the rest of the run.
      expect(
        ((gci as Record<string, unknown>).GciTsContinueWithAsync as Mock).mock.calls[0][4],
      ).toBe(GCI_PERFORM_FLAG_ENABLE_DEBUG | GCI_PERFORM_FLAG_INTERPRETED);
      // The execution completed normally — no error dialog, no diagnostic.
      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    });
  });

  describe('displayIt', () => {
    it('prints the result as every shown result is printed, up to the shown cap', async () => {
      printResultAs(gci, '7');
      setActiveEditor(makeEditor('3 + 4'));

      await executor.displayIt();

      expect(evaluated(gci).filter((c) => c.includes('_objectForOop: 200'))).toEqual([
        resultPrintExpr('(Object _objectForOop: 200)'),
      ]);
    });

    it('shows a result that fits whole as it is', async () => {
      setDisplayItMode('insert');
      printResultAs(gci, '7');
      const editor = makeMutableEditor('3 + 4');
      setActiveEditor(editor);

      await executor.displayIt();

      expect(editor.document.getText()).toBe('3 + 4 7');
    });

    it('sends user code with single quotes unescaped to GemStone', async () => {
      const code = "'hello' reversed";
      const editor = makeEditor(code);
      setActiveEditor(editor);

      await executor.displayIt();

      const wrappedCode = (gci.GciTsNbExecute as Mock).mock.calls[0][1] as string;
      expect(wrappedCode).toContain("'hello' reversed");
    });

    it('runs interpreted (native code off) so a halt would be steppable', async () => {
      const editor = makeEditor("'hello' reversed");
      setActiveEditor(editor);

      await executor.displayIt();

      const flags = (gci.GciTsNbExecute as Mock).mock.calls[0][5] as number;
      expect(flags & GCI_PERFORM_FLAG_INTERPRETED).toBe(GCI_PERFORM_FLAG_INTERPRETED);
    });
  });

  // ── Debug It ───────────────────────────────────────────────
  //
  // Debug It runs the selection with the single-step flag so the server breaks
  // on the FIRST statement, and opens the GemStone Debugger directly on that
  // halt. Two things make stepping actually work and must not regress:
  //   1. the single-step flag is OR'd into the exec flags (display/execute must
  //      NOT set it), and
  //   2. the RAW selection is sent — no transcript-capture wrapper — so the
  //      halt lands on the user's code, not the wrapper's outer block.

  describe('debugIt', () => {
    /** The flags argument (param 5) of the most recent GciTsNbExecute call. */
    function lastExecFlags(): number {
      const calls = (gci.GciTsNbExecute as Mock).mock.calls;
      return calls[calls.length - 1][5] as number;
    }
    /** The code argument (param 1) of the most recent GciTsNbExecute call. */
    function lastExecCode(): string {
      const calls = (gci.GciTsNbExecute as Mock).mock.calls;
      return calls[calls.length - 1][1] as string;
    }

    it('sets the single-step flag so the server breaks on the first statement', async () => {
      setActiveEditor(makeEditor('Array new add: 1; add: 2'));

      await executor.debugIt();

      expect(lastExecFlags()).toBe(
        GCI_PERFORM_FLAG_ENABLE_DEBUG | GCI_PERFORM_FLAG_INTERPRETED | GCI_PERFORM_FLAG_SINGLE_STEP,
      );
    });

    it('does NOT set the single-step flag for Execute It or Display It', async () => {
      setActiveEditor(makeEditor('Array new add: 1; add: 2'));
      await executor.executeIt();
      expect(lastExecFlags()).toBe(GCI_PERFORM_FLAG_ENABLE_DEBUG | GCI_PERFORM_FLAG_INTERPRETED);
      expect(lastExecFlags() & GCI_PERFORM_FLAG_SINGLE_STEP).toBe(0);

      (gci.GciTsNbExecute as Mock).mockClear();
      setActiveEditor(makeEditor('3 + 4'));
      await executor.displayIt();
      expect(lastExecFlags()).toBe(GCI_PERFORM_FLAG_ENABLE_DEBUG | GCI_PERFORM_FLAG_INTERPRETED);
      expect(lastExecFlags() & GCI_PERFORM_FLAG_SINGLE_STEP).toBe(0);
    });

    it('runs the RAW selection so the halt lands on user code', async () => {
      const code = 'Array new add: 1; add: 2';
      setActiveEditor(makeEditor(code));

      await executor.debugIt();

      expect(lastExecCode()).toBe(code);
    });

    it('Execute It also runs the raw selection (transcript arrives via the sink, not a wrapper)', async () => {
      const code = 'Array new add: 1; add: 2';
      setActiveEditor(makeEditor(code));

      await executor.executeIt();

      expect(lastExecCode()).toBe(code);
    });
  });

  // ── Debug It opens the GemStone Debugger directly on a halt ──
  //
  // Unlike Execute It (which prompts the user to pick a debugger on an error),
  // Debug It's halt is an intentional first-statement stop, so it opens the
  // GemStone Debugger straight away — no modal chooser, no DAP, and it must NOT
  // clear the stack (the panel owns the suspended process).

  describe('debugIt opens the GemStone Debugger on the first-statement halt', () => {
    function debuggableGci() {
      // Non-nil context (≠ OOP_NIL) makes fetchResultOop throw a DebuggableError,
      // exactly as the single-step breakpoint would on the server.
      return makeGci({
        GciTsNbResult: vi.fn(() => ({
          result: 0x01n,
          err: { number: 6001, message: 'halt at step 1', context: 0x123n },
        })),
      });
    }

    function setup() {
      gci = debuggableGci();
      session = makeSession(gci, handle);
      executor = executorWith(makeSessionManager(session), NO_CONDITIONS);
      setActiveEditor(makeEditor('Array new add: 1; add: 2'));
    }

    it('opens the GemStone Debugger panel directly, with no completion callback', async () => {
      setup();

      await executor.debugIt();

      // 3 args: no onComplete (Debug It is silent on resume-to-completion).
      expect(DebuggerPanel.create).toHaveBeenCalledWith(session, 0x123n, 'Debug It');
    });

    it('does NOT show the error notifier or start the DAP debugger', async () => {
      setup();

      await executor.debugIt();

      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
      expect(vscode.debug.startDebugging).not.toHaveBeenCalled();
    });

    it('does NOT clear the stack — the GemStone Debugger owns the suspended process', async () => {
      setup();

      await executor.debugIt();

      expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();
    });

    it('clears the stack if the GemStone Debugger panel fails to open', async () => {
      setup();
      vi.mocked(DebuggerPanel.create).mockImplementationOnce(() => {
        throw new Error('panel boom');
      });

      await executor.debugIt();

      // Nothing owns the process when the panel throws, so it must be released.
      expect(gci.GciTsClearStackAsync).toHaveBeenCalledWith(sameObject(handle), 0x123n);
    });
  });

  // GemStone can answer a run with a Break naming a process an open Debugger owns, while the
  // run goes on: after a cancelled step over a Delay, once that Delay's end time passes
  // (issue #1127).
  describe("a Break naming an open Debugger's process", () => {
    const COMMANDS = [
      { label: 'Execute It', run: 'executeIt' },
      { label: 'Display It', run: 'displayIt' },
      { label: 'Inspect It', run: 'inspectIt' },
    ] as const;
    const WITH_DEBUG_IT = [...COMMANDS, { label: 'Debug It', run: 'debugIt' }] as const;
    const DEBUGGERS_PROCESS = 0x123n;
    const STRAY_BREAK = {
      result: 0x01n,
      err: {
        number: 6003,
        message: 'A soft break was received.',
        context: DEBUGGERS_PROCESS,
        exceptionObj: 0x456n,
      },
    };

    function setup(answer: Record<string, unknown> = STRAY_BREAK) {
      gci = makeGci({
        GciTsBreak: vi.fn(() => ({ success: true, err: { number: 0 } })),
        GciTsReleaseObjs: vi.fn(() => ({ success: true, err: { number: 0 } })),
      });
      gci.GciTsNbResult.mockReturnValue(answer);
      session = makeSession(gci, handle);
      executor = executorWith(makeSessionManager(session), NO_CONDITIONS);
      setActiveEditor(makeEditor('(Delay forSeconds: 1) wait'));
      vi.mocked(DebuggerPanel.owns).mockImplementation((_id, p) => p === DEBUGGERS_PROCESS);
    }

    afterEach(() => {
      vi.mocked(DebuggerPanel.owns).mockImplementation(() => false);
    });

    it.each(WITH_DEBUG_IT)(
      '$label warns the run may still be going, and opens no second Debugger, when nobody pressed Cancel',
      async ({ run }) => {
        setup();

        await executor[run]();

        expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
        expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
          expect.stringContaining('may still be going'),
        );
        expect(DebuggerPanel.create).not.toHaveBeenCalled();
      },
    );

    it.each(WITH_DEBUG_IT)(
      "$label unexports the answer's exception but not the Debugger's process",
      async ({ run }) => {
        setup();

        await executor[run]();

        const release = (gci as unknown as Record<string, Mock>).GciTsReleaseObjs;
        expect(release).toHaveBeenCalledWith(handle, [0x456n]);
        expect(release).not.toHaveBeenCalledWith(
          handle,
          expect.arrayContaining([DEBUGGERS_PROCESS]),
        );
      },
    );

    it("warns, and resumes nothing, when a Debugger's process writes to the Transcript", async () => {
      setup({
        result: 0x01n,
        err: {
          number: 2336,
          message: 'clientForwarderSend',
          context: DEBUGGERS_PROCESS,
          argCount: 4,
          args: [0x10n, 0x11n, 0x12n, 0x13n],
        },
      });
      const resume = vi.fn();
      Object.assign(gci, { GciTsContinueWithAsync: resume });
      // As the Debugger registers itself with the runner when it loads (mocked out here).
      keepProcessesWhere((_id, p) => p === DEBUGGERS_PROCESS);

      try {
        await executor.executeIt();
      } finally {
        keepProcessesWhere(() => false);
      }

      expect(resume).not.toHaveBeenCalled();
      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        expect.stringContaining('may still be going'),
      );
      expect(DebuggerPanel.create).not.toHaveBeenCalled();
    });

    it("runs none of a breakpoint's rules on a Debugger's process that stopped at it", async () => {
      setup({
        result: 0x01n,
        err: {
          number: BREAKPOINT_ERROR,
          message: 'Method breakpoint encountered.',
          context: DEBUGGERS_PROCESS,
        },
      });
      const execute = vi.fn();
      const perform = vi.fn();
      Object.assign(gci, { GciTsExecute: execute, GciTsPerformAsync: perform });
      executor = executorWith(makeSessionManager(session), {
        breakpointRulesFor: () => [
          {
            methodExpr: "(Account compiledMethodAt: #'deposit:' environmentId: 0)",
            stepPoint: 4,
            condition: 'amount > 100',
          },
        ],
      });

      await executor.executeIt();

      expect(execute).not.toHaveBeenCalled();
      expect(perform).not.toHaveBeenCalled();
      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        expect.stringContaining('may still be going'),
      );
    });

    it.each(WITH_DEBUG_IT)(
      '$label puts no error mark on the code, which did not fail, when nobody pressed Cancel',
      async ({ run }) => {
        setup();

        await executor[run]();

        expect(lastDiagCollection().set).not.toHaveBeenCalled();
      },
    );

    it.each(WITH_DEBUG_IT)(
      '$label leaves the Debugger its process when nobody pressed Cancel',
      async ({ run }) => {
        setup();

        await executor[run]();

        expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();
      },
    );

    /** Start `run`, press Cancel while it runs, then let the gem answer. */
    async function cancelDuring<T>(run: () => Promise<T>): Promise<T> {
      gci.GciTsNbPoll.mockReturnValue({ result: 0, err: { number: 0 } });
      const running = run();
      await vi.waitFor(() => expect(cancelRunOn(session)).toBe(true));
      gci.GciTsNbPoll.mockReturnValue({ result: 1, err: { number: 0 } });
      return await running;
    }

    it.each(COMMANDS)(
      '$label warns the run may still be going, and leaves the Debugger its process, when it answers a Cancel',
      async ({ run }) => {
        setup();

        await cancelDuring(() => executor[run]());

        expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
          expect.stringContaining('may still be going'),
        );
        expect(vscode.window.setStatusBarMessage).not.toHaveBeenCalledWith(
          'GemStone: Stopped.',
          3000,
        );
        expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();
      },
    );

    it('a debugged test run warns, and leaves the Debugger its process, when it answers a Cancel', async () => {
      setup();

      const outcome = await cancelDuring(() =>
        executor.executeWithDebugger(session, 'MyTest debug: #testSlow', 'MyTest>>testSlow'),
      );

      expect(outcome).toEqual({ raised: false, cancelled: true });
      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        expect.stringContaining('may still be going'),
      );
      expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();
    });

    it('a debugged test run gives no verdict, warns, and opens no second Debugger when nobody pressed Cancel', async () => {
      setup();

      const outcome = await executor.executeWithDebugger(
        session,
        'MyTest debug: #testSlow',
        'MyTest>>testSlow',
      );

      expect(outcome).toEqual({ raised: false, cancelled: true });
      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        expect.stringContaining('may still be going'),
      );
      expect(DebuggerPanel.create).not.toHaveBeenCalled();
      expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();
    });

    it('still offers Debug for a Break naming a process no Debugger owns', async () => {
      setup({ ...STRAY_BREAK, err: { ...STRAY_BREAK.err, context: 0x789n } });

      await executor.executeIt();

      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining('soft break'),
        { modal: true },
        'Debug',
      );
    });
  });

  describe('a run stopped with Cancel ends quietly', () => {
    const COMMANDS = [
      { label: 'Execute It', run: 'executeIt' },
      { label: 'Display It', run: 'displayIt' },
      { label: 'Inspect It', run: 'inspectIt' },
    ] as const;
    const BREAK = { number: 6003, message: 'A soft break was received.' };

    function setup() {
      gci = makeGci({
        GciTsBreak: vi.fn(() => ({ success: true, err: { number: 0 } })),
        GciTsReleaseObjs: vi.fn(() => ({ success: true, err: { number: 0 } })),
        GciTsNbResult: vi.fn(() => ({
          result: 0x01n,
          err: { ...BREAK, context: 0x123n, exceptionObj: 0x456n },
        })),
      });
      session = makeSession(gci, handle);
      executor = executorWith(makeSessionManager(session), NO_CONDITIONS);
      setActiveEditor(makeEditor('(Delay forSeconds: 20) wait'));
    }

    /** Start `run`, press Cancel while it runs, then let the gem answer with a Break. */
    async function cancelDuring(run: () => Promise<void>): Promise<void> {
      gci.GciTsNbPoll.mockReturnValue({ result: 0, err: { number: 0 } });
      const running = run();
      await vi.waitFor(() => expect(cancelRunOn(session)).toBe(true));
      gci.GciTsNbPoll.mockReturnValue({ result: 1, err: { number: 0 } });
      await running;
    }

    it.each(COMMANDS)(
      '$label shows no error and says it stopped when the user cancels it',
      async ({ run }) => {
        setup();

        await cancelDuring(() => executor[run]());

        expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
        expect(vscode.window.setStatusBarMessage).toHaveBeenCalledWith('GemStone: Stopped.', 3000);
      },
    );

    it.each(COMMANDS)(
      '$label releases the stopped process and its Break once the user cancels it',
      async ({ run }) => {
        setup();

        await cancelDuring(() => executor[run]());

        await vi.waitFor(() =>
          expect(gci.GciTsClearStackAsync).toHaveBeenCalledWith(sameObject(handle), 0x123n),
        );
        await vi.waitFor(() =>
          expect((gci as unknown as Record<string, Mock>).GciTsReleaseObjs).toHaveBeenCalledWith(
            handle,
            [0x123n, 0x456n],
          ),
        );
      },
    );

    it.each(COMMANDS)(
      '$label still offers the debugger on a soft break no Cancel of this run asked for',
      async ({ run }) => {
        setup();

        await executor[run]();

        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
          `GemStone error: ${BREAK.message}`,
          { modal: true },
          'Debug',
        );
      },
    );

    it('Execute It leaves no error mark on the selection once the user cancels it', async () => {
      setup();

      await cancelDuring(() => executor.executeIt());

      const dc = lastDiagCollection();
      expect(dc.set).not.toHaveBeenCalled();
      expect(dc.delete).toHaveBeenCalled();
    });
  });

  // ── Display It: select inserted result so backspace removes it ───
  //
  // After Display It, the inserted ` ${result}` text should be the editor's
  // active selection so that a single Backspace press (Smalltalk workspace
  // convention) deletes the result. The selection anchor is placed at the
  // end of the user code; the active position is past the inserted result.

  describe('displayIt result selection', () => {
    // These tests cover the classic "insert" mode, which is no longer the
    // default — opt in explicitly.
    beforeEach(() => {
      setDisplayItMode('insert');
    });

    it('selects the inserted result (including leading space)', async () => {
      printResultAs(gci, '42');

      const userCode = '3 + 4';
      const sel = new vscode.Selection(
        new vscode.Position(0, 0),
        new vscode.Position(0, userCode.length),
      );
      const editor = makeMutableEditor(userCode, sel);
      setActiveEditor(editor);

      await executor.displayIt();

      // Selection anchor stays at end of user code; active extends past " 42"
      expect(editor.selection.anchor.line).toBe(0);
      expect(editor.selection.anchor.character).toBe(userCode.length);
      expect(editor.selection.active.line).toBe(0);
      expect(editor.selection.active.character).toBe(userCode.length + ' 42'.length);

      // And the document was actually mutated to include the result
      expect(editor.document.getText()).toBe('3 + 4 42');
    });

    it('selection spans exactly the inserted text so backspace removes it cleanly', async () => {
      printResultAs(gci, "'hello'");

      const userCode = "'hi'";
      const editor = makeMutableEditor(userCode);
      setActiveEditor(editor);

      await executor.displayIt();

      // The text covered by the selection should be exactly ` ${result}`
      const doc = editor.document.getText();
      const startOff = editor.document.offsetAt(editor.selection.start);
      const endOff = editor.document.offsetAt(editor.selection.end);
      expect(doc.slice(startOff, endOff)).toBe(" 'hello'");
    });

    it('places selection correctly when user code is on a non-first line', async () => {
      printResultAs(gci, '7');

      const text = 'line0\n3 + 4\nline2';
      const sel = new vscode.Selection(new vscode.Position(1, 0), new vscode.Position(1, 5));
      const editor = makeMutableEditor(text, sel);
      // Real VSCode's getText(selection) returns only the selected substring
      editor.document.getText = vi.fn(() => '3 + 4');
      setActiveEditor(editor);

      await executor.displayIt();

      expect(editor.selection.anchor.line).toBe(1);
      expect(editor.selection.anchor.character).toBe(5);
      expect(editor.selection.active.line).toBe(1);
      expect(editor.selection.active.character).toBe(5 + ' 7'.length);
    });

    it('does not modify selection on Execute It (no result inserted)', async () => {
      const userCode = '3 + 4';
      const originalSel = new vscode.Selection(
        new vscode.Position(0, 0),
        new vscode.Position(0, userCode.length),
      );
      const editor = makeMutableEditor(userCode, originalSel);
      setActiveEditor(editor);

      await executor.executeIt();

      // Execute It must NOT touch the selection
      expect(editor.selection).toBe(originalSel);
      // And must not mutate the document
      expect(editor.document.getText()).toBe(userCode);
    });

    it('does not change selection when Display It fails with a compile error', async () => {
      (gci.GciTsNbExecute as Mock).mockReturnValue({
        success: false,
        err: { number: 1001, message: 'a CompileError occurred' },
      });

      const userCode = 'bad syntax';
      const originalSel = new vscode.Selection(
        new vscode.Position(0, 0),
        new vscode.Position(0, userCode.length),
      );
      const editor = makeMutableEditor(userCode, originalSel);
      setActiveEditor(editor);

      await executor.displayIt();

      expect(editor.selection).toBe(originalSel);
      expect(editor.document.getText()).toBe(userCode);
    });

    it('applies the result decoration to the inserted result range', async () => {
      printResultAs(gci, '42');

      const userCode = '3 + 4';
      const editor = makeMutableEditor(userCode);
      setActiveEditor(editor);

      await executor.displayIt();

      // setDecorations is called for: dim-on, dim-off, and result-decoration.
      // Find the call whose range covers exactly the inserted result string
      // (without the leading space — the decoration highlights the value).
      const calls = editor.setDecorations.mock.calls as [unknown, vscode.Range[]][];
      const decoCall = calls.find(
        ([, ranges]) =>
          ranges.length === 1 &&
          ranges[0].start.character === userCode.length + 1 &&
          ranges[0].end.character === userCode.length + 1 + '42'.length,
      );
      expect(decoCall).toBeDefined();
    });
  });

  // ── Display It: non-destructive overlay mode (default) ─────
  //
  // In overlay mode the result is shown as an after-line decoration and the
  // document is never modified. A hover exposes Copy and Expand actions.

  describe('displayIt overlay mode', () => {
    function mockResult(value: string): void {
      printResultAs(gci, value);
    }

    /** The decoration options passed to the last after-content setDecorations call. */
    function lastOverlayDecoration(
      editor: ReturnType<typeof makeEditor> | ReturnType<typeof makeMutableEditor>,
    ) {
      const calls = editor.setDecorations.mock.calls as [unknown, unknown[]][];
      const overlayCall = [...calls]
        .reverse()
        .find(
          ([, opts]) =>
            Array.isArray(opts) &&
            opts.length === 1 &&
            (opts[0] as { renderOptions?: { after?: { contentText?: string } } }).renderOptions
              ?.after?.contentText !== undefined,
        );
      return overlayCall?.[1][0] as
        | {
            range: vscode.Range;
            hoverMessage: { value: string; isTrusted?: boolean };
            renderOptions: { after: { contentText: string } };
          }
        | undefined;
    }

    it('does not modify the document', async () => {
      mockResult('42');
      const userCode = '3 + 4';
      const editor = makeMutableEditor(userCode);
      setActiveEditor(editor);

      await executor.displayIt();

      expect(editor.document.getText()).toBe(userCode);
    });

    it('does not insert text or move the selection', async () => {
      mockResult('42');
      const userCode = '3 + 4';
      const sel = new vscode.Selection(
        new vscode.Position(0, 0),
        new vscode.Position(0, userCode.length),
      );
      const editor = makeMutableEditor(userCode, sel);
      setActiveEditor(editor);

      await executor.displayIt();

      expect(editor.edit).not.toHaveBeenCalled();
      expect(editor.selection).toBe(sel);
    });

    it('renders the result as an after-content overlay decoration', async () => {
      mockResult('42');
      const editor = makeEditor('3 + 4');
      setActiveEditor(editor);

      await executor.displayIt();

      const deco = lastOverlayDecoration(editor);
      expect(deco).toBeDefined();
      expect(deco!.renderOptions.after.contentText).toContain('42');
    });

    it('flattens newlines and truncates long results in the inline preview', async () => {
      const long = 'line one\n' + 'x'.repeat(200);
      mockResult(long);
      const editor = makeEditor('aCollection');
      setActiveEditor(editor);

      await executor.displayIt();

      const text = lastOverlayDecoration(editor)!.renderOptions.after.contentText;
      expect(text).not.toContain('\n');
      expect(text).toContain('⏎');
      expect(text).toContain('…');
      expect(text.length).toBeLessThan(120);
    });

    it('attaches a trusted hover with Copy and Expand command links', async () => {
      mockResult("'the full value'");
      const editor = makeEditor("'x'");
      setActiveEditor(editor);

      await executor.displayIt();

      const hover = lastOverlayDecoration(editor)!.hoverMessage;
      expect(hover.isTrusted).toBe(true);
      expect(hover.value).toContain("'the full value'");
      expect(hover.value).toContain('command:gemstone.copyDisplayItResult');
      expect(hover.value).toContain('command:gemstone.outputDisplayItResult');
    });

    it('copyLastResult writes the full result to the clipboard', async () => {
      mockResult('a multi\nline\nresult');
      const editor = makeEditor('foo');
      setActiveEditor(editor);

      await executor.displayIt();
      await executor.copyLastResult();

      expect(vscode.env.clipboard.writeText).toHaveBeenCalledWith('a multi\nline\nresult');
    });

    it('outputLastResult sends the full result to the Output panel', async () => {
      mockResult('a multi\nline\nresult');
      const editor = makeEditor('foo');
      setActiveEditor(editor);

      await executor.displayIt();
      executor.outputLastResult();

      expect(appendTranscript).toHaveBeenCalledWith('a multi\nline\nresult');
      expect(showTranscript).toHaveBeenCalled();
    });

    it('copyLastResult is a no-op (no clipboard write) when there is no result yet', async () => {
      await executor.copyLastResult();
      expect(vscode.env.clipboard.writeText).not.toHaveBeenCalled();
    });

    it('activates the dismiss context while the overlay is shown', async () => {
      mockResult('42');
      const editor = makeEditor('3 + 4');
      setActiveEditor(editor);

      await executor.displayIt();

      expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
        'setContext',
        'gemstone.displayResultVisible',
        true,
      );
    });

    it('dismissDisplayResult clears the overlay and context without editing the document', async () => {
      mockResult('42');
      const editor = makeMutableEditor('3 + 4');
      setActiveEditor(editor);

      await executor.displayIt();
      editor.setDecorations.mockClear();
      (vscode.commands.executeCommand as Mock).mockClear();

      executor.dismissDisplayResult();

      // Overlay decoration cleared (last setDecorations call passes an empty array)
      const lastDeco = editor.setDecorations.mock.calls.at(-1);
      expect(lastDeco?.[1]).toEqual([]);
      // Context released
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
        'setContext',
        'gemstone.displayResultVisible',
        false,
      );
      // Document untouched
      expect(editor.edit).not.toHaveBeenCalled();
      expect(editor.document.getText()).toBe('3 + 4');
    });

    it('expandResultInPlace inserts the FULL result (not the preview) and clears the overlay', async () => {
      // Multi-line result: the inline preview is flattened, but the in-place
      // expansion must insert the real multi-line value.
      const full = 'a\nb\nc';
      mockResult(full);
      const userCode = '3 + 4';
      const editor = makeMutableEditor(userCode);
      setActiveEditor(editor);

      await executor.displayIt();
      await executor.expandResultInPlace();

      expect(editor.document.getText()).toBe('3 + 4 a\nb\nc');
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
        'setContext',
        'gemstone.displayResultVisible',
        false,
      );
    });

    it('expandResultInPlace is a no-op when no overlay is showing', async () => {
      const editor = makeMutableEditor('3 + 4');
      setActiveEditor(editor);

      await executor.expandResultInPlace();

      expect(editor.edit).not.toHaveBeenCalled();
      expect(editor.document.getText()).toBe('3 + 4');
    });

    it('releases the dismiss context even if clearing the decoration throws (closed editor)', async () => {
      mockResult('42');
      const editor = makeEditor('3 + 4');
      setActiveEditor(editor);

      await executor.displayIt();

      // Simulate the overlay editor having been disposed (e.g. its file was
      // closed): setDecorations now throws when we try to clear the overlay.
      editor.setDecorations.mockImplementation(() => {
        throw new Error('TextEditor disposed');
      });
      (vscode.commands.executeCommand as Mock).mockClear();

      // Must not propagate the error...
      expect(() => executor.dismissDisplayResult()).not.toThrow();
      // ...and must still release the context key.
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
        'setContext',
        'gemstone.displayResultVisible',
        false,
      );
    });

    it('anchors the overlay on the selection end when code is on a non-first line', async () => {
      mockResult('7');
      const text = 'line0\n3 + 4\nline2';
      const sel = new vscode.Selection(new vscode.Position(1, 0), new vscode.Position(1, 5));
      const editor = makeMutableEditor(text, sel);
      // Real VSCode's getText(selection) returns only the selected substring
      editor.document.getText = vi.fn(() => '3 + 4');
      setActiveEditor(editor);

      await executor.displayIt();

      const deco = lastOverlayDecoration(editor);
      expect(deco).toBeDefined();
      // Anchored on the last character of the selection: line 1, chars 4–5
      expect(deco!.range.start.line).toBe(1);
      expect(deco!.range.start.character).toBe(4);
      expect(deco!.range.end.line).toBe(1);
      expect(deco!.range.end.character).toBe(5);
      expect(deco!.renderOptions.after.contentText).toContain('7');
    });

    it('shows no overlay and never activates the context on a compile error', async () => {
      (gci.GciTsNbExecute as Mock).mockReturnValue({
        success: false,
        err: { number: 1001, message: 'a CompileError occurred' },
      });
      const editor = makeMutableEditor('bad syntax');
      setActiveEditor(editor);

      await executor.displayIt();

      // No after-content overlay decoration was rendered
      expect(lastOverlayDecoration(editor)).toBeUndefined();
      // The dismiss context was never turned on, so Backspace/Enter/Ctrl+Z
      // are not hijacked after a failed Display It
      expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith(
        'setContext',
        'gemstone.displayResultVisible',
        true,
      );
      // And nothing was inserted into the document
      expect(editor.document.getText()).toBe('bad syntax');
    });
  });

  // ── Code selection handling (mode-independent) ────────────
  //
  // Selecting nothing executes/displays the whole current line; selecting
  // text executes/displays only that text. This happens upstream of the
  // display branch, so it must hold in both overlay and insert mode.

  describe('code selection handling', () => {
    for (const mode of ['overlay', 'insert'] as const) {
      describe(`${mode} mode`, () => {
        beforeEach(() => {
          setDisplayItMode(mode);
          printResultAs(gci, '42');
        });

        it('executes the whole current line when the selection is empty', async () => {
          const text = 'line0\n3 + 4\nline2';
          // Collapsed (empty) caret on line 1
          const caret = new vscode.Selection(new vscode.Position(1, 2), new vscode.Position(1, 2));
          const editor = makeMutableEditor(text, caret);
          setActiveEditor(editor);

          await executor.displayIt();

          // getText was asked for the full line range, not the empty caret
          const arg = (editor.document.getText as Mock).mock.calls[0][0];
          expect(arg.start.line).toBe(1);
          expect(arg.start.character).toBe(0);
          expect(arg.end.line).toBe(1);
          expect(arg.end.character).toBe('3 + 4'.length);
        });

        it('executes only the selected text when a selection is present', async () => {
          const text = 'line0\n3 + 4\nline2';
          const sel = new vscode.Selection(new vscode.Position(1, 0), new vscode.Position(1, 5));
          const editor = makeMutableEditor(text, sel);
          setActiveEditor(editor);

          await executor.displayIt();

          // getText was called with the exact selection (not the whole document)
          const arg = (editor.document.getText as Mock).mock.calls[0][0];
          expect(arg).toBe(sel);
        });
      });
    }
  });

  // ── Execution busy-state indicators ───────────────────────

  describe('execution busy-state indicators', () => {
    // The keys stay bound while a run goes on, so a second press reaches this
    // rather than whatever VS Code binds to the same keys.
    it.each(['executeIt', 'displayIt', 'inspectIt'] as const)(
      '%s on a session still running one offers to stop that run, and starts nothing',
      async (command) => {
        setActiveEditor(makeEditor('3 + 4'));
        const notice = vi.fn();
        setRunInProgressHandler(notice);
        gci.GciTsNbPoll.mockReturnValue({ result: 0, err: { number: 0 } });
        const first = executor.executeIt();

        await executor[command]();

        expect(gci.GciTsNbExecute).toHaveBeenCalledOnce();
        expect(notice).toHaveBeenCalledWith(session);
        gci.GciTsNbPoll.mockReturnValue({ result: 1, err: { number: 0 } });
        printResultAs(gci, '7');
        await first;
      },
    );

    it.each(['executeIt', 'displayIt', 'inspectIt'] as const)(
      '%s starts nothing while an Execute It waits on its error prompt, saying so without offering Stop',
      async (command) => {
        setActiveEditor(makeEditor('3 + 4'));
        const notice = vi.fn();
        setRunInProgressHandler(notice);
        const prompt = holdErrorPromptOpen(gci);
        const first = executor.executeIt();
        await vi.waitFor(() => expect(vscode.window.showErrorMessage).toHaveBeenCalled());

        await executor[command]();

        expect(gci.GciTsNbExecute).toHaveBeenCalledOnce();
        expect(notice).not.toHaveBeenCalled();
        expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
          expect.stringContaining('has not finished yet'),
        );
        prompt.close();
        await first;
      },
    );

    it('Inspect It shows no error when GemStone refuses its start because the session is busy', async () => {
      gci.GciTsNbExecute.mockReturnValue({
        success: false,
        err: { number: 2203, message: 'operation in progress' },
      });
      setActiveEditor(makeEditor('3 + 4'));

      await executor.inspectIt();

      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    });

    it('Inspect Expression starts nothing while an Execute It waits on its error prompt', async () => {
      setActiveEditor(makeEditor('3 + 4'));
      const prompt = holdErrorPromptOpen(gci);
      const executeIt = executor.executeIt();
      await vi.waitFor(() => expect(vscode.window.showErrorMessage).toHaveBeenCalled());

      await executor.inspectExpression('3 + 4', 'sum');

      expect(gci.GciTsNbExecute).toHaveBeenCalledOnce();
      prompt.close();
      await executeIt;
    });

    it('sets gemstone.executing context to true on start and false on finish', async () => {
      const editor = makeEditor('3 + 4');
      setActiveEditor(editor);

      await executor.executeIt();

      const calls = vi
        .mocked(vscode.commands.executeCommand)
        .mock.calls.filter(([cmd]) => cmd === 'setContext');
      // First call: set to true, last call: set to false
      expect(calls.length).toBeGreaterThanOrEqual(2);
      expect(calls[0]).toEqual(['setContext', 'gemstone.executing', true]);
      expect(calls[calls.length - 1]).toEqual(['setContext', 'gemstone.executing', false]);
    });

    it.each(['executeIt', 'displayIt', 'inspectIt'] as const)(
      '%s after the gem serviced an abort runs nothing and leaves the session free for the next run',
      async (command) => {
        setActiveEditor(makeEditor('3 + 4'));
        gci.executeAndFetchString.mockImplementationOnce(() => {
          throw GciLibraryError.fromGciError({ number: 3007, message: 'TransactionBacklog' });
        });

        await executor[command]();

        expect(gci.GciTsNbExecute).not.toHaveBeenCalled();
        const contexts = vi
          .mocked(vscode.commands.executeCommand)
          .mock.calls.filter(([cmd]) => cmd === 'setContext');
        expect(contexts.at(-1)).toEqual(['setContext', 'gemstone.executing', false]);
      },
    );

    it.each([
      [
        'when Transcript streaming starts',
        () => {
          gci.executeAndFetchString.mockImplementationOnce(() => {
            throw GciLibraryError.fromGciError({ number: 3007, message: 'TransactionBacklog' });
          });
        },
      ],
      [
        'when the run starts',
        () => {
          (gci.GciTsNbExecute as Mock).mockReturnValueOnce({
            success: false,
            err: { number: 3008, message: 'LostOtRoot' },
          });
        },
      ],
    ])(
      'tells the user to run again, with no error mark on the code, when the gem aborted the session %s',
      async (_where, abortReported) => {
        setActiveEditor(makeEditor('3 + 4'));
        abortReported();

        await executor.executeIt();

        expect(lastDiagCollection().set).not.toHaveBeenCalled();
        expect(vscode.window.showErrorMessage).toHaveBeenCalledExactlyOnceWith(
          expect.stringMatching(/did not run, so try it again/),
        );
      },
    );

    it('shows status bar spinner during execution', async () => {
      const editor = makeEditor('3 + 4');
      setActiveEditor(editor);

      const statusBar = vi.mocked(vscode.window.createStatusBarItem).mock.results[0].value;

      await executor.executeIt();

      expect(statusBar.show).toHaveBeenCalled();
      expect(statusBar.hide).toHaveBeenCalled();
    });

    it('applies dim decoration to selection during execution', async () => {
      const editor = makeEditor('3 + 4');
      setActiveEditor(editor);

      await executor.executeIt();

      // setDecorations is called at least twice: once to dim, once to clear
      const calls = editor.setDecorations.mock.calls;
      expect(calls.length).toBeGreaterThanOrEqual(2);
      // First call applies the executing decoration (non-empty ranges)
      expect(calls[0][1].length).toBe(1);
      // A later call clears it (empty array)
      const clearCall = (calls as [unknown, unknown[]][]).find(
        (c) => (c[1].length === 0 && c[0] !== calls[calls.length - 1][0]) || c[1].length === 0,
      );
      expect(clearCall).toBeDefined();
    });

    it('clears dim decoration and context even when execution errors', async () => {
      (gci.GciTsNbResult as Mock).mockReturnValue({
        result: 0x01n,
        err: {
          number: 2003,
          message: 'a UndefinedObject does not understand #foo',
          context: OOP_NIL,
        },
      });

      const editor = makeEditor('nil foo');
      setActiveEditor(editor);

      await executor.executeIt();

      // Context should be reset to false
      const setCalls = vi
        .mocked(vscode.commands.executeCommand)
        .mock.calls.filter(([cmd]) => cmd === 'setContext');
      const lastCall = setCalls[setCalls.length - 1];
      expect(lastCall).toEqual(['setContext', 'gemstone.executing', false]);

      // Dim decoration should be cleared
      const clearCall = (editor.setDecorations.mock.calls as [unknown, unknown[]][]).find(
        (c) => c[1].length === 0,
      );
      expect(clearCall).toBeDefined();
    });

    it('sets context for inspectIt and clears on completion', async () => {
      const editor = makeEditor('3 + 4');
      setActiveEditor(editor);

      await executor.inspectIt();

      const calls = vi
        .mocked(vscode.commands.executeCommand)
        .mock.calls.filter(([cmd]) => cmd === 'setContext');
      expect(calls[0]).toEqual(['setContext', 'gemstone.executing', true]);
      expect(calls[calls.length - 1]).toEqual(['setContext', 'gemstone.executing', false]);
    });

    // `auto`, because the tabbed Inspector is the default even where the
    // Enhanced one is installed — reaching it is a deliberate preference.
    it('opens the result in an enhanced inspector on auto when the session has one', async () => {
      __setConfig('gemstone', 'inspector.preferred', 'auto');
      session.enhancedInspectorAvailable = true;
      const editor = makeEditor('3 + 4');
      setActiveEditor(editor);

      await executor.inspectIt();

      expect(EnhancedInspector.create).toHaveBeenCalledWith(session, 200n, '3 + 4');
      expect(BasicInspector.create).not.toHaveBeenCalled();
    });

    it('opens the result in the basic tabbed Inspector when the session has no enhanced inspector', async () => {
      session.enhancedInspectorAvailable = false;
      const editor = makeEditor('3 + 4');
      setActiveEditor(editor);

      await executor.inspectIt();

      expect(BasicInspector.create).toHaveBeenCalledWith(session, 200n, '3 + 4');
      expect(EnhancedInspector.create).not.toHaveBeenCalled();
    });

    // The dim decoration is applied before setExecuting(true) so that if anything
    // between decoration and the try block throws, the session is not left stuck.
    it('applies dim decoration before setting gemstone.executing context (executeIt)', async () => {
      const callOrder: string[] = [];
      const editor = makeEditor('3 + 4');
      (editor.setDecorations as ReturnType<typeof vi.fn>).mockImplementation(
        (_type: unknown, ranges: unknown[]) => {
          if (ranges.length > 0) callOrder.push('decoration:apply');
        },
      );
      vi.mocked(vscode.commands.executeCommand).mockImplementation(
        async (cmd: string, ...args: unknown[]) => {
          if (cmd === 'setContext' && args[0] === 'gemstone.executing' && args[1] === true) {
            callOrder.push('executing:true');
          }
          return undefined;
        },
      );
      setActiveEditor(editor);

      await executor.executeIt();

      expect(callOrder.indexOf('decoration:apply')).toBeLessThan(
        callOrder.indexOf('executing:true'),
      );
    });

    it('applies dim decoration before setting gemstone.executing context (inspectIt)', async () => {
      const callOrder: string[] = [];
      const editor = makeEditor('3 + 4');
      (editor.setDecorations as ReturnType<typeof vi.fn>).mockImplementation(
        (_type: unknown, ranges: unknown[]) => {
          if (ranges.length > 0) callOrder.push('decoration:apply');
        },
      );
      vi.mocked(vscode.commands.executeCommand).mockImplementation(
        async (cmd: string, ...args: unknown[]) => {
          if (cmd === 'setContext' && args[0] === 'gemstone.executing' && args[1] === true) {
            callOrder.push('executing:true');
          }
          return undefined;
        },
      );
      setActiveEditor(editor);

      await executor.inspectIt();

      expect(callOrder.indexOf('decoration:apply')).toBeLessThan(
        callOrder.indexOf('executing:true'),
      );
    });

    it('does not set gemstone.executing when the Utf8 class oop cannot be resolved (executeIt)', async () => {
      (gci.utf8ClassOop as Mock).mockImplementation(() => {
        throw new Error('cannot resolve Utf8');
      });

      const editor = makeEditor('3 + 4');
      setActiveEditor(editor);

      await expect(executor.executeIt()).rejects.toThrow('cannot resolve Utf8');

      const setCalls = vi
        .mocked(vscode.commands.executeCommand)
        .mock.calls.filter(([cmd, key]) => cmd === 'setContext' && key === 'gemstone.executing');
      expect(setCalls.some(([, , value]) => value === true)).toBe(false);
    });

    it('does not set gemstone.executing when the Utf8 class oop cannot be resolved (inspectIt)', async () => {
      (gci.utf8ClassOop as Mock).mockImplementation(() => {
        throw new Error('cannot resolve Utf8');
      });

      const editor = makeEditor('3 + 4');
      setActiveEditor(editor);

      await expect(executor.inspectIt()).rejects.toThrow('cannot resolve Utf8');

      const setCalls = vi
        .mocked(vscode.commands.executeCommand)
        .mock.calls.filter(([cmd, key]) => cmd === 'setContext' && key === 'gemstone.executing');
      expect(setCalls.some(([, , value]) => value === true)).toBe(false);
    });

    it('clears gemstone.executing after a GciTsNbExecute start failure (executeIt)', async () => {
      (gci.GciTsNbExecute as Mock).mockReturnValue({
        success: false,
        err: { number: 1001, message: 'a CompileError occurred (error 1001), expected expression' },
      });

      const editor = makeEditor('bad syntax');
      setActiveEditor(editor);

      await executor.executeIt();

      const setCalls = vi
        .mocked(vscode.commands.executeCommand)
        .mock.calls.filter(([cmd, key]) => cmd === 'setContext' && key === 'gemstone.executing');
      expect(setCalls.length).toBeGreaterThanOrEqual(2);
      expect(setCalls[setCalls.length - 1][2]).toBe(false);
    });

    it('clears gemstone.executing after a GciTsNbExecute start failure (inspectIt)', async () => {
      (gci.GciTsNbExecute as Mock).mockReturnValue({
        success: false,
        err: { number: 1001, message: 'Execution failed to start' },
      });

      const editor = makeEditor('bad syntax');
      setActiveEditor(editor);

      await executor.inspectIt();

      const setCalls = vi
        .mocked(vscode.commands.executeCommand)
        .mock.calls.filter(([cmd, key]) => cmd === 'setContext' && key === 'gemstone.executing');
      expect(setCalls.length).toBeGreaterThanOrEqual(2);
      expect(setCalls[setCalls.length - 1][2]).toBe(false);
    });
  });

  // ── Debuggable error dialog must be modal ──────────────────
  //
  // When execution raises a DebuggableError, we prompt the user with a
  // "Debug" choice. That prompt MUST be modal — a non-modal
  // toast would be easy to miss and would let the stalled GemStone process
  // linger unnoticed. These tests guard the `{ modal: true }` option.

  describe('debuggable error dialog is modal', () => {
    function debuggableGci() {
      // Non-nil context (≠ OOP_NIL) makes fetchResultOop throw a DebuggableError.
      return makeGci({
        GciTsNbResult: vi.fn(() => ({
          result: 0x01n,
          err: {
            number: 2003,
            message: 'a UndefinedObject does not understand #foo',
            context: 0x123n,
          },
        })),
      });
    }

    /** The options object passed as the 2nd arg of the most recent showErrorMessage call. */
    function lastErrorMessageOptions() {
      const calls = vi.mocked(vscode.window.showErrorMessage).mock.calls;
      return calls[calls.length - 1][1] as { modal?: boolean } | undefined;
    }

    it('shows a modal dialog when Execute It raises a DebuggableError', async () => {
      gci = debuggableGci();
      session = makeSession(gci, handle);
      executor = executorWith(makeSessionManager(session), NO_CONDITIONS);

      const editor = makeEditor('nil foo');
      setActiveEditor(editor);

      await executor.executeIt();

      expect(vscode.window.showErrorMessage).toHaveBeenCalled();
      expect(lastErrorMessageOptions()).toEqual({ modal: true });
    });

    it('offers Debug in the modal dialog on Execute It', async () => {
      gci = debuggableGci();
      session = makeSession(gci, handle);
      executor = executorWith(makeSessionManager(session), NO_CONDITIONS);

      const editor = makeEditor('nil foo');
      setActiveEditor(editor);

      await executor.executeIt();

      const calls = vi.mocked(vscode.window.showErrorMessage).mock.calls;
      const lastCall = calls[calls.length - 1];
      expect(lastCall.slice(2)).toEqual(['Debug']);
    });

    it('shows a modal dialog when Inspect It raises a DebuggableError', async () => {
      gci = debuggableGci();
      session = makeSession(gci, handle);
      executor = executorWith(makeSessionManager(session), NO_CONDITIONS);

      const editor = makeEditor('nil foo');
      setActiveEditor(editor);

      await executor.inspectIt();

      expect(vscode.window.showErrorMessage).toHaveBeenCalled();
      expect(lastErrorMessageOptions()).toEqual({ modal: true });
    });

    it('offers Debug in the modal dialog on Inspect It', async () => {
      gci = debuggableGci();
      session = makeSession(gci, handle);
      executor = executorWith(makeSessionManager(session), NO_CONDITIONS);

      const editor = makeEditor('nil foo');
      setActiveEditor(editor);

      await executor.inspectIt();

      const calls = vi.mocked(vscode.window.showErrorMessage).mock.calls;
      const lastCall = calls[calls.length - 1];
      expect(lastCall.slice(2)).toEqual(['Debug']);
    });
  });

  // ── What "Debug" opens ────
  //
  // The notifier offers one debugger: the GemStone Debugger panel, which then
  // owns the suspended GsProcess. The DAP debugger stays registered, but with
  // nothing to supply its `sessionId`/`gsProcess` attach attributes it is
  // dormant rather than a second way in -- the notifier was its only caller, and
  // never starts it now. Dismissing the dialog must open nothing and must clear
  // the stalled GsProcess.

  describe('opens the GemStone Debugger on Debug', () => {
    function debuggableGci() {
      return makeGci({
        GciTsNbResult: vi.fn(() => ({
          result: 0x01n,
          err: {
            number: 2003,
            message: 'a UndefinedObject does not understand #foo',
            context: 0x123n,
          },
        })),
      });
    }

    function setup() {
      gci = debuggableGci();
      session = makeSession(gci, handle);
      executor = executorWith(makeSessionManager(session), NO_CONDITIONS);
      const editor = makeEditor('nil foo');
      setActiveEditor(editor);
    }

    function revealedView(): boolean {
      return vi
        .mocked(vscode.commands.executeCommand)
        .mock.calls.some(([cmd]) => cmd === 'workbench.view.debug');
    }

    it('does not start debugging, and clears the stack, when the dialog is dismissed', async () => {
      vi.mocked(vscode.window.showErrorMessage).mockResolvedValue(undefined);
      setup();

      await executor.executeIt();

      expect(DebuggerPanel.create).not.toHaveBeenCalled();
      expect(vscode.debug.startDebugging).not.toHaveBeenCalled();
      expect(revealedView()).toBe(false);
      // The stalled GsProcess must be released so it does not linger.
      expect(gci.GciTsClearStackAsync).toHaveBeenCalledWith(sameObject(handle), 0x123n);
      // Once any run holding the session ends: GemStone would refuse the clear.
      expect(clearInBackground).toHaveBeenCalledWith(session, 0x123n, expect.any(Function), [], {
        waitForRun: true,
      });
    });

    it('ends Transcript forwarding before clearing the dismissed run, and shows what its clean-up wrote', async () => {
      // On 3.7.5 a clean-up that writes to the Transcript while forwarding is on
      // stops at that write.
      vi.mocked(vscode.window.showErrorMessage).mockResolvedValue(undefined);
      setup();
      let finish: (v: unknown) => void = () => {};
      const order: string[] = [];
      (gci.GciTsClearStackAsync as Mock).mockImplementationOnce(() => {
        order.push('clear');
        return new Promise((resolve) => (finish = resolve));
      });
      (gci.executeAndFetchString as Mock).mockImplementation((_h: unknown, code: string) => {
        if (code.includes('jasperEndClientForwarderMode')) order.push('end');
        if (code.includes('jasperDrain')) order.push('drain');
        return '';
      });

      await executor.executeIt();
      expect(order.slice(order.indexOf('clear') - 1)).toEqual(['end', 'clear']);

      finish({ success: true, err: { number: 0 } });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(order.at(-1)).toBe('drain');
    });

    it('opens the GemStone Debugger panel (and not the DAP debugger) when the user clicks Debug', async () => {
      vi.mocked(vscode.window.showErrorMessage).mockResolvedValue('Debug' as never);
      setup();

      await executor.executeIt();

      // The webview debugger owns the gsProcess for this error. Execute It is
      // intentionally silent, so no completion callback is passed.
      expect(DebuggerPanel.create).toHaveBeenCalledWith(
        session,
        0x123n,
        expect.any(String),
        undefined,
      );
      // The DAP path must not run, and the stack must NOT be cleared — the
      // panel now owns the suspended process.
      expect(vscode.debug.startDebugging).not.toHaveBeenCalled();
      expect(revealedView()).toBe(false);
      expect(gci.GciTsClearStackAsync).not.toHaveBeenCalled();
    });

    it('passes a completion callback to the GemStone Debugger for a halted Display It', async () => {
      vi.mocked(vscode.window.showErrorMessage).mockResolvedValue('Debug' as never);
      setup();

      await executor.displayIt();

      // Display It → on Resume/step-to-completion the result is rendered back in
      // the workspace, so a completion callback IS provided.
      expect(DebuggerPanel.create).toHaveBeenCalledWith(
        session,
        0x123n,
        expect.any(String),
        expect.any(Function),
      );
    });

    it('the Display It completion callback renders the result back in the workspace, refocusing the editor', async () => {
      vi.mocked(vscode.window.showErrorMessage).mockResolvedValue('Debug' as never);
      setup();
      await executor.displayIt();

      // Invoke the captured callback exactly as the panel would on Resume/step-
      // to-completion. Rendering is deferred to the next tick (after the panel
      // disposes) and the editor is refocused first so the result's
      // Backspace/Enter keybindings (editorTextFocus) work.
      const onComplete = vi.mocked(DebuggerPanel.create).mock.calls.at(-1)![3] as (
        oop: bigint,
      ) => void;
      const editor = vscode.window.activeTextEditor as unknown as {
        setDecorations: ReturnType<typeof vi.fn>;
      };
      editor.setDecorations.mockClear();
      printResultAs(gci, '42');
      // showTextDocument resolves with the same editor (as it would for the same doc).
      vi.mocked(vscode.window.showTextDocument).mockResolvedValue(
        editor as unknown as vscode.TextEditor,
      );

      vi.useFakeTimers();
      try {
        onComplete(0x222n);
        await vi.runAllTimersAsync();
      } finally {
        vi.useRealTimers();
      }

      expect(vscode.window.showTextDocument).toHaveBeenCalled(); // editor refocused
      expect(editor.setDecorations).toHaveBeenCalled(); // result rendered into the workspace
    });

    it('prints a Display It result reached through the debugger at the same cap', async () => {
      vi.mocked(vscode.window.showErrorMessage).mockResolvedValue('Debug' as never);
      setup();
      await executor.displayIt();
      const onComplete = vi.mocked(DebuggerPanel.create).mock.calls.at(-1)![3] as (
        oop: bigint,
      ) => void;
      printResultAs(gci, '7');
      (gci.executeAndFetchString as Mock).mockClear();

      vi.useFakeTimers();
      try {
        onComplete(0x222n);
        await vi.runAllTimersAsync();
      } finally {
        vi.useRealTimers();
      }

      expect(evaluated(gci).filter((c) => c.includes('_objectForOop: 546'))).toEqual([
        resultPrintExpr('(Object _objectForOop: 546)'),
      ]);
    });
  });

  // ── Result polling: GciTsNbPoll (3.7+) vs GciTsSocket fallback (3.6.2) ──

  describe('result polling fallback for GemStone 3.6.2', () => {
    it('uses GciTsNbPoll when it is available (3.7+)', async () => {
      const editor = makeEditor('3 + 4');
      setActiveEditor(editor);

      await executor.executeIt();

      expect(gci.GciTsNbPoll).toHaveBeenCalled();
      expect(gci.GciTsSocket).not.toHaveBeenCalled();
      expect(pollReadable).not.toHaveBeenCalled();
    });

    it('falls back to GciTsSocket + native poll when GciTsNbPoll is absent (3.6.2)', async () => {
      const gci = makeGci({ isAvailable: (name: string) => name !== 'GciTsNbPoll' });
      const handle = {};
      const session = makeSession(gci, handle);
      const executor = executorWith(makeSessionManager(session), NO_CONDITIONS);

      const editor = makeEditor('3 + 4');
      setActiveEditor(editor);

      await executor.executeIt();

      // Did not call the missing 3.7+ function...
      expect(gci.GciTsNbPoll).not.toHaveBeenCalled();
      // ...and instead polled the session socket fd.
      expect(gci.GciTsSocket).toHaveBeenCalledWith(sameObject(handle));
      expect(pollReadable).toHaveBeenCalledWith(7, 0);
      // Execution still completed (result fetched).
      expect(gci.GciTsNbResult).toHaveBeenCalled();
    });

    it('reports an error when the session socket cannot be obtained on 3.6.2', async () => {
      const gci = makeGci({
        isAvailable: (name: string) => name !== 'GciTsNbPoll',
        GciTsSocket: vi.fn(() => ({
          fd: -1,
          err: { number: 4100, message: 'no socket' },
        })),
      });
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), NO_CONDITIONS);

      const editor = makeEditor('3 + 4');
      setActiveEditor(editor);

      await executor.executeIt();

      expect(pollReadable).not.toHaveBeenCalled();
      const dc = lastDiagCollection();
      expect(dc.set).toHaveBeenCalled();
      const [, diags] = dc.set.mock.calls[0];
      expect(diags[0].message).toContain('no socket');
    });
  });
  describe('executeWithDebugger', () => {
    // The debug-execution primitive a SUnit test run borrows: no editor, no
    // result rendering — just "run this with the debugger enabled and tell me
    // whether it raised".
    it('runs the code with the debugger enabled and answers that it did not raise', async () => {
      const gci = makeGci();
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), NO_CONDITIONS);

      const outcome = await executor.executeWithDebugger(session, '3 + 4', 'MyTest>>testAdd');

      expect(outcome).toEqual({ raised: false });
      const flags = (gci.GciTsNbExecute as Mock).mock.calls[0][5] as number;
      expect(flags & GCI_PERFORM_FLAG_ENABLE_DEBUG).toBe(GCI_PERFORM_FLAG_ENABLE_DEBUG);
      expect((gci.GciTsNbExecute as Mock).mock.calls[0][1]).toBe('3 + 4');
    });

    it('starts clientForwarder mode for the exact code it runs, and ends it after', async () => {
      const gci = makeGci();
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), NO_CONDITIONS);

      await executor.executeWithDebugger(session, "MyTest debug: #'testAdd'", 'MyTest>>testAdd');

      const sinkCalls = (gci.executeAndFetchString as Mock).mock.calls
        .map((c) => c[1] as string)
        .filter((code) => code.includes('ClientForwarderMode'));
      expect(sinkCalls).toHaveLength(2);
      expect(sinkCalls[0]).toContain(
        "jasperStartClientForwarderModeFor: 'MyTest debug: #''testAdd'''",
      );
      expect(sinkCalls[1]).toContain('jasperEndClientForwarderMode');
    });

    it('ends clientForwarder mode once a stopped call is collected', async () => {
      const gci = makeGci();
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), NO_CONDITIONS);
      await executor.executeWithDebugger(session, '3 + 4', 'MyTest>>testAdd');
      const opts = vi.mocked(pollNbToCompletion).mock.lastCall![2] as NbRunOptions;
      (gci.executeAndFetchString as Mock).mockClear();

      opts.onAbandonedCollected!();

      const sent = (gci.executeAndFetchString as Mock).mock.calls.map((c) => c[1] as string);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain('jasperEndClientForwarderMode');
    });

    it('needs no active editor — a test is debugged from a row, not from text', async () => {
      setActiveEditor(undefined);
      const session = makeSession();
      const executor = executorWith(makeSessionManager(session), NO_CONDITIONS);

      await expect(
        executor.executeWithDebugger(session, '3 + 4', 'MyTest>>testAdd'),
      ).resolves.toEqual({ raised: false });
    });

    it('offers the suspended process to a debugger and reports that it raised', async () => {
      const gci = makeGci({
        GciTsNbResult: vi.fn(() => ({
          result: 0n,
          err: { number: 2010, message: 'doesNotUnderstand: #foo', context: 999n },
        })),
      });
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), NO_CONDITIONS);

      const outcome = await executor.executeWithDebugger(session, '3 + 4', 'MyTest>>testAdd');

      expect(outcome).toEqual({ raised: true, message: 'doesNotUnderstand: #foo' });
      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining('doesNotUnderstand: #foo'),
        { modal: true },
        'Debug',
      );
    });

    it('opens the debugger at once, without asking, for a caller that was asked to debug', async () => {
      const gci = makeGci({
        GciTsNbResult: vi.fn(() => ({
          result: 0n,
          err: { number: 2010, message: 'doesNotUnderstand: #foo', context: 999n },
        })),
      });
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), NO_CONDITIONS);

      const outcome = await executor.executeWithDebugger(session, '3 + 4', 'MyTest>>testAdd', {
        askFirst: false,
      });

      expect(outcome).toEqual({ raised: true, message: 'doesNotUnderstand: #foo' });
      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
      expect(DebuggerPanel.create).toHaveBeenCalledWith(
        session,
        999n,
        'MyTest>>testAdd — doesNotUnderstand: #foo',
        undefined,
      );
    });

    /** A run whose gem answers with a Break, after the user pressed Cancel when `cancel` is set. */
    function breakingSession(cancel: boolean) {
      const gci = makeGci({
        GciTsBreak: vi.fn(() => ({ success: true, err: { number: 0 } })),
        GciTsNbResult: vi.fn(() => {
          if (cancel) cancelRunOn(session);
          return {
            result: 0n,
            err: { number: 6003, message: 'A soft break was received.', context: 999n },
          };
        }),
      });
      const session = makeSession(gci);
      return { session, executor: executorWith(makeSessionManager(session), NO_CONDITIONS) };
    }

    it("reports a Break answering the user's Cancel as cancelled, without opening a debugger", async () => {
      // It says nothing about the code, so it must not be offered to a debugger
      // or reported as a raise.
      const { session, executor } = breakingSession(true);

      const outcome = await executor.executeWithDebugger(session, '3 + 4', 'MyTest>>testSlow');

      expect(outcome).toEqual({ raised: false, cancelled: true });
      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    });

    it('offers the debugger on a soft break no Cancel of this run asked for', async () => {
      const { session, executor } = breakingSession(false);

      const outcome = await executor.executeWithDebugger(session, '3 + 4', 'MyTest>>testBreak');

      expect(outcome).toEqual({ raised: true, message: 'A soft break was received.' });
      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining('A soft break was received.'),
        { modal: true },
        'Debug',
      );
    });

    it('releases the session lock so the next test can run', async () => {
      const gci = makeGci();
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), NO_CONDITIONS);

      await executor.executeWithDebugger(session, '3 + 4', 'MyTest>>testAdd');
      await executor.executeWithDebugger(session, '3 + 4', 'MyTest>>testRemove');

      expect(gci.GciTsNbExecute.mock.calls).toHaveLength(2);
    });

    it('refuses to start on a session that is already executing, with the Stop notice', async () => {
      const gci = makeGci();
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), NO_CONDITIONS);
      const notice = vi.fn();
      setRunInProgressHandler(notice);
      // Hold the first execution open so the session is genuinely busy.
      gci.GciTsNbPoll.mockReturnValue({ result: 0, err: { number: 0 } });
      const pending = executor.executeWithDebugger(session, '3 + 4', 'MyTest>>testAdd');

      const second = executor.executeWithDebugger(session, '3 + 4', 'MyTest>>testRemove');

      await expect(second).rejects.toBeInstanceOf(NbSessionBusyError);
      expect(notice).toHaveBeenCalledWith(session);
      expect(gci.GciTsNbExecute).toHaveBeenCalledOnce();
      // Let it finish: a poll loop still spinning at the end of this test would
      // be drained by whichever fake-timer test runs next.
      gci.GciTsNbPoll.mockReturnValue({ result: 1, err: { number: 0 } });
      await pending;
    });

    it('refuses to start while an Execute It waits on its error prompt', async () => {
      setActiveEditor(makeEditor('3 + 4'));
      const prompt = holdErrorPromptOpen(gci);
      const executeIt = executor.executeIt();
      await vi.waitFor(() => expect(vscode.window.showErrorMessage).toHaveBeenCalled());

      const run = executor.executeWithDebugger(session, '3 + 4', 'MyTest>>testAdd');

      await expect(run).rejects.toBeInstanceOf(NbSessionBusyError);
      expect(gci.GciTsNbExecute).toHaveBeenCalledOnce();
      expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
        expect.stringContaining('has not finished yet'),
      );
      prompt.close();
      await executeIt;
    });

    it('reports a start GemStone refuses as busy as a refusal, not an error', async () => {
      gci.GciTsNbExecute.mockReturnValue({
        success: false,
        err: { number: 2203, message: 'operation in progress' },
      });

      const run = executor.executeWithDebugger(session, '3 + 4', 'MyTest>>testAdd');

      await expect(run).rejects.toBeInstanceOf(NbSessionBusyError);
      expect(logError).not.toHaveBeenCalled();
    });
  });

  describe('conditional breakpoints', () => {
    // A GemStone method breakpoint always unwinds to the client as error 6005
    // with the suspended process in err.context. The executor's job is to hand
    // that process to the skip loop and act on what comes back — see
    // conditionalBreakpoints.ts for the loop itself.
    const PROCESS_OOP = 999n;

    /** One conditional breakpoint, on a method the loop will be told about. */
    const oneCondition = {
      breakpointRulesFor: () => [
        {
          methodExpr: "(Account compiledMethodAt: #'deposit:' environmentId: 0)",
          stepPoint: 4,
          condition: 'amount > 100',
        },
      ],
    };

    /**
     * A gci that halts at a breakpoint, then answers the skip loop: one decision
     * per hit, and one resume outcome per skip.
     */
    function haltingGci(
      decisions: number[],
      resumes: ScriptedResume[],
      message = '',
      hooks: Parameters<typeof fakeSkipLoopGci>[3] = {},
    ) {
      return makeGci({
        GciTsNbResult: vi.fn(() => ({
          result: 0n,
          err: {
            number: BREAKPOINT_ERROR,
            message: 'Method breakpoint encountered.',
            context: PROCESS_OOP,
          },
        })),
        ...fakeSkipLoopGci(decisions, resumes, message, hooks),
      });
    }

    /**
     * A mock added through `makeGci`'s overrides. They widen the object at
     * runtime but not in its inferred type, so reach them by name.
     */
    const mockOf = (gci: object, name: string): Mock =>
      (gci as unknown as Record<string, Mock>)[name];

    beforeEach(() => {
      vi.mocked(vscode.window.showWarningMessage).mockClear();
    });

    it('does not go near the gem when no breakpoint is conditional', async () => {
      // The ordinary case, and it must stay free: no decision, no resume.
      const gci = haltingGci([DECISION.Stop], []);
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), NO_CONDITIONS);

      const outcome = await executor.executeWithDebugger(session, '3 + 4', 'run');

      expect(outcome.raised).toBe(true);
      expect(mockOf(gci, 'GciTsExecute')).not.toHaveBeenCalled();
      expect(mockOf(gci, 'GciTsContinueWithAsync')).not.toHaveBeenCalled();
    });

    it('stops at a breakpoint whose condition held', async () => {
      const gci = haltingGci([DECISION.Stop], []);
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), oneCondition);

      const outcome = await executor.executeWithDebugger(session, '3 + 4', 'run');

      expect(outcome.raised).toBe(true);
      // The decider was compiled and asked about this stop, and nothing was
      // resumed past.
      expect(mockOf(gci, 'GciTsExecute')).toHaveBeenCalledTimes(1);
      expect(mockOf(gci, 'GciTsPerformAsync').mock.calls[0][4]).toEqual([PROCESS_OOP]);
      expect(mockOf(gci, 'GciTsContinueWithAsync')).not.toHaveBeenCalled();
    });

    it('reports a run that finished while every condition stayed false', async () => {
      // The breakpoint was reached and skipped: from the developer's side the
      // code simply ran, which is exactly what a false condition means.
      const gci = haltingGci([DECISION.Go], [{ result: 4242n, err: { number: 0 } }]);
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), oneCondition);

      await expect(executor.executeWithDebugger(session, '3 + 4', 'run')).resolves.toEqual({
        raised: false,
      });
    });

    it('skips several hits before one holds', async () => {
      const gci = haltingGci(
        [DECISION.Go, DECISION.Go, DECISION.Stop],
        [hitsBreakpoint(1000n), hitsBreakpoint(1001n)],
      );
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), oneCondition);
      vi.mocked(vscode.window.showErrorMessage).mockResolvedValueOnce('Debug' as never);
      vi.mocked(DebuggerPanel.create).mockClear();

      const outcome = await executor.executeWithDebugger(session, '3 + 4', 'run');

      expect(outcome.raised).toBe(true);
      expect(mockOf(gci, 'GciTsContinueWithAsync').mock.calls).toHaveLength(2);
      // On the process the skipping ended at, not the one the run started on.
      expect(vi.mocked(DebuggerPanel.create).mock.calls[0][1]).toBe(1001n);
    });

    it('opens the debugger on an error the code raised while being skipped', async () => {
      // The raise is the thing worth seeing, not the breakpoint we were
      // stepping past — so its description is what gets reported, and the
      // debugger opens on the process it was raised in.
      const gci = haltingGci(
        [DECISION.Go],
        [{ err: { number: 2010, message: 'doesNotUnderstand: #foo', context: 1234n } }],
      );
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), oneCondition);
      vi.mocked(vscode.window.showErrorMessage).mockResolvedValueOnce('Debug' as never);
      vi.mocked(DebuggerPanel.create).mockClear();

      const outcome = await executor.executeWithDebugger(session, '3 + 4', 'run');

      expect(outcome).toEqual({ raised: true, message: 'doesNotUnderstand: #foo' });
      expect(vi.mocked(DebuggerPanel.create).mock.calls[0][1]).toBe(1234n);
    });

    it('reports a raise with no process to debug as a plain failure', async () => {
      // Offering Debug on process 0 opens nothing and then clears nothing.
      const gci = haltingGci(
        [DECISION.Go],
        [{ err: { number: 4001, message: 'fatal', context: 0n } }],
      );
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), oneCondition);
      vi.mocked(vscode.window.showErrorMessage).mockClear();

      await expect(executor.executeWithDebugger(session, '3 + 4', 'run')).rejects.toThrow('fatal');
      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    });

    it("reports a Break answering the user's Cancel while skipping as a cancel, and releases the process", async () => {
      const gci = haltingGci(
        [DECISION.Go],
        [{ err: { number: 6003, message: 'a soft break was received', context: 1234n } }],
        '',
        { duringResume: () => cancelRunOn(session) },
      );
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), oneCondition);
      vi.mocked(vscode.window.showErrorMessage).mockClear();

      await expect(executor.executeWithDebugger(session, '3 + 4', 'run')).resolves.toEqual({
        raised: false,
        cancelled: true,
      });
      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
      expect(mockOf(gci, 'GciTsClearStackAsync')).toHaveBeenCalledWith(expect.anything(), 1234n);
    });

    /** A judgement the gem answers with a Break, after the user pressed Cancel when `cancel` is set. */
    function breakInJudgement(gci: ReturnType<typeof haltingGci>, cancel: () => void): void {
      mockOf(gci, 'GciTsPerformAsync').mockImplementation(() => {
        cancel();
        return Promise.resolve({
          result: OOP_NIL,
          err: { number: 6003, message: 'a soft break was received', context: 601n },
        });
      });
    }

    it('reports a cancel that stopped the judgement as a cancel', async () => {
      const gci = haltingGci([DECISION.Stop], []);
      breakInJudgement(gci, () => cancelRunOn(session));
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), oneCondition);

      await expect(executor.executeWithDebugger(session, '3 + 4', 'run')).resolves.toEqual({
        raised: false,
        cancelled: true,
      });
      // The decider's own process, and then the run's: no debugger owns either.
      expect(mockOf(gci, 'GciTsClearStackAsync')).toHaveBeenCalledWith(expect.anything(), 601n);
      expect(mockOf(gci, 'GciTsClearStackAsync')).toHaveBeenCalledWith(
        expect.anything(),
        PROCESS_OOP,
      );
    });

    it('ends Execute It quietly when the user cancels while conditions are being judged', async () => {
      const gci = haltingGci([DECISION.Stop], []);
      breakInJudgement(gci, () => cancelRunOn(session));
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), oneCondition);
      setActiveEditor(makeEditor('3 + 4'));
      vi.mocked(vscode.window.showErrorMessage).mockClear();

      await executor.executeIt();

      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
      expect(mockOf(gci, 'GciTsClearStackAsync')).toHaveBeenCalledWith(
        expect.anything(),
        PROCESS_OOP,
      );
    });

    it('stops Execute It at the breakpoint, offering the debugger, on a soft break in a condition no Cancel asked for', async () => {
      const gci = haltingGci([DECISION.Stop], []);
      breakInJudgement(gci, () => {});
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), oneCondition);
      setActiveEditor(makeEditor('3 + 4'));
      vi.mocked(vscode.window.showErrorMessage).mockClear();

      await executor.executeIt();

      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        expect.stringContaining('Could not evaluate the breakpoint rules'),
      );
      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining('Method breakpoint encountered.'),
        { modal: true },
        'Debug',
      );
    });

    it('lets a cancel the runner stopped waiting for through, without a warning', async () => {
      const gci = haltingGci([DECISION.Go], []);
      mockOf(gci, 'GciTsContinueWithAsync').mockRejectedValue(new NbCancelledError());
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), oneCondition);

      await expect(executor.executeWithDebugger(session, '3 + 4', 'run')).resolves.toEqual({
        raised: false,
        cancelled: true,
      });
      expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    });

    it('offers no breakpoint and no debugger once the session has logged out', async () => {
      // "Stopping at the breakpoint" for a session that no longer exists, and a
      // Debug button that would fail on it, are both untrue.
      const gci = haltingGci([DECISION.Go], [hitsBreakpoint(1000n)]);
      (gci as Record<string, unknown>).logout = vi.fn(() => ({ sessionFreed: true }));
      const session = makeSession(gci);
      mockOf(gci, 'GciTsContinueWithAsync').mockImplementation(async () => {
        session.logout();
        return { result: 0n, err: { number: BREAKPOINT_ERROR, message: '', context: 1000n } };
      });
      const executor = executorWith(makeSessionManager(session), oneCondition);
      vi.mocked(vscode.window.showErrorMessage).mockClear();

      await expect(executor.executeWithDebugger(session, '3 + 4', 'run')).rejects.toThrow(
        'logged out',
      );
      expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
      expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    });

    it('shows a Transcript write made while skipping, and carries on', async () => {
      const gci = haltingGci(
        [DECISION.Go, DECISION.Stop],
        [
          {
            err: {
              number: 2336,
              context: 0x999n,
              argCount: 4,
              args: [0x10n, 0x11n, 0x12n, 0x13n],
              message: 'clientForwarderSend',
            },
          },
          hitsBreakpoint(1000n),
        ],
      );
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), oneCondition);
      vi.mocked(appendTranscriptOutput).mockClear();

      const outcome = await executor.executeWithDebugger(session, '3 + 4', 'run');

      expect(appendTranscriptOutput).toHaveBeenCalledWith(TRANSCRIPT_TEXT);
      expect(outcome).toEqual({ raised: true, message: 'Method breakpoint encountered.' });
    });

    describe('logpoints', () => {
      const oneLogpoint = {
        breakpointRulesFor: () => [
          {
            methodExpr: "(Account compiledMethodAt: #'deposit:' environmentId: 0)",
            label: 'Account>>deposit:',
            stepPoint: 4,
            logMessage: "'x=', (x) printString",
          },
        ],
      };

      beforeEach(() => {
        vi.mocked(appendLogpoint).mockClear();
        vi.mocked(showLogpointChannel).mockClear();
      });

      it('writes a line per hit, naming where it came from, and shows the panel once', async () => {
        const gci = haltingGci(
          [DECISION.Log, DECISION.Log],
          [hitsBreakpoint(1000n), { result: 42n, err: { number: 0 } }],
          'x=1',
        );
        const session = makeSession(gci);
        const executor = executorWith(makeSessionManager(session), oneLogpoint);

        await expect(executor.executeWithDebugger(session, '3 + 4', 'run')).resolves.toEqual({
          raised: false,
        });
        expect(vi.mocked(appendLogpoint).mock.calls).toEqual([
          ['Account>>deposit: @4', 'x=1'],
          ['Account>>deposit: @4', 'x=1'],
        ]);
        expect(showLogpointChannel).toHaveBeenCalledTimes(1);
      });

      it('says once, in the panel and out loud, that a message would not evaluate', async () => {
        const gci = haltingGci(
          [DECISION.LogFailed, DECISION.LogFailed],
          [hitsBreakpoint(1000n), { result: 42n, err: { number: 0 } }],
          'undefined symbol  x',
        );
        const session = makeSession(gci);
        const executor = executorWith(makeSessionManager(session), oneLogpoint);

        await executor.executeWithDebugger(session, '3 + 4', 'run');

        expect(vi.mocked(appendLogpoint).mock.calls).toEqual([
          [
            'Account>>deposit: @4',
            '!! the log message could not be evaluated: undefined symbol  x',
          ],
        ]);
        expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
        expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
          "A logpoint's message could not be evaluated: undefined symbol  x. Execution carried " +
            'on; see the GemStone Logpoints panel in Output.',
        );
      });
    });

    it('says so, and stops, when the condition itself cannot be evaluated', async () => {
      // Silently running on would leave a condition that was never applied and
      // a breakpoint that never fired, with nothing said about either.
      const gci = haltingGci([DECISION.Failed], [], 'undefined symbol  nosuchvar');
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), oneCondition);

      const outcome = await executor.executeWithDebugger(session, '3 + 4', 'run');

      expect(outcome.raised).toBe(true);
      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        expect.stringContaining('undefined symbol  nosuchvar'),
      );
    });

    it('names the failed condition in the message the debugger opens with', async () => {
      // The toast goes away; the debugger's header is where the developer is
      // looking when they wonder why it stopped on the very first hit.
      const gci = haltingGci([DECISION.Failed], [], 'undefined symbol  nosuchvar');
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), oneCondition);

      const outcome = await executor.executeWithDebugger(session, '3 + 4', 'run');

      expect(outcome.message).toContain('(condition: undefined symbol  nosuchvar)');
    });

    it('stops at the breakpoint when the skip loop itself fails', async () => {
      // A breakpoint that stops when it should not have is a nuisance; one that
      // silently does not stop is a bug hunt.
      const gci = haltingGci([DECISION.Stop], []);
      mockOf(gci, 'GciTsFetchOops').mockReturnValue({
        oops: [],
        err: { number: 2101, message: 'no such object' },
      });
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), oneCondition);

      const outcome = await executor.executeWithDebugger(session, '3 + 4', 'run');

      expect(outcome.raised).toBe(true);
      expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
        expect.stringContaining('no such object'),
      );
    });

    it('leaves every other kind of stop alone', async () => {
      // A doesNotUnderstand is not a breakpoint and has no condition to consult.
      const gci = makeGci({
        GciTsNbResult: vi.fn(() => ({
          result: 0n,
          err: { number: 2010, message: 'doesNotUnderstand: #foo', context: 999n },
        })),
        GciTsExecute: vi.fn(() => ({ result: 500n, err: { number: 0, message: '' } })),
        GciTsObjExists: vi.fn(() => true),
      });
      const session = makeSession(gci);
      const executor = executorWith(makeSessionManager(session), oneCondition);

      const outcome = await executor.executeWithDebugger(session, '3 + 4', 'run');

      expect(outcome).toEqual({ raised: true, message: 'doesNotUnderstand: #foo' });
      expect(mockOf(gci, 'GciTsExecute')).not.toHaveBeenCalled();
    });
  });
});

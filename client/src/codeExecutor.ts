import * as vscode from 'vscode';
import { clearFailedRun } from './activeSession';
import { SessionManager, ActiveSession } from './sessionManager';
import {
  OOP_ILLEGAL,
  OOP_NIL,
  GCI_PERFORM_FLAG_ENABLE_DEBUG,
  GCI_PERFORM_FLAG_SINGLE_STEP,
  GCI_PERFORM_FLAG_INTERPRETED,
  GCI_ERR_OP_IN_PROGRESS,
  toBigInt,
} from './gciConstants';
import { logError, logInfo } from './gciLog';
import { explainGciError, GciLibraryError } from './gciLibraryError';
import { isGemAutoAbort } from './queries/transactionMode';
import { autoCommitAfterWrite } from './autoCommit/autoCommitRunner';
import { revealOrInspect, routeInspect } from './inspectRouter';
import { DebuggerPanel } from './debugger/debuggerPanel';
import { resultPrintExpr } from './queries/resultPrint';
import { releaseStoppedProcess } from './debugger/releaseStoppedProcess';
import { appendTranscript, appendTranscriptOutput, showTranscript } from './transcriptChannel';
import {
  startClientForwarderMode,
  endClientForwarderMode,
  drainTranscript,
  settleNbResult,
} from './transcriptSink';
import {
  abandonedRunHolds,
  answersStopRequest,
  pollNbToCompletion,
  NbCancelledError,
  NbSessionBusyError,
  RUN_IN_PROGRESS_MESSAGE,
  releaseExports,
  sayWhatHolds,
  whenSessionFree,
} from './nbRunner';
import {
  BREAKPOINT_ERROR,
  CONTINUE_FLAGS,
  resolveBreakpointStop,
} from './debugger/conditionalBreakpoints';
import { CODE_RUNNING_OPACITY, DISPLAY_IT_COLORS, SYMBOLS } from './symbolGuide/symbolGuide';

const NOT_FINISHED_MESSAGE =
  'Another run on this session has not finished yet. Try again once it has.';

/**
 * Tell the user why `session` refused a run. With no run to offer to stop (an
 * Execute It still showing its error prompt or result, say), a plain notice and a
 * log line: a debug run refused this way leaves the rest of its class without
 * results, and nothing else would say why. Answers whether there was a run to stop.
 */
function sayBusy(session: ActiveSession): boolean {
  if (sayWhatHolds(session)) return true;
  logInfo(`[Session ${session.id}] Refused a run: ${NOT_FINISHED_MESSAGE}`);
  vscode.window.showInformationMessage(NOT_FINISHED_MESSAGE);
  return false;
}

/** The error for a run refused because `session` is busy, after saying what holds it. */
function refusedAsBusy(session: ActiveSession): NbSessionBusyError {
  return new NbSessionBusyError(sayBusy(session) ? RUN_IN_PROGRESS_MESSAGE : NOT_FINISHED_MESSAGE);
}

// Decoration type for Display It results.
// Uses color + italic so it's visible even while text is selected
// (selection background covers decoration background, but not text color).
const resultDecorationType = vscode.window.createTextEditorDecorationType({
  fontStyle: 'italic',
  dark: {
    color: DISPLAY_IT_COLORS.dark.color,
    backgroundColor: DISPLAY_IT_COLORS.dark.background,
  },
  light: {
    color: DISPLAY_IT_COLORS.light.color,
    backgroundColor: DISPLAY_IT_COLORS.light.background,
  },
});

// Decoration type applied to the executing code selection to dim it while busy.
const executingDecorationType = vscode.window.createTextEditorDecorationType({
  opacity: CODE_RUNNING_OPACITY,
});

// Decoration type for the non-destructive "overlay" Display It result.
// Renders the result as an after-line annotation that is NOT part of the
// document — the file is never modified, never dirtied, never saved. Styling
// lives on `after`; the dynamic result text is supplied per-instance via
// renderOptions.after.contentText.
const overlayDecorationType = vscode.window.createTextEditorDecorationType({
  after: {
    margin: '0 0 0 1ch',
    fontStyle: 'italic',
  },
  light: {
    after: {
      color: DISPLAY_IT_COLORS.light.color,
      backgroundColor: DISPLAY_IT_COLORS.light.background,
    },
  },
  dark: {
    after: {
      color: DISPLAY_IT_COLORS.dark.color,
      backgroundColor: DISPLAY_IT_COLORS.dark.background,
    },
  },
});

// Context key controlling whether Backspace/Escape dismiss the overlay
// (instead of editing the document) while a Display It result is shown.
const DISPLAY_RESULT_CONTEXT = 'gemstone.displayResultVisible';

// Max characters shown in the inline overlay before truncating (full value
// is always available via the hover and the Expand action).
const MAX_OVERLAY_PREVIEW = 100;

/**
 * GemStone can answer a run with a Break naming a process an open Debugger owns, while the
 * run itself goes on; its answer then comes back as the answer to a later run (issue #1127).
 */
const STILL_RUNNING_WARNING =
  'GemStone answered with the process an open Debugger shows, not with this run, which may ' +
  'still be going. Its answer can come back as the answer to your next run.';

class DebuggableError extends Error {
  constructor(
    message: string,
    public readonly context: bigint,
    public readonly errorNumber: number,
    /**
     * The developer stopped the run: the gem answered their Cancel, or they
     * cancelled while breakpoint rules were being applied and the process is
     * suspended at the hit the skip had reached.
     */
    public readonly cancelled = false,
    /** The exception the process stopped on, unexported with it when it is released. */
    public readonly exceptionObj?: bigint,
  ) {
    super(message);
  }
}

/** Where an Inspect's code came from, which decides what it does around the run. */
interface InspectOrigin {
  /** Grey the active editor's selection while it runs: only when the code is that selection. */
  dimsEditor: boolean;
  reusesInspector: boolean;
}
const FROM_EDITOR: InspectOrigin = { dimsEditor: true, reusesInspector: false };
const FROM_VIEW: InspectOrigin = { dimsEditor: false, reusesInspector: true };

export class CodeExecutor {
  private executing = new Set<number>();
  private diagnostics: vscode.DiagnosticCollection;
  private statusBarItem: vscode.StatusBarItem;
  // Most recent Display It result (full text), used by the Copy/Expand hover
  // actions in overlay mode.
  private lastResult: string | null = null;
  // Active overlay clear-listeners, disposed when the overlay is removed.
  private overlayDisposables: vscode.Disposable[] | undefined;
  // The editor currently showing an overlay result (so it can be cleared).
  private overlayEditor: vscode.TextEditor | undefined;
  // The selection the overlay was anchored on, i.e. where Enter inserts the
  // full result if the user chooses to materialize it in place.
  private overlaySelection: vscode.Selection | undefined;

  constructor(private sessionManager: SessionManager) {
    this.diagnostics = vscode.languages.createDiagnosticCollection('gemstone-execute');
    this.statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 0);
  }

  dispose(): void {
    this.diagnostics.dispose();
    this.statusBarItem.dispose();
    this.clearOverlay();
  }

  private setExecuting(sessionId: number, busy: boolean): void {
    if (busy) {
      this.executing.add(sessionId);
    } else {
      this.executing.delete(sessionId);
      // User code is the one thing that can move a session's transaction state
      // without going through a Jasper command: a workspace is free to send
      // `System commitTransaction`, `System beginTransaction`, or change the mode
      // outright. Re-read it here, at the single point every Display It / Execute
      // It / Inspect It passes through on its way out, so the status bar and the
      // session rows are not left describing the session as it was before the
      // expression ran. One small doit per execution, against a session that has
      // just paid for a round trip of its own.
      this.sessionManager.refreshTransactionState(sessionId);
    }
    const isExecuting = this.executing.size > 0;
    vscode.commands.executeCommand('setContext', 'gemstone.executing', isExecuting);
    if (isExecuting) {
      this.statusBarItem.text = `$(${SYMBOLS.statusWorking.icon}) GemStone: Executing...`;
      this.statusBarItem.show();
    } else {
      this.statusBarItem.hide();
    }
  }

  async displayIt(): Promise<void> {
    return await this.execute('display');
  }

  async executeIt(): Promise<void> {
    return await this.execute('execute');
  }

  async debugIt(): Promise<void> {
    return await this.execute('debug');
  }

  private async execute(mode: 'display' | 'execute' | 'debug'): Promise<void> {
    const displayResult = mode === 'display';
    const session = await this.sessionManager.resolveSession();
    if (!session) return;

    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showErrorMessage('No active text editor.');
      return;
    }

    let selection = editor.selection;
    if (selection.isEmpty) {
      const line = editor.document.lineAt(selection.active.line);
      selection = new vscode.Selection(line.range.start, line.range.end);
    }

    const code = editor.document.getText(selection);
    if (!code.trim()) {
      vscode.window.showWarningMessage('No code to execute.');
      return;
    }

    await this.whenFree(session, () =>
      this.runExecution(session, editor, selection, code, mode, displayResult),
    );
  }

  /** Everything in `execute` after the session check, started inside it; see whenFree. */
  private async runExecution(
    session: ActiveSession,
    editor: vscode.TextEditor,
    selection: vscode.Selection,
    code: string,
    mode: 'display' | 'execute' | 'debug',
    displayResult: boolean,
  ): Promise<void> {
    const oopClassString = this.resolveUtf8ClassOopUsing(session);

    // Dim the selected code while executing
    const execRange = new vscode.Range(selection.start, selection.end);
    editor.setDecorations(executingDecorationType, [execRange]);

    this.setExecuting(session.id, true);
    // Run interpreted (native code off) so a halt/error is steppable in the
    // debugger — GemStone can't step native code (error 6014), and the process
    // must START interpreted. Debug It adds the single-step flag so the server
    // breaks on the first statement of the compiled code and we open the
    // debugger sitting there.
    const execFlags =
      GCI_PERFORM_FLAG_ENABLE_DEBUG |
      GCI_PERFORM_FLAG_INTERPRETED |
      (mode === 'debug' ? GCI_PERFORM_FLAG_SINGLE_STEP : 0);
    try {
      // clientForwarder mode: Transcript writes stream to the output channel
      // while this execute's process runs (see transcriptSink). Any residue
      // buffered since the last drain is displayed now. Ended in finally.
      appendTranscriptOutput(startClientForwarderMode(session, code));
      const { success, err: startErr } = session.GciTsNbExecute(
        code,
        oopClassString,
        OOP_ILLEGAL,
        OOP_NIL,
        execFlags,
        0,
      );
      if (!success) {
        if (startErr.number === GCI_ERR_OP_IN_PROGRESS) {
          sayBusy(session);
          return;
        }
        const msg = isGemAutoAbort(startErr.number)
          ? explainGciError(startErr)
          : startErr.message || `error ${startErr.number}`;
        logError(session.id, msg);
        this.showRunFailure(editor, selection, code, msg, startErr.number);
        return;
      }

      const resultString = displayResult
        ? await this.pollForResult(session)
        : (await this.pollForResultOop(session), undefined);

      // Debug It always halts first; the Debugger commits when that run finishes.
      if (mode !== 'debug') autoCommitAfterWrite(session, 'Do It');

      this.diagnostics.delete(editor.document.uri);

      if (resultString !== undefined) {
        await this.displayExecutionResult(editor, selection, resultString);
      } else {
        vscode.window.setStatusBarMessage('GemStone: Executed successfully.', 3000);
      }
    } catch (e: unknown) {
      if (this.endedByStop(session, e)) {
        // An error mark from an earlier run of this code no longer describes it.
        this.diagnostics.delete(editor.document.uri);
        return;
      }
      // Not this code's error: no mark on it, and no second Debugger (Debug It included).
      if (this.answeredWithDebuggersProcess(session, e)) return;
      const msg = e instanceof Error ? e.message : String(e);
      logError(session.id, msg);

      if (e instanceof DebuggableError) {
        if (mode === 'debug') {
          // Debug It: the single-step flag halted on the first statement —
          // this is an intentional stop, not an error. Open the Enhanced
          // debugger directly on that halt, with no inline diagnostic and no
          // chooser prompt. The panel takes its own stepping ref; if it fails
          // to open, release the suspended process so it doesn't stall.
          try {
            DebuggerPanel.create(session, e.context, 'Debug It');
          } catch (panelErr: unknown) {
            logError(session.id, panelErr instanceof Error ? panelErr.message : String(panelErr));
            this.releaseProcess(session, e.context);
          }
          return;
        }
        // Try to show as inline diagnostic first; fall back to debug dialog
        this.showCompileError(editor, selection, code, 0, msg);
        // For a Display It, resuming/stepping to completion should render the
        // result back in the workspace, just as if it had never halted. (Execute
        // It is intentionally silent, so no callback.)
        const onComplete = displayResult
          ? (resultOop: bigint): void => {
              // The debugger runs outside clientForwarder mode, so writes are
              // buffered; show what accumulated while stepping/resuming.
              appendTranscriptOutput(drainTranscript(session));
              const resultString = this.printForDisplay(session, resultOop);
              // Capture the editor's column now, while it is still visible — by the
              // next tick (after the panel disposes) editor.viewColumn may be
              // undefined and the result would drift to whatever column is active.
              const column = editor.viewColumn ?? vscode.ViewColumn.Active;
              // The debugger panel disposes immediately after this callback,
              // stealing focus from the workspace editor. Render once that has
              // settled (next tick), refocusing the editor first — the result's
              // Backspace/Enter keybindings require editorTextFocus, so otherwise
              // the result shows but can't be dismissed/expanded from the keyboard.
              setTimeout(() => {
                this.renderResultWithFocus(editor, selection, resultString, column).catch((err) =>
                  logError(session.id, err instanceof Error ? err.message : String(err)),
                );
              }, 0);
            }
          : undefined;
        await this.promptDebuggableError(session, e.context, msg, onComplete);
      } else {
        this.showRunFailure(
          editor,
          selection,
          code,
          msg,
          e instanceof GciLibraryError ? e.number : undefined,
        );
      }
    } finally {
      editor.setDecorations(executingDecorationType, []);
      // End clientForwarder mode; display anything that raced the end. A run
      // still settling holds the session, and the end runs once it is
      // collected (see pollForCompletion); releaseProcess ends it before clearing.
      this.endForwarding(session);
      this.setExecuting(session.id, false);
    }
  }

  /**
   * Render a Display-It result after refocusing its editor. Used only by the
   * debugger's resume-to-completion path: the GemStone Debugger panel takes
   * focus and then disposes, so the workspace editor must be re-focused before
   * the result is shown — the Backspace (dismiss) / Enter (expand) keybindings
   * are gated on editorTextFocus. Falls back to the captured editor reference if
   * the document can no longer be shown (e.g. it was closed).
   */
  private async renderResultWithFocus(
    editor: vscode.TextEditor,
    selection: vscode.Selection,
    resultString: string,
    column: vscode.ViewColumn,
  ): Promise<void> {
    let target = editor;
    try {
      target = await vscode.window.showTextDocument(editor.document, {
        viewColumn: column,
        preserveFocus: false,
        preview: false,
      });
    } catch {
      // Document gone/unopenable — render on the captured editor as a fallback.
    }
    await this.displayExecutionResult(target, selection, resultString);
  }

  /**
   * Display a Display-It result in the editor — overlay (non-destructive,
   * default) or inline insert, per the `gemstone.displayItMode` setting. Shared
   * by the normal Display It and the debugger's resume-to-completion path so a
   * halted Display It renders its result identically once resumed.
   */
  private async displayExecutionResult(
    editor: vscode.TextEditor,
    selection: vscode.Selection,
    resultString: string,
  ): Promise<void> {
    const mode = vscode.workspace
      .getConfiguration('gemstone')
      .get<string>('displayItMode', 'overlay');
    if (mode === 'insert') {
      await this.insertResult(editor, selection, resultString);
    } else {
      this.showResultOverlay(editor, selection, resultString);
    }
  }

  /**
   * Classic workspace behavior: insert the result into the document as
   * editable text after the selection, then select it so a single Backspace
   * removes it. This mutates (and dirties) the file.
   */
  private async insertResult(
    editor: vscode.TextEditor,
    selection: vscode.Selection,
    resultString: string,
  ): Promise<void> {
    await editor.edit((editBuilder) => {
      editBuilder.insert(selection.end, ` ${resultString}`);
    });

    // Select the inserted result so a single backspace removes it
    const resultStart = selection.end.translate(0, 1);
    const resultEnd = editor.document.positionAt(
      editor.document.offsetAt(selection.end) + 1 + resultString.length,
    );
    editor.selection = new vscode.Selection(selection.end, resultEnd);

    // Apply decoration so the result is visually distinct (Cmd+Z to undo)
    const decoRange = new vscode.Range(resultStart, resultEnd);
    editor.setDecorations(resultDecorationType, [decoRange]);

    // Clear decoration when document is next edited
    setTimeout(() => {
      const disposable = vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.document === editor.document) {
          editor.setDecorations(resultDecorationType, []);
          disposable.dispose();
        }
      });
    }, 0);
  }

  /**
   * Quokka-style non-destructive result display: render the result as an
   * after-line decoration (an editor overlay, NOT document text) so the file
   * is never modified, dirtied, or saved. Inline overlays are single-line, so
   * the preview is flattened/truncated; the full value is reachable via the
   * hover's Copy and Expand command links.
   */
  private showResultOverlay(
    editor: vscode.TextEditor,
    selection: vscode.Selection,
    resultString: string,
  ): void {
    this.lastResult = resultString;
    this.clearOverlay();

    const flat = resultString
      .replace(/\s*\r?\n\s*/g, ` ${SYMBOLS.flattenedLineBreak.glyph} `)
      .trim();
    const preview =
      flat.length > MAX_OVERLAY_PREVIEW ? `${flat.slice(0, MAX_OVERLAY_PREVIEW)} …` : flat;

    // Hover carries the full value plus clickable command links. isTrusted is
    // required for command: links to fire.
    const hover = new vscode.MarkdownString();
    hover.isTrusted = true;
    hover.appendCodeblock(resultString, 'smalltalk');
    hover.appendMarkdown(
      '\n\n[Copy](command:gemstone.copyDisplayItResult "Copy the full result to the clipboard")' +
        ' &nbsp;|&nbsp; ' +
        '[Output](command:gemstone.outputDisplayItResult "Show the full result in the Output panel")' +
        '\n\n_Enter to insert in place · Backspace to dismiss_',
    );

    // Anchor on the last character of the selection so the hover has a target;
    // the `after` annotation still renders past the end of the selection.
    const endOffset = editor.document.offsetAt(selection.end);
    const anchorStart = endOffset > 0 ? editor.document.positionAt(endOffset - 1) : selection.end;
    const decoration: vscode.DecorationOptions = {
      range: new vscode.Range(anchorStart, selection.end),
      hoverMessage: hover,
      renderOptions: { after: { contentText: ` ${SYMBOLS.displayItResult.glyph} ${preview}` } },
    };
    editor.setDecorations(overlayDecorationType, [decoration]);
    this.overlayEditor = editor;
    this.overlaySelection = selection;

    // While the result is showing, Backspace/Escape dismiss it (see the
    // keybindings in package.json) instead of editing the document.
    vscode.commands.executeCommand('setContext', DISPLAY_RESULT_CONTEXT, true);

    // Otherwise the overlay clears as soon as the user edits, moves the
    // cursor, or switches editors. Deferred so we don't catch trailing events
    // from this command.
    const disposables: vscode.Disposable[] = [];
    setTimeout(() => {
      disposables.push(
        vscode.workspace.onDidChangeTextDocument((e) => {
          if (e.document === editor.document) this.clearOverlay();
        }),
        vscode.window.onDidChangeTextEditorSelection((e) => {
          if (e.textEditor === editor) this.clearOverlay();
        }),
        vscode.window.onDidChangeActiveTextEditor(() => this.clearOverlay()),
      );
    }, 0);
    this.overlayDisposables = disposables;
  }

  /**
   * Remove the overlay result: clear its decoration, dispose its listeners,
   * and release the dismiss context key. Never modifies the document.
   */
  private clearOverlay(): void {
    // Release the context key FIRST and unconditionally, so a stale-editor
    // error below can never strand it on — a stranded key would hijack
    // Backspace/Enter/Ctrl+Z with no overlay visible to explain why.
    vscode.commands.executeCommand('setContext', DISPLAY_RESULT_CONTEXT, false);
    this.overlayDisposables?.forEach((d) => d.dispose());
    this.overlayDisposables = undefined;
    if (this.overlayEditor) {
      try {
        this.overlayEditor.setDecorations(overlayDecorationType, []);
      } catch {
        // Editor already disposed (e.g. its file was closed) — the decoration
        // is gone with it, nothing more to clear.
      }
      this.overlayEditor = undefined;
    }
    this.overlaySelection = undefined;
  }

  /** Dismiss the visible overlay result (bound to Backspace/Escape/Ctrl+Z). */
  dismissDisplayResult(): void {
    this.clearOverlay();
  }

  /**
   * Materialize the overlay result into the document as editable text (bound
   * to Enter while a result is shown). Inserts the FULL result — not the
   * truncated inline preview — then clears the overlay. This dirties the file.
   */
  async expandResultInPlace(): Promise<void> {
    const editor = this.overlayEditor;
    const selection = this.overlaySelection;
    const result = this.lastResult;
    if (!editor || !selection || result === null) return;
    this.clearOverlay();
    await this.insertResult(editor, selection, result);
  }

  /** Copy the most recent Display It result to the clipboard. */
  async copyLastResult(): Promise<void> {
    if (this.lastResult === null) {
      vscode.window.showInformationMessage('No Display It result to copy.');
      return;
    }
    await vscode.env.clipboard.writeText(this.lastResult);
    vscode.window.setStatusBarMessage('GemStone: Result copied to clipboard.', 2000);
  }

  /**
   * Execute `code` with the GemStone debugger enabled, for a caller that has no
   * editor behind it — a SUnit test started from a tree row, a gutter icon or a
   * code lens. Deliberately the same execution path as Execute It (interpreted,
   * debug-enabled, same non-blocking poll, same debugger prompt), so a test that
   * halts behaves exactly like halted workspace code.
   *
   * Answers whether the code raised, or whether the user cancelled it — and no
   * more than that. Once the process is suspended it belongs to the debugger the
   * user opened on it, so its eventual fate isn't ours to report. A
   * cancel (a soft break, the runner giving up waiting, or Cancel while
   * breakpoint rules are being applied) is reported as `cancelled`, not `raised`, and never opens a
   * debugger: it was the user's decision, not the code's fault. Throws
   * {@link NbSessionBusyError}, after saying what holds the session, when another
   * run holds it; otherwise throws when the execution could not be started at all, or
   * stopped with nothing left to debug (no process, or the session logged out).
   *
   * `askFirst: false` opens the debugger without the modal prompt, for a caller the user already
   * asked to debug (the Jasper Assistant).
   */
  async executeWithDebugger(
    session: ActiveSession,
    code: string,
    label: string,
    options: { askFirst?: boolean } = {},
  ): Promise<{ raised: boolean; cancelled?: boolean; message?: string }> {
    return await this.whenNotExecuting(session, () =>
      this.runWithDebugger(session, code, label, options.askFirst ?? true),
    );
  }

  /** Everything in `executeWithDebugger` after the session check; see whenNotExecuting. */
  private async runWithDebugger(
    session: ActiveSession,
    code: string,
    label: string,
    askFirst: boolean,
  ): Promise<{ raised: boolean; cancelled?: boolean; message?: string }> {
    const oopClassString = this.resolveUtf8ClassOopUsing(session);
    this.setExecuting(session.id, true);
    try {
      appendTranscriptOutput(startClientForwarderMode(session, code));
      const { success, err: startErr } = session.GciTsNbExecute(
        code,
        oopClassString,
        OOP_ILLEGAL,
        OOP_NIL,
        GCI_PERFORM_FLAG_ENABLE_DEBUG | GCI_PERFORM_FLAG_INTERPRETED,
        0,
      );
      if (!success) {
        if (startErr.number === GCI_ERR_OP_IN_PROGRESS) throw refusedAsBusy(session);
        throw new Error(startErr.message || `GemStone error ${startErr.number}`);
      }

      await this.pollForResultOop(session);
      return { raised: false };
    } catch (e: unknown) {
      // A cancelled run tells us nothing about the code — it was the user's
      // decision, not the test's fault — so report it as cancelled and never
      // open a debugger on it. Cancel arrives three ways: a run the runner stopped
      // waiting for rejects with NbCancelledError; the gem answers the soft break
      // with its "a soft break was received" error (6003), which arrives as a
      // DebuggableError marked cancelled; and a cancel while breakpoint rules are
      // being applied stops at the hit it reached. A soft break no Cancel asked
      // for is not a cancel, and is offered to the debugger like any other error.
      // No debugger will own the suspended process, so it is released here.
      if (e instanceof NbCancelledError) return { raised: false, cancelled: true };
      if (e instanceof NbSessionBusyError) throw e;
      // The answer belongs to another run, so it says nothing about the test.
      if (this.answeredWithDebuggersProcess(session, e)) return { raised: false, cancelled: true };
      if (e instanceof DebuggableError && e.cancelled) {
        this.releaseProcess(session, e);
        return { raised: false, cancelled: true };
      }

      const msg = e instanceof Error ? e.message : String(e);
      logError(session.id, `${label}: ${msg}`);

      if (e instanceof DebuggableError) {
        await this.promptDebuggableError(
          session,
          e.context,
          `${label} — ${msg}`,
          undefined,
          askFirst,
        );
        return { raised: true, message: msg };
      }
      throw e instanceof Error ? e : new Error(msg);
    } finally {
      this.endForwarding(session);
      this.setExecuting(session.id, false);
    }
  }

  /** Show the full most recent Display It result in the Output panel. */
  outputLastResult(): void {
    if (this.lastResult === null) {
      vscode.window.showInformationMessage('No Display It result to show in the Output panel.');
      return;
    }
    appendTranscript(this.lastResult);
    showTranscript();
  }

  private validateContextOop(session: ActiveSession, context: bigint): void {
    const hex = '0x' + context.toString(16);
    logInfo(`[Session ${session.id}] Debug context OOP: ${context} (${hex})`);

    // Check if the object exists
    const exists = session.GciTsObjExists(context);
    logInfo(`[Session ${session.id}] Debug context ObjExists: ${exists}`);

    if (exists) {
      // Try to get its class
      const { result: classOop, err } = session.GciTsFetchClass(context);
      if (err.number === 0) {
        // Get class name
        const { data, err: nameErr } = session.GciTsPerformFetchBytes(classOop, 'name', [], 256);
        if (nameErr.number !== 0) clearFailedRun(session, nameErr);
        logInfo(
          `[Session ${session.id}] Debug context class: ${nameErr.number === 0 ? data : `error ${nameErr.number}`}`,
        );
      } else {
        logInfo(`[Session ${session.id}] Debug context FetchClass error: ${err.message}`);
      }
    }
  }

  private resolveUtf8ClassOopUsing(session: ActiveSession): bigint {
    return session.utf8ClassOop();
  }

  /**
   * Show a compile/syntax error as an inline diagnostic in the editor.
   *
   * GemStone error messages for compile errors typically contain a 1-based
   * character offset into the source string (e.g. "...near source character 45").
   * `wrapperPrefixLength` is subtracted to map back to the user's original
   * code (every caller passes 0: Execute It sends the code unwrapped), then the
   * offset is converted to a line/column position relative to the selection.
   */
  /**
   * A run that failed before its code ran. The gem aborting the session by itself
   * is no fault of the code, so it gets no error mark: its message already says to
   * run again, and `handleGemAutoAborts` warns about the session.
   */
  private showRunFailure(
    editor: vscode.TextEditor,
    selection: vscode.Selection,
    code: string,
    message: string,
    errorNumber: number | undefined,
  ): void {
    if (isGemAutoAbort(errorNumber)) {
      this.diagnostics.delete(editor.document.uri);
      void vscode.window.showErrorMessage(message);
      return;
    }
    this.showCompileError(editor, selection, code, 0, message);
  }

  private showCompileError(
    editor: vscode.TextEditor,
    selection: vscode.Selection,
    userCode: string,
    wrapperPrefixLength: number,
    message: string,
  ): void {
    // Try to extract a character offset from the error message.
    // GemStone formats vary; common patterns include:
    //   "...near source character 45"
    //   "...at or near character 45"
    //   "...Error, (offset 45)"
    const offsetMatch = message.match(/(?:character|offset|position)\s+(\d+)/i);
    let diagRange: vscode.Range;
    if (offsetMatch) {
      const gsOffset = parseInt(offsetMatch[1], 10) - 1; // GemStone is 1-based
      const userOffset = Math.max(0, Math.min(gsOffset - wrapperPrefixLength, userCode.length));
      diagRange = this.offsetToEditorRange(editor, selection, userCode, userOffset);
    } else {
      // No offset found — highlight the entire selection
      diagRange = new vscode.Range(selection.start, selection.end);
    }

    const diag = new vscode.Diagnostic(diagRange, message, vscode.DiagnosticSeverity.Error);
    diag.source = 'GemStone';
    this.diagnostics.set(editor.document.uri, [diag]);

    // Clear diagnostic when the document is next edited
    const disposable = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document === editor.document) {
        this.diagnostics.delete(editor.document.uri);
        disposable.dispose();
      }
    });
  }

  /** End clientForwarder mode now, unless a stopped run holds the session; see the callers. */
  private endForwarding(session: ActiveSession): void {
    if (abandonedRunHolds(session)) return;
    appendTranscriptOutput(endClientForwarderMode(session));
  }

  /**
   * Every caller is past its own run, so the clear can wait out another one. A
   * stopped run's exception is unexported with its process.
   */
  private releaseProcess(session: ActiveSession, stopped: bigint | DebuggableError): void {
    const opts =
      typeof stopped === 'bigint'
        ? { waitForRun: true }
        : { waitForRun: true, release: [stopped.context, stopped.exceptionObj] };
    void releaseStoppedProcess(
      session,
      typeof stopped === 'bigint' ? stopped : stopped.context,
      opts,
    );
  }

  /**
   * Whether `e` ends a run the user stopped. One the gem answered is released
   * here, since nothing will debug it; it ends quietly, with no error prompt or
   * Debug offer (decided on #811). An answer naming an open Debugger's process is
   * kept, with a warning instead (see STILL_RUNNING_WARNING). Answers false for
   * every other error.
   */
  private endedByStop(session: ActiveSession, e: unknown): boolean {
    if (e instanceof NbCancelledError) return true;
    if (!(e instanceof DebuggableError && e.cancelled)) return false;
    logInfo(`[Session ${session.id}] Run stopped: ${e.message}`);
    if (this.answeredWithDebuggersProcess(session, e)) return true;
    this.releaseProcess(session, e);
    vscode.window.setStatusBarMessage('GemStone: Stopped.', 3000);
    return true;
  }

  /**
   * Whether the run that ended in `e` was answered with a process an open Debugger owns; if
   * so, keeps the process, unexports the answer's exception, and warns that the run may still
   * be going (see STILL_RUNNING_WARNING). Every run's error path asks this before marking the
   * code, opening a Debugger or reporting a verdict.
   */
  private answeredWithDebuggersProcess(session: ActiveSession, e: unknown): boolean {
    if (!(e instanceof DebuggableError && DebuggerPanel.owns(session.id, e.context))) return false;
    logInfo(
      `[Session ${session.id}] Answered with an open Debugger's process ${e.context}: ${e.message}`,
    );
    releaseExports(session, [e.exceptionObj]);
    vscode.window.showWarningMessage(STILL_RUNNING_WARNING);
    return true;
  }

  /**
   * Single shared notifier for a debuggable GemStone error. Offers ONE debugger
   * — the GemStone Debugger panel — plus the implicit Cancel/dismiss. Debug
   * OWNS the suspended `gsProcess`; dismissing clears the stack so the process
   * is released.
   *
   * The DAP debugger is not offered here. Two buttons for "debug this" is a
   * choice nobody wants at the moment their code broke, and the panel is the one
   * with the frame list, the variable pane, inline values and step points. The
   * `gemstone` debug type stays registered (see extension.ts) rather than being
   * torn out, but this notifier was its only caller: attaching needs a live
   * `gsProcess` OOP, which nothing else surfaces, so the DAP route is dormant.
   */
  private async promptDebuggableError(
    session: ActiveSession,
    gsProcess: bigint,
    msg: string,
    onComplete?: (resultOop: bigint) => void,
    askFirst = true,
  ): Promise<void> {
    const choice = askFirst
      ? await vscode.window.showErrorMessage(`GemStone error: ${msg}`, { modal: true }, 'Debug')
      : 'Debug';
    if (choice === 'Debug') {
      try {
        DebuggerPanel.create(session, gsProcess, msg, onComplete);
      } catch (err: unknown) {
        // If the panel fails to open, nothing owns the suspended process, so
        // release it rather than leaving it stalled on the server.
        logError(session.id, err instanceof Error ? err.message : String(err));
        this.releaseProcess(session, gsProcess);
      }
    } else {
      this.releaseProcess(session, gsProcess);
    }
  }

  /**
   * Convert a character offset within the user code to an editor Range.
   * The range highlights the line containing the error.
   */
  private offsetToEditorRange(
    editor: vscode.TextEditor,
    selection: vscode.Selection,
    userCode: string,
    userOffset: number,
  ): vscode.Range {
    const beforeError = userCode.substring(0, userOffset);
    const lines = beforeError.split('\n');
    const errorLineInCode = lines.length - 1; // 0-based line within user code
    const errorCol = lines[lines.length - 1].length;

    // Map to editor position relative to the selection start
    const editorLine = selection.start.line + errorLineInCode;
    const editorCol = errorLineInCode === 0 ? selection.start.character + errorCol : errorCol;

    const pos = new vscode.Position(editorLine, editorCol);
    // Highlight from the error position to the end of that line
    const lineEnd = editor.document.lineAt(editorLine).range.end;
    return new vscode.Range(pos, lineEnd);
  }

  /**
   * Run `start` once the session is free ({@link whenNotExecuting}), or, while it
   * still has a run on it — one the user stopped that is still finishing, or one
   * still going — tell them so and start nothing: until then GemStone refuses
   * every call on the session, clientForwarder mode's start included.
   */
  private async whenFree(session: ActiveSession, start: () => Promise<void>): Promise<void> {
    try {
      await this.whenNotExecuting(session, start);
    } catch (e) {
      // Already told: the refusal raises its own notice.
      if (!(e instanceof NbSessionBusyError)) throw e;
    }
  }

  /**
   * {@link whenSessionFree}, refused also while one of this executor's own runs
   * holds the session. An Execute It holds it past its poll (its error prompt,
   * showing its result), when the runner no longer counts it.
   */
  private async whenNotExecuting<T>(session: ActiveSession, start: () => Promise<T>): Promise<T> {
    if (this.executing.has(session.id)) throw refusedAsBusy(session);
    return await whenSessionFree(session, start);
  }

  private pollForCompletion<T>(
    session: ActiveSession,
    onReady: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    // Delegates to the shared non-blocking poll loop (nbRunner) so Execute/Display
    // It and the debugger's step/trim share ONE cancel/break/backoff/progress
    // implementation (no divergence). The Nb call is already started by the caller
    // (GciTsNbExecute above), so we only poll it to completion here.
    return pollNbToCompletion(session, onReady, {
      title: 'GemStone: Executing…',
      disposableProcess: true,
      // Every caller runs in clientForwarder mode, and after the runner stops
      // waiting the `finally`'s end is refused; this is where it can succeed.
      onAbandonedCollected: () => appendTranscriptOutput(endClientForwarderMode(session)),
    });
  }

  private pollForResult(session: ActiveSession): Promise<string> {
    return this.pollForCompletion(session, (signal) => this.fetchResultString(session, signal));
  }

  private pollForResultOop(session: ActiveSession): Promise<bigint> {
    return this.pollForCompletion(session, (signal) => this.fetchResultOop(session, signal));
  }

  private async fetchResultOop(session: ActiveSession, signal?: AbortSignal): Promise<bigint> {
    // Transcript writes arrive here as forwarder sends (error 2336) while the
    // code is still running: settleNbResult displays each one and resumes the
    // execution, only returning when a real result or error arrives.
    // Each resume keeps the flags the run started with (less Debug It's single
    // step): dropping the debug flag would disarm every breakpoint after the
    // first Transcript write.
    const onTranscript = (text: string): void => appendTranscriptOutput(text);
    const { result: resultOop, err: resultErr } = await settleNbResult(
      session,
      onTranscript,
      signal,
      CONTINUE_FLAGS,
    );
    if (resultErr.number !== 0) {
      const msg = resultErr.message || `GemStone error ${resultErr.number}`;
      const context = toBigInt(resultErr.context);
      if (context !== OOP_NIL && context !== 0n) {
        // Another run's process: running its breakpoint rules would move the Debugger's stack.
        if (DebuggerPanel.owns(session.id, context)) {
          throw new DebuggableError(
            msg,
            context,
            resultErr.number,
            answersStopRequest(session, resultErr.number),
            resultErr.exceptionObj,
          );
        }
        this.validateContextOop(session, context);
        if (resultErr.number === BREAKPOINT_ERROR) {
          // A breakpoint may carry a rule that passes this stop. Skipping can
          // move the run on to another stop, or to an error raised on the way —
          // so the debugger must open where it ended up, not on the breakpoint
          // we left.
          const stop = await resolveBreakpointStop(session, context, msg, {
            signal,
            onTranscript,
          });
          if (stop.kind === 'completed') return stop.resultOop;
          throw new DebuggableError(
            stop.message,
            stop.context,
            stop.errorNumber,
            stop.cancelled === true || answersStopRequest(session, stop.errorNumber),
          );
        }
        throw new DebuggableError(
          msg,
          context,
          resultErr.number,
          answersStopRequest(session, resultErr.number),
          resultErr.exceptionObj,
        );
      }
      throw new Error(msg);
    }
    return resultOop;
  }

  private async fetchResultString(session: ActiveSession, signal?: AbortSignal): Promise<string> {
    return this.printForDisplay(session, await this.fetchResultOop(session, signal));
  }

  /** A Display It result's print, cut as {@link resultPrintExpr} cuts it. The read blocks, which the cap keeps short. */
  private printForDisplay(session: ActiveSession, oop: bigint): string {
    return session.executeAndFetchString(resultPrintExpr(`(Object _objectForOop: ${oop})`));
  }

  // ── Inspect ──────────────────────────────────────────

  async inspectIt(): Promise<void> {
    const session = await this.sessionManager.resolveSession();
    if (!session) return;

    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showErrorMessage('No active text editor.');
      return;
    }

    let selection = editor.selection;
    if (selection.isEmpty) {
      const line = editor.document.lineAt(selection.active.line);
      selection = new vscode.Selection(line.range.start, line.range.end);
    }

    const code = editor.document.getText(selection);
    if (!code.trim()) {
      vscode.window.showWarningMessage('No code to execute.');
      return;
    }

    const label = code.trim().split('\n')[0].slice(0, 40);
    await this.executeAndInspect(session, code, label, FROM_EDITOR);
  }

  async inspectExpression(code: string, label: string): Promise<void> {
    const session = await this.sessionManager.resolveSession();
    if (!session) return;

    await this.executeAndInspect(session, code, label, FROM_EDITOR);
  }

  /**
   * Inspect in a given session, for a view that belongs to one, not the selected one. An
   * Inspector already open on the object the code answers is brought forward: matching by
   * name instead would pick a same-named class from another dictionary, or a method's
   * version from before it was recompiled.
   */
  async inspectExpressionIn(session: ActiveSession, code: string, label: string): Promise<void> {
    await this.executeAndInspect(session, code, label, FROM_VIEW);
  }

  private async executeAndInspect(
    session: ActiveSession,
    code: string,
    label: string,
    origin: InspectOrigin,
  ): Promise<void> {
    await this.whenFree(session, () => this.runInspection(session, code, label, origin));
  }

  /** Everything in `executeAndInspect` after the session check; see whenFree. */
  private async runInspection(
    session: ActiveSession,
    code: string,
    label: string,
    { dimsEditor, reusesInspector }: InspectOrigin,
  ): Promise<void> {
    const oopClassString = this.resolveUtf8ClassOopUsing(session);
    const open = reusesInspector ? revealOrInspect : routeInspect;

    // Dim the selected code in the active editor while executing
    const editor = dimsEditor ? vscode.window.activeTextEditor : undefined;
    if (editor) {
      editor.setDecorations(executingDecorationType, [editor.selection]);
    }

    this.setExecuting(session.id, true);
    try {
      // clientForwarder mode for the duration; see execute() above.
      appendTranscriptOutput(startClientForwarderMode(session, code));
      // Interpreted so a halt/error is steppable in the debugger; see execute().
      const { success, err: startErr } = session.GciTsNbExecute(
        code,
        oopClassString,
        OOP_ILLEGAL,
        OOP_NIL,
        GCI_PERFORM_FLAG_ENABLE_DEBUG | GCI_PERFORM_FLAG_INTERPRETED,
        0,
      );
      if (!success) {
        if (startErr.number === GCI_ERR_OP_IN_PROGRESS) {
          sayBusy(session);
          return;
        }
        const msg = `Execution failed to start: ${startErr.message || `error ${startErr.number}`}`;
        logError(session.id, msg);
        vscode.window.showErrorMessage(msg);
        return;
      }

      const oop = await this.pollForResultOop(session);

      open(session, oop, label);
    } catch (e: unknown) {
      if (this.endedByStop(session, e)) return;
      if (this.answeredWithDebuggersProcess(session, e)) return;
      const msg = e instanceof Error ? e.message : String(e);
      logError(session.id, msg);

      if (e instanceof DebuggableError) {
        // If it halts, resuming/stepping to completion should still inspect the
        // result — mirroring the success path above.
        await this.promptDebuggableError(session, e.context, msg, (resultOop: bigint) => {
          appendTranscriptOutput(drainTranscript(session));
          open(session, resultOop, label);
        });
      } else {
        vscode.window.showErrorMessage(`GemStone execution error: ${msg}`);
      }
    } finally {
      if (editor) {
        editor.setDecorations(executingDecorationType, []);
      }
      this.endForwarding(session);
      this.setExecuting(session.id, false);
    }
  }
}

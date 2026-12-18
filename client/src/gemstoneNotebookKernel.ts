import * as vscode from 'vscode';
import { SessionManager, ActiveSession } from './sessionManager';
import { logError } from './gciLog';
import { drainTranscript } from './transcriptSink';
import { appendTranscriptOutput } from './transcriptChannel';
import { describeSession, onDidChangeActiveSession } from './activeSessionDisplay';
import { NbCancelledError, NbRunOptions, NbSessionBusyError } from './nbRunner';
import { GciLibraryError } from './gciLibraryError';
import { GCI_ERR_OP_IN_PROGRESS } from './gciConstants';
import {
  ABORT_ERR_LOST_OT_ROOT,
  ERR_GEM_AUTO_ABORT,
  ERR_GEM_AUTO_LOST_OT,
} from './queries/transactionMode';

// Shared base for GemStone-backed notebook kernels. VS Code's built-in ipynb
// support owns the `jupyter-notebook` notebook type (Microsoft's Jupyter
// extension adds kernels to it but is not needed); any NotebookController
// registered against that type appears in its kernel picker, so opening a
// .ipynb and selecting a GemStone kernel routes cell execution through a
// GemStone session: the active one, or the one a per-session kernel is bound
// to (sessionKernels.ts). Concrete kernels (Grail Python, GemStone Smalltalk)
// differ only in id/label/cell language, bound session, and in how a cell's
// source is evaluated.

export const GEMSTONE_NOTEBOOK_TYPE = 'jupyter-notebook';

type CellOutcome = 'ran' | 'stopped' | 'refused';

/**
 * GemStone errors, besides its fatal ones, after which the cells queued behind a
 * cell shouldn't run: the session is busy, so they would be refused too, or the
 * gem aborted instead of running the cell, so they would run without it. A
 * Smalltalk cell doesn't see an automatic abort yet (#972).
 */
const REFUSALS = new Set([
  GCI_ERR_OP_IN_PROGRESS,
  ERR_GEM_AUTO_ABORT,
  ERR_GEM_AUTO_LOST_OT,
  ABORT_ERR_LOST_OT_ROOT,
]);

function isSessionRefusal(e: unknown): boolean {
  if (e instanceof NbSessionBusyError) return true;
  if (!(e instanceof GciLibraryError) || e.number === undefined) return false;
  // gcierr.ht's FATAL category: the session is gone, so every later cell would fail too.
  return Math.floor(e.number / 1000) === 4 || REFUSALS.has(e.number);
}

export interface NotebookKernelSpec {
  id: string;
  label: string;
  description: string;
  supportedLanguages: string[];
  /**
   * Evaluate one cell's source on the session and return the result string.
   * scopeId identifies the notebook (its URI) for kernels that keep
   * per-notebook state on the GemStone side; stateless kernels ignore it.
   * Runs non-blocking, handing `onStart` the run's canceller, so the cell's own
   * stop button stops it as every other stop control does. `stop` fires when that
   * button is pressed before the run has started (see `NbRunOptions.stopWhileWaitingForSession`).
   */
  evaluate: (
    session: ActiveSession,
    source: string,
    scopeId: string,
    onStart: NbRunOptions['onStart'],
    stop: AbortSignal,
  ) => string | Promise<string>;
  /**
   * Run every cell in this one session instead of the active one. In
   * multiple-session mode Jasper makes one such kernel per logged-in session
   * (see sessionKernels.ts), so the kernel picker lists each session.
   */
  sessionId?: number;
}

export interface NotebookCellResult {
  success: boolean;
  /** Cell output text: the eval result, or the error / hint message. */
  message: string;
}

// Both evaluation paths report compile and runtime errors *inline* in the
// result string (see queries/python.ts and queries/executeCode.ts):
// `Error: <class> — <messageText>`, plus a fixed hint when Grail isn't
// installed in the session. Classify by prefix. A genuine string result can
// never collide with the `Error: ` prefix because both paths return
// printString output, which wraps strings in quotes (`'Error: ...'`).
const ERROR_PREFIX = 'Error: ';
const GRAIL_HINT_PREFIX = 'Grail (GemStone-Python) not detected';

export function classifyCellResult(result: string): NotebookCellResult {
  if (result.startsWith(ERROR_PREFIX) || result.startsWith(GRAIL_HINT_PREFIX)) {
    return { success: false, message: result };
  }
  return { success: true, message: result };
}

export class GemStoneNotebookKernel {
  // Which session each notebook on a per-session kernel is bound to, so a
  // command acting on "the notebook's session" (Reset Grail Notebook Scope)
  // finds it rather than the active one.
  private static readonly boundSessions = new Map<vscode.NotebookDocument, number>();

  /** The session `doc` is bound to, or undefined when it follows the active session. */
  static sessionBoundTo(doc: vscode.NotebookDocument): number | undefined {
    return GemStoneNotebookKernel.boundSessions.get(doc);
  }

  protected readonly controller: vscode.NotebookController;
  private readonly evaluate: NotebookKernelSpec['evaluate'];
  private readonly baseLabel: string;
  private readonly sessionId: number | undefined;
  private executionOrder = 0;
  // Notebooks bound to this kernel, or that it is Preferred for — the ones
  // whose toolbar must redraw when the label changes — each with the affinity
  // to send back for the redraw (see refreshLabel).
  private readonly affinities = new Map<
    vscode.NotebookDocument,
    vscode.NotebookControllerAffinity
  >();
  private readonly subscriptions: vscode.Disposable[] = [];
  private disposed = false;

  constructor(
    protected sessionManager: SessionManager,
    spec: NotebookKernelSpec,
  ) {
    this.evaluate = spec.evaluate;
    this.controller = vscode.notebooks.createNotebookController(
      spec.id,
      GEMSTONE_NOTEBOOK_TYPE,
      spec.label,
    );
    this.controller.supportedLanguages = spec.supportedLanguages;
    this.controller.supportsExecutionOrder = true;
    this.controller.description = spec.description;
    this.controller.executeHandler = (cells) => this.executeCells(cells);

    this.baseLabel = spec.label;
    this.sessionId = spec.sessionId;
    this.subscriptions.push(
      this.controller.onDidChangeSelectedNotebooks(({ notebook, selected }) => {
        const bound = GemStoneNotebookKernel.boundSessions;
        if (selected) {
          if (!this.affinities.has(notebook)) {
            this.affinities.set(notebook, vscode.NotebookControllerAffinity.Default);
          }
          if (this.sessionId === undefined) bound.delete(notebook);
          else bound.set(notebook, this.sessionId);
          void this.adoptEmptyCells(notebook, spec.supportedLanguages);
        } else {
          // One it is Preferred for stays: the next label change redraws it too.
          if (this.affinities.get(notebook) === vscode.NotebookControllerAffinity.Default) {
            this.affinities.delete(notebook);
          }
          if (bound.get(notebook) === this.sessionId) bound.delete(notebook);
        }
      }),
      vscode.workspace.onDidCloseNotebookDocument((doc) => {
        this.affinities.delete(doc);
        GemStoneNotebookKernel.boundSessions.delete(doc);
      }),
    );
    if (this.sessionId === undefined) {
      this.subscriptions.push(onDidChangeActiveSession(sessionManager, () => this.refreshLabel()));
      this.refreshLabel();
    } else {
      const session = sessionManager.getSession(this.sessionId);
      this.controller.label = session
        ? `${this.baseLabel} · ${describeSession(session)}`
        : this.baseLabel;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.subscriptions.forEach((d) => d.dispose());
    this.controller.dispose();
  }

  // Switching kernels should switch the language of the cells not yet written
  // in, so a blank notebook follows the kernel. Written cells keep theirs:
  // Smalltalk source does not become Python by relabelling it.
  private async adoptEmptyCells(
    notebook: vscode.NotebookDocument,
    languages: string[],
  ): Promise<void> {
    const [language] = languages;
    for (const cell of notebook.getCells()) {
      if (
        cell.kind === vscode.NotebookCellKind.Code &&
        cell.document.getText().trim() === '' &&
        !languages.includes(cell.document.languageId)
      ) {
        await vscode.languages.setTextDocumentLanguage(cell.document, language);
      }
    }
  }

  protected prefer(doc: vscode.NotebookDocument): void {
    this.affinities.set(doc, vscode.NotebookControllerAffinity.Preferred);
    this.controller.updateNotebookAffinity(doc, vscode.NotebookControllerAffinity.Preferred);
  }

  // Cells run in the active session, so the kernel label — the notebook's
  // top-right corner — names it, marked "active" to tell it apart from the
  // kernel bound to that same session. VS Code's kernel toolbar does not redraw on a
  // label change, only on an affinity change, so re-send each notebook's own
  // affinity after it — Default is enough, and does not promote a notebook
  // that was only selected into one this kernel is suggested for.
  // After, not with: a label change reaches VS Code on a microtask while an
  // affinity change goes at once, so an immediate nudge redraws the old label.
  private refreshLabel(): void {
    const session = this.sessionManager.getSelectedSession();
    this.controller.label = session
      ? `${this.baseLabel} · active ${describeSession(session)}`
      : this.baseLabel;
    setTimeout(() => {
      if (this.disposed) return;
      for (const [doc, affinity] of this.affinities) {
        this.controller.updateNotebookAffinity(doc, affinity);
      }
    }, 0);
  }

  // Cells run one after another: they share one session, which runs one call at
  // a time. A stopped cell stops the cells queued after it too, as in Jupyter, and
  // so does a cell the session refused (see REFUSALS).
  private async executeCells(cells: vscode.NotebookCell[]): Promise<void> {
    for (const cell of cells) {
      if ((await this.executeCell(cell)) !== 'ran') return;
    }
  }

  /**
   * Answers 'stopped' when the user stopped the cell, and 'refused' when there
   * was no session to run it, or the session refused it.
   */
  private async executeCell(cell: vscode.NotebookCell): Promise<CellOutcome> {
    const execution = this.controller.createNotebookCellExecution(cell);
    execution.executionOrder = ++this.executionOrder;
    execution.start(Date.now());
    // As Jupyter does: the last run's output would otherwise sit there while this
    // one runs, and a "Stopped." from it reads as this run's outcome.
    await execution.clearOutput();
    const outcome = await this.runCell(cell, execution);
    if (outcome === 'stopped') {
      await execution.replaceOutput([
        new vscode.NotebookCellOutput([
          vscode.NotebookCellOutputItem.text('Stopped.', 'text/plain'),
        ]),
      ]);
      // Neither success nor failure: the cell has no outcome of its own.
      execution.end(undefined, Date.now());
    }
    return outcome;
  }

  private async runCell(
    cell: vscode.NotebookCell,
    execution: vscode.NotebookCellExecution,
  ): Promise<CellOutcome> {
    const { token } = execution;
    if (token.isCancellationRequested) return 'stopped';

    const source = cell.document.getText();
    if (!source.trim()) {
      await execution.replaceOutput([]);
      execution.end(true, Date.now());
      return 'ran';
    }

    const session =
      this.sessionId === undefined
        ? await this.sessionManager.resolveSession()
        : this.sessionManager.getSession(this.sessionId);
    if (!session) {
      await this.endWithError(
        execution,
        this.sessionId === undefined
          ? 'No GemStone session is active. Log in from the Logins & Sessions view, then re-run the cell.'
          : `Session ${this.sessionId} has logged out. Pick another kernel, then re-run the cell.`,
      );
      return 'refused';
    }
    // Pressed while the session was being picked.
    if (token.isCancellationRequested) return 'stopped';

    let cancel: (() => void) | undefined;
    let stopRequested = (): boolean => false;
    const stoppedBeforeStart = new AbortController();
    const onStop = token.onCancellationRequested(() => {
      stoppedBeforeStart.abort();
      cancel?.();
    });
    let result: NotebookCellResult;
    let refused = false;
    try {
      const scopeId = cell.notebook.uri.toString();
      result = classifyCellResult(
        await this.evaluate(
          session,
          source,
          scopeId,
          (c, requested) => {
            cancel = c;
            stopRequested = requested;
            if (token.isCancellationRequested) c();
          },
          stoppedBeforeStart.signal,
        ),
      );
    } catch (e: unknown) {
      // Stopped before it started: still a stop, even if the session was then
      // found busy.
      if (e instanceof NbCancelledError || stopRequested() || stoppedBeforeStart.signal.aborted) {
        return 'stopped';
      }
      const msg = e instanceof Error ? e.message : String(e);
      logError(session.id, `Notebook cell failed: ${msg}`);
      await this.endWithError(execution, msg);
      refused = isSessionRefusal(e);
      return refused ? 'refused' : 'ran';
    } finally {
      onStop.dispose();
      // Show Transcript output the cell buffered server-side: Grail Python
      // cells don't stream it live. For Smalltalk cells this drains nothing.
      // Not from a session that refused the cell: the drain would fail the same way.
      if (!refused) appendTranscriptOutput(drainTranscript(session));
    }

    // The cell's error guard turns the gem's answer to a stop into an ordinary
    // error result.
    if (stopRequested()) return 'stopped';
    if (result.success) {
      await execution.replaceOutput([
        new vscode.NotebookCellOutput([
          vscode.NotebookCellOutputItem.text(result.message, 'text/plain'),
        ]),
      ]);
      execution.end(true, Date.now());
    } else {
      await this.endWithError(execution, result.message);
    }
    return 'ran';
  }

  protected async endWithError(
    execution: vscode.NotebookCellExecution,
    message: string,
  ): Promise<void> {
    const error = new Error(message);
    error.name = 'GemStoneError';
    // The JavaScript stack says nothing about the GemStone error.
    error.stack = undefined;
    await execution.replaceOutput([
      new vscode.NotebookCellOutput([vscode.NotebookCellOutputItem.error(error)]),
    ]);
    execution.end(false, Date.now());
  }
}

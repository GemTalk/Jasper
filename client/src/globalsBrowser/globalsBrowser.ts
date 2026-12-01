import * as vscode from 'vscode';
import * as crypto from 'crypto';
import { ActiveSession } from '../sessionManager';
import * as queries from '../browserQueries';
import { globalLookup } from './queries/getGlobalsForDictionary';
import { logError } from '../gciLog';
import { globalsBrowserHtml } from './globalsBrowserHtml';
import { SessionPanelTitle } from '../activeSessionDisplay';

/** How a Globals tab opens an inspector; supplied by the extension at activation. */
export interface GlobalsInspector {
  /** Bring forward an inspector already open on `label`; answers whether there was one. */
  reveal(session: ActiveSession, label: string): boolean;
  inspect(session: ActiveSession, code: string, label: string): Promise<void>;
}

/** One tab per session and dictionary, so two dictionaries can sit side by side. */
export class GlobalsBrowser {
  private static panels = new Map<number, GlobalsBrowser>();
  private static nextTabId = 1;
  private static inspector: GlobalsInspector | undefined;

  /** Registers the row's right-click Inspect command. */
  static registerCommands(inspector: GlobalsInspector): vscode.Disposable {
    GlobalsBrowser.inspector = inspector;
    return vscode.commands.registerCommand('gemstone.globals.inspect', (context: unknown) =>
      GlobalsBrowser.inspectFromContextMenu(context),
    );
  }

  private readonly tabId = GlobalsBrowser.nextTabId++;

  private readonly panel: vscode.WebviewPanel;
  private disposables: vscode.Disposable[] = [];
  private isReady = false;
  // A reload can finish after its tab was closed; a closed webview takes no messages.
  private isDisposed = false;
  private pendingMessage: object | null = null;

  static async showOrUpdate(
    session: ActiveSession,
    dictName: string,
    dictIndex: number,
  ): Promise<void> {
    // Read before looking for a tab: the read waits in the session's query queue, and
    // a tab for this dictionary may have opened in the meantime.
    const globals = await queries.getGlobalsForDictionary(session, dictIndex, dictName);

    const existing = GlobalsBrowser.forSession(session.id).find((b) => b.dictName === dictName);
    if (existing) {
      existing.dictIndex = dictIndex;
      existing.panel.reveal(undefined, true);
      existing.send(globals);
      return;
    }

    // The first tab opens in column 1; later ones open in column 2, beside it.
    const column = GlobalsBrowser.panels.size === 0 ? vscode.ViewColumn.One : vscode.ViewColumn.Two;
    const panel = vscode.window.createWebviewPanel(
      'gemstoneGlobalsBrowser',
      `Globals: ${dictName}`,
      column,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [],
      },
    );

    const browser = new GlobalsBrowser(panel, session, dictName, dictIndex);
    GlobalsBrowser.panels.set(browser.tabId, browser);
    browser.send(globals);
  }

  private static forSession(sessionId: number): GlobalsBrowser[] {
    return [...GlobalsBrowser.panels.values()].filter((b) => b.session.id === sessionId);
  }

  /** Re-read the session's open tabs, after an abort has replaced the session's view. */
  static async refreshForSession(sessionId: number): Promise<void> {
    await Promise.all(GlobalsBrowser.forSession(sessionId).map((browser) => browser.reload()));
  }

  /** The `gemstone.globals.inspect` command, run from a row's right-click menu. */
  static inspectFromContextMenu(context: unknown): void {
    const { tabId, globalName } = (context ?? {}) as {
      tabId?: number;
      globalName?: string;
    };
    if (tabId === undefined || globalName === undefined) return;
    GlobalsBrowser.panels.get(tabId)?.inspect(globalName);
  }

  static disposeForSession(sessionId: number): void {
    for (const browser of GlobalsBrowser.forSession(sessionId)) browser.panel.dispose();
  }

  private constructor(
    panel: vscode.WebviewPanel,
    private readonly session: ActiveSession,
    private readonly dictName: string,
    private dictIndex: number,
  ) {
    this.panel = panel;
    // Two sessions can each have a tab on the same dictionary; the session tag tells them apart.
    this.disposables.push(new SessionPanelTitle(panel, session.id, `Globals: ${dictName}`));
    this.panel.webview.html = this.getHtml();

    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);

    this.panel.webview.onDidReceiveMessage(
      (message) => {
        if (message.command === 'ready') {
          this.isReady = true;
          this.flush();
        } else if (message.command === 'inspectGlobal') {
          this.inspect(message.name as string);
        }
      },
      null,
      this.disposables,
    );
  }

  // Looked up in this tab's own session and dictionary, never by bare name: the name
  // alone resolves through the whole symbol list and would find a same-named global in
  // an earlier dictionary. Inspecting the same global twice focuses the inspector it
  // already opened.
  private inspect(globalName: string): void {
    const inspector = GlobalsBrowser.inspector;
    if (!inspector) return;
    const label = `${globalName} (${this.dictName})`;
    if (inspector.reveal(this.session, label)) return;
    void inspector.inspect(
      this.session,
      globalLookup(this.dictName, this.dictIndex, globalName),
      label,
    );
  }

  private async reload(): Promise<void> {
    try {
      const globals = await queries.getGlobalsForDictionary(
        this.session,
        this.dictIndex,
        this.dictName,
      );
      this.send(globals);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      logError(this.session.id, `Could not refresh the globals of ${this.dictName}: ${msg}`);
      this.post({
        command: 'loadError',
        message: `Could not read the globals of ${this.dictName}: ${msg}`,
      });
    }
  }

  private send(globals: queries.GlobalEntry[]): void {
    this.post({ command: 'loadGlobals', items: globals, tabId: this.tabId });
  }

  private post(message: object): void {
    this.pendingMessage = message;
    this.flush();
  }

  private flush(): void {
    if (this.isReady && !this.isDisposed && this.pendingMessage !== null) {
      this.panel.webview.postMessage(this.pendingMessage);
      this.pendingMessage = null;
    }
  }

  private dispose(): void {
    this.isDisposed = true;
    GlobalsBrowser.panels.delete(this.tabId);
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
  }

  private getHtml(): string {
    return globalsBrowserHtml(crypto.randomBytes(16).toString('hex'));
  }
}

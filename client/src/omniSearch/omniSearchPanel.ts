/**
 * GemStone Search Phase-2 "Spotter" — a webview panel that replaces the Phase-1 `vscode.QuickPick`
 * chrome (issue #378). The search behaviour is identical (it drives the pure `OmniEngine`); the
 * webview buys what the QuickPick title bar could not: real labeled scope TABS (not a cramped icon
 * row), our own case-correct match HIGHLIGHTS, an always-on case indicator, a source PREVIEW pane,
 * an exact/− total-count footer with elegant load-more controls, and — because a panel persists as
 * an editor tab — the ability to open a result BESIDE it without dismissing the search.
 *
 * This module is the thin `vscode` shell: panel lifecycle, the HTML/CSS shell, and the message pump
 * between the webview (`omniSearchView.js`) and the engine + injected activation/preview callbacks.
 * All search logic lives in the unit-tested `omniEngine.ts`; the DOM behaviour lives in the
 * jsdom-tested `omniSearchView.js`. The session-bound wiring (providers, activation, preview source)
 * is built by `omniSearchCommand.ts` and injected, so this file needs no stone session directly.
 */
import { isQuickMessage } from '../assistant/quickAsk';
import { type SearchQuestion, onSearchQuestion, stopSearchQuestion } from './searchAsk';
import * as vscode from 'vscode';
import { SessionPanelTitle } from '../activeSessionDisplay';
import { OmniConfig, OmniResult } from './omniTypes';
import type { SettingDetails } from './providers/settingsProvider';
import { createOmniEngine, OmniEngineDeps, OmniViewData } from './omniEngine';
import { revealTestForResult } from './omniActions';
import {
  configMessage,
  dispatchEngineMessage,
  NO_SESSION_MESSAGE,
  previewMessageFor,
  readPreviewSource,
  renderOmniHtml,
  resultsMessage,
  WaitingForRunFollower,
  type PreviewOptions,
} from './omniSearchShared';

/** Everything the panel needs, injected by the command layer (keeps this file stone-free). */
export interface OmniPanelDeps extends OmniEngineDeps {
  /** The session these providers are bound to, so a class-compile / sync notification for a
   *  different session is ignored. */
  sessionId: number;
  /** Activate a result. `beside` opens it in a group beside the Spotter (pinned mode); when false it
   *  opens in the active group like the Phase-1 dialog. `preserveFocus` keeps the field focused. */
  activate: (
    result: OmniResult,
    opts: { beside: boolean; preserveFocus: boolean },
  ) => void | Promise<void>;
  /** Source text to preview for a result (method source / class definition); '' for none. */
  previewSource: (result: OmniResult, opts?: PreviewOptions) => string | Promise<string>;
  /** What the preview pane shows for a Settings row; undefined for a key Jasper doesn't contribute. */
  settingDetails?: (key: string) => SettingDetails | undefined;
  onError?: (message: string) => void;
  /** Drop the session's cached ClassOrganizer. Run first by an explicit refresh, even on the Settings
   *  tab where the reload itself waits: Source, Literals and the senders/references pivot search through it, so rebuilding
   *  only the corpora would leave them blind to a class created in a workspace. */
  dropClassIndex?: () => void;
}

/** Messages the webview sends to the host. */
type OmniInbound =
  | SearchQuestion
  | { command: 'ready' }
  | { command: 'query'; value: string }
  | { command: 'setScope'; scopeId: OmniConfig['enabledCategories'][number] | null }
  | { command: 'toggleCase' }
  | { command: 'toggleRegex'; scopeId?: OmniConfig['enabledCategories'][number] | null }
  | { command: 'submit'; value: string }
  | { command: 'togglePin' }
  | { command: 'loadMore' }
  | { command: 'loadAll' }
  | { command: 'activate'; id: number; side: boolean }
  | { command: 'revealTest'; id: number }
  | { command: 'references'; id: number }
  | { command: 'referencesInline'; id: number }
  | { command: 'previewReference'; refId: number }
  | { command: 'openReference'; refId: number }
  | { command: 'back' }
  | { command: 'preview'; id: number }
  | { command: 'refresh' }
  | { command: 'close' };

export class OmniSearchPanel {
  private static current: OmniSearchPanel | undefined;
  private readonly panel: vscode.WebviewPanel;
  // Not readonly, and not always there: `rebindTo` replaces it when the Spotter is pointed at another
  // session, and `clearSession` drops it when the last session logs out. Undefined IS the gate that
  // stops `onMessage` answering out of a session that no longer exists — the Spotter's equivalent of
  // the docked provider's `ensureEngine` check.
  private engine: ReturnType<typeof createOmniEngine> | undefined;
  private readonly waitingForRun = new WaitingForRunFollower();
  private disposables: vscode.Disposable[] = [];
  private readonly title: SessionPanelTitle;
  // Dialog vs. pinned. Unpinned (default) makes the Spotter behave like the Phase-1 QuickPick: it
  // closes on focus-out and on picking a result. Pinned keeps it open and switches activation to
  // open-beside. "Pinned" IS VS Code's own tab-pin (right-click tab → Pin, or our 📌 button, which
  // drives the same native command) — one source of truth, so both act identically. Cached here and
  // refreshed from `onDidChangeTabs`.
  private pinned = false;
  /** Text to search for once a newly opened Spotter's webview has loaded. */
  private seedOnReady: string | undefined;
  private pageReady = false;
  // Guard so an initial "inactive" view-state event can't dispose the panel before it's ever focused.
  private hasBeenActive = false;

  /** Open (or reveal) the Spotter. Only one exists at a time. A second invocation for the SAME
   *  session just refocuses it; one for a DIFFERENT session re-points it at that session's deps. */
  static show(deps: OmniPanelDeps, seed?: string): void {
    const existing = OmniSearchPanel.current;
    if (existing) {
      if (existing.deps.sessionId !== deps.sessionId) {
        // Different session: the open Spotter's engine — and the providers, activation and preview
        // inside it — came from the OLD session's `deps`, so a bare reveal would keep searching and
        // opening against the previous session with no sign anything is wrong (the reported
        // two-session bug). Re-point it, which also clears the old session's results off the screen.
        existing.rebindTo(deps);
      }
      existing.panel.reveal(existing.panel.viewColumn);
      existing.panel.webview.postMessage({ command: 'focusInput', seed });
      // Before `ready` that message is lost, so `ready` sends this text instead. After it, this is the
      // newest text, and an earlier click's, still held while the data loads, must not follow it.
      if (seed) existing.seedOnReady = existing.pageReady ? undefined : seed;
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'gemstoneOmniSearch',
      'GemStone Search',
      { viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] },
    );
    OmniSearchPanel.current = new OmniSearchPanel(panel, deps);
    OmniSearchPanel.current.seedOnReady = seed;
  }

  /** Fold a locally-compiled class into the open Spotter's cache (if any), redrawing only if it
   *  affects the current results. No-op unless a Spotter bound to that session is open (typically a
   *  pinned one — an unpinned Spotter has already closed on focus-out by the time you compile). */
  static onClassCompiled(sessionId: number, className: string, dictName?: string): void {
    const panel = OmniSearchPanel.current;
    if (!panel?.engine || panel.deps.sessionId !== sessionId) return;
    void panel.engine
      .applyChange({ kind: 'class', className, dictName })
      .then((view) => view && panel.postView(view));
  }

  /** Rebuild the open Spotter's cached corpora on a session sync (commit/abort), or once a session
   *  that refused a load because a run held it frees up, then redraw. */
  static onSessionSynced(sessionId: number): void {
    const panel = OmniSearchPanel.current;
    if (!panel?.engine || panel.deps.sessionId !== sessionId) return;
    void panel.engine.resync(panel.deps.onError).then((view) => view && panel.postView(view));
  }

  /** The user made a different session active. An open Spotter is bound to ONE session — its
   *  providers, activation and preview all close over it — so it has to be re-pointed at the new one,
   *  and everything on screen (results, query, pivot, preview) has to go with it: those rows were read
   *  out of the session just left, yet activating one would open a document against the session that is
   *  now current (issue #517).
   *
   *  `resolveDeps` is a thunk so nothing is built when no Spotter is open. It answering null means
   *  there is nothing left to search (the last session logged out). Reaching that branch at all means a
   *  PINNED Spotter: an unpinned one is a dialog that disposes on focus-out, so clicking away to log out
   *  closes it first and `current` is already undefined. A pinned tab is one the user asked to keep, so
   *  it stays — but it is cleared right down to its engine, rather than showing a departed session's
   *  results. */
  static onSessionSelectionChanged(resolveDeps: () => OmniPanelDeps | null): void {
    const panel = OmniSearchPanel.current;
    if (!panel) return; // nothing open — don't build providers for a Spotter that isn't there
    const deps = resolveDeps();
    if (!deps) {
      panel.clearSession();
      return;
    }
    // The engine, not just the id: a logout drops the engine, and logging back in can hand back the
    // SAME session id — comparing ids alone would call that a no-op and leave the Spotter engine-less
    // for good.
    if (panel.engine && panel.deps.sessionId === deps.sessionId) return;
    panel.rebindTo(deps);
  }

  /** The user asked for a refresh (⟳ in the panel / `gemstone.search.refresh`): rebuild every cached
   *  corpus from the stone and re-run the current search, so code created or removed by EXECUTING it
   *  (a workspace doit, a `compileMethod:`) is picked up without waiting for a commit or abort. On the
   *  Settings tab the engine defers that until another tab needs it. */
  static refresh(): void {
    void OmniSearchPanel.current?.refresh();
  }

  /** A setting's value changed: the Spotter re-reads the details of a setting it is showing. */
  static onSettingValueChanged(): void {
    void OmniSearchPanel.current?.panel.webview.postMessage({ command: 'settingsChanged' });
  }

  private constructor(
    panel: vscode.WebviewPanel,
    private deps: OmniPanelDeps,
  ) {
    this.panel = panel;
    this.title = new SessionPanelTitle(panel, deps.sessionId, 'GemStone Search');
    this.disposables.push(this.title);
    this.engine = createOmniEngine(deps);
    this.followWaitingForRun(deps);
    this.panel.webview.html = this.getHtml();

    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.panel.webview.onDidReceiveMessage(
      (m: OmniInbound) => void this.onMessage(m),
      null,
      this.disposables,
    );
    // Dialog behaviour: when unpinned, close on focus-out — the same "disappears when you click
    // away" feel as the Phase-1 QuickPick. Pinned panels (native tab pin) stay put.
    this.panel.onDidChangeViewState(
      (e) => {
        if (e.webviewPanel.active) this.hasBeenActive = true;
        else if (this.hasBeenActive && !this.pinned) this.panel.dispose();
      },
      null,
      this.disposables,
    );
    // Keep our pinned state in lockstep with VS Code's own tab pin, so pinning the tab natively (or
    // via our 📌, which runs the same command) behaves identically.
    this.panel.onDidChangeViewState(() => this.syncPinnedFromTab(), null, this.disposables);
    vscode.window.tabGroups.onDidChangeTabs(() => this.syncPinnedFromTab(), null, this.disposables);
  }

  /** Our webview's editor tab, located by its webview view-type, or undefined if not found. */
  private ourTab(): vscode.Tab | undefined {
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        if (
          tab.input instanceof vscode.TabInputWebview &&
          tab.input.viewType.includes('gemstoneOmniSearch')
        ) {
          return tab;
        }
      }
    }
    return undefined;
  }

  /** Re-read the native tab-pin state; if it changed, cache it and tell the webview to update the
   *  pin button (so our 📌 and the native pin always show the same state). */
  private syncPinnedFromTab(): void {
    const nowPinned = this.ourTab()?.isPinned ?? false;
    if (nowPinned === this.pinned) return;
    this.pinned = nowPinned;
    this.panel.webview.postMessage({ command: 'pinned', pinned: this.pinned });
  }

  /** Point this Spotter at another session: a new engine over the new deps, a cleared webview, and a
   *  fresh prime. Everything else about the panel — the tab, its pin, the loaded HTML and the message
   *  wiring — is session-independent and stays, so the user keeps the tab they opened. */
  private rebindTo(deps: OmniPanelDeps): void {
    this.deps = deps;
    this.title.setSession(deps.sessionId);
    this.engine?.dispose();
    this.engine = createOmniEngine(deps);
    this.reset();
    this.followWaitingForRun(deps);
    this.panel.webview.postMessage(configMessage(deps.config, this.pinned, this.engine.state()));
    void this.engine.prime(deps.onError);
  }

  /** Clear the webview back to an empty search (no query, no results, no pivot, no preview). */
  private reset(): void {
    this.panel.webview.postMessage({ command: 'reset' });
  }

  /** The last session went away, with a pinned Spotter still on screen (see onSessionSelectionChanged
   *  for why it must be pinned to get here). Wiping the screen is not enough: the engine still holds that
   *  session's primed corpora, and `deps.activate` still closes over its GCI handle, so anything the user
   *  typed next would answer with rows out of a session that is gone and open documents against it — the
   *  very failure this hook exists to prevent, just reached through a logout instead of a switch. So the
   *  engine goes too, and `onMessage` shows the notice until a login rebinds us. */
  private clearSession(): void {
    this.engine?.dispose();
    this.waitingForRun.dispose();
    this.engine = undefined;
    this.reset();
    this.panel.webview.postMessage({ command: 'error', message: NO_SESSION_MESSAGE });
  }

  /** Reload every cached corpus and re-run the current term. See the static `refresh` for why. */
  private async refresh(): Promise<void> {
    const engine = this.engine;
    if (!engine) return; // logged out: nothing to reload, and the notice is already up
    this.deps.dropClassIndex?.();
    this.panel.webview.postMessage({ command: 'busy', on: true });
    let view: OmniViewData | null = null;
    try {
      // `refresh`, not `resync`: an open references list is as stale as the corpora, so it is re-fetched
      // rather than left alone the way a commit leaves it.
      view = await engine.refresh(this.deps.onError);
    } catch (e: unknown) {
      // The palette command and the title-bar ⟳ reach `refresh()` with no catch of their own (see the
      // static `refresh`), so without this a rejection — `resolveReferences` against a busy session, say
      // — would go unhandled and strand the panel faded forever.
      const message = e instanceof Error ? e.message : String(e);
      this.deps.onError?.(message);
      this.panel.webview.postMessage({ command: 'error', message });
    }
    // A view takes the spinner off by replacing the results. Without one — superseded by a newer call,
    // or the throw above — it has to come off explicitly, or the panel stays faded for good.
    if (view) this.postView(view);
    else this.panel.webview.postMessage({ command: 'busy', on: false });
  }

  /** Send a fresh view to the webview, decorated with the current chrome state. */
  private postView(view: OmniViewData): void {
    if (!this.engine) return;
    const st = this.engine.state();
    this.panel.webview.postMessage(
      resultsMessage(view, {
        config: this.deps.config,
        scopeId: st.scopeId,
        caseSensitive: st.caseSensitive,
        pinned: this.pinned,
        excludedFromAll: st.excludedFromAll,
        matchMode: st.matchMode,
        regex: st.regex,
        regexAvailable: st.regexAvailable,
        term: st.term,
      }),
    );
  }

  private async onMessage(m: OmniInbound): Promise<void> {
    const engine = this.engine;
    if (!engine) {
      // Logged out (see clearSession), but the tab is still here, so keystrokes still arrive. Answer
      // with the notice rather than searching a departed session's corpora. `close` still means close.
      if (m.command === 'close') this.panel.dispose();
      else this.panel.webview.postMessage({ command: 'error', message: NO_SESSION_MESSAGE });
      return;
    }
    try {
      if (isQuickMessage(m)) {
        const term = engine.state().term;
        return await onSearchQuestion(
          this,
          m,
          `The user is looking at Jasper's GemStone Search${term ? `, searching for "${term}"` : ''}.`,
          'GemStone Search',
          (id) => engine.resultFor(id),
          (r) => readPreviewSource(this.deps, r),
          (r) => void this.panel.webview.postMessage(r),
        );
      }
      const engineOp = dispatchEngineMessage(engine, m);
      if (engineOp) {
        await this.run(() => engineOp);
        return;
      }
      switch (m.command) {
        case 'ready': {
          this.pageReady = true;
          this.panel.webview.postMessage(
            configMessage(this.deps.config, this.pinned, engine.state()),
          );
          await engine.prime(this.deps.onError);
          if (this.seedOnReady) {
            this.panel.webview.postMessage({ command: 'focusInput', seed: this.seedOnReady });
            this.seedOnReady = undefined;
          }
          return;
        }
        case 'togglePin':
          // Drive VS Code's OWN tab pin so our 📌 and the native pin are the same control. The
          // webview is focused when the button is clicked, so our tab is the active editor these
          // commands target; `onDidChangeTabs` then syncs `this.pinned` + the button state.
          await vscode.commands.executeCommand(
            this.pinned ? 'workbench.action.unpinEditor' : 'workbench.action.pinEditor',
          );
          return;
        case 'activate': {
          const result = engine.resultFor(m.id);
          if (!result) return;
          // Unpinned = dialog: open in the active group and dismiss the Spotter (Phase-1 feel).
          // Pinned = persistent: open BESIDE, and Ctrl+Enter (side) keeps focus in the field.
          await this.deps.activate(result, {
            beside: this.pinned,
            preserveFocus: this.pinned && m.side,
          });
          if (!this.pinned) this.panel.dispose();
          return;
        }
        case 'revealTest': {
          // Shift+Enter: go to the result in the Testing view instead of opening it.
          // The Spotter stays put — you are moving to another view, not dismissing this one.
          const result = engine.resultFor(m.id);
          if (result) await revealTestForResult(result);
          return;
        }
        case 'preview': {
          const result = engine.resultFor(m.id);
          if (result)
            this.panel.webview.postMessage(await previewMessageFor(result, m.id, this.deps));
          return;
        }
        case 'referencesInline': {
          // Load a row's senders/references into the sticky preview-pane list (leaves the search list
          // and its state untouched). `forId` lets the webview drop a stale reply if the row moved on.
          const preview = await engine.referencesFor(m.id);
          if (preview) {
            this.panel.webview.postMessage({
              command: 'refPreview',
              forId: m.id,
              title: preview.title,
              highlightTerm: preview.highlightTerm,
              rows: preview.rows,
            });
          }
          return;
        }
        case 'previewReference': {
          // Source of a single reference row, for the inline (EI Meta-tab style) expand in the list.
          const result = engine.referenceResultFor(m.refId);
          const source = result
            ? await readPreviewSource(this.deps, result, { reference: true })
            : '';
          this.panel.webview.postMessage({ command: 'referenceSource', refId: m.refId, source });
          return;
        }
        case 'openReference': {
          const result = engine.referenceResultFor(m.refId);
          if (!result) return;
          // Opening source from the refs list must NOT dismiss the Spotter — open beside it and keep
          // focus in the field so the sticky list stays put for the next pick.
          await this.deps.activate(result, { beside: true, preserveFocus: true });
          return;
        }
        case 'refresh':
          await this.refresh();
          return;
        case 'close':
          this.panel.dispose();
          return;
      }
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      this.deps.onError?.(message);
      this.panel.webview.postMessage({ command: 'error', message, failed: m.command });
      // As in the docked panel: the op may have changed the engine before it failed.
      if (this.engine)
        this.panel.webview.postMessage(
          configMessage(this.deps.config, this.pinned, this.engine.state()),
        );
    }
  }

  /** Run an engine call that returns a view (or null if superseded) and post it if fresh. */
  private async run(op: () => Promise<OmniViewData | null>): Promise<void> {
    // Leaving the Settings tab can load every corpus first; show that it is working meanwhile.
    const mayReload = this.engine?.reloadOwed() ?? false;
    if (mayReload) this.panel.webview.postMessage({ command: 'busy', on: true });
    const view = await op();
    if (view) this.postView(view);
    else if (mayReload) this.panel.webview.postMessage({ command: 'busy', on: false });
  }

  private dispose(): void {
    stopSearchQuestion(this);
    if (OmniSearchPanel.current === this) OmniSearchPanel.current = undefined;
    this.engine?.dispose();
    this.waitingForRun.dispose();
    this.panel.dispose();
    for (const d of this.disposables) d.dispose();
  }

  private getHtml(): string {
    return renderOmniHtml({ showPin: true });
  }

  private followWaitingForRun(deps: OmniPanelDeps): void {
    this.waitingForRun.follow(deps, (m) => void this.panel.webview.postMessage(m));
  }
}

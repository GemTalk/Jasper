/**
 * GemStone Search as a bottom-PANEL webview view (`ui: "panel"`), alongside Terminal / Output. Unlike the
 * editor-tab Spotter it's a docked tool: no pin, no auto-close, no open-beside — activating a result
 * just opens it in the editor area ABOVE the panel, and the search stays put below. It shares all the
 * chrome + engine plumbing with the tab host via `omniSearchShared.ts`.
 *
 * The provider is registered once at activation, before any session exists, and the view can be shown
 * at any time — so it resolves the session + builds its (session-bound) engine LAZILY, rebuilding when
 * the session changes. `resolveContext` (built by the command layer) yields the current session's deps
 * or null when there's nothing to search. With no session the panel still searches Jasper's settings
 * (`loggedOutContext`): a user who cannot log in yet is the one most likely to need a setting.
 *
 * The cached engine also captures the `gemstone.omniSearch` settings that were live when it was built,
 * so the command layer calls `onConfigChanged()` (from an `onDidChangeConfiguration` listener) to drop
 * the engine when those settings change — otherwise a settings edit made while the panel is open would
 * be silently ignored until the session changed or the window reloaded. The new engine keeps the old
 * one's toggles (.*, Aa, match algorithm, scope) except one whose own setting changed
 * (`carriedEngineState`). Switching the SELECTED session
 * calls `onSessionSelectionChanged()` for the same reason, and additionally wipes the webview: the
 * engine is rebuilt lazily either way, but until it is, everything on screen — query, results, pivot,
 * preview — belongs to a session the user has left (issue #517).
 *
 * Every catch-up is gated on the view being VISIBLE, because the engine outlives a hidden panel and
 * reloading its corpora costs image-wide synchronous GCI executes. A hidden panel therefore only notes
 * that it is out of date — a dropped engine for config, `syncPending` for a commit/abort,
 * `refreshPending` for an explicit refresh — and pays for it on the next reveal or webview message,
 * never on the hidden path itself.
 */
import { MethodNote, methodNoteKey } from '../assistant/queries/startingPoints';
import type { FoundStep } from '../assistant/queries/trail';
import { ClassChain, HierarchyNode, hierarchyTree } from '../assistant/queries/hierarchy';
import {
  AnswerData,
  AnswerFormat,
  answerClasses,
  answerMethods,
  answerSteps,
  answerTable,
  defaultFormat,
  TableRow,
} from '../assistant/answerFormats';
import { AssistantResultsView } from './assistantResultsView';
import { ASSISTANT_RESULTS_MIN_HEIGHT, ViewGrower } from './viewGrower';
import * as vscode from 'vscode';
import {
  CarriedEngineState,
  carriedEngineState,
  createOmniEngine,
  OmniEngine,
  OmniViewData,
} from './omniEngine';
import { isQuickMessage } from '../assistant/quickAsk';
import { onSearchQuestion, stopSearchQuestion } from './searchAsk';
import { OmniPanelDeps } from './omniSearchPanel';
import { revealTestForResult } from './omniActions';
import { methodRowsToResults } from './references';
import type { MethodSearchResult } from '../queries/methodSearch';
import type { ClassNameEntry } from '../queries/getAllClassNames';
import type { OmniResult } from './omniTypes';
import {
  CommonInbound,
  configMessage,
  dispatchEngineMessage,
  NO_SESSION_MESSAGE,
  previewMessageFor,
  readPreviewSource,
  renderOmniHtml,
  resultsMessage,
  WaitingForRunFollower,
} from './omniSearchShared';
import { OmniCategoryId } from './omniTypes';

export const OMNI_VIEW_ID = 'gemstoneOmniSearchView';

/** The `sessionId` of the logged-out, settings-only context. Real session ids are never negative. */
export const LOGGED_OUT_SESSION_ID = -1;

/** How long `focus()` waits for the workbench to instantiate the view before reporting that the reveal
 *  did not land. This is a give-up bound for REPORTING, not an estimate of how long a reveal takes: the
 *  happy path returns the moment the view resolves, so a generous deadline costs the fast path nothing
 *  and buys patience on a slow or busy window (remote, WSL, a crowded activation). */
export const REVEAL_DEADLINE_MS = 5000;

/** The session-bound deps plus the id they were built for (so we rebuild when the session changes). */
export interface OmniViewContext {
  deps: OmniPanelDeps;
  sessionId: number;
}

/** Webview messages this host handles beyond the common engine ones. */
type PanelInbound = CommonInbound & { id?: number; side?: boolean; refId?: number; px?: number };

export class OmniSearchViewProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private engine: OmniEngine | undefined;
  /** Toggles to keep in the engine built after a settings change (`onConfigChanged`). */
  private carryOver: CarriedEngineState | undefined;
  /** What the engine a settings change threw away was showing, for the rebuilt one to show again: the
   *  term, re-run so its rows can be opened, and whether a regex search for it was still running, in
   *  which case the user asked for it and it runs again on the stone under the new settings. */
  private rerunAfterRebuild: { term: string; submit: boolean } | undefined;
  private deps: OmniPanelDeps | undefined;
  private builtForSession: number | undefined;
  // A focus() that arrives before the webview has loaded can't deliver `focusInput`; remember it and
  // replay once the webview signals `ready`, so the open shortcut always lands the cursor in the field.
  private focusPending = false;
  private pendingSeed: string | undefined;
  // A scope a focus() asked for (the Databases view's settings button), applied once the page and the
  // engine both exist — before then a setScope reply would be posted to a page that drops it.
  private pendingScope: OmniCategoryId | undefined;
  // `resolveWebviewView` hands over the view before its page has loaded; until `ready`, a message is lost.
  private pageReady = false;
  // A session sync that landed while the view was hidden: the cached corpora are stale but we have NOT
  // reloaded them yet (see onSessionSynced). Cleared by flushPendingSync, and whenever the engine is
  // dropped or rebuilt — a fresh engine primes its corpora, so there is nothing left to catch up on.
  private syncPending = false;
  // A `gemstone.search.refresh` that arrived while the panel was collapsed. Same bargain as syncPending
  // — don't pay three image-wide GCI executes to redraw a view nobody can see — but a refresh is the
  // stronger debt: it also re-fetches an open references list, so when both are outstanding this one
  // wins. Cleared by the flush, and whenever the engine is dropped or rebuilt (a fresh engine primes
  // every corpus, which is the reload this flag was owed).
  private refreshPending = false;
  // A newly resolved webview starts with none of the chrome state — no scope tabs, no case flag, no
  // debounce. `ensureEngine` pushes the config when it BUILDS an engine, which covers the first open
  // but not a reopen: collapsing the panel disposes the view, and the engine that outlives it still
  // matches the session, so ensureEngine short-circuits and the fresh webview is never told anything.
  // This flag makes the `ready` handler responsible for the push when the engine did not do it.
  private webviewNeedsConfig = false;
  // Fires when the workbench has actually instantiated the view. `focus()` waits on this rather than
  // inspecting `this.view`, which only reports whether the view has EVER been built (it is set once in
  // `resolveWebviewView` and never cleared) and so cannot tell a landed reveal from a lost one.
  private readonly onDidResolveView = new vscode.EventEmitter<void>();
  // Whether the webview script has said `ready`. A message posted before then is dropped, so
  // what is shown on another's behalf waits in `replayOnReady` until it is.
  private webviewReady = false;
  private replayOnReady: { pattern?: string; view: OmniViewData } | undefined;
  private readonly waitingForRun = new WaitingForRunFollower();
  // The view last put on screen. Closing the panel disposes the webview, though retainContextWhenHidden
  // keeps it across tab switches, and the one built on reopen starts blank: without this, a list the
  // assistant showed would be gone when its banner's Show GemStone Search button reopens the panel.
  // Kept with its engine: rows are activated through the engine that made them, so a view from a
  // replaced engine (another session, a settings change) is never put back.
  private lastView: { engine: OmniEngine; view: OmniViewData } | undefined;
  // The webview's height as it last reported it, and a waiter for the next report.
  private readonly grower = new ViewGrower();

  constructor(
    private readonly resolveContext: () => Promise<OmniViewContext | null>,
    private readonly loggedOutContext?: () => OmniViewContext,
    /** Where the lists the assistant shows go; without it they are refused. */
    private readonly results?: AssistantResultsView,
  ) {}

  private get settingsOnly(): boolean {
    return this.builtForSession === LOGGED_OUT_SESSION_ID;
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.pageReady = false;
    this.webviewNeedsConfig = true; // brand-new webview, whether this is the first open or a reopen
    this.webviewReady = false;
    view.webview.options = { enableScripts: true, localResourceRoots: [] };
    view.webview.html = renderOmniHtml({ showPin: false });
    view.webview.onDidReceiveMessage((m: PanelInbound) => void this.onMessage(m));
    // The engine is session-bound; rebuild it if the session changed while the view was hidden, and
    // catch up on any sync that we deliberately skipped while hidden.
    view.onDidChangeVisibility(() => {
      if (view.visible) void this.onShown();
    });
    view.onDidDispose(() => stopSearchQuestion(this));
    this.onDidResolveView.fire(); // the definitive "the view exists now" signal — see focus()
  }

  /** A `gemstone.omniSearch` setting changed: drop the cached engine (which baked in the old config)
   *  so it's rebuilt with the fresh config. If the view is visible, rebuild now so the change shows up
   *  live (scope tabs, case flag, limits); otherwise the next webview message rebuilds it lazily. */
  onConfigChanged(changed: (key: string) => boolean = () => false): void {
    // The engine is rebuilt from the settings; keep what the user had toggled (.*, Aa, the scope).
    if (this.engine) {
      const state = this.engine.state();
      this.carryOver = carriedEngineState(state, changed, this.engine.lastRegexAnswer());
      const submit = this.engine.dispose();
      this.rerunAfterRebuild = state.term?.trim() ? { term: state.term, submit } : undefined;
    }
    this.engine = undefined;
    this.deps = undefined;
    // `builtForSession` stays: a session change before the rebuild must still reset the panel and drop
    // what was carried for this session.
    this.syncPending = false; // the replacement engine primes from scratch
    this.refreshPending = false;
    if (this.view?.visible) void this.ensureEngine();
  }

  /** The user made a different session active (`SessionManager.onDidChangeSelection`). The engine is
   *  bound to a session, so it has to go — but unlike a config change this also invalidates everything
   *  the webview is showing: the results, the query that produced them, any references pivot and the
   *  previewed source were all read out of the session just left. Leaving them on screen is worse than
   *  showing nothing, because the rows still look live and activating one opens a document against the
   *  session that is now current. So the webview is reset as well as the engine.
   *
   *  Logging out of the last session lands here too: the panel resets to the settings-only search
   *  rather than keeping the departed session's results.
   *
   *  A no-op when the selection lands back on the session we already built for — re-priming three
   *  image-wide GCI executes to arrive where we already are is exactly what `builtForSession` exists to
   *  avoid. */
  async onSessionSelectionChanged(): Promise<void> {
    const ctx = (await this.resolveContext()) ?? this.loggedOutContext?.() ?? null;
    if (this.builtForSession !== undefined && this.builtForSession !== ctx?.sessionId) {
      this.engine?.dispose();
      this.waitingForRun.dispose();
      this.carryOver = undefined;
      this.rerunAfterRebuild = undefined;
      this.engine = undefined;
      this.deps = undefined;
      this.builtForSession = undefined;
      this.syncPending = false; // a replacement engine primes from scratch
      this.refreshPending = false;
      this.post({ command: 'reset' });
    }
    // Hidden: the next reveal or webview message builds the engine for the now-current session.
    if (this.view?.visible) await this.ensureEngine();
  }

  /** The user asked for a refresh (the panel's ⟳ button / `gemstone.search.refresh`): reload every
   *  cached corpus from the stone and re-run the current search. On the Settings tab the engine
   *  defers the reload until a search on another tab needs it (see the engine's `refresh`).
   *
   *  This is the only way to pick up work done by EXECUTING code — a class created or removed from a
   *  workspace, a method compiled by evaluating `compileMethod:`, a new global. Those changes announce
   *  nothing the panel can listen for, so short of a commit or abort (which do trigger a resync) the
   *  cached corpora stay stale, and the staleness window has no upper bound. An explicit refresh closes
   *  it on demand (issue #517).
   *
   *  It clears any pending hidden sync, since a full reload is strictly more than that sync owed. And it
   *  calls the engine's `refresh` rather than its `resync`, which is what makes it re-fetch an open
   *  references list instead of leaving it stale (see the engine). */
  async refresh(): Promise<void> {
    // Never instantiated: there is nothing on screen to refresh, and building an engine here would pay
    // three image-wide GCI executes for a panel the user has not opened (the `gemstone.search.refresh`
    // command reaches both hosts, so this fires even when the Spotter is the chosen UI).
    if (!this.view) return;
    // Collapsed: the view is disposed, so the reload would pay those same three executes to post its
    // results to a webview nobody is looking at — the cost every other catch-up path in this file gates
    // on `visible` to avoid. The request is not dropped, though: note it and pay on the next reveal, so
    // the panel the user comes back to is the fresh one they asked for.
    if (!this.view.visible) {
      this.refreshPending = true;
      return;
    }
    await this.reload();
  }

  /** The reload itself, with no visibility gate. Reached from `refresh()` once the panel is known to be
   *  on screen, from the flush when a collapsed panel reopens, and from the webview's own ⟳ button —
   *  which is proof enough on its own that someone is looking. */
  private async reload(): Promise<void> {
    if (!(await this.ensureEngine())) return;
    this.deps?.dropClassIndex?.();
    this.syncPending = false;
    this.refreshPending = false;
    this.post({ command: 'busy', on: true });
    let view: OmniViewData | null = null;
    try {
      // `refresh`, not `resync`: a references list is exactly as stale as the corpora, so an explicit
      // refresh re-fetches it rather than leaving it alone the way a commit does.
      view = await this.engine!.refresh(this.deps?.onError);
    } catch (e: unknown) {
      // `refresh()` is called as a bare `void` from the palette command and the title-bar button, so
      // without this a rejection — `resolveReferences` against a busy session, say — would go unhandled
      // and strand the panel faded.
      const message = e instanceof Error ? e.message : String(e);
      this.deps?.onError?.(message);
      this.post({ command: 'error', message });
    }
    // A view takes the spinner off by replacing the results. Without one — superseded by a newer call,
    // or the throw above — it has to come off explicitly, or the panel stays faded for good.
    if (view) this.postView(view);
    else this.post({ command: 'busy', on: false });
  }

  /** A class was compiled locally in `sessionId`: fold it into the live engine's cache (a cheap
   *  single-class lookup, no full reload) and redraw only if it affects the current results. No-op
   *  unless we have an engine built for that same session. */
  async onClassCompiled(sessionId: number, className: string, dictName?: string): Promise<void> {
    if (!this.engine || this.builtForSession !== sessionId) return;
    const view = await this.engine.applyChange({ kind: 'class', className, dictName });
    if (view) this.postView(view);
  }

  /** The session synced (commit/abort — and dictionary add/remove/rename, which route here too): every
   *  cached corpus is now stale, so changes from elsewhere — including other sessions — can appear.
   *
   *  Rebuilding is expensive: `resync` re-primes EVERY provider, and three of those loads are
   *  image-wide synchronous GCI executes (`getAllClassNames` / `getDictionaryNames` /
   *  `getAllGlobalNames`), i.e. a UI-thread stall on a big image. Commit and abort are run constantly,
   *  and this panel is the default UI that stays alive once shown — so when it is HIDDEN we only mark
   *  the corpora stale and let the next visible use rebuild them, mirroring the `visible` gate in
   *  `onConfigChanged`. A VISIBLE panel still refreshes live, except on the Settings tab, where the
   *  engine waits until another tab needs the corpora.
   *
   *  Also called once a session that refused a load, because a run held it, frees up. */
  async onSessionSynced(sessionId: number): Promise<void> {
    if (!this.engine || this.builtForSession !== sessionId) return;
    this.syncPending = true;
    if (this.view?.visible) await this.flushPendingSync();
  }

  /** Reveal-time catch-up: make sure the engine matches the current session, then pay for whatever we
   *  skipped while hidden. */
  private async onShown(): Promise<void> {
    if (await this.ensureEngine()) await this.flushDeferred();
  }

  /** Pay for whatever a hidden panel deferred. A pending refresh subsumes a pending sync — it rebuilds
   *  every corpus and re-fetches the references list on top — so it wins and the sync is dropped, rather
   *  than the two paying for the same image-wide walk twice. */
  private async flushDeferred(): Promise<void> {
    if (this.refreshPending) {
      this.syncPending = false;
      await this.reload();
      return;
    }
    await this.flushPendingSync();
  }

  /** Rebuild the corpora a hidden sync left stale, then redraw the current search. No-op when nothing
   *  is pending — this is called on every reveal and before every webview-driven engine operation. */
  private async flushPendingSync(): Promise<void> {
    if (!this.syncPending || !this.engine) return;
    this.syncPending = false;
    const view = await this.engine.resync(this.deps?.onError);
    if (view) this.postView(view);
  }

  /** Resolves true once the workbench has instantiated the view, false if it never does within
   *  `deadlineMs`. An already-resolved view short-circuits, which is correct here: the view genuinely
   *  exists, so `<viewId>.focus` had something to reveal. */
  private whenResolved(deadlineMs: number): Promise<boolean> {
    if (this.view) return Promise.resolve(true);
    return new Promise((resolve) => {
      // `timer` is declared after `sub` but only ever read from inside its callback, which cannot run
      // until both exist.
      const sub = this.onDidResolveView.event(() => {
        clearTimeout(timer);
        sub.dispose();
        resolve(true);
      });
      const timer = setTimeout(() => {
        sub.dispose();
        resolve(false);
      }, deadlineMs);
    });
  }

  /** Reveal + focus the view and its search field (the `ui: "panel"` entry point).
   *
   *  Reports whether THIS reveal landed — i.e. whether the view is instantiated by the time we return.
   *  A reveal can come back before the workbench has built the provider, so a caller revealing on a
   *  login needs to know rather than assume (see `revealPanelAfterLogin`). The wait is on the resolve event, not a
   *  poll: `resolveWebviewView` is the only definitive signal that the view exists. */
  async focus(seed?: string, scopeId?: OmniCategoryId): Promise<boolean> {
    this.focusPending = true;
    if (seed !== undefined) this.pendingSeed = seed; // a plain open must not wipe text still on its way
    if (scopeId !== undefined) this.pendingScope = scopeId;
    // Reveal (and, if needed, create) the view; then ask the field to take the cursor. If the webview
    // is still loading, the message is lost — the `ready` handler replays it (see onMessage).
    await vscode.commands.executeCommand(`${OMNI_VIEW_ID}.focus`);
    const resolved = await this.whenResolved(REVEAL_DEADLINE_MS);
    await this.applyPendingScope();
    this.deliverFocus();
    return resolved;
  }

  private async applyPendingScope(): Promise<void> {
    if (this.pendingScope === undefined || !this.pageReady) return;
    const scopeId = this.pendingScope;
    this.pendingScope = undefined;
    if (!(await this.ensureEngine()) || !this.engine) return;
    if (this.engine.state().scopeId === scopeId) return;
    // Regex holds the engine on Source, refusing any other scope.
    if (this.engine.state().regex) await this.engine.toggleRegex();
    const view = await this.engine.setScope(scopeId);
    if (view) this.postView(view);
  }

  private deliverFocus(): void {
    if (!this.focusPending || !this.view || !this.pageReady) return;
    this.focusPending = false;
    this.view.webview.postMessage({ command: 'focusInput', seed: this.pendingSeed });
    this.pendingSeed = undefined;
  }

  /** Run a regex source search here as if the user had typed `pattern` and pressed Enter, for a caller
   *  outside the view (the MCP tool the Jasper Assistant uses). Answers what it showed, or why it
   *  could not. */
  async showRegexSearch(
    pattern: string,
  ): Promise<{ shownCount: number; exact: boolean; notice?: string } | { error: string }> {
    await this.focus();
    await this.grower.growTo(ASSISTANT_RESULTS_MIN_HEIGHT);
    if (!(await this.ensureEngine())) return { error: NO_SESSION_MESSAGE };
    const engine = this.engine!;
    if (!engine.state().regex) {
      if (!engine.state().regexAvailable) {
        return {
          error:
            'Regex search is not installed on this stone. GemStone: Install Server Support adds it.',
        };
      }
      await engine.toggleRegex();
    }
    // While a list is up (a reference pivot), Enter filters that list
    // by the box instead of searching, so a pattern submitted now would quietly match nothing.
    await engine.exitPivot();
    const view = await engine.submit(pattern);
    if (!view) return { error: 'The search was replaced by a newer one before it finished.' };
    this.showOnBehalf(view, pattern);
    if (view.noticeIsError) return { error: view.notice ?? 'The search failed.' };
    return { shownCount: view.shownCount, exact: view.exact, notice: view.notice };
  }

  /** Show what one of the Jasper Assistant's list tools found, as `format` (by default the one
   *  that fits it best), in a tab of its own in the Assistant Results view, leaving this view's
   *  search alone. With `redraw`, a tab already showing that answer is redrawn instead (Show
   *  Answer As). `text` is the chat's to show, so it is shown as a list here, or a table's as a
   *  table. `chains` are the classes' superclasses, which By Hierarchy needs; see answerResults. */
  async showAnswer(
    data: AnswerData,
    format: AnswerFormat = defaultFormat(data),
    redraw = false,
    chains?: readonly ClassChain[],
  ): Promise<{ shownCount: number } | { error: string }> {
    const ctx = await this.resolveContext();
    if (!ctx) return { error: NO_SESSION_MESSAGE };
    if (!this.results) return { error: 'This window has no Assistant Results view.' };
    const results = answerResults(data, format, ctx.sessionId, chains);
    // Space-separated: no selector or global name contains one (see pivotSendRanges in the webview).
    const target =
      data.kind === 'methods' && data.highlight?.length ? data.highlight.join(' ') : undefined;
    const columns = results[0]?.cells ? answerTable(data).columns : undefined;
    await this.results.open(ctx.deps, { title: data.title, target, results, columns }, redraw);
    return { shownCount: results.length };
  }

  /** Open the class or method `row` stands for, as its row in Assistant Results would: in session
   *  `sessionId` when given (the one a diagram was read from), else the selected one. */
  async openAnswerRow(row: TableRow, sessionId?: number): Promise<void> {
    const ctx = await this.resolveContext();
    if (!ctx) throw new Error(NO_SESSION_MESSAGE);
    const [result] = tableResults([row], sessionId ?? ctx.sessionId);
    await ctx.deps.activate(result, { beside: false, preserveFocus: false });
  }

  /** Put a view up now, or once the webview is ready to take it; `pattern` also goes in the box. */
  private showOnBehalf(view: OmniViewData, pattern?: string): void {
    if (!this.webviewReady) {
      this.replayOnReady = { pattern, view };
      return;
    }
    if (pattern !== undefined) this.post({ command: 'setInput', value: pattern });
    this.postView(view);
  }

  /** A setting's value changed: the pane re-reads the details of a setting it is showing. */
  onSettingValueChanged(): void {
    this.post({ command: 'settingsChanged' });
  }

  private post(msg: Record<string, unknown>): void {
    this.view?.webview.postMessage(msg);
  }

  /** Ensure the engine matches the current session (or the settings-only context when there is none);
   *  (re)build + prime + push config when it changes. Returns false, with an inline notice, only when
   *  there is neither. */
  private async ensureEngine(): Promise<boolean> {
    const ctx = (await this.resolveContext()) ?? this.loggedOutContext?.() ?? null;
    if (!ctx) {
      this.engine?.dispose();
      this.waitingForRun.dispose();
      this.carryOver = undefined;
      this.rerunAfterRebuild = undefined;
      this.engine = undefined;
      this.deps = undefined;
      this.builtForSession = undefined;
      this.syncPending = false;
      this.refreshPending = false;
      this.post({ command: 'error', message: NO_SESSION_MESSAGE });
      return false;
    }
    if (this.engine && this.builtForSession === ctx.sessionId) return true;
    this.deps = ctx.deps;
    this.engine?.dispose();
    this.engine = createOmniEngine({ ...ctx.deps, carryOver: this.carryOver });
    this.waitingForRun.follow(ctx.deps, (m) => this.post(m));
    this.carryOver = undefined;
    this.builtForSession = ctx.sessionId;
    this.syncPending = false; // a brand-new engine primes below, so there is no stale corpus to catch up
    // Settings is the only scope a logged-out engine has, and an engine starts on All. Its view lists
    // every setting while the box is empty.
    const settingsView = this.settingsOnly ? await this.engine.setScope('settings') : null;
    this.post({ command: 'error', message: '' }); // clear any prior "log in" notice
    this.post(configMessage(ctx.deps.config, false, this.engine.state(), this.settingsOnly));
    if (settingsView) this.postView(settingsView);
    this.webviewNeedsConfig = false; // just pushed it
    const engine = this.engine;
    await engine.prime(ctx.deps.onError);
    // Only the engine still in use runs it: one replaced while it primed must not take it.
    if (this.engine === engine && this.rerunAfterRebuild !== undefined) {
      const rerun = this.rerunAfterRebuild;
      this.rerunAfterRebuild = undefined;
      void this.rerun(engine, rerun);
    }
    return true;
  }

  private async rerun(engine: OmniEngine, r: { term: string; submit: boolean }): Promise<void> {
    let view: OmniViewData | null = null;
    try {
      view = await (r.submit ? engine.submit(r.term) : engine.search(r.term));
    } catch (e: unknown) {
      this.deps?.onError?.(e instanceof Error ? e.message : String(e));
    }
    if (view) this.postView(view);
    else this.post({ command: 'busy', on: false });
  }

  private postView(view: OmniViewData): void {
    if (!this.engine || !this.deps) return;
    this.lastView = { engine: this.engine, view };
    const st = this.engine.state();
    this.post(
      resultsMessage(view, {
        config: this.deps.config,
        scopeId: st.scopeId,
        caseSensitive: st.caseSensitive,
        pinned: false,
        excludedFromAll: st.excludedFromAll,
        matchMode: st.matchMode,
        regex: st.regex,
        regexAvailable: st.regexAvailable,
        term: st.term,
        settingsOnly: this.settingsOnly,
      }),
    );
  }

  private async onMessage(m: PanelInbound): Promise<void> {
    try {
      if (m.command === 'ready') {
        this.pageReady = true;
        await this.ensureEngine();
        // A reopen reaches here with an engine that ensureEngine had no reason to rebuild, so the
        // config it would have pushed never went out. Push it now, or the fresh webview runs with an
        // empty tab row and a zero debounce until the first search happens to refill them.
        if (this.webviewNeedsConfig && this.deps && this.engine) {
          this.webviewNeedsConfig = false;
          this.post(configMessage(this.deps.config, false, this.engine.state(), this.settingsOnly));
        }
        await this.flushDeferred();
        await this.applyPendingScope();
        this.webviewReady = true;
        if (this.replayOnReady) {
          const { pattern, view } = this.replayOnReady;
          this.replayOnReady = undefined;
          this.showOnBehalf(view, pattern);
        } else if (this.engine && this.lastView?.engine === this.engine) {
          this.post({ command: 'setInput', value: this.engine.state().term });
          this.postView(this.lastView.view);
        }
        this.deliverFocus(); // a focus() that raced the webview load lands the cursor now
        return;
      }
      if (m.command === 'viewHeight') {
        this.grower.report(m.px ?? 0);
        return;
      }
      if (!this.engine && !(await this.ensureEngine())) return;
      // Handled BEFORE the deferred-sync flush: a refresh already rebuilds every corpus, so letting the
      // flush run first would pay for two full re-primes back to back.
      if (m.command === 'refresh') {
        await this.reload();
        return;
      }
      // Searching stale corpora would show deleted classes / miss new ones: pay the deferred rebuild.
      await this.flushPendingSync();
      const engine = this.engine!;
      if (isQuickMessage(m)) {
        const term = engine.state().term;
        return await onSearchQuestion(
          this,
          m,
          `The user is looking at Jasper's GemStone Search${term ? `, searching for "${term}"` : ''}.`,
          'GemStone Search',
          (id) => engine.resultFor(id),
          (r) => readPreviewSource(this.deps!, r),
          (r) => this.post(r as Record<string, unknown>),
        );
      }

      // Leaving the Settings tab can load every corpus first; show that it is working meanwhile.
      const mayReload = engine.reloadOwed();
      if (mayReload) this.post({ command: 'busy', on: true });
      const engineOp = dispatchEngineMessage(engine, m);
      if (engineOp) {
        const view = await engineOp;
        if (view) this.postView(view);
        else if (mayReload) this.post({ command: 'busy', on: false });
        return;
      }
      if (mayReload) this.post({ command: 'busy', on: false });
      switch (m.command) {
        case 'activate': {
          // Open in the editor area above the panel; the docked view stays put (no beside/close).
          const result = engine.resultFor(m.id ?? -1);
          if (result) await this.deps!.activate(result, { beside: false, preserveFocus: false });
          return;
        }
        case 'revealTest': {
          // Shift+Enter: select the result in the Testing view (see omniSearchView.js).
          const result = engine.resultFor(m.id ?? -1);
          if (result) await revealTestForResult(result);
          return;
        }
        case 'preview': {
          const result = engine.resultFor(m.id ?? -1);
          if (result) this.post(await previewMessageFor(result, m.id, this.deps!));
          return;
        }
        case 'referencesInline': {
          // Load a row's senders/references into the sticky preview-pane list (leaves the search list
          // and its state untouched). `forId` lets the webview drop a stale reply if the row moved on.
          const preview = await engine.referencesFor(m.id ?? -1);
          if (preview) {
            this.post({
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
          const result = engine.referenceResultFor(m.refId ?? -1);
          const source = result ? await readPreviewSource(this.deps!, result) : '';
          this.post({ command: 'referenceSource', refId: m.refId, source });
          return;
        }
        case 'openReference': {
          // Open the picked reference's source in the editor area above the docked panel — but keep
          // focus in the panel (preserveFocus) so the sticky refs list stays keyboard-navigable for
          // the next pick (Enter from the list must not fling focus into the opened editor).
          const result = engine.referenceResultFor(m.refId ?? -1);
          if (result) await this.deps!.activate(result, { beside: false, preserveFocus: true });
          return;
        }
        case 'close':
          // A docked view has nothing to close — just hand focus back to the editor.
          await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
          return;
        // 'togglePin' is meaningless for a panel view (no tab to pin) — ignored.
      }
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      this.deps?.onError?.(message);
      this.post({ command: 'error', message, failed: m.command });
      // The op may have changed the engine before it failed (.* turned off, then the search it ran
      // was refused): the buttons must show the engine as it is now.
      if (this.engine && this.deps)
        this.post(configMessage(this.deps.config, false, this.engine.state(), this.settingsOnly));
    }
  }
}

/** The rows that show `data` as `format`. By Hierarchy without `chains` falls back to By Class. */
export function answerResults(
  data: AnswerData,
  format: AnswerFormat,
  sessionId: number,
  chains?: readonly ClassChain[],
): OmniResult[] {
  const { methods, notes } = answerMethods(data);
  switch (format) {
    case 'hierarchy': {
      // A hierarchy the assistant showed is about where its classes sit, so it starts at Object.
      const own = data.kind === 'classes' ? data.chains : undefined;
      const found = chains ?? own;
      if (found) return hierarchyResults(hierarchyTree(found, !own), methods, sessionId, notes);
      return classListResults(answerClasses(data), methods, sessionId, notes);
    }
    case 'byClass':
      return classListResults(answerClasses(data), methods, sessionId, notes);
    case 'trail':
      return trailResults(answerSteps(data), sessionId);
    case 'table':
    case 'barChart':
    case 'lineChart':
    case 'flameGraph':
    case 'timeline':
    case 'callGraph':
    case 'sequenceDiagram':
    case 'methodCards':
    case 'classDiagram':
    case 'referenceGraph':
    case 'rootPath':
    case 'changes':
    case 'highlights':
    case 'frames':
    case 'inspector':
    case 'historyPanel':
    case 'configPanel':
    case 'testPanel':
      // A chart opens in a chart tab of its own (see chartPanel.ts), cards in theirs (see
      // cardsPanel.ts), a panel in its own panel,
      // highlights in the method's editor, frames in the Debugger, and an object in the Inspector;
      // their rows here are their table.
      return tableResults(answerTable(data).rows, sessionId);
    case 'text':
      if (data.kind === 'table') return tableResults(data.rows, sessionId);
      return listResults(data, methods, sessionId, notes);
    case 'list':
      return listResults(data, methods, sessionId, notes);
  }
}

function listResults(
  data: AnswerData,
  methods: readonly MethodSearchResult[],
  sessionId: number,
  notes?: ReadonlyMap<string, MethodNote>,
): OmniResult[] {
  return methods.length === 0 && data.kind !== 'methods'
    ? classListResults(answerClasses(data), [], sessionId)
    : methodListResults(methods, sessionId, notes);
}

/** A row per table row, opening the class or method it stands for. Its label, the cells side by
 *  side, is what the filter matches and what Ask about this names. */
export function tableResults(rows: readonly TableRow[], sessionId: number): OmniResult[] {
  return rows.map((r) => {
    const opens =
      r.opens?.kind === 'method'
        ? methodRowsToResults(
            [r.opens.method],
            sessionId,
            'methods',
            r.opens.method.environmentId,
          )[0]
        : r.opens?.kind === 'class'
          ? classRow(r.opens.entry, sessionId)
          : undefined;
    return {
      // A table draws no category tag, so a row that opens nothing borrows one.
      categoryId: opens?.categoryId ?? 'globals',
      action: opens?.action ?? { kind: 'none' },
      label: r.cells.join(' · '),
      cells: [...r.cells],
      score: 0,
      ranges: [],
    };
  });
}

/** A row per method, its note (`notes`, keyed by methodNoteKey) after its dictionary name, with its
 *  tip on hover. */
export function methodListResults(
  methods: readonly MethodSearchResult[],
  sessionId: number,
  notes?: ReadonlyMap<string, MethodNote>,
): OmniResult[] {
  return methods.flatMap((m) => {
    const note = notes?.get(methodNoteKey(m.className, m.isMeta, m.selector));
    return methodRowsToResults([m], sessionId, 'methods', m.environmentId).map((r) =>
      note
        ? {
            ...r,
            description: r.description ? `${r.description} · ${note.text}` : note.text,
            detail: note.tip,
          }
        : r,
    );
  });
}

/** A row per class, each followed by its own methods from `methods`, indented and named by selector
 *  alone, since the class is the row above. A method's note (`notes`, keyed by methodNoteKey)
 *  follows it, with its tip on hover. */
export function classListResults(
  classes: readonly ClassNameEntry[],
  methods: readonly MethodSearchResult[],
  sessionId: number,
  notes?: ReadonlyMap<string, MethodNote>,
): OmniResult[] {
  return classes.flatMap((c) => [
    classRow(c, sessionId),
    ...methodsUnder(c, methods, sessionId, notes),
  ]);
}

/** A class per row, indented under its superclass, each followed by its own methods from
 *  `methods`, indented one more. A superclass shown only to connect the others says so. */
export function hierarchyResults(
  tree: readonly HierarchyNode[],
  methods: readonly MethodSearchResult[],
  sessionId: number,
  notes?: ReadonlyMap<string, MethodNote>,
): OmniResult[] {
  return tree.flatMap((node) => {
    const row = classRow(node.entry, sessionId);
    const shown = {
      ...row,
      depth: node.depth,
      ...(node.listed ? {} : { description: 'superclass, not in the answer' }),
    };
    return [
      shown,
      ...methodsUnder(node.entry, methods, sessionId, notes).map((r) => ({
        ...r,
        depth: node.depth + 1,
      })),
    ];
  });
}

function classRow(c: ClassNameEntry, sessionId: number): OmniResult {
  return {
    categoryId: 'classes',
    label: c.className,
    description: c.dictName,
    score: 0,
    ranges: [],
    action: {
      kind: 'openClass',
      sessionId,
      dictName: c.dictName,
      className: c.className,
      dictIndex: c.dictIndex,
    },
  };
}

/** `c`'s own methods from `methods`, named by selector alone, since the class is the row above. */
function methodsUnder(
  c: ClassNameEntry,
  methods: readonly MethodSearchResult[],
  sessionId: number,
  notes?: ReadonlyMap<string, MethodNote>,
): OmniResult[] {
  const own = methods.filter((m) => m.className === c.className && m.dictName === c.dictName);
  return methodRowsToResults(own, sessionId).map((r, i) => {
    const m = own[i];
    const note = notes?.get(methodNoteKey(m.className, m.isMeta, m.selector));
    return {
      ...r,
      label: `${m.isMeta ? 'class ' : ''}${m.selector}`,
      description: note?.text,
      detail: note?.tip,
      nested: true,
    };
  });
}

/** A numbered row per step, in order, its note in place of the dictionary name and again in the
 *  step's card, since a long note is cut short in the row. */
export function trailResults(steps: readonly FoundStep[], sessionId: number): OmniResult[] {
  // Numbered as an outline (2, then 2.1, 2.2 for the methods step 2 sends), so the main steps read
  // at a glance. A step is never more than one deeper than the one above, even when the step
  // between was left out for not existing.
  const counts: number[] = [];
  const depths: number[] = [];
  const rows = steps.map((step) => {
    const depth = Math.max(0, Math.min(step.depth ?? 0, counts.length));
    depths.push(depth);
    counts.length = depth + 1;
    counts[depth] = (counts[depth] ?? 0) + 1;
    const [row] = methodRowsToResults(
      [step.method],
      sessionId,
      'methods',
      step.method.environmentId,
    );
    return {
      ...row,
      label: `${counts.join('.')}. ${row.label}`,
      description: step.note,
      coach: step.note,
      depth,
      ...(step.focus ? { focus: step.focus } : {}),
    };
  });
  return rows.map((row, i) => {
    const sent = nextStepsSent(depths, i).map((j) => steps[j].method.selector);
    return sent.length ? { ...row, highlight: sent.join(' ') } : row;
  });
}

/** The steps that step `i`'s method sends, so its preview can mark where each is called: the steps
 *  just under it, or in a trail of main steps only, the next one. A step under another is called
 *  by that one, so it is not marked in its sibling. */
function nextStepsSent(depths: readonly number[], i: number): number[] {
  const children: number[] = [];
  for (let j = i + 1; j < depths.length && depths[j] > depths[i]; j++) {
    if (depths[j] === depths[i] + 1) children.push(j);
  }
  if (children.length) return children;
  return depths[i] === 0 && depths[i + 1] === 0 ? [i + 1] : [];
}

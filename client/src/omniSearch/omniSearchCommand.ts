/**
 * Command entry point for GemStone Search (`gemstone.search`).
 *
 * This is the thin wiring layer: resolve the active session, build the session-bound providers +
 * result-activation handlers (the only place that touches `vscode`, the SystemBrowser and the
 * `gemstone:` uri builders), and hand them to the chosen UI (the docked panel view or the editor-tab
 * Spotter). All the logic lives in the unit-tested pieces (matcher, providers, engine, action
 * dispatcher).
 */
import * as vscode from 'vscode';
import { SessionManager, ActiveSession } from '../sessionManager';
import { logWarning } from '../gciLog';
import { JASPER_EXTENSION_ID } from '../extensionId';
import {
  defaultQueryExecutorUsing,
  sendersOf,
  referencesToObject,
  getMethodSource,
  getClassDefinition,
  executeFetchStringAsync,
  BrowserQueryError,
  isBusyRefusal,
  quietly,
} from '../browserQueries';
import { RetryWhenFree } from '../retryWhenFree';
import { dropCachedClassOrganizer } from '../classOrganizerCache';
import { clearClassOrganizerCode } from '../queries/classOrganizer';
import { getAllClassNames, getClassNameEntriesFor } from '../queries/getAllClassNames';
import { getAllGlobalNames } from '../queries/getAllGlobalNames';
import { getAllClassCategories } from '../queries/getAllClassCategories';
import { getDictionaryNames } from '../queries/getDictionaryNames';
import { searchSelectors } from '../queries/searchSelectors';
import { lookupMethod } from './queries/lookupMethod';
import { classSelectors } from './queries/classSelectors';
import {
  searchMethodSource,
  literalSymbolReferences,
  stringLiteralReferences,
} from '../queries/methodSearch';
import { SystemBrowser } from '../systemBrowser';
import { focusGemStoneExplorer } from '../explorerContainer';
import { buildMethodUri } from '../gemstoneFileSystemProvider';
import { readOmniConfig } from './omniConfig';
import { OMNI_OPEN_KEY_HINT } from './omniSearchShared';
import { AssistantResultsView, ASSISTANT_RESULTS_VIEW_ID } from './assistantResultsView';
import { OmniProvider, OmniResult, RegexSearchOutcome, RegexSearchRunner } from './omniTypes';
import { RegexPatternError, searchMethodSourceRegexAsync } from '../queries/regexSourceSearch';
import { NbCancelledError, stoppedRunHolds } from '../nbRunner';
import { refreshRegexSupportAvailable } from '../regex/regexAvailability';
import { GCI_ERR_OP_IN_PROGRESS } from '../gciConstants';
import { SESSION_BUSY_MESSAGE } from '../gciLibraryError';
import { QueryExecutor } from '../queries/types';
import { runOmniAction, OmniActionHandlers } from './omniActions';
import { createClassesProvider } from './providers/classesProvider';
import { createDictionariesProvider } from './providers/dictionariesProvider';
import { createMethodsProvider } from './providers/methodsProvider';
import { createGlobalsProvider } from './providers/globalsProvider';
import { createSourceProvider } from './providers/sourceProvider';
import { createLiteralsProvider } from './providers/literalsProvider';
import { createCategoriesProvider } from './providers/categoriesProvider';
import {
  createSettingsProvider,
  SettingDetails,
  settingDetails,
  SettingEntry,
  settingsFromManifest,
} from './providers/settingsProvider';
import { ReferenceView } from './omniEngine';
import { referenceRequestFor, methodRowsToResults } from './references';
import { OmniSearchPanel, OmniPanelDeps } from './omniSearchPanel';
import {
  LOGGED_OUT_SESSION_ID,
  OmniSearchViewProvider,
  OmniViewContext,
  OMNI_VIEW_ID,
} from './omniSearchViewProvider';
import type { OpenDocumentOptions } from '../openDocumentAndSyncExplorer';

/** Where a result should open. The docked panel view passes nothing (open in the active group — the
 *  editor area sits above the panel, so there is nothing to open beside); the Spotter passes `Beside`
 *  + a `preserveFocus` flag so a result opens beside the panel — optionally without stealing focus
 *  from the search field. */
export type OmniOpenOptions = OpenDocumentOptions;

/** Open a result's document with the GemStone Explorer showing.
 *
 *  Opening a hit used to leave the sidebar on whatever container it was already on, so the
 *  editor appeared and the Explorer — which catches up through `syncToEditor` — cascaded out
 *  of sight. The container is shown FIRST and the document opened second, so the cascade has
 *  visible panes to reveal into and keyboard focus still ends in the editor the user asked for.
 *
 *  Skipped when the caller asked to preserve focus: that is the Spotter arrow-keying through
 *  its references list, where taking the sidebar (and the focus with it) on every row would
 *  make the list unusable. */
async function openResultDocument(
  uri: vscode.Uri,
  openOptions: OmniOpenOptions | undefined,
  { closeMethodsFindBox = false } = {},
): Promise<void> {
  if (!openOptions?.preserveFocus) {
    await focusGemStoneExplorer();
    // VS Code's find box in the Methods pane would hide the method's row. Best-effort: a failure
    // here must not cost the user the open they asked for.
    if (closeMethodsFindBox) {
      try {
        await vscode.commands.executeCommand('gemstone.explorer.closeMethodsFindBox');
      } catch (e: unknown) {
        logWarning(
          `Could not close the Methods pane's find box: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  }
  await vscode.commands.executeCommand('gemstone.openDocument', uri, openOptions);
}

let cachedSettings: SettingEntry[] | undefined;

/** Jasper's contributed settings, read once from its own manifest, which cannot change while it runs. */
export function jasperSettings(): SettingEntry[] {
  cachedSettings ??= settingsFromManifest(
    vscode.extensions.getExtension(JASPER_EXTENSION_ID)?.packageJSON,
  );
  return cachedSettings;
}

/** A setting's details for the preview pane, with its live value and where that value is set. */
export function lookupSettingDetails(key: string): SettingDetails | undefined {
  const entry = jasperSettings().find((e) => e.key === key);
  return entry && settingDetails(entry, vscode.workspace.getConfiguration().inspect(key));
}

export function showOmniError(message: string): void {
  // The results list already says the session is busy, and the run's own notice offers Stop.
  if (message.includes(SESSION_BUSY_MESSAGE)) return;
  void vscode.window.showErrorMessage(`GemStone Search: ${message}`);
}

/** The docked panel opens results in the editor area above it (no beside/close). Normally that takes
 *  focus (you want to land in what you opened); opening from the sticky references list passes
 *  preserveFocus so the keyboard stays in the list. */
const activateFromDock: OmniViewContext['deps']['activate'] = (result, opts) =>
  runOmniAction(
    result.action,
    buildOmniHandlers(opts?.preserveFocus ? { preserveFocus: true, preview: false } : undefined),
  );

/** The vscode/SystemBrowser side of activating a result. `openOptions` is threaded to the document
 *  open so the Spotter can open beside itself; omitted → the classic active-group open. */
export function buildOmniHandlers(openOptions?: OmniOpenOptions): OmniActionHandlers {
  return {
    openClass(a) {
      // Another surface may take the result and show it itself; the Explorer is then not
      // where the user is looking, so its container is left alone.
      if (!SystemBrowser.navigateToClass(a.sessionId, a.dictName, a.className, a.dictIndex)) {
        const uri = vscode.Uri.parse(
          `gemstone://${a.sessionId}` +
            `/${encodeURIComponent(a.dictName)}` +
            `/${encodeURIComponent(a.className)}` +
            // An answer's class may know only its dictionary's name (index 0); the provider then
            // finds it by that name, where `?dict=0` names no dictionary and opens nothing.
            `/definition${a.dictIndex > 0 ? `?dict=${a.dictIndex}` : ''}`,
        );
        void openResultDocument(uri, openOptions);
      }
    },
    openMethod(a) {
      const uri = buildMethodUri({
        kind: 'method',
        sessionId: a.sessionId,
        dictName: a.dictName,
        className: a.className,
        isMeta: a.isMeta,
        category: a.category,
        selector: a.selector,
        environmentId: a.environmentId,
        // The selector search yields a dict NAME, not an index; omit the index so the fs provider
        // resolves by name (0 would be an invalid 1-based SymbolList index).
        dictIndex: a.dictIndex > 0 ? a.dictIndex : undefined,
      });
      // A regex hit opens with its first match selected and scrolled into view, and every match marked.
      void openResultDocument(
        uri,
        a.matches ? { ...openOptions, matches: a.matches } : openOptions,
        { closeMethodsFindBox: true },
      );
    },
    revealDictionary(a) {
      // Cascade the Explorer to the named dictionary and select its row (the command resolves the
      // symbol-list index and reveals it — a bare pane `.focus` would not select the dictionary).
      // Pass the result's own session so the reveal targets it, not whatever session is selected now
      // (same as openClass/openMethod) — otherwise switching sessions after a search lands you in the
      // wrong session's data.
      void vscode.commands.executeCommand(
        'gemstone.explorer.revealDictionary',
        a.dictName,
        a.sessionId,
      );
    },
    revealGlobal(a) {
      // Jump to the class of the global's value (e.g. Transcript → its stream class) — more useful
      // than landing in the whole dictionary. findClass resolves the class's home dict + reveals it.
      // Session-scoped for the same reason as revealDictionary above.
      void vscode.commands.executeCommand('gemstone.explorer.findClass', a.className, a.sessionId);
    },
    revealCategory(a) {
      // Select the category's home dictionary, then select + reveal the category node (and filter the
      // classes pane to it) — not just land in the dictionary. Session-scoped for the same reason as
      // revealDictionary above.
      void vscode.commands.executeCommand(
        'gemstone.explorer.revealCategory',
        a.dictName,
        a.category,
        a.sessionId,
        a.dictIndex,
      );
    },
    openSetting(a) {
      // `@id:` narrows the Settings page to exactly this one setting.
      void vscode.commands.executeCommand('workbench.action.openSettings', `@id:${a.key}`);
    },
  };
}

/** How long a new regex search waits for the one it replaced to let go of the session. Past it the
 *  search starts anyway, and nbRunner refuses it as busy with its usual notice (which offers Stop). */
export const REGEX_STOP_WAIT_MS = 20_000;

/** Wait, up to REGEX_STOP_WAIT_MS, for a stopped run to let go of the session, or until `cancelled`
 *  answers true: a search stopped while it waits has nothing to wait for. */
async function stoneLetsGo(
  session: ActiveSession,
  cancelled: () => boolean = () => false,
): Promise<void> {
  for (const since = Date.now(); stoppedRunHolds(session) && !cancelled();) {
    if (Date.now() - since > REGEX_STOP_WAIT_MS) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Regex search over method source, run by the server plugin's regex support without blocking
 *  VS Code. A search that runs past ~2s shows the usual progress notification with Cancel. A busy
 *  session is refused, with the notice nbRunner shows for that (it offers Stop).
 *
 *  Each search waits for the one before it to finish stopping. Replacing a search cancels it, but
 *  the stone keeps the session until it has answered the soft break, so a search started at once
 *  was refused as busy by the search it had just replaced. */
export function regexSearchUsing(session: ActiveSession): RegexSearchRunner {
  let previous: Promise<unknown> = Promise.resolve();
  return (pattern, ignoreCase, limit) => {
    let cancelled = false;
    let cancelThisCall: (() => void) | undefined;
    const prior = previous;
    const outcome = (async (): Promise<RegexSearchOutcome> => {
      try {
        await prior.catch(() => undefined);
        await stoneLetsGo(session, () => cancelled);
        if (cancelled) return { kind: 'cancelled' };
        const answer = await searchMethodSourceRegexAsync(
          (code) =>
            executeFetchStringAsync(
              session,
              code,
              'GemStone Search: searching method source…',
              (cancel) => {
                cancelThisCall = cancel;
                if (cancelled) cancel();
              },
            ),
          pattern,
          ignoreCase,
          limit,
        );
        if (cancelled) return { kind: 'cancelled' };
        return {
          kind: 'results',
          results: answer.methods.map((m) => {
            const [result] = methodRowsToResults([m], session.id, 'source');
            if (m.matches && result.action.kind === 'openMethod') result.action.matches = m.matches;
            return result;
          }),
          skipped: answer.skipped,
          failed: answer.failed,
          truncated: answer.truncated,
          wholeMethods: answer.wholeMethods,
        };
      } catch (e: unknown) {
        if (cancelled || e instanceof NbCancelledError) return { kind: 'cancelled' };
        if (e instanceof RegexPatternError)
          return { kind: 'refused', message: `This pattern can't be used: ${e.message}` };
        if (e instanceof BrowserQueryError && e.gciErrorNumber === GCI_ERR_OP_IN_PROGRESS)
          return {
            kind: 'refused',
            message:
              'The session is busy with another run. Wait for it or stop it, then press Enter.',
          };
        throw e;
      }
    })();
    previous = outcome;
    return {
      outcome,
      cancel: async () => {
        cancelled = true;
        cancelThisCall?.();
        await outcome.catch(() => undefined);
        await stoneLetsGo(session);
      },
    };
  };
}

/** Load the references/senders of a result: senders of a method's selector, or references to a
 *  class. Returns null for a non-referenceable result (e.g. a dictionary). */
export function resolveReferencesUsing(
  session: ActiveSession,
): (result: OmniResult) => ReferenceView | null {
  return (result) => {
    const req = referenceRequestFor(result);
    if (!req) return null;
    // Senders and references can live in ANY method environment, so sweep 0..maxEnvironment the same
    // way the gemstone.sendersOfSelector / implementorsOfSelector commands do — a single env-0 query
    // silently misses every hit in environment >= 1 on a multi-environment stone. Dedup by
    // class/selector keeping the lowest-environment copy, and carry each surviving row's environment
    // into its open action so it opens where it was found. (maxEnvironment defaults to 0, so the common
    // single-environment case stays exactly one round trip.)
    const maxEnv = vscode.workspace.getConfiguration('gemstone').get<number>('maxEnvironment', 0);
    const seen = new Set<string>();
    const results: OmniResult[] = [];
    for (let env = 0; env <= maxEnv; env++) {
      const rows =
        req.kind === 'senders'
          ? sendersOf(session, req.selector, env)
          : referencesToObject(session, req.className, env);
      for (const r of methodRowsToResults(rows, session.id, 'methods', env)) {
        const a = r.action;
        const key = a.kind === 'openMethod' ? `${a.className}|${a.isMeta}|${a.selector}` : r.label;
        if (seen.has(key)) continue;
        seen.add(key);
        results.push(r);
      }
    }
    const target = req.kind === 'senders' ? req.selector : req.className;
    return { title: req.title, target, results };
  };
}

/** Build the enabled providers for a session, in canonical category order. */
export function buildProviders(session: ActiveSession, enabled: readonly string[]): OmniProvider[] {
  const exec = defaultQueryExecutorUsing(session);
  // For the queries Search makes on its own while open (as the user types, or folding in a compiled
  // class): a run refusing one says so in the results list, or not at all, rather than in a busy
  // notice per keystroke. Corpus loads keep `exec`; a refused one is loaded again once the run ends.
  const asTyped: QueryExecutor = (code) => quietly(() => exec(code));
  const all: OmniProvider[] = [
    createClassesProvider(
      session.id,
      () => getAllClassNames(exec),
      (name) => getClassNameEntriesFor(asTyped, name),
    ),
    createMethodsProvider(
      session.id,
      (term, limit, ignoreCase) => searchSelectors(asTyped, term, { limit, ignoreCase }),
      (className, isMeta, selector) => lookupMethod(asTyped, className, isMeta, selector),
      (className, isMeta) => classSelectors(asTyped, className, isMeta),
    ),
    createDictionariesProvider(session.id, () => getDictionaryNames(exec)),
    createGlobalsProvider(session.id, () => getAllGlobalNames(exec)),
    createSourceProvider(session.id, (term, ignoreCase, mode) =>
      searchMethodSource(asTyped, term, ignoreCase, mode),
    ),
    createLiteralsProvider(
      session.id,
      (symbolExpr) => literalSymbolReferences(asTyped, symbolExpr),
      (text, ignoreCase) => stringLiteralReferences(asTyped, text, ignoreCase),
      // Surface a real runner failure (GCI drop / aborted transaction) to the durable log instead of
      // letting it masquerade as "no results". A bare string, so the thunk is all we need.
      (msg) => logWarning(msg),
      isBusyRefusal,
    ),
    createCategoriesProvider(session.id, () => getAllClassCategories(exec)),
    createSettingsProvider(jasperSettings),
  ];
  return all.filter((p) => enabled.includes(p.category.id));
}

/** Source text to preview for a result in the preview pane: a method's source, a class (or global's
 *  class) definition. Reveal-only actions (dictionary / category) have no source → ''. Runs
 *  synchronously against the session; the host wraps the call so a failure just shows no preview.
 *  Quiet, since moving through the results asks for each row. */
export function buildPreviewSource(session: ActiveSession): (result: OmniResult) => string {
  return (result) => quietly(() => previewSourceOf(session, result));
}

function previewSourceOf(session: ActiveSession, result: OmniResult): string {
  const a = result.action;
  if (a.kind === 'openMethod') {
    return getMethodSource(
      session,
      a.className,
      a.isMeta,
      a.selector,
      a.environmentId,
      a.dictIndex > 0 ? a.dictIndex : a.dictName,
    );
  }
  if (a.kind === 'openClass') {
    return getClassDefinition(session, a.className, a.dictIndex);
  }
  if (a.kind === 'revealGlobal') {
    // Preview the class of the global's value (e.g. Transcript → its stream class definition).
    return getClassDefinition(session, a.className);
  }
  return '';
}

// Corpus loads a run refused, in either Search host, loaded again once that session is free. Set
// while Search is registered.
let refusedLoads: RetryWhenFree | undefined;

// Offered each of `session`'s corpus loads that fails: true when a run refused it, so it is loaded
// again once the session is free rather than reported as an error.
function retryLoadOnceFree(session: ActiveSession): (e: unknown) => boolean {
  return (e) => {
    if (!refusedLoads || !isBusyRefusal(e)) return false;
    refusedLoads.refused(session.id);
    return true;
  };
}

/** A non-prompting resolver of the current session's Omni deps for the bottom-panel view — used when
 *  the view lazily (re)builds its engine. Prefers the selected session; falls back to the sole
 *  session; returns null (→ "log in" notice) when there's nothing to search. The view's activation
 *  opens results normally (in the editor area above the docked panel), so it needs no beside/close. */
export function buildViewContextResolver(
  sessionManager: SessionManager,
): () => Promise<OmniViewContext | null> {
  return async () => {
    const session = currentSession(sessionManager);
    if (!session) return null;
    const config = readOmniConfig(vscode.workspace.getConfiguration('gemstone.omniSearch'));
    return {
      sessionId: session.id,
      deps: {
        sessionId: session.id,
        providers: buildProviders(session, config.enabledCategories),
        config,
        resolveReferences: resolveReferencesUsing(session),
        regexSearch: regexSearchUsing(session),
        // Read live and re-checked on each commit or abort, so an install during the session turns .* on.
        regexAvailable: () => session.regexSupportAvailable === true,
        refreshRegexAvailable: () => refreshRegexSupportAvailable(session),
        activate: activateFromDock,
        previewSource: buildPreviewSource(session),
        settingDetails: lookupSettingDetails,
        onError: showOmniError,
        loadRefused: retryLoadOnceFree(session),
        dropClassIndex: () => dropCachedClassOrganizer(session),
      },
    };
  };
}

/** The docked panel's context when no one is logged in: Jasper's settings are the only thing it can
 *  search without a stone. Settings is the one enabled category, whatever `categories` says, because
 *  a panel with no scope at all could only tell the user to log in. */
export function buildLoggedOutContext(): OmniViewContext {
  const config = {
    ...readOmniConfig(vscode.workspace.getConfiguration('gemstone.omniSearch')),
    enabledCategories: ['settings' as const],
    excludedFromAll: [],
  };
  return {
    sessionId: LOGGED_OUT_SESSION_ID,
    deps: {
      sessionId: LOGGED_OUT_SESSION_ID,
      providers: [createSettingsProvider(jasperSettings)],
      config,
      activate: activateFromDock,
      previewSource: () => '',
      settingDetails: lookupSettingDetails,
      onError: showOmniError,
    },
  };
}

/** The editor-tab Spotter's session-bound deps. Built both when the Spotter is opened and when the
 *  selected session changes under an open one, so the two paths cannot drift. */
export function buildSpotterDeps(session: ActiveSession): OmniPanelDeps {
  const config = readOmniConfig(vscode.workspace.getConfiguration('gemstone.omniSearch'));
  return {
    sessionId: session.id,
    providers: buildProviders(session, config.enabledCategories),
    config,
    resolveReferences: resolveReferencesUsing(session),
    regexSearch: regexSearchUsing(session),
    // Read live and re-checked on each commit or abort, so an install during the session turns .* on.
    regexAvailable: () => session.regexSupportAvailable === true,
    refreshRegexAvailable: () => refreshRegexSupportAvailable(session),
    // When pinned the Spotter stays open, so results open BESIDE it as a regular (non-preview)
    // source editor (preserveFocus keeps you in the field for Ctrl+Enter); unpinned it behaves like
    // the dialog and opens in the active group (a preview tab is fine — the dialog dismisses).
    activate: (result, opts) =>
      runOmniAction(
        result.action,
        buildOmniHandlers(
          opts.beside
            ? {
                viewColumn: vscode.ViewColumn.Beside,
                preserveFocus: opts.preserveFocus,
                preview: false,
              }
            : undefined,
        ),
      ),
    previewSource: buildPreviewSource(session),
    settingDetails: lookupSettingDetails,
    onError: showOmniError,
    loadRefused: retryLoadOnceFree(session),
    dropClassIndex: () => dropCachedClassOrganizer(session),
  };
}

/** The session both hosts search: the selected one, or the sole session when nothing is selected yet.
 *  Never prompts — it answers what IS current, for code reacting to a change rather than opening a UI. */
function currentSession(sessionManager: SessionManager): ActiveSession | undefined {
  const sessions = sessionManager.getSessions();
  return sessionManager.getSelectedSession() ?? (sessions.length === 1 ? sessions[0] : undefined);
}

/** `seed`, when given, replaces the search field's text and is searched at once. */
export async function runOmniSearch(
  sessionManager: SessionManager,
  viewProvider?: OmniSearchViewProvider,
  seed?: string,
): Promise<void> {
  // Which GemStone Search UI to open: the bottom-PANEL view (default) or the editor-tab Spotter. The
  // Spotter needs an eagerly-resolved session; the panel view resolves its own session lazily.
  const ui = vscode.workspace.getConfiguration('gemstone.omniSearch').get<string>('ui', 'panel');
  if (ui === 'spotter') {
    const session = await sessionManager.resolveSession();
    if (!session) return;
    OmniSearchPanel.show(buildSpotterDeps(session), seed);
    return;
  }

  // Default (and only other) UI: the docked bottom-panel view.
  if (viewProvider) await viewProvider.focus(seed);
}

/** The gem button in VS Code's own Search view, and Search in GemStone on the editor's right-click menu.
 *  The gem shows even while logged out, on purpose; it then says why nothing opens. VS Code gives
 *  extensions no way to read its Search box, so the editor selection seeds the search. */
export async function openWithEditorSelection(
  sessionManager: Pick<SessionManager, 'getSessions'>,
): Promise<void> {
  if (sessionManager.getSessions().length > 0) {
    await vscode.commands.executeCommand('gemstone.search', editorSelectionSeed());
    return;
  }
  const pick = await vscode.window.showInformationMessage(
    'GemStone Search needs a logged-in GemStone session.',
    {
      modal: true,
      detail: 'Log in to a stone from Logins & Sessions, then click this button again.',
    },
    'Show Logins',
  );
  if (pick === 'Show Logins') await vscode.commands.executeCommand('gemstoneLogins.focus');
}

/** Longer than any selector or name a user means to search: the longest class-definition keyword
 *  selector is 93 characters. Cutting a longer selection short would search a meaningless fragment. */
export const SEED_MAX_LENGTH = 100;

/** The active editor's selected text, when it is on one line and no longer than `SEED_MAX_LENGTH`;
 *  a multi-line selection is not a search term (VS Code's own Search declines to seed from one too). */
export function editorSelectionSeed(): string | undefined {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.selection.isEmpty || !editor.selection.isSingleLine) return undefined;
  const text = editor.document.getText(editor.selection).trim();
  return text && text.length <= SEED_MAX_LENGTH ? text : undefined;
}

/** Context key gating Search in GemStone on the right-click menu: true exactly when there is text to seed. */
const SEARCHABLE_SELECTION_KEY = 'gemstone.hasSearchableSelection';

/** globalState flag: the one-time "Ctrl/Cmd+Shift+A opens GemStone Search" tip has been shown. */
const SEARCH_TIP_SHOWN_KEY = 'gemstone.gemstoneSearchTipShown';

/**
 * Reveal the search panel after a login, waiting on the signals the view actually depends on instead of
 * guessing how long the workbench needs.
 *
 * Two things must have happened before the panel can appear, and each has a signal to wait on:
 *
 * 1. `gemstone.hasActiveSession` — which the view's `when` clause needs, unless the Databases gear has
 *    already shown it — must be true. `SessionManager.selectSession` fires `onDidChangeSelection` BEFORE
 *    it sets that key, so a reveal driven straight off the event finds no view to show. Asserting the key
 *    here is a stopgap for a race that belongs to the session manager: it should start the write before
 *    it fires the event and hand listeners something to await, which would fix every consumer of the key
 *    rather than this one. Deferred to a follow-up — it changes ordering for code well outside the search
 *    feature. The write is idempotent, so asserting it costs nothing beyond awaiting the value we already
 *    expect.
 * 2. The workbench must have instantiated the view, which can lag the reveal even when the `when` clause
 *    was true throughout. `focus()` waits on the view's own resolve event and reports whether THIS reveal
 *    landed, so a reveal that never lands is logged rather than swallowed. The shortcut and status-bar
 *    button still work, so it is a warning, not an error.
 *
 * The previous version slept a flat 400 ms and hoped, then briefly polled `focus()`; both were guesses
 * about a duration that has an event behind it.
 */
export async function revealPanelAfterLogin(
  viewProvider: Pick<OmniSearchViewProvider, 'focus'>,
): Promise<boolean> {
  await vscode.commands.executeCommand('setContext', 'gemstone.hasActiveSession', true);
  if (await viewProvider.focus()) return true;
  logWarning(
    'GemStone Search: the search panel did not appear after login — the view never resolved. ' +
      `Open it with ${OMNI_OPEN_KEY_HINT} or the GemStone Search button in the status bar.`,
  );
  return false;
}

/** Lets the docked panel exist with no session. Its `when` clause otherwise wants a login, so it never
 *  appears on its own before one; only the Databases gear sets this, and a window reload clears it. */
export const SETTINGS_SEARCH_SHOWN_KEY = 'gemstone.settingsSearchShown';

/** What a Settings row's right-click hands its menu commands. */
interface SettingRowContext {
  settingKey?: string;
}

/** The disposable for the GemStone Search registration, plus hooks the extension calls when the image
 *  changes so an open search stays current: a local class compile, a class REMOVAL, and a session sync
 *  (commit/abort/file-in). All forward to whichever host is live (the docked panel view and/or the
 *  Spotter). */
export interface OmniSearchRegistration extends vscode.Disposable {
  notifyClassCompiled(sessionId: number, className: string, dictName?: string): void;
  /** A class was removed from the image (Explorer → Remove Class). Folded per class, not per delete
   *  command: removing a class takes its whole subtree with it, and each member has to leave the
   *  cached corpus. No `dictName` — the class is gone, so there is no dictionary left to name. */
  notifyClassRemoved(sessionId: number, className: string): void;
  notifySessionSynced(sessionId: number): void;
  /** Run a regex source search in the docked view; see OmniSearchViewProvider.showRegexSearch. */
  showRegexSearch: OmniSearchViewProvider['showRegexSearch'];
  /** Show what an Assistant list tool found in the Assistant Results view; see
   *  OmniSearchViewProvider.showAnswer. */
  showAnswer: OmniSearchViewProvider['showAnswer'];
  /** Open the class or method a chart's bar stands for; see OmniSearchViewProvider. */
  openAnswerRow: OmniSearchViewProvider['openAnswerRow'];
  /** Where Assistant Results learns the question each list answers; see AssistantResultsView. */
  setQuestionSource: AssistantResultsView['setQuestionSource'];
  /** Bring a list's tab to the front in Assistant Results; see AssistantResultsView. */
  selectAnswerTab: AssistantResultsView['selectByTitle'];
  /** Show and select one row of a list's tab; see AssistantResultsView. */
  showAnswerRow: AssistantResultsView['showRow'];
  /** Who to tell which row of a list the user picks; see AssistantResultsView. */
  onAnswerRowPicked: AssistantResultsView['setRowPickedListener'];
}

export function registerOmniSearch(
  sessionManager: SessionManager,
  context?: vscode.ExtensionContext,
): OmniSearchRegistration {
  // The bottom-panel view provider is registered up-front (before any session) and resolves its
  // session lazily; the command reveals it when `ui: "panel"` is selected.
  const assistantResults = new AssistantResultsView();
  const viewProvider = new OmniSearchViewProvider(
    buildViewContextResolver(sessionManager),
    buildLoggedOutContext,
    assistantResults,
  );

  // A commit or abort, or a session freeing up after a run refused its corpus loads.
  const resync = (sessionId: number): void => {
    void viewProvider.onSessionSynced(sessionId);
    OmniSearchPanel.onSessionSynced(sessionId);
  };
  // Quiet, since nobody asked for this reload. Its loads are synchronous and start before the
  // hosts' first await, so `quietly` covers them. On the Settings tab they wait for the next search on
  // another tab instead, which is then the user asking, and not quiet.
  const loads = new RetryWhenFree(sessionManager, { retry: (id) => quietly(() => resync(id)) });
  refusedLoads = loads;

  // Discoverability clue #1 (persistent): a status-bar button that opens GemStone Search and, via its
  // tooltip, teaches the shortcut that works from anywhere in a session. Shown only while a session
  // is active (the shortcut's own `when`).
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  status.text = '$(search-fuzzy) GemStone Search';
  status.command = 'gemstone.search';
  status.tooltip = new vscode.MarkdownString(
    `Search classes, methods, globals, source, literals, categories & settings.\n\nPress **${OMNI_OPEN_KEY_HINT}** from anywhere.`,
  );
  const syncStatus = (): void => {
    if (sessionManager.getSessions().length > 0) status.show();
    else status.hide();
  };

  // Discoverability clue #2 (one-time): the first time a session becomes active, nudge the user with
  // the shortcut in case the status bar goes unnoticed. Never repeats (globalState).
  const maybeTip = (): void => {
    if (!context || context.globalState.get<boolean>(SEARCH_TIP_SHOWN_KEY)) return;
    if (sessionManager.getSessions().length === 0) return;
    void context.globalState.update(SEARCH_TIP_SHOWN_KEY, true);
    void vscode.window
      .showInformationMessage(
        `Tip: press ${OMNI_OPEN_KEY_HINT} to open GemStone Search — find classes, methods, globals and more from anywhere.`,
        'Open now',
      )
      .then((pick) => {
        if (pick === 'Open now') void vscode.commands.executeCommand('gemstone.search');
      });
  };

  // Discoverability clue #3: switch to the GemStone Search panel the first time a session becomes
  // active (a 0 -> active transition = a login, NOT a switch between existing sessions), so the search
  // is right there ready to type. Only when the panel is the chosen UI (nothing to reveal otherwise).
  let hadSession = sessionManager.getSessions().length > 0;
  const onSelection = (): void => {
    const nowActive = sessionManager.getSessions().length > 0;
    syncStatus();
    maybeTip();
    // Both hosts hold an engine bound to ONE session, and a webview full of that session's results.
    // Re-point (or, with nothing left to search, blank) them so a search never answers out of the
    // session the user just left (issue #517). The panel view resolves its own session; the Spotter
    // is handed a thunk so nothing is built when no Spotter is open.
    void viewProvider.onSessionSelectionChanged();
    OmniSearchPanel.onSessionSelectionChanged(() => {
      const session = currentSession(sessionManager);
      return session ? buildSpotterDeps(session) : null;
    });
    if (nowActive && !hadSession) {
      const ui = vscode.workspace
        .getConfiguration('gemstone.omniSearch')
        .get<string>('ui', 'panel');
      // `selectSession` fires THIS event BEFORE it sets the `gemstone.hasActiveSession` context that
      // gates the view's `when` clause, so revealing right here finds no view. `revealPanelAfterLogin`
      // waits on the context key and on the view resolving, rather than on a timer, and reports a
      // reveal that never lands.
      if (ui === 'panel') void revealPanelAfterLogin(viewProvider);
    }
    hadSession = nowActive;
  };

  syncStatus();
  maybeTip();

  let searchableSelection: boolean | undefined;
  const syncSearchableSelection = (): void => {
    const now = editorSelectionSeed() !== undefined;
    if (now === searchableSelection) return; // selection events are frequent; setContext only on a change
    searchableSelection = now;
    void vscode.commands.executeCommand('setContext', SEARCHABLE_SELECTION_KEY, now);
  };
  syncSearchableSelection();

  const disposable = vscode.Disposable.from(
    status,
    sessionManager.onDidChangeSelection(onSelection),
    vscode.window.onDidChangeTextEditorSelection(syncSearchableSelection),
    vscode.window.onDidChangeActiveTextEditor(syncSearchableSelection),
    // The docked panel caches a session-bound engine that also baked in the settings live at build
    // time; drop it when any `gemstone.omniSearch` setting changes so the edit takes effect at once.
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('gemstone.omniSearch'))
        viewProvider.onConfigChanged((key) => e.affectsConfiguration(`gemstone.omniSearch.${key}`));
      if (jasperSettings().some((s) => e.affectsConfiguration(s.key))) {
        viewProvider.onSettingValueChanged();
        OmniSearchPanel.onSettingValueChanged();
      }
    }),
    vscode.window.registerWebviewViewProvider(OMNI_VIEW_ID, viewProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.registerWebviewViewProvider(ASSISTANT_RESULTS_VIEW_ID, assistantResults, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand('gemstone.assistantResults.clear', () =>
      assistantResults.clear(),
    ),
    // Only the gem and Search in GemStone pass text; the keybinding and the palette pass nothing.
    vscode.commands.registerCommand('gemstone.search', (seed?: unknown) =>
      runOmniSearch(sessionManager, viewProvider, typeof seed === 'string' ? seed : undefined),
    ),
    vscode.commands.registerCommand('gemstone.search.fromSearchView', () =>
      openWithEditorSelection(sessionManager),
    ),
    vscode.commands.registerCommand('gemstone.search.selection', () =>
      openWithEditorSelection(sessionManager),
    ),
    // The Databases view's gear: always the docked panel, since it must work before any login and the
    // Spotter needs a session to open at all. The empty seed clears the box, so it opens on every setting.
    vscode.commands.registerCommand('gemstone.search.settings', async () => {
      await vscode.commands.executeCommand('setContext', SETTINGS_SEARCH_SHOWN_KEY, true);
      return await viewProvider.focus('', 'settings');
    }),
    // Right-click on a Settings row; the row's `data-vscode-context` carries `settingKey`.
    vscode.commands.registerCommand('gemstone.search.copySettingId', (ctx?: SettingRowContext) => {
      if (ctx?.settingKey) void vscode.env.clipboard.writeText(ctx.settingKey);
    }),
    vscode.commands.registerCommand(
      'gemstone.search.openSettingJson',
      (ctx?: SettingRowContext) => {
        if (!ctx?.settingKey) return;
        // The file that holds the value in effect; both commands take `revealSetting`.
        const inWorkspace = lookupSettingDetails(ctx.settingKey)?.source === 'Workspace';
        void vscode.commands.executeCommand(
          inWorkspace
            ? 'workbench.action.openWorkspaceSettingsFile'
            : 'workbench.action.openSettingsJson',
          { revealSetting: { key: ctx.settingKey } },
        );
      },
    ),
    // The ⟳ in the panel title bar, and a palette entry. Sent to BOTH hosts: only one is in use for a
    // given `ui` setting, and each no-ops when it has nothing open, so there is nothing to branch on.
    vscode.commands.registerCommand('gemstone.search.refresh', async () => {
      // The session's cached ClassOrganizer goes first, because the corpora
      // rebuilt below are not the only thing that can be stale: Source, Literals
      // and the senders/references pivot all run through that organizer, whose
      // class list is a snapshot (see queries/classOrganizer.ts). A commit or an
      // abort drops it, and so does Jasper's own class compile — but a class
      // created by executing `subclass:` in a workspace does neither, and this ⟳
      // is the gesture that says "ask the stone again". The ⟳ inside the panel
      // reaches the same drop through its deps' `dropClassIndex`, and an open,
      // visible host repeats it below -- harmless, and this one is still needed:
      // a collapsed panel defers its reload, dropping nothing until it reopens.
      const session = currentSession(sessionManager);
      if (session) {
        try {
          defaultQueryExecutorUsing(session)(clearClassOrganizerCode());
        } catch (e: unknown) {
          // A refresh that cannot reach the stone still redraws from what it has.
          logWarning(
            `GemStone Search: could not clear the cached ClassOrganizer — ` +
              `${e instanceof Error ? e.message : String(e)}`,
          );
        }
      }
      await viewProvider.refresh();
      OmniSearchPanel.refresh();
    }),
  );

  // Both class hooks fold the same way — re-fetch just that class name and reconcile the corpus.
  const foldClassChange = (sessionId: number, className: string, dictName?: string): void => {
    void viewProvider.onClassCompiled(sessionId, className, dictName);
    OmniSearchPanel.onClassCompiled(sessionId, className, dictName);
  };

  return {
    dispose: () => {
      disposable.dispose();
      loads.dispose();
      if (refusedLoads === loads) refusedLoads = undefined;
    },
    notifyClassCompiled: foldClassChange,
    // A removal reuses the compile fold: the provider re-looks-up the name, the lookup comes back
    // empty, and the entry drops out — no full corpus re-enumeration for a delete.
    notifyClassRemoved: (sessionId, className) => foldClassChange(sessionId, className),
    showRegexSearch: (pattern) => viewProvider.showRegexSearch(pattern),
    // Spread, not named: a parameter added later then cannot be dropped here unnoticed.
    showAnswer: (...args) => viewProvider.showAnswer(...args),
    openAnswerRow: (...args) => viewProvider.openAnswerRow(...args),
    setQuestionSource: (...args) => assistantResults.setQuestionSource(...args),
    selectAnswerTab: (...args) => assistantResults.selectByTitle(...args),
    showAnswerRow: (...args) => assistantResults.showRow(...args),
    onAnswerRowPicked: (...args) => assistantResults.setRowPickedListener(...args),
    notifySessionSynced: resync,
  };
}

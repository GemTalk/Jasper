/**
 * Shared chrome + message plumbing for the GemStone Search webview, used by BOTH hosts: the editor-tab
 * Spotter (`omniSearchPanel.ts`) and the bottom-panel view (`omniSearchViewProvider.ts`). Keeping the
 * HTML, the tab/placeholder helpers, and the common engine-message dispatch here means the two hosts
 * differ only in their host-specific concerns (the tab host has a pin + open-beside + auto-close; the
 * panel host is a docked tool with none of that).
 */
import * as crypto from 'crypto';
import { codePointMatchesToUtf16 } from '../matchOffsets';
import { readWebviewScript } from '../webviewAssets';
import { ASK_POPUP_CSS, askPopupJs } from '../assistant/askPopupPage';
import { quickAskNow } from '../assistant/quickAskHolder';
import { CATEGORY_BY_ID, OmniCategory, OmniCategoryId, OmniConfig, OmniResult } from './omniTypes';
import { MatchMode } from './omniMatch';
import { OmniEngine, OmniEngineDeps, OmniViewData } from './omniEngine';
import type { OmniPanelDeps } from './omniSearchPanel';
import { LegendControl, renderSymbolLegendHtml } from '../symbolGuide/symbolLegendHtml';
import { SEARCH_BUSY_BACKGROUND, STEP_LINES_BACKGROUND, SYMBOLS } from '../symbolGuide/symbolGuide';

// The Alt+Enter (references) gesture, rendered per platform. On macOS the Alt key is Option, shown
// as ⌥, with Return as ↩ — the same glyphs VS Code uses in its own keybinding UI; everywhere else
// it stays the literal "Alt+Enter". These are the single source of truth for the hint text so the
// QuickPick placeholder, the webview footer, and the row reference button all agree.
const IS_MAC = process.platform === 'darwin';

/** Plain-text hint for placeholders and tooltips, e.g. `Alt+Enter` or `⌥↩`. */
export const REFERENCES_KEY_HINT = IS_MAC ? `⌥${SYMBOLS.enterKey.glyph}` : 'Alt+Enter';

/** `<kbd>`-wrapped hint for the webview footer bar. */
export const REFERENCES_KEY_HINT_HTML = IS_MAC
  ? `<kbd>⌥</kbd><kbd>${SYMBOLS.enterKey.glyph}</kbd>`
  : '<kbd>Alt</kbd>+<kbd>Enter</kbd>';

/**
 * Plain-text hint for the shortcut that opens GemStone Search from anywhere in a session, per platform.
 * Must track the `gemstone.search` keybinding in package.json (`ctrl+shift+a` / `cmd+shift+a`);
 * the keybindings manifest test pins that binding so drift here is caught.
 */
export const OMNI_OPEN_KEY_HINT = IS_MAC ? '⌘⇧A' : 'Ctrl+Shift+A';

/** Shown in both hosts when there is no session to search — on first open before any login, and after
 *  the last session logs out. Shared so the two hosts cannot drift into saying it differently. */
export const NO_SESSION_MESSAGE = 'Log in to a GemStone session to search.';

/** How a preview is read. `ifFree`: '' at once while a user's run holds the session, rather than
 *  waiting for it. `reference`: an inline reference row's source, which waits beside the preview
 *  pane and other rows instead of taking them back. */
export interface PreviewOptions {
  ifFree?: boolean;
  reference?: boolean;
}

/** The source to preview for `result`, or none when it cannot be read: a preview is not worth an
 *  error. */
export async function readPreviewSource(
  deps: Pick<OmniPanelDeps, 'previewSource'>,
  result: OmniResult,
  opts?: PreviewOptions,
): Promise<string> {
  try {
    return await deps.previewSource(result, opts);
  } catch {
    return '';
  }
}

/** The preview pane's message for a row: a setting's details, or the source of anything else (a
 *  method, a class definition). A source that cannot be read previews as nothing rather than failing. */
export async function previewMessageFor(
  result: OmniResult,
  id: number | undefined,
  deps: Pick<OmniPanelDeps, 'previewSource' | 'settingDetails'>,
): Promise<Record<string, unknown>> {
  if (result.action.kind === 'openSetting') {
    return {
      command: 'settingPreview',
      id,
      setting: deps.settingDetails?.(result.action.key) ?? null,
    };
  }
  const source = await readPreviewSource(deps, result);
  return {
    command: 'preview',
    id,
    source,
    title: result.label,
    // Counted as the stone counts characters; the preview places them on a JS string.
    matches:
      result.action.kind === 'openMethod' && result.action.matches
        ? codePointMatchesToUtf16(source, result.action.matches)
        : undefined,
  };
}

/** Scope-name lookup for the placeholder. */
const SCOPE_LABEL: Record<string, string> = {
  all: 'everything',
  classes: 'classes',
  methods: 'methods',
  dictionaries: 'dictionaries',
  globals: 'globals',
  source: 'source',
  literals: 'literals',
  categories: 'class categories',
  settings: 'settings',
};

/** The enabled categories shaped for the webview's tab row and the line under the search box. */
export function tabCategoriesFrom(enabled: readonly OmniCategoryId[]): Array<{
  id: string;
  label: string;
  explicitOnly: boolean;
  searchHint?: string;
  cheap?: boolean;
  matchRule: OmniCategory['matchRule'];
}> {
  return enabled.map((id) => {
    const cat = CATEGORY_BY_ID[id];
    return {
      id,
      label: cat.label,
      explicitOnly: cat.explicitOnly === true,
      searchHint: cat.searchHint,
      cheap: cat.cheap,
      matchRule: cat.matchRule,
    };
  });
}

/** A minimal, scope-aware placeholder — deliberately WITHOUT the QuickPick's cluttered gesture hint.
 *  Explicit-only scopes show their own instruction (they start a search rather than filter rows). */
export function placeholderFor(scopeId: string | null): string {
  if (scopeId) {
    const hint = CATEGORY_BY_ID[scopeId as keyof typeof CATEGORY_BY_ID]?.searchHint;
    if (hint) return hint;
    return `Search ${SCOPE_LABEL[scopeId] ?? scopeId}…`;
  }
  return 'Search classes, methods, globals…';
}

/**
 * The `results` message payload for a fresh view, decorated with the current chrome state.
 *
 * `previewPane` is deliberately NOT included here. Once the webview has it from `configMessage` the
 * toggle belongs to the webview alone (the engine has no part in it), so re-sending it on every
 * results message would silently undo the user's toggle on their next keystroke. Anyone adding a
 * field to this payload should double-check it is engine-owned before forwarding it.
 */
export function resultsMessage(
  view: OmniViewData,
  chrome: {
    config: OmniConfig;
    scopeId: OmniCategoryId | null;
    caseSensitive: boolean;
    pinned: boolean;
    excludedFromAll: OmniCategoryId[];
    matchMode: MatchMode;
    regex: boolean;
    regexAvailable: boolean;
    term: string;
    /** No session: only the Settings scope exists, so the webview hides everything else. */
    settingsOnly?: boolean;
  },
): Record<string, unknown> {
  return {
    command: 'results',
    rows: view.rows,
    shownCount: view.shownCount,
    hasMore: view.hasMore,
    exact: view.exact,
    // Scopes whose own server scan was capped, so the footer can say so IN the UI. This payload lists
    // its fields one by one rather than spreading `view`, so a new OmniViewData field is invisible to
    // the webview until it is added here — which is exactly how the truncation notice first shipped
    // broken (the engine computed the flag, the footer never received it, and a scan that stopped at
    // its ceiling still reported a bare "200 results").
    truncations: view.truncations,
    pivot: view.pivot,
    pivotTitle: view.pivotTitle,
    pivotTarget: view.pivotTarget,
    pivotHint: view.pivotHint,
    notice: view.notice,
    noticeIsError: view.noticeIsError,
    regexPending: view.regexPending,
    moreMatch: view.moreMatch,
    columns: view.columns,
    categories: tabCategoriesFrom(chrome.config.enabledCategories),
    scopeId: chrome.scopeId,
    caseSensitive: chrome.caseSensitive,
    pinned: chrome.pinned,
    referencesInPreview: chrome.config.referencesInPreview,
    // Which categories are currently held back from "All" — the scope filter renders its checkboxes
    // from this, so the panel always shows what the engine actually did.
    excludedFromAll: chrome.excludedFromAll,
    // Engine-owned, like `caseSensitive` — so it IS re-sent every time, unlike `previewPane`.
    matchMode: chrome.matchMode,
    regex: chrome.regex,
    regexAvailable: chrome.regexAvailable,
    // Which search these rows answer: an Enter pressed before they arrived waits for them.
    term: chrome.term,
    settingsOnly: chrome.settingsOnly === true,
    placeholder: placeholderFor(view.pivot ? null : chrome.scopeId),
  };
}

/** Tells a Search page when its session's search starts and stops waiting for a user's run, so the
 *  page shows its progress bar. One per host; `follow` again for each engine it builds. */
export class WaitingForRunFollower {
  private stop: (() => void) | undefined;

  follow(deps: OmniEngineDeps, post: (message: Record<string, unknown>) => void): void {
    this.stop?.();
    this.stop = deps.watchWaitingForRun?.((on) => post({ command: 'waiting', on }));
  }

  dispose(): void {
    this.stop?.();
    this.stop = undefined;
  }
}

/** The initial `config` message sent on `ready`. */
export function configMessage(
  config: OmniConfig,
  pinned: boolean,
  engineState: {
    scopeId: OmniCategoryId | null;
    regex: boolean;
    regexAvailable: boolean;
    caseSensitive: boolean;
    matchMode: MatchMode;
    excludedFromAll: OmniCategoryId[];
  },
  settingsOnly = false,
): Record<string, unknown> {
  return {
    command: 'config',
    // The Ask pop-up offers nothing while no one can answer (the Jasper Assistant is off).
    canAsk: quickAskNow() !== undefined,
    categories: tabCategoriesFrom(config.enabledCategories),
    scopeId: engineState.scopeId,
    // Engine-owned: a session without regex support starts with .* off whatever the setting says.
    regex: engineState.regex,
    regexAvailable: engineState.regexAvailable,
    // The engine's, not the setting's: an engine rebuilt after a settings change keeps what the user
    // had toggled (carriedEngineState), and the buttons must show what the search will use.
    caseSensitive: engineState.caseSensitive,
    pinned,
    referencesInPreview: config.referencesInPreview,
    // The preview pane's starting value, owned by the session afterwards.
    previewPane: config.previewPane,
    excludedFromAll: engineState.excludedFromAll,
    matchMode: engineState.matchMode,
    // How long the field waits after a keystroke before searching. The webview owns the timer (it is
    // the only side that sees keystrokes); the host just forwards the configured value, so a settings
    // edit takes effect on the next config push like every other field here.
    debounceMs: config.debounceMs,
    placeholder: placeholderFor(engineState.scopeId),
    keyHint: REFERENCES_KEY_HINT,
    settingsOnly,
  };
}

/** A message from the webview whose engine effect is host-independent. */
export interface CommonInbound {
  command: string;
  value?: string;
  scopeId?: OmniCategoryId | null;
  id?: number;
  /** Categories to hold back from the "All" fan-out (the scope filter's checkbox state). */
  excludedFromAll?: OmniCategoryId[];
  /** The match algorithm picked from the panel. */
  mode?: MatchMode;
}

/**
 * Run the engine op for a host-independent message (query / setScope / toggleCase / toggleRegex /
 * submit / loadMore / loadAll / references / back / setExcludedFromAll / setMatchMode). Returns the fresh view, `null` when superseded,
 * or `undefined` when the message isn't one of these (so the host handles it —
 * ready/activate/preview/close/togglePin). The preview-pane toggle is absent on purpose: it never
 * reaches the host at all, since hiding the pane is pure chrome with no engine effect.
 */
export function dispatchEngineMessage(
  engine: OmniEngine,
  m: CommonInbound,
): Promise<OmniViewData | null> | undefined {
  switch (m.command) {
    case 'query':
      return engine.search(m.value ?? '');
    case 'setScope':
      return engine.setScope(m.scopeId ?? null);
    case 'toggleCase':
      return engine.toggleCase();
    case 'toggleRegex':
      return engine.toggleRegex(m.scopeId);
    case 'submit':
      return engine.submit(m.value ?? '');
    case 'loadMore':
      return engine.loadMore();
    case 'loadAll':
      return engine.loadAll();
    case 'references':
      return engine.pivot(m.id ?? -1);
    case 'back':
      return engine.exitPivot();
    case 'setExcludedFromAll':
      return engine.setExcludedFromAll(m.excludedFromAll ?? []);
    case 'setMatchMode':
      return engine.setMatchMode(m.mode ?? 'fuzzy');
    default:
      return undefined;
  }
}

/** The search bar's controls, named in the footer's `?` legend so none needs a hover to identify. */
function searchControls(showPin: boolean): LegendControl[] {
  return [
    {
      look: SYMBOLS.rebuildLists.glyph,
      name: 'Rebuild',
      meaning:
        SYMBOLS.rebuildLists.meaning +
        ' Press it after creating a class, global or method by executing code in a workspace.',
    },
    { look: SYMBOLS.matchCase.glyph, name: 'Match case', meaning: SYMBOLS.matchCase.meaning },
    {
      look: '.*',
      name: 'Regular expression',
      meaning: 'Search method source with a regular expression. Press Enter to run it.',
    },
    { look: SYMBOLS.sourcePreview.glyph, name: 'Preview', meaning: SYMBOLS.sourcePreview.meaning },
    { look: 'Scopes', name: 'Scopes', meaning: 'Choose which scopes the All tab searches.' },
    {
      look: 'Fuzzy',
      name: 'Match algorithm',
      meaning:
        'Fuzzy, Substring or Prefix; click to change. The line under the search box says how it works in the scope you are on.',
    },
    {
      look: `${SYMBOLS.findReferences.glyph} References`,
      name: 'References',
      meaning: 'Shown while you are looking at references. Click it to go back to the search.',
    },
    ...(showPin
      ? [
          {
            look: SYMBOLS.keepOpen.glyph,
            name: 'Keep open',
            meaning: 'Keep GemStone Search open in its tab.',
          },
        ]
      : []),
    {
      look: SYMBOLS.findReferences.glyph,
      name: 'On a row',
      meaning: `${SYMBOLS.findReferences.meaning} The key is ${REFERENCES_KEY_HINT}.`,
    },
  ];
}

/**
 * The full GemStone Search webview HTML. `showPin` includes the 📌 (only the editor-tab host has a tab
 * to pin). Both hosts get the always-on source-preview pane of the active row. `resultsOnly` hides
 * what searches, and adds a row of tabs, for the Assistant Results view (AssistantResultsView).
 */
export function renderOmniHtml(opts: { showPin: boolean; resultsOnly?: boolean }): string {
  const nonce = crypto.randomBytes(16).toString('hex');
  const script = readWebviewScript('omniSearchView.js', 'omniSearch');
  const pinButton = opts.showPin
    ? `<button id="pin" title="Keep GemStone Search open (pin to a tab)" aria-pressed="false">${SYMBOLS.keepOpen.glyph}</button>`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <title>GemStone Search</title>
  <style>
    :root { --omni-gap: 8px; }
    body {
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
      padding: 0;
      margin: 0;
    }
    #omni {
      /* Size to the window, not to a fixed pixel cap. A max-width of 960px here left a wide monitor
         mostly empty and ellipsized long Class>>selector rows with blank space sitting beside them;
         both hosts render this chrome, so the docked panel paid for it too. (No backticks in here --
         this stylesheet lives inside a template literal.) */
      width: 100%;
      padding: 10px 14px 8px;
      display: flex;
      flex-direction: column;
      height: 100vh;
      box-sizing: border-box;
    }
    #tabs { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: var(--omni-gap); }
    .tab {
      padding: 3px 10px;
      border: 1px solid var(--vscode-input-border, transparent);
      border-radius: 999px;
      background: var(--vscode-button-secondaryBackground, transparent);
      color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
      cursor: pointer;
      font-size: 0.85em;
      font-family: inherit;
    }
    .tab:hover { background: var(--vscode-button-secondaryHoverBackground, var(--vscode-list-hoverBackground)); }
    .tab.active {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border-color: var(--vscode-button-background);
    }
    .tab.explicit { font-style: italic; border-style: dashed; }
    /* Heavy/slow scopes (Source/Literals/Categories) each run a full-image scan, so they carry a
       distinct hourglass marker rather than the plain magnifier the whole field otherwise reads as.
       A cheap one (Settings) does not. No backticks in this comment -- the stylesheet is a template literal. */
    .tab.explicit::before { content: '${SYMBOLS.slowScope.glyph}\\00A0'; font-style: normal; font-size: 0.9em; }
    .tab.explicit.cheap::before { content: none; }
    .tabsep {
      align-self: center;
      margin: 0 4px 0 8px;
      font-size: 0.72em;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--vscode-descriptionForeground);
      border-left: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, transparent));
      padding-left: 8px;
    }
    #searchbar { display: flex; align-items: center; gap: 6px; }
    #field {
      flex: 1 1 auto;
      display: flex;
      align-items: center;
      background: var(--vscode-input-background);
      border: 1px solid var(--vscode-input-border, transparent);
      border-radius: 4px;
    }
    #field:focus-within { outline: 1px solid var(--vscode-focusBorder); border-color: var(--vscode-focusBorder); }
    #query {
      flex: 1 1 auto;
      padding: 6px 10px;
      font-size: 1.1em;
      background: transparent;
      color: var(--vscode-input-foreground);
      border: none;
      outline: none;
      font-family: inherit;
    }
    #clear {
      flex: 0 0 auto;
      background: transparent;
      border: none;
      color: var(--vscode-descriptionForeground);
      cursor: pointer;
      font-size: 1.3em;
      line-height: 1;
      padding: 0 8px;
    }
    #clear:hover { color: var(--vscode-foreground); }
    #pin {
      flex: 0 0 auto;
      padding: 5px 8px;
      border: 1px solid var(--vscode-input-border, transparent);
      border-radius: 4px;
      background: transparent;
      cursor: pointer;
      opacity: 0.55;
      filter: grayscale(1);
    }
    #pin.active { opacity: 1; filter: none; background: var(--vscode-button-secondaryBackground, transparent); }
    #case {
      flex: 0 0 auto;
      padding: 5px 9px;
      border: 1px solid var(--vscode-input-border, transparent);
      border-radius: 4px;
      background: transparent;
      color: var(--vscode-descriptionForeground);
      cursor: pointer;
      font-family: inherit;
      font-weight: 600;
      opacity: 0.65;
    }
    #case.active {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border-color: var(--vscode-button-background);
      opacity: 1;
    }
    /* The regex toggle is shaped like the case toggle beside it; monospace so .* reads as code. */
    #regex {
      flex: 0 0 auto;
      padding: 5px 9px;
      border: 1px solid var(--vscode-input-border, transparent);
      border-radius: 4px;
      background: transparent;
      color: var(--vscode-descriptionForeground);
      cursor: pointer;
      font-family: var(--vscode-editor-font-family, monospace);
      font-weight: 600;
      opacity: 0.65;
    }
    #regex.active {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border-color: var(--vscode-button-background);
      opacity: 1;
    }
    /* What regex leaves unusable is greyed out, not hidden, so the panel keeps its shape. */
    #regex:disabled, #matchMode:disabled, .tab:disabled { opacity: 0.35; cursor: default; }
    .tab:disabled:hover { background: var(--vscode-button-secondaryBackground, transparent); }
    /* One line about the regex search above the rows: press Enter, what was left out, or why the
       pattern was refused. Hidden via an inline style the view sets, as #scopehint is. */
    #notice {
      margin-top: var(--omni-gap);
      font-size: 0.9em;
      color: var(--vscode-descriptionForeground);
    }
    #notice.error { color: var(--vscode-errorForeground); }
    /* References-mode indicator: a chip in the field row, styled like the always-on
       case toggle, that appears (filled/accent) whenever the panel is showing references or senders --
       so it is obvious you are in a references view -- and clicking it exits back to the normal search.
       Shown/hidden via an INLINE style the view sets, never via a stylesheet display:none. */
    /* Sits INSIDE the field, at its right edge, so the typing area gives up the room rather than the
       toolbar growing a sixth chip. The margin keeps it off the field's own border. */
    #refindicator {
      flex: 0 0 auto;
      margin: 3px 4px 3px 0;
      padding: 3px 8px;
      border: 1px solid var(--vscode-button-background);
      border-radius: 4px;
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      cursor: pointer;
      font-family: inherit;
      font-size: 0.85em;
      white-space: nowrap;
      /* It APPEARS mid-session, in a bar the eye has already stopped scanning, so it arrives with a
         short scale-up rather than simply being there on the next paint. Honour a reduced-motion
         preference by showing it outright. */
      animation: refindicator-pop 140ms ease-out;
    }
    #refindicator:hover { background: var(--vscode-button-hoverBackground, var(--vscode-button-background)); }
    @keyframes refindicator-pop {
      from { transform: scale(0.7); opacity: 0; }
      60%  { transform: scale(1.06); opacity: 1; }
      to   { transform: scale(1); opacity: 1; }
    }
    @media (prefers-reduced-motion: reduce) {
      #refindicator { animation: none; }
    }
    /* "Not searched here: Source - Literals - Class Categories - Settings" under the field while the All
       scope is active. Those are explicitOnly, so an All-scope search silently skips them and "no results"
       is indistinguishable from "not in the image". No display rule here on purpose: the
       element starts hidden via an inline style and the view sets explicit display values, because a
       rule here would beat the view clearing the inline style. Unlike the footer's cap note this one
       does NOT reserve space when hidden — an empty line under the field would just be a gap. */
    #scopehint {
      margin-top: var(--omni-gap);
      font-size: 0.9em;
      color: var(--vscode-descriptionForeground);
    }
    #scopehint button {
      background: transparent;
      border: none;
      padding: 0 2px;
      font-family: inherit;
      font-size: inherit;
      color: var(--vscode-textLink-foreground);
      cursor: pointer;
      text-decoration: underline;
    }
    #scopehint button:hover { color: var(--vscode-textLink-activeForeground); }
    #breadcrumb { margin-top: var(--omni-gap); font-size: 0.9em; color: var(--vscode-descriptionForeground); display: none; }
    /* The pivot's exit hint rides beside the breadcrumb title as its own span, quieter than the
       title so it reads as an aside rather than part of the name of the list. */
    #breadcrumb .crumb-hint { margin-left: 0.6em; font-size: 0.85em; opacity: 0.75; }
    #error {
      margin-top: var(--omni-gap);
      padding: 6px 10px;
      border-radius: 4px;
      background: var(--vscode-inputValidation-errorBackground, transparent);
      border: 1px solid var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground));
      color: var(--vscode-foreground);
      display: none;
    }
    #body {
      position: relative;
      flex: 1 1 auto;
      display: flex;
      gap: 12px;
      min-height: 0;
      margin-top: var(--omni-gap);
    }
    #results { flex: 1 1 55%; list-style: none; margin: 0; padding: 0; overflow-y: auto; min-height: 0; }
    /* Always-on source preview of the active row (with the searched term highlighted). */
    #preview {
      flex: 1 1 45%;
      overflow: auto;
      min-height: 0;
      border-left: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, transparent));
      padding-left: 12px;
      display: none;
    }
    #preview.has-content { display: block; }
    /* Sits in the gaps either side of it, so the list and preview stay as far apart as before. */
    #splitter { display: none; flex: 0 0 4px; margin: 0 -8px; cursor: col-resize; z-index: 1; border-radius: 2px; }
    #body:has(#preview.has-content) #splitter { display: block; }
    body.no-preview #splitter { display: none; }
    #splitter:hover, #splitter:focus-visible, #splitter.dragging { background: var(--vscode-sash-hoverBorder, var(--vscode-focusBorder)); outline: none; }
    .preview-title { font-weight: 600; margin-bottom: 6px; color: var(--vscode-descriptionForeground); word-break: break-all; }
    .preview-src { margin: 0; white-space: pre-wrap; font-family: var(--vscode-editor-font-family, monospace); font-size: 0.9em; }
    .preview-src mark {
      background: var(--vscode-editor-findMatchBackground, rgba(234,92,0,0.6));
      outline: 1px solid var(--vscode-editor-findMatchBorder, rgba(234,92,0,0.9));
      color: var(--vscode-editor-foreground, inherit);
      border-radius: 2px;
    }
    /* The sticky references/senders list, shown IN the preview pane (referencesInPreview mode). */
    .preview-list { list-style: none; margin: 0; padding: 0; }
    .preview-ref-item { list-style: none; }
    .preview-ref { display: flex; align-items: baseline; gap: 6px; padding: 3px 6px; border-radius: 4px; cursor: pointer; }
    .preview-ref:hover { background: var(--vscode-list-hoverBackground); }
    .preview-ref .twisty { flex: 0 0 auto; width: 0.9em; text-align: center; font-size: 0.75em; opacity: 0.7; }
    /* Inline (EI Meta-tab style) source of an expanded reference, with the searched symbol highlighted. */
    .preview-ref-src {
      margin: 1px 0 6px 1.7em;
      white-space: pre-wrap;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.85em;
      color: var(--vscode-foreground);
      border-left: 2px solid var(--vscode-widget-border, var(--vscode-panel-border, transparent));
      padding-left: 8px;
    }
    .preview-ref-src mark {
      background: var(--vscode-editor-findMatchBackground, rgba(234,92,0,0.6));
      outline: 1px solid var(--vscode-editor-findMatchBorder, rgba(234,92,0,0.9));
      color: var(--vscode-editor-foreground, inherit);
      border-radius: 2px;
    }
    .preview-ref:focus {
      outline: none;
      background: var(--vscode-list-activeSelectionBackground, var(--vscode-list-hoverBackground));
      color: var(--vscode-list-activeSelectionForeground);
      box-shadow: inset 3px 0 0 0 var(--vscode-focusBorder, var(--vscode-list-focusOutline, #007acc));
    }
    .preview-ref .label { flex: 0 1 auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .preview-ref .desc { flex: 1 1 auto; color: var(--vscode-descriptionForeground); font-size: 0.85em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .preview-empty { color: var(--vscode-descriptionForeground); font-style: italic; }
    .row { display: flex; align-items: baseline; gap: 8px; padding: 3px 8px 3px 10px; border-radius: 4px; cursor: pointer; }
    .row.nested { padding-left: 30px; }
    .results-only #tabs, .results-only #refresh, .results-only #case, .results-only #regex,
    .results-only #scopeFilterWrap, .results-only #matchMode, .results-only #scopehint,
    .results-only #hints, .results-only #refindicator { display: none !important; }
    #resulttabs { display: flex; flex-wrap: wrap; gap: 2px; margin-bottom: var(--omni-gap); border-bottom: 1px solid var(--vscode-panel-border, transparent); }
    .result-tab { display: flex; align-items: center; gap: 4px; padding: 3px 4px 3px 10px; border: none; border-bottom: 2px solid transparent; background: none; color: var(--vscode-descriptionForeground); cursor: pointer; font: inherit; font-size: 0.9em; }
    .result-tab.active { color: var(--vscode-foreground); border-bottom-color: var(--vscode-focusBorder, #007acc); }
    .result-tab .close { background: none; border: none; color: inherit; cursor: pointer; padding: 0 4px; opacity: 0.7; font: inherit; }
    .result-tab .close:hover { opacity: 1; }
    .results-prompt-btn { margin: 0 0 4px auto; align-self: center; background: transparent; color: var(--vscode-foreground); border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8884)); border-radius: 4px; padding: 3px 10px; cursor: pointer; font: inherit; }
    .results-prompt-btn:hover:not([aria-pressed="true"]) { background: var(--vscode-toolbar-hoverBackground, #8882); }
    .results-prompt-btn[aria-pressed="true"] { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
    .results-prompt { flex-basis: 100%; margin: 4px 0; border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8884)); border-radius: 4px; }
    .results-prompt[hidden] { display: none; }
    .results-prompt-head { display: flex; align-items: center; gap: 8px; padding: 3px 8px; color: var(--vscode-descriptionForeground); font-size: 0.9em; }
    .results-prompt-head span { flex: 1; }
    .results-prompt-head button { background: transparent; color: var(--vscode-foreground); border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8884)); border-radius: 4px; padding: 1px 8px; cursor: pointer; font: inherit; }
    .results-prompt pre { margin: 0; padding: 6px 10px; max-height: 10em; overflow: auto; white-space: pre-wrap; border-top: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8884)); font: inherit; user-select: text; }
    #askAbout { flex: 0 0 auto; background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; border-radius: 2px; padding: 3px 10px; cursor: pointer; font: inherit; white-space: nowrap; }
    #askAbout:hover { background: var(--vscode-button-hoverBackground); }
    #rowMenu { position: fixed; z-index: 20; min-width: 150px; padding: 4px 0; border-radius: 5px; background: var(--vscode-menu-background, var(--vscode-editor-background)); color: var(--vscode-menu-foreground, inherit); border: 1px solid var(--vscode-menu-border, var(--vscode-widget-border, #8884)); box-shadow: 0 2px 8px var(--vscode-widget-shadow, #0004); }
    #rowMenu[hidden] { display: none; }
    #rowMenu button { display: block; width: 100%; text-align: left; background: none; border: none; color: inherit; font: inherit; padding: 4px 14px; cursor: pointer; }
    #rowMenu button:hover { background: var(--vscode-menu-selectionBackground, var(--vscode-list-hoverBackground)); color: var(--vscode-menu-selectionForeground, inherit); }
    .row.picked { background: var(--vscode-list-inactiveSelectionBackground); }
    .results-empty { color: var(--vscode-descriptionForeground); font-style: italic; padding: 3px 0; }
    .coach {
      list-style: none; margin: 2px 8px 8px 22px; padding: 8px 10px;
      background: var(--vscode-editorWidget-background, var(--vscode-editor-background));
      border: 1px solid var(--vscode-editorWidget-border, var(--vscode-focusBorder, #007acc));
      border-left: 3px solid var(--vscode-focusBorder, #007acc); border-radius: 4px;
    }
    .coach-head { display: flex; justify-content: space-between; align-items: center; font-size: 0.85em; color: var(--vscode-descriptionForeground); }
    .coach-close { background: none; border: none; color: inherit; cursor: pointer; font-size: 1.1em; padding: 0 2px; }
    .coach-text { margin: 4px 0 8px; white-space: normal; }
    .coach-focus { margin: 0 0 8px; padding: 4px 6px; font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); white-space: pre-wrap; background: var(--vscode-textCodeBlock-background); border-radius: 3px; }
    .focus-lines { background: ${STEP_LINES_BACKGROUND}; outline: 1px solid var(--vscode-editor-findRangeHighlightBorder, transparent); }
    .coach-buttons { display: flex; gap: 6px; justify-content: flex-end; }
    .coach-buttons button {
      background: var(--vscode-button-background); color: var(--vscode-button-foreground);
      border: none; border-radius: 2px; padding: 3px 10px; cursor: pointer; font: inherit;
    }
    .coach-buttons button:hover { background: var(--vscode-button-hoverBackground); }
    .coach-buttons button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
    .coach-buttons button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
    .row .twisty { background: none; border: none; color: inherit; padding: 0 2px; margin-left: -4px; cursor: pointer; font: inherit; line-height: 1; }
    .row:hover { background: var(--vscode-list-hoverBackground); }
    /* The active row's background is theme-dependent and can be faint (and webviews don't get VS
       Code's focused/unfocused list treatment), so add a solid left accent bar that always reads. */
    .row.active {
      background: var(--vscode-list-activeSelectionBackground, var(--vscode-list-inactiveSelectionBackground));
      color: var(--vscode-list-activeSelectionForeground);
      box-shadow: inset 3px 0 0 0 var(--vscode-focusBorder, var(--vscode-list-focusOutline, #007acc));
    }
    .row .label { flex: 0 1 auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .row .cat {
      flex: 0 0 auto;
      font-size: 0.7em;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--vscode-descriptionForeground);
      border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, transparent));
      border-radius: 3px;
      padding: 0 4px;
      opacity: 0.9;
    }
    .row.active .cat { color: inherit; opacity: 0.85; }
    .row .desc { flex: 1 1 auto; color: var(--vscode-descriptionForeground); font-size: 0.85em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .row.active .desc { color: inherit; opacity: 0.85; }
    #results.table .table-head, #results.table .table-row { display: grid; grid-template-columns: var(--table-cols); gap: 0 12px; }
    #results.table .table-head { position: sticky; top: 0; z-index: 1; padding: 3px 8px 3px 10px; background: var(--vscode-panel-background, var(--vscode-editor-background)); border-bottom: 1px solid var(--vscode-panel-border, transparent); }
    .table-head .cell { background: none; border: none; color: inherit; font: inherit; font-weight: 600; text-align: left; padding: 0; cursor: pointer; }
    .table-head .cell, .table-row .cell { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .table-head .cell.num, .table-row .cell.num { text-align: right; font-variant-numeric: tabular-nums; }
    .row mark { background: transparent; color: var(--vscode-list-highlightForeground, var(--vscode-textLink-foreground)); font-weight: 700; }
    .row.active mark { color: inherit; text-decoration: underline; }
    /* Outlined so it reads as a button and not as part of the row's text. */
    .refbtn { flex: 0 0 auto; background: transparent; border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); border-radius: 3px; padding: 0 5px; color: inherit; cursor: pointer; opacity: 0.75; font-size: 1em; line-height: 1.3; }
    .refbtn:hover, .refbtn:focus-visible { opacity: 1; background: var(--vscode-toolbar-hoverBackground, rgba(90,93,94,0.31)); }
    #footer {
      display: flex;
      align-items: center;
      gap: 10px;
      padding-top: 6px;
      font-size: 0.85em;
      color: var(--vscode-descriptionForeground);
      border-top: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, transparent));
      margin-top: 6px;
    }
    #count { flex: 0 0 auto; }
    /* Sits immediately after the count so the two read as one statement: "200+ shown — Methods scan
       capped at 200". A capped scan is otherwise invisible: the results just stop, with
       nothing on screen saying the scan gave up rather than ran out. Warning-toned, not error-toned —
       the results shown are correct, merely incomplete. */
    /* This note is ALWAYS a flex item and is the footer's only slack absorber, so the Load buttons stay
       pinned to the right whether or not it has anything to say. The view toggles "visibility", never
       "display": display:none removes the item, which both hands the slack to something else and drops
       one of the footer's 10px gaps — so the buttons visibly jumped as the note came and went.
       Deliberately NO display rule here either; a "display: none" in this stylesheet would also win over
       the view and leave the note permanently invisible, which is how it first shipped.
       (No backticks in this comment: the whole stylesheet is inside a template literal.) */
    #capnote {
      flex: 1 1 auto;
      min-width: 0;
      color: var(--vscode-editorWarning-foreground, var(--vscode-inputValidation-warningBorder));
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      cursor: help;
    }
    /* A persistent, unobtrusive gesture legend — useful now that GemStone Search is a docked panel you
       keep open (not a glance-once dialog). Distinct from the QuickPick's cluttered field-hover. */
    #hints { flex: 0 0 auto; opacity: 0.7; font-size: 0.95em; }
    #hints kbd {
      font-family: inherit;
      border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, transparent));
      border-radius: 3px;
      padding: 0 4px;
      margin: 0 2px;
    }
    #footer button {
      background: transparent;
      border: 1px solid var(--vscode-input-border, transparent);
      border-radius: 4px;
      color: var(--vscode-foreground);
      padding: 2px 10px;
      cursor: pointer;
      font-family: inherit;
      font-size: inherit;
    }
    #footer button:hover { background: var(--vscode-list-hoverBackground); }
    body.busy #query { background: ${SEARCH_BUSY_BACKGROUND}; }
    #waitbar {
      position: absolute; left: 0; right: 0; top: 0; height: 2px; overflow: hidden;
      pointer-events: none; z-index: 2;
    }
    #waitbar[hidden] { display: none; }
    #waitbar::before {
      content: ''; position: absolute; top: 0; bottom: 0; width: 20%;
      background: var(--vscode-progressBar-background, #0e70c0);
      animation: waitbar 1.2s linear infinite;
    }
    @keyframes waitbar { from { left: -20%; } to { left: 100%; } }
    /* Two controls over what a search COSTS: the preview-pane toggle and the All-scope filter.
       Kept in their own block (and shaped to match the case chip rather than editing its rule) so
       this stays an additive hunk. No backticks anywhere in here - this is a template literal. */
    #previewToggle, #scopeFilter, #matchMode, #refresh {
      flex: 0 0 auto;
      padding: 5px 9px;
      border: 1px solid var(--vscode-input-border, transparent);
      border-radius: 4px;
      background: transparent;
      color: var(--vscode-descriptionForeground);
      cursor: pointer;
      font-family: inherit;
      opacity: 0.65;
    }
    #previewToggle.active, #scopeFilter.active {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border-color: var(--vscode-button-background);
      opacity: 1;
    }
    /* An action, not a mode: it has no on/off state, and while the reload is out to the stone the whole
       body carries .busy, which fades it with the rest of the chrome. No backticks in here -- this
       stylesheet lives inside a template literal. */
    #refresh { font-size: 1.05em; line-height: 1; }
    #refresh:hover { color: var(--vscode-foreground); opacity: 1; }
    /* The algorithm chip always shows its CURRENT value as text, so it needs no on/off state. */
    #matchMode {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border-color: var(--vscode-button-background);
      opacity: 1;
    }
    /* The filter button owns the menu's positioning context, so the searchbar rule is left alone. */
    #scopeFilterWrap { position: relative; flex: 0 0 auto; display: inline-flex; }
    #scopeFilterMenu {
      position: absolute;
      right: 0;
      top: calc(100% + 4px);
      z-index: 10;
      min-width: 190px;
      padding: 4px 0;
      background: var(--vscode-menu-background, var(--vscode-editorWidget-background, var(--vscode-editor-background)));
      color: var(--vscode-menu-foreground, var(--vscode-foreground));
      border: 1px solid var(--vscode-menu-border, var(--vscode-widget-border, var(--vscode-panel-border, transparent)));
      border-radius: 4px;
      box-shadow: 0 2px 8px var(--vscode-widget-shadow, rgba(0,0,0,0.36));
    }
    #scopeFilterMenu[hidden] { display: none; }
    .scope-opt-title {
      padding: 2px 10px 4px;
      font-size: 0.8em;
      color: var(--vscode-descriptionForeground);
      white-space: nowrap;
    }
    .scope-opt {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      padding: 4px 10px;
      background: transparent;
      border: none;
      color: inherit;
      font-family: inherit;
      font-size: inherit;
      text-align: left;
      cursor: pointer;
      white-space: nowrap;
    }
    .scope-opt:hover { background: var(--vscode-list-hoverBackground); }
    .scope-opt .box { flex: 0 0 auto; width: 1em; text-align: center; opacity: 0.9; }
    .scope-opt.off { color: var(--vscode-descriptionForeground); }
    /* Preview off: the results list gets the whole body width back. Beats the has-content rule on
       specificity, so a loaded preview stays hidden until the pane is switched back on. */
    body.no-preview #preview { display: none; }
    /* Logged out, Settings is the only scope: the controls and key hints that only mean something for
       code are hidden. */
    body.settings-only #refresh, body.settings-only #regex, body.settings-only #scopeFilterWrap,
    body.settings-only .code-hint { display: none; }
    /* A setting's name is what identifies the row, so its description gives way first. */
    .row.setting-row .label { flex: 0 0 auto; max-width: 75%; }
    .row.setting-row .desc { min-width: 0; }
    .setting-key { font-family: var(--vscode-editor-font-family, monospace); font-size: 0.9em; margin-bottom: 8px; word-break: break-all; }
    .setting-line { display: flex; align-items: baseline; gap: 8px; margin: 2px 0; }
    .setting-label { flex: 0 0 4.5em; color: var(--vscode-descriptionForeground); }
    .setting-line code, .setting-options code { font-family: var(--vscode-editor-font-family, monospace); font-size: 0.9em; word-break: break-all; }
    .setting-source { color: var(--vscode-descriptionForeground); font-size: 0.85em; }
    .setting-desc { margin: 8px 0; }
    .setting-options { margin: 4px 0 8px; padding-left: 1.4em; }
    .setting-options li.current { font-weight: 600; }
    .setting-deprecated { color: var(--vscode-editorWarning-foreground, var(--vscode-errorForeground)); margin-bottom: 6px; }
    .setting-key mark, .setting-desc mark, .setting-options mark {
      background: var(--vscode-editor-findMatchBackground, rgba(234,92,0,0.6));
      color: inherit;
      border-radius: 2px;
    }
${ASK_POPUP_CSS}
  </style>
</head>
<body${opts.resultsOnly ? ' class="results-only"' : ''}>
  <div id="omni">${opts.resultsOnly ? '\n    <div id="resulttabs" role="tablist"></div>' : ''}
    <div id="tabs" role="tablist"></div>
    <div id="searchbar">
      <div id="field">
        <input id="query" type="text" autocomplete="off" spellcheck="false" placeholder="Search…" aria-label="GemStone Search">
        <!-- Inside the field, not out with the toolbar chips: it is the one control here that says
             what MODE you are in rather than what the next search will do, and at the end of that row
             it read as a sixth toggle nobody noticed arriving. In the field it takes its space from
             the typing area, which is the point — the field visibly shrinks when references are up,
             and the button lands near the ${SYMBOLS.findReferences.glyph} that was just clicked on a row. -->
        <button id="refindicator" title="Showing references — click to exit" aria-pressed="false" style="display:none">${SYMBOLS.findReferences.glyph} References</button>
        <button id="clear" title="Clear search" aria-label="Clear search" style="display:none">${SYMBOLS.close.glyph}</button>
      </div>${
        opts.resultsOnly
          ? '\n      <button id="askAbout" title="Ask the Jasper Assistant about the selected rows. Ctrl+click (Cmd+click on a Mac) or Shift+click selects several." style="display:none">Ask about this</button>'
          : ''
      }
      <!-- The tooltip names the case this button exists for. A class, global or
           method created by EXECUTING code announces nothing the panel can listen
           for (see DESIGN.md §3), so the only way anyone learns that a workspace
           doit leaves the search stale is by being told here — otherwise the
           search looks simply wrong. Two lines, split on &#10;, because the first
           is what the button does and the second is when to reach for it. -->
      <button id="refresh" title="Rebuild the search lists from the stone&#10;&#10;A class, global or method created by executing code in a workspace announces nothing, so it will not turn up in a search until this is pressed. Changes committed by another session are picked up on your next commit or abort." aria-label="Rebuild the search from the stone">${SYMBOLS.rebuildLists.glyph}</button>
      <button id="case" title="Case-sensitive matching: OFF" aria-label="Case-sensitive matching: OFF" aria-pressed="false">${SYMBOLS.matchCase.glyph}</button>
      <button id="regex" title="Regular expression search" aria-label="Regular expression search" aria-pressed="false" disabled>.*</button>
      <button id="previewToggle" title="Show the source preview" aria-label="Show the source preview" aria-pressed="true">${SYMBOLS.sourcePreview.glyph}</button>
      <span id="scopeFilterWrap">
        <button id="scopeFilter" title="Choose which scopes the All search runs" aria-label="Choose which scopes the All search runs" aria-haspopup="true" aria-expanded="false">Scopes</button>
        <div id="scopeFilterMenu" role="menu" hidden></div>
      </span>
      <button id="matchMode" title="Match algorithm" aria-label="Match algorithm: Fuzzy">Fuzzy</button>
      ${pinButton}
    </div>
    <div id="scopehint" style="display:none"></div>
    <div id="notice" style="display:none" role="status"></div>
    <div id="breadcrumb"></div>
    <div id="error"></div>
    <div id="body">
      <!-- A search waiting for a user's run to end: VS Code's own progress bar, drawn here because the
           editor-tab Search is not a view and VS Code gives a tab none. Across the top of the results,
           not in the search box, where the focused box's blue border would hide it. -->
      <div id="waitbar" role="progressbar" aria-label="Waiting for the run to finish" hidden></div>
      <ul id="results"></ul>
      <div id="splitter" role="separator" aria-orientation="vertical" aria-label="Resize the source preview" title="Drag to resize; double-click to reset" tabindex="0"></div>
      <div id="preview"></div>
    </div>
    <div id="footer">
      <span id="hints"><kbd>Enter</kbd> open<span class="code-hint"> · ${REFERENCES_KEY_HINT_HTML} references · <kbd>&#8679;Enter</kbd> in tests · <kbd>Tab</kbd>/<kbd>&#8679;Tab</kbd> switch scope</span></span>
      <span id="count"></span>
      <span id="capnote" role="status" style="visibility:hidden"></span>
      <button id="loadMore" title="Load more results" style="display:none">Load more</button>
      <button id="loadAll" title="Load all results (up to the server limit)" style="display:none">Load all</button>
      ${renderSymbolLegendHtml('search', 'up', opts.resultsOnly ? [] : searchControls(opts.showPin))}
    </div>
  </div>
  <script nonce="${nonce}">${askPopupJs}</script>
  <script nonce="${nonce}">${script}</script>
</body>
</html>`;
}

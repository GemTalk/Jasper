/**
 * Transport-agnostic GemStone Search engine for the webview UIs (issue #378).
 *
 * Both webview surfaces — the docked bottom-panel view (`omniSearchViewProvider.ts`) and the
 * editor-tab Spotter (`omniSearchPanel.ts`) — drive their search through this engine: hold the active
 * scope + case flag + result cap, fan out to the in-scope providers, rank/group the results by
 * category, and support the reference pivot. That behaviour lives here — a pure engine with NO
 * `vscode` dependency, so it unit-tests with plain fake providers and is reused by both surfaces.
 *
 * Output is a plain `OmniViewData` (serialisable rows grouped by category, plus the footer meta) that
 * the panel forwards to the webview verbatim. Rows are addressed by a stable numeric `id` within a
 * run so the webview can ask the engine to activate/pivot/preview a row without shipping the whole
 * `OmniResult` (which carries the non-serialisable action) across the postMessage boundary.
 */
import {
  OMNI_CATEGORIES,
  CATEGORY_BY_ID,
  NEVER_CANCELLED,
  OmniCancel,
  OmniCategoryId,
  OmniConfig,
  OmniCorpusChange,
  OmniProvider,
  OmniResult,
  OmniStoppedError,
  OmniTruncation,
  OmniTruncationSink,
  RegexSearchRunner,
  changeCategoryId,
} from './omniTypes';
import { match, compareMatches, MatchMode } from './omniMatch';
import { messageOf } from '../messageOf';
import { compareMethodRows } from './rank';
import { referenceRequestFor } from './references';
import { compareSettingRows } from './providers/settingsProvider';

/** A provider's truncation report plus the human scope name, so the webview can say WHICH scope was
 *  capped and at what number without carrying a category table of its own. */
export interface OmniViewTruncation extends OmniTruncation {
  /** e.g. "Methods" — the category's display label. */
  categoryLabel: string;
}

/** A single result row, flattened for the webview (no non-serialisable `action`). */
export interface OmniViewRow {
  /** Stable id within the current view; the webview echoes it back to act on the row. */
  id: number;
  label: string;
  description?: string;
  detail?: string;
  nested?: boolean;
  coach?: string;
  depth?: number;
  highlight?: string;
  focus?: string;
  cells?: string[];
  /** Which category produced this row — the webview shows it as a small per-row tag (the flat list
   *  drops category grouping, so this is how you still see what a row is). */
  categoryId: OmniCategoryId;
  /** Short human category label for the per-row tag (e.g. "Class", "Method"). */
  categoryLabel: string;
  /** VS Code codicon id (no `$(...)`) for the category. */
  icon: string;
  /** Matched `[start,end)` ranges in `label`, for the webview's own (case-correct) highlighting. */
  ranges: Array<[number, number]>;
  /** True when this row can pivot to its references/senders (a class or method). */
  referenceable: boolean;
  /** Adaptive breadcrumb the reference pivot would show, e.g. "Senders of foo". */
  referenceTitle?: string;
}

/**
 * The whole view the panel forwards to the webview.
 *
 * `rows` is a SINGLE flat list ranked globally by match quality (best first), NOT grouped by
 * category — when you type "foo" you want the closest "foo" at the top regardless of whether it's a
 * class or a global. Each row keeps its `categoryId`/`categoryLabel` so a per-row tag still shows
 * what it is. (Category grouping was tried and dropped per Eric; re-grouping later is a view concern.)
 */
export interface OmniViewData {
  rows: OmniViewRow[];
  /** Total rows currently shown. */
  shownCount: number;
  /** True when at least one category filled its cap — more results are available. */
  hasMore: boolean;
  /** True when `shownCount` IS the total for this term — nothing was left unfetched. Requires both
   *  that the cap was jumped to "load all" and that no provider hit its own fetch ceiling; see
   *  `truncations`. Derived from the cap alone, this used to let the footer report a ceiling-truncated
   *  slice as an exact count. */
  exact: boolean;
  /** One entry per in-scope provider whose own server fetch ceiling bounded its results, so
   *  `shownCount` is a floor and raising the display cap cannot reveal the rest. Empty = nothing was
   *  cut off. Non-empty is never `exact`, and the view surfaces it as a visible notice naming the
   *  scope and the number it stopped at. */
  truncations: OmniViewTruncation[];
  /** True while showing a reference pivot (typing then filters these rows client-side). */
  pivot: boolean;
  /** Breadcrumb title while pivoted (e.g. "Senders of printString"). Just the title: the way out
   *  travels separately, in `pivotHint`. */
  pivotTitle?: string;
  /** The symbol the pivot is references OF — the selector, or the class name, that was pivoted on.
   *  The preview pane marks where it is SENT in each reference's source, which it cannot do from the
   *  typed query: the box still holds what was typed to FIND the row (`on:do:`), and a keyword
   *  selector never appears in source as one token, so highlighting that literally finds nothing.
   *  Set only while pivoted. */
  pivotTarget?: string;
  /** How to leave the pivot, offered ALONGSIDE `pivotTitle` rather than glued into it, so each host
   *  decides how to present it: the webview renders it as a quieter aside beside the breadcrumb, and a
   *  host whose own chrome already shows an exit can simply ignore the field. Set only while pivoted;
   *  the wording is `PIVOT_EXIT_HINT`. */
  pivotHint?: string;
  /** One line for the user above the rows: why there are none, what was left out, or what to do next.
   *  Set only for a regex search today. `noticeIsError` marks a refused pattern or a failed search. */
  notice?: string;
  noticeIsError?: boolean;
  /** True while regex is on and the rows shown are not for the pattern in the box (it changed since
   *  the last search, or none has run). Enter then searches rather than opening a row. */
  regexPending?: boolean;
  /** True when a regex search stopped at its limit with more methods matching, so the count is a floor. */
  moreMatch?: boolean;
  /** The column headings when the rows are a table, each row's `cells` under them. */
  columns?: string[];
}

/** Shown while regex is on and the pattern has not been searched for yet. Regex searches run only on
 *  Enter: one with no plain text to pre-filter on reads every method on the stone (1-3 s), and a
 *  half-typed pattern is often not a valid one. */
export const REGEX_PENDING_NOTICE = 'Press Enter to search.';

/** Shown while the regex search for the pattern in the box is still running on the stone. The panel
 *  shows the same text from the moment Enter is pressed (omniSearchView.js). */
export const REGEX_SEARCHING_NOTICE = 'Searching…';

/** Shown when a search was stopped (Cancel on its progress notice) and nothing replaced it. */
export const STOPPED_NOTICE = 'Search stopped. Press Enter to search again.';

/** Carried beside the pivot breadcrumb (as `OmniViewData.pivotHint`) so the way OUT of a references
 *  view is discoverable. The pivot replaces the whole result list and offers no visible exit
 *  affordance, so a user who does not already know the gesture has to guess — clearing the box looks
 *  like it should work and doesn't (an empty filter matches every reference row). Deliberately NOT
 *  added to `ReferencePreview.title`: in `referencesInPreview` mode there is no pivot and Esc closes
 *  the panel, so the hint would be false. */
export const PIVOT_EXIT_HINT = 'Esc to go back';

/** Short, singular per-row category tag (the flat list has no group header to carry the name). */
const CATEGORY_TAG: Record<OmniCategoryId, string> = {
  classes: 'Class',
  methods: 'Method',
  dictionaries: 'Dictionary',
  globals: 'Global',
  source: 'Source',
  literals: 'Literal',
  categories: 'Category',
  settings: 'Setting',
};

/** A result the reference pivot loaded: its breadcrumb title + the reference rows. */
export interface ReferenceView {
  title: string;
  /** The symbol these are references/senders OF (selector or class/global name) — highlighted when a
   *  sender's source is expanded inline. */
  target?: string;
  results: OmniResult[];
  /** Show the results as a table under these headings: see OmniResult.cells. */
  columns?: string[];
}

/** The senders/references of a row, shaped for the sticky preview-pane list (the non-pivot path).
 *  `rows` carry ids that index the engine's stored reference rows, resolved by `referenceResultFor`
 *  when one is opened. Unlike the pivot this leaves the search list (and all search state) untouched. */
export interface ReferencePreview {
  title: string;
  /** The symbol to mark in an expanded sender's source: the selector, or the class name, that the
   *  list is references OF. The webview marks where it is SENT rather than where the characters
   *  occur — each keyword part of a keyword send, the selector token of a unary or binary send, the
   *  name of a global reference — so a keyword selector is found at all and a shorter selector is
   *  not found inside a longer one (see `sendRanges` in omniSearchView.js). */
  highlightTerm?: string;
  rows: OmniViewRow[];
}

export interface OmniEngineDeps {
  providers: readonly OmniProvider[];
  config: OmniConfig;
  /** Load the references/senders of a result. Omit to disable the pivot. Null = not referenceable. */
  resolveReferences?: (result: OmniResult) => Promise<ReferenceView | null> | ReferenceView | null;
  /** Search method source by regular expression on the stone. Omit to leave the .* button off. */
  regexSearch?: RegexSearchRunner;
  /** Follow the session's Search reads waiting for a user's run: `listener` hears true
   *  when one starts to wait and false when the wait ends. Answers a function that stops following.
   *  The host turns this into the page's progress bar; the engine itself never calls it. */
  watchWaitingForRun?: (listener: (waiting: boolean) => void) => () => void;
  /** Whether the session has the server plugin's regex support right now. Asked each time it matters,
   *  so an install during the session makes .* available. Omitted = available when `regexSearch` is. */
  regexAvailable?: () => boolean;
  /** Re-check the stone for regex support, updating what `regexAvailable` answers. Run when the engine
   *  is built and on every resync and refresh: a session only sees support installed by another
   *  session (the install's SystemUser login) after its next commit or abort, and the check made at
   *  login, or right after an install, can come too early. */
  refreshRegexAvailable?: () => void;
  /** The live toggles of the engine this one replaces after a settings change, so editing one setting
   *  does not turn off `.*` or undo Aa. Each overrides the setting it started from; leave out any whose
   *  own setting was the one changed (`carriedEngineState`). */
  carryOver?: CarriedEngineState;
  /** Offered each corpus load that throws. True when a busy session refused it and it will be
   *  loaded again once the session is free, so it is not reported as an error. */
  loadRefused?: (e: unknown) => boolean;
}

/** The part of an engine's live state worth keeping across a rebuild. */
export interface CarriedEngineState {
  scopeId?: OmniCategoryId | null;
  scopeBeforeRegex?: OmniCategoryId | null;
  caseSensitive?: boolean;
  matchMode?: MatchMode;
  excludedFromAll?: OmniCategoryId[];
  regex?: boolean;
  /** The regex search answer on screen, so its rows can still be opened in the rebuilt engine. */
  regexAnswer?: RegexAnswer;
}

/** What to carry from `state` into the engine built after a settings change. `changed` says whether
 *  a `gemstone.omniSearch.<key>` setting changed: a toggle whose own setting changed takes the new
 *  setting instead (with `.*`, the scope goes with it). The regex answer on screen goes too, unless
 *  the cap it was found under changed: then the pattern waits for Enter again. */
export function carriedEngineState(
  state: ReturnType<OmniEngine['state']>,
  changed: (key: string) => boolean,
  regexAnswer: RegexAnswer | null = null,
): CarriedEngineState {
  const carry: CarriedEngineState = {};
  if (!changed('caseSensitive')) carry.caseSensitive = state.caseSensitive;
  if (!changed('matchMode')) carry.matchMode = state.matchMode;
  if (!changed('excludeFromAll')) carry.excludedFromAll = state.excludedFromAll;
  if (!changed('regex')) {
    carry.regex = state.regex;
    carry.scopeId = state.scopeId;
    carry.scopeBeforeRegex = state.scopeBeforeRegex;
    if (regexAnswer && !changed('maxServerScan')) carry.regexAnswer = regexAnswer;
  }
  return carry;
}

// "Load all" jumps the display cap here — big enough to mean "everything" in practice; the true
// ceiling is each provider's own server fetch cap (a few hundred), so this never runs away. Because
// that ceiling can bind BEFORE this cap does, reaching this value does not by itself mean the results
// are complete — see `truncated`.
export const LOAD_ALL_LIMIT = 100_000;

/**
 * The enabled providers in scope.
 *
 * Under the all-scope (`null`) two things are held back, for the same reason but by different
 * authority: `explicitOnly` categories (Source/Literals/Categories/Settings) are held back BY
 * DESIGN so heavyweight searches never fire on a plain keystroke and settings never crowd a code
 * search, and `excludedFromAll` categories are held back BY THE USER, who decided a category's
 * per-keystroke cost isn't worth it (Methods being the usual one — it queries the stone on every
 * keystroke).
 *
 * Scoping directly to a category always runs it: excluding a category from "All" must never make it
 * unreachable, which is exactly what the `categories` setting does and why it is not the same knob.
 */
export function providersInScope(
  providers: readonly OmniProvider[],
  scopeId: OmniCategoryId | null,
  excludedFromAll: ReadonlySet<OmniCategoryId> = new Set(),
  term = '',
): OmniProvider[] {
  if (scopeId === null)
    return providers.filter(
      (p) =>
        !p.category.explicitOnly &&
        (!excludedFromAll.has(p.category.id) || p.runsWhenHeldBack?.(term) === true),
    );
  return providers.filter((p) => p.category.id === scopeId);
}

/** Run each in-scope provider and collect its results (each already ranked + capped). Providers with
 *  a server fetch ceiling of their own report through `reportTruncated` when that ceiling cut them
 *  off, so the caller can tell a complete result set from a bounded slice. */
export async function gatherResults(
  term: string,
  providers: readonly OmniProvider[],
  cfg: OmniConfig,
  token: OmniCancel,
  reportTruncated?: OmniTruncationSink,
): Promise<OmniResult[]> {
  const all: OmniResult[] = [];
  for (const p of providers) {
    if (token.isCancelled) break;
    let part: OmniResult[];
    try {
      part = await p.search(term, cfg, token, reportTruncated);
    } catch (e) {
      // A search Search moved on from may fail for that very reason; its answer is dropped anyway.
      if (token.isCancelled) break;
      throw e;
    }
    all.push(...part);
  }
  return all;
}

/** The name a result is "really" about, for prefix ranking: a method/source/literal hit is about
 *  its selector; everything else is about its label (the class / global / dictionary / category). */
function primaryName(r: OmniResult): string {
  return r.action.kind === 'openMethod' ? r.action.selector : r.label;
}

/** Name-like categories (classes, globals, dictionaries, class-categories) vs. the method-like ones
 *  (methods, source, literals). Drives the case-of-first-letter preference (E). */
function isNameLike(categoryId: OmniCategoryId): boolean {
  return (
    categoryId === 'classes' ||
    categoryId === 'globals' ||
    categoryId === 'dictionaries' ||
    categoryId === 'categories'
  );
}

/**
 * Global cross-category ranking for the flat list, layering two of Eric's rules on top of the
 * matcher score:
 *
 *  - **F (prefix leads):** a result whose primary name STARTS WITH the query outranks one that only
 *    contains it, in every case — "si" surfaces "size"/"Signal" before "Repository".
 *  - **E (first-letter case picks the kind):** a capitalised first letter means the user wants a
 *    NAME (class/global), a lowercase one means a METHOD — so that kind wins ties. With lowercase
 *    "si", method prefixes lead; with "Si", class/global prefixes lead.
 *
 * An `exact` row (a pasted method reference) leads them all. Prefix (F) dominates the kind
 * preference (E), which dominates the matcher score. Below that the
 * two kinds break ties differently: method-like rows by score, then class/side/selector
 * (`compareMethodRows`, shared with the Methods provider); name-like rows by the matcher's
 * shorter-then-alphabetical label order. `q` is the trimmed, lower-cased query.
 *
 * Settings rows only ever list alone (their scope is explicit-only), and keep their own order: A–Z.
 */
function omniRank(a: OmniResult, b: OmniResult, q: string, upperFirst: boolean): number {
  if (a.categoryId === 'settings' && b.categoryId === 'settings') return compareSettingRows(a, b);
  if (!a.exact !== !b.exact) return a.exact ? -1 : 1;
  const aPrefix = primaryName(a).toLowerCase().startsWith(q) ? 0 : 1;
  const bPrefix = primaryName(b).toLowerCase().startsWith(q) ? 0 : 1;
  if (aPrefix !== bPrefix) return aPrefix - bPrefix;

  // Preferred kind for this query's leading case: names when capitalised, methods when lowercase.
  const aKind = isNameLike(a.categoryId) === upperFirst ? 0 : 1;
  const bKind = isNameLike(b.categoryId) === upperFirst ? 0 : 1;
  if (aKind !== bKind) return aKind - bKind;

  // Within the method-like bucket, order by the METHOD, not by the label text: score first, then
  // class A→Z, then instance side before class side, then selector. `compareMethodRows` is the one
  // key the Methods provider also caps its own page with, so a row's place doesn't shift when the
  // engine re-ranks it, and it gives Source/Literals rows — which all carry score 0, having matched
  // a method BODY rather than their label — a recognizable order of their own instead of the stone's
  // traversal order (issue #532). Score leads, so for Methods rows the class A→Z step only breaks a
  // tie below the match quality.
  //
  // It must be a key, not a conditional override of compareMatches: comparing only SAME-selector
  // pairs by class name and everything else by label length made the comparator non-transitive
  // (A before B by length, B before C by class, C before A by length), and a cyclic comparator lets
  // Array.prototype.sort return anything at all.
  if (!isNameLike(a.categoryId) && !isNameLike(b.categoryId)) return compareMethodRows(a, b);

  return compareMatches({ score: a.score, label: a.label }, { score: b.score, label: b.label });
}

/**
 * Build the flat view from a result list. Rows are ranked GLOBALLY (best first) across every
 * category — not grouped — so the closest match to what you typed sits at the top regardless of its
 * kind. When `rankTerm` is given (a live search) the ranking applies Eric's prefix + first-letter-
 * case rules; otherwise (a reference pivot, already ordered by its own filter) the incoming order is
 * kept. Each row keeps its `id` = its index in the ORIGINAL `results` array, so the engine resolves
 * it back to its `OmniResult` for activation even though the display order differs.
 */
function buildView(
  results: readonly OmniResult[],
  meta: Omit<OmniViewData, 'rows' | 'shownCount'>,
  referenceInfo: (r: OmniResult) => { referenceable: boolean; title?: string },
  rankTerm?: string,
): OmniViewData {
  const order = results.map((_, i) => i);
  if (rankTerm) {
    const q = rankTerm.toLowerCase();
    const upperFirst = /^[A-Z]/.test(rankTerm);
    order.sort((i, j) => omniRank(results[i], results[j], q, upperFirst));
  }
  const rows: OmniViewRow[] = order.map((i) => {
    const r = results[i];
    const ref = referenceInfo(r);
    const cat = OMNI_CATEGORIES.find((c) => c.id === r.categoryId);
    return {
      id: i,
      label: r.label,
      description: r.description,
      detail: r.detail,
      nested: r.nested,
      coach: r.coach,
      depth: r.depth,
      highlight: r.highlight,
      focus: r.focus,
      cells: r.cells,
      categoryId: r.categoryId,
      categoryLabel: CATEGORY_TAG[r.categoryId],
      icon: cat ? cat.icon : 'symbol-misc',
      ranges: r.ranges,
      referenceable: ref.referenceable,
      referenceTitle: ref.title,
    };
  });
  return { ...meta, rows, shownCount: results.length };
}

export interface OmniEngine {
  /** Prime load-once providers (concurrently; a failing prime just yields no results). */
  prime(onError?: (message: string) => void): Promise<void>;
  /** Fold a single known local change (a class compile) into the cached corpora. Re-runs the current
   *  term and returns the new view ONLY when the change could affect what's shown (the changed name
   *  matches the term and its category is in scope); returns null otherwise, leaving the view as-is. */
  applyChange(change: OmniCorpusChange): Promise<OmniViewData | null>;
  /** Drop + rebuild every cached corpus (on a session sync — commit/abort), catching changes from
   *  outside this UI, then re-run the current term. Returns null while a pivot is showing: a commit is
   *  not a request to disturb what the user is reading. Returns null on the Settings tab too, which
   *  shows nothing from the stone. */
  resync(onError?: (message: string) => void): Promise<OmniViewData | null>;
  /** The USER asked for fresh state (the ⟳ button / `gemstone.search.refresh`). Rebuilds every cached
   *  corpus like `resync`, but where `resync` leaves a pivot alone this RE-FETCHES it from the stone —
   *  a references list is exactly as stale as the corpora, and a refresh that visibly did nothing reads
   *  as a broken button. Returns null only when a newer call superseded this one.
   *
   *  On the Settings tab, this and `resync` reload nothing but regex support: Settings reads nothing
   *  else from the stone, so the corpora wait until a search on another tab needs them. */
  refresh(onError?: (message: string) => void): Promise<OmniViewData | null>;
  /** Run the search for a raw field value and return the view (or null if superseded by a newer
   *  call). In the pivot, this filters the loaded reference rows client-side instead. */
  search(rawValue: string): Promise<OmniViewData | null>;
  /** Narrow (or, with null, widen back to all) the active scope; re-runs the current term. */
  setScope(scopeId: OmniCategoryId | null): Promise<OmniViewData | null>;
  /** Toggle case-sensitive matching; re-runs the current term. */
  toggleCase(): Promise<OmniViewData | null>;
  /** Turn regex search on (moving to the Source scope, the only one it searches) or off (back to the
   *  scope the user was on, or to `landOn` when given). Turning it on searches nothing until Enter;
   *  see `submit`. `landOn` exists because a separate `setScope` sent alongside would be dropped
   *  while turning off waits for a running regex search to stop. */
  toggleRegex(landOn?: OmniCategoryId | null): Promise<OmniViewData | null>;
  /** Enter in the search field while regex is on: run the regex search for `rawValue`. Answers the
   *  current view, unchanged, when regex is off. */
  submit(rawValue: string): Promise<OmniViewData | null>;
  /** Switch the match algorithm for this session; re-runs the current term. */
  setMatchMode(mode: MatchMode): Promise<OmniViewData | null>;
  /** Grow the result cap by one page; re-runs the current term. */
  loadMore(): Promise<OmniViewData | null>;
  /** Jump the cap to everything (bounded by the server fetch caps); re-runs the current term. */
  loadAll(): Promise<OmniViewData | null>;
  /** Pivot the list to a row's references/senders. Returns null if not referenceable, if there is no
   *  resolver, or if a newer call superseded this one while it resolved. */
  pivot(rowId: number): Promise<OmniViewData | null>;
  /** Leave the reference view and restore the prior search. */
  exitPivot(): Promise<OmniViewData | null>;
  /** Show a list someone else assembled (the Jasper Assistant) the way a reference pivot is shown:
   *  under its title, filtered by typing, Esc back to the search. */
  showList(view: ReferenceView): OmniViewData;
  /** Replace the set of categories held back from the "All" fan-out; re-runs the current term.
   *  `explicitOnly` ids are ignored (they are never in "All" anyway). */
  setExcludedFromAll(ids: readonly OmniCategoryId[]): Promise<OmniViewData | null>;
  /** Load a row's references/senders for the sticky preview-pane list WITHOUT pivoting — the search
   *  list and all search state are left intact. Returns null if not referenceable, if there is no
   *  resolver, or if a newer reference load superseded this one while it resolved. */
  referencesFor(rowId: number): Promise<ReferencePreview | null>;
  /** The `OmniResult` for a reference row id from the last `referencesFor` (for opening its source). */
  referenceResultFor(refId: number): OmniResult | undefined;
  /** The `OmniResult` for a row id in the CURRENT view (for activation), or undefined. */
  resultFor(rowId: number): OmniResult | undefined;
  /** The regex search answer on screen, for `carriedEngineState`. */
  lastRegexAnswer(): RegexAnswer | null;
  /** Whether the next search off the Settings tab must first load the corpora, so a host can show
   *  it is busy. */
  reloadOwed(): boolean;
  /** The engine is being thrown away (a settings change, another session, a logout, a closed
   *  Spotter): stop its regex search, which would otherwise keep the session busy out of sight.
   *  True when that search was for the pattern in the box, so a rebuilt engine can run it again. */
  dispose(): boolean;
  /** Current UI state the panel needs to render chrome (scope, case, pivot, All-scope exclusions). */
  state(): {
    scopeId: OmniCategoryId | null;
    caseSensitive: boolean;
    pivot: boolean;
    excludedFromAll: OmniCategoryId[];
    matchMode: MatchMode;
    regex: boolean;
    /** The scope to go back to when `.*` is turned off. */
    scopeBeforeRegex: OmniCategoryId | null;
    /** Whether this session can search by regex at all (the server plugin's regex support). */
    regexAvailable: boolean;
    /** The search term the current rows answer, as typed. */
    term: string;
  };
}

/** The footer fields a regex search's answer sets. */
type RegexAnswerMeta = Pick<OmniViewData, 'exact' | 'notice' | 'noticeIsError' | 'moreMatch'>;
/** A regex search's answer: what it searched for (pattern + case, see `regexKey`) and what it found. */
export interface RegexAnswer {
  key: string;
  results: OmniResult[];
  meta: RegexAnswerMeta;
}

/** What a regex search found nothing of, or left out, in words; undefined when there is nothing to say. */
export function regexOutcomeNotice(outcome: {
  results: readonly unknown[];
  skipped: number;
  failed?: number;
  truncated: boolean;
}): string | undefined {
  const parts: string[] = [];
  if (outcome.results.length === 0) parts.push('No methods match.');
  if (outcome.truncated)
    parts.push(
      `Showing the first ${outcome.results.length} matching methods; more match. Narrow the pattern, or raise gemstone.omniSearch.maxServerScan, to see them.`,
    );
  if (outcome.skipped > 0)
    parts.push(
      `${outcome.skipped} ${outcome.skipped === 1 ? 'method was' : 'methods were'} too long to search and ${outcome.skipped === 1 ? 'was' : 'were'} skipped.`,
    );
  const failed = outcome.failed ?? 0;
  if (failed > 0)
    parts.push(
      `${failed} ${failed === 1 ? 'method' : 'methods'} could not be searched because of an error on the stone.`,
    );
  return parts.length > 0 ? parts.join(' ') : undefined;
}

export function createOmniEngine(deps: OmniEngineDeps): OmniEngine {
  const { providers, config } = deps;
  let generation = 0;
  // Searches of the current generation listening for it to be superseded (OmniCancel.onCancelled).
  let supersededListeners = new Set<() => void>();
  // Every move to a newer search goes through here, so a search still out hears it at once.
  const nextGeneration = (): number => {
    generation++;
    const listeners = supersededListeners;
    supersededListeners = new Set();
    for (const listener of listeners) listener();
    return generation;
  };
  let scopeId: OmniCategoryId | null = null;
  let lastRawValue = '';
  let caseSensitive = config.caseSensitive;
  // The live match algorithm. Exactly parallel to `caseSensitive`: both change how the SAME corpus is
  // matched, so both are worth trying mid-search rather than only in settings.json.
  let matchMode = config.matchMode;
  let scopeLimit = config.maxResultsPerCategory;
  // Categories the user holds back from the "All" fan-out. Seeded from settings, then owned by the
  // panel's scope filter for the rest of the session — the toggle does NOT rewrite settings (same
  // contract as `caseSensitive`), so a live experiment never edits the user's settings.json.
  let excludedFromAll = new Set<OmniCategoryId>(config.excludedFromAll);
  // When non-null, the list shows the references/senders of a result (a "pivot"), not a live search.
  let pivot: ReferenceView | null = null;
  // The row the pivot was taken FROM, kept so an explicit refresh can ask the stone for its references
  // again. Without it a refresh could only rebuild the corpora and leave the pivot's rows as they were.
  let pivotSource: OmniResult | null = null;
  // What is typed in the box while pivoted. In the pivot the field filters the loaded reference rows
  // rather than searching, so this is NOT `lastRawValue` (which holds the search to restore on the way
  // out) — and a refresh has to re-apply it, or re-fetching would silently widen the list.
  let pivotFilter = '';
  // The results backing the CURRENT view, indexed by row id.
  let current: OmniResult[] = [];
  // The reference rows from the last `referencesFor`, indexed by the preview list's row id. Kept
  // separate from `current` so loading references never disturbs the search list or its ids.
  let referenceRows: OmniResult[] = [];
  // Ordering token for `referencesFor`, deliberately SEPARATE from `generation`: loading the preview
  // list leaves the search alone, so a reference load must neither cancel an in-flight search nor be
  // cancelled by one. All it has to supersede is an earlier reference load, whose slower resolve would
  // otherwise land in `referenceRows` after a newer row's — see the guard in `referencesFor`.
  let referenceGeneration = 0;
  // Regex search. Only Source can be searched by regex, so turning it on moves to that scope and
  // remembers where the user was, to go back when it is turned off.
  const regexAvailable = (): boolean =>
    deps.regexSearch !== undefined && (deps.regexAvailable?.() ?? true);
  const recheckRegexAvailable = (): void => {
    try {
      deps.refreshRegexAvailable?.();
    } catch {
      // A check that cannot ask the stone leaves the last answer standing (the probe answers "could not
      // ask" rather than "absent", and the latch keeps its value); the next sync asks again.
    }
  };
  recheckRegexAvailable();
  let regex = regexAvailable() && config.regex;
  let scopeBeforeRegex: OmniCategoryId | null = null;
  if (regex) scopeId = CATEGORY_BY_ID.source.id;
  const carry = deps.carryOver;
  if (carry) {
    const enabled = (id: OmniCategoryId | null | undefined): id is OmniCategoryId | null =>
      id === null || (id !== undefined && config.enabledCategories.includes(id));
    if (carry.caseSensitive !== undefined) caseSensitive = carry.caseSensitive;
    if (carry.matchMode !== undefined) matchMode = carry.matchMode;
    if (carry.excludedFromAll) excludedFromAll = new Set(carry.excludedFromAll);
    if (carry.regex !== undefined) {
      regex = carry.regex && regexAvailable();
      if (regex) {
        scopeId = CATEGORY_BY_ID.source.id;
        scopeBeforeRegex = enabled(carry.scopeBeforeRegex) ? carry.scopeBeforeRegex : null;
      } else {
        scopeId = enabled(carry.scopeId) ? carry.scopeId : null;
      }
    }
  }
  // The last regex search: what it searched for (pattern + case), and what it answered. Kept apart
  // from `current` so returning from a pivot, or typing back to the same pattern, shows its rows again
  // without a new search.
  let regexAnswer: RegexAnswer | null = carry?.regexAnswer ?? null;
  // The regex search still running on the stone, and what it is searching for (pattern + case), so
  // anything that replaces it can stop it there.
  let regexInFlight: { key: string; cancel: () => void | Promise<void> } | null = null;

  const regexKey = (term: string): string => `${caseSensitive ? 'C' : 'c'}:${term}`;

  /** Settles once the stopped search has let go of the session (see RegexSearchRunner's cancel). */
  const stopRegexSearch = (): Promise<void> => {
    const run = regexInFlight;
    regexInFlight = null;
    return Promise.resolve(run?.cancel());
  };

  const effectiveConfig = (): OmniConfig => ({
    ...config,
    caseSensitive,
    matchMode,
    maxResultsPerCategory: scopeLimit,
  });

  const referenceInfo = (r: OmniResult): { referenceable: boolean; title?: string } => {
    const req = deps.resolveReferences ? referenceRequestFor(r) : null;
    return req ? { referenceable: true, title: req.title } : { referenceable: false };
  };

  /** Client-side filter of the pivot rows by the typed term (empty term = show them all). */
  function filterPivot(rows: readonly OmniResult[], term: string): OmniResult[] {
    if (term.length === 0) return [...rows];
    const scored: OmniResult[] = [];
    for (const r of rows) {
      // `matchMode`, not `config.matchMode`: the pivot filter has to honour a live algorithm change
      // like every other match in the engine does, or switching modes would appear to do nothing
      // while a references list is open.
      const m = match(term, r.label, { mode: matchMode, caseSensitive });
      if (m) scored.push({ ...r, score: m.score, ranges: m.ranges });
    }
    scored.sort((a, b) =>
      compareMatches({ score: a.score, label: a.label }, { score: b.score, label: b.label }),
    );
    return scored;
  }

  function pivotView(): OmniViewData {
    return buildView(
      current,
      {
        hasMore: false,
        exact: true,
        // The pivot shows a fully-loaded reference list, not a bounded provider fan-out.
        truncations: [],
        pivot: true,
        pivotTitle: pivot?.title,
        pivotTarget: pivot?.target,
        pivotHint: pivot ? PIVOT_EXIT_HINT : undefined,
        columns: pivot?.columns,
      },
      // Reference rows are already the senders/references; don't offer a further pivot on them.
      () => ({ referenceable: false }),
    );
  }

  // Set while the Settings tab shows, by a prime, resync or refresh that would otherwise load the
  // stone's lists: Settings reads none of them, so they load when a search first needs them rather
  // than freezing the editor for nothing. Holds what that load owes.
  let owed: { onError?: (message: string) => void } | null = null;
  // The owed load a search off the Settings tab started, so a search typed meanwhile waits for it
  // rather than reading the lists it is replacing.
  let reloading: Promise<unknown> | null = null;
  const onSettingsTab = (): boolean => scopeId === CATEGORY_BY_ID.settings.id && !pivot && !regex;

  /** Reload every corpus now, or note it as owed while the Settings tab shows. Answers whether it
   *  reloaded. Clears `owed` before awaiting: a search run after it must not reload a second time. */
  async function reloadCorpora(onError: ((message: string) => void) | undefined): Promise<boolean> {
    if (onSettingsTab()) {
      owed = { onError: onError ?? owed?.onError };
      return false;
    }
    owed = null;
    await reprimeAll(onError);
    return true;
  }

  /** Drop + reload every cached corpus. A provider that throws just keeps the cache it had — a partial
   *  reload is better than none, and the error is surfaced rather than swallowed (see `loadFailed`). */
  async function reprimeAll(onError?: (message: string) => void): Promise<void> {
    await loadingCorpora(
      Promise.all(
        providers.map(async (p) => {
          try {
            await (p.reprime ?? p.prime)?.(NEVER_CANCELLED);
          } catch (e: unknown) {
            loadFailed(e, onError);
          }
        }),
      ),
    );
  }

  // The latest load of the corpora; never rejects. A class change folds in after it, since the list
  // it lands would otherwise overwrite the fold.
  let corporaLoad: Promise<unknown> = Promise.resolve();
  function loadingCorpora(load: Promise<unknown>): Promise<unknown> {
    corporaLoad = load;
    return load;
  }

  function loadFailed(e: unknown, onError?: (message: string) => void): void {
    if (e instanceof OmniStoppedError) return; // the user stopped it; Refresh loads it again
    if (!deps.loadRefused?.(e)) onError?.(messageOf(e));
  }

  /** The view for a regex search's answer, or for the pending state when `answer` is not for `term`. */
  function regexView(term: string): OmniViewData {
    const answered = regexAnswer !== null && regexAnswer.key === regexKey(term);
    current = answered ? regexAnswer!.results : [];
    if (term.length === 0)
      return buildView(
        [],
        { hasMore: false, exact: false, truncations: [], pivot: false },
        referenceInfo,
      );
    if (!answered)
      return buildView(
        [],
        {
          hasMore: false,
          exact: false,
          truncations: [],
          pivot: false,
          notice: REGEX_PENDING_NOTICE,
          regexPending: true,
        },
        referenceInfo,
      );
    return buildView(
      current,
      { hasMore: false, truncations: [], pivot: false, ...regexAnswer!.meta },
      referenceInfo,
    );
  }

  function regexSearchingView(): OmniViewData {
    current = [];
    return buildView(
      [],
      {
        hasMore: false,
        exact: false,
        truncations: [],
        pivot: false,
        notice: REGEX_SEARCHING_NOTICE,
        regexPending: true,
      },
      referenceInfo,
    );
  }

  /** Run the regex search for `term` on the stone, replacing any still running. */
  async function runRegexSearch(term: string): Promise<OmniViewData | null> {
    void stopRegexSearch();
    const gen = nextGeneration();
    const key = regexKey(term);
    // The same setting that caps the Methods tab's fetch from the stone.
    const run = deps.regexSearch!(term, !caseSensitive, config.maxServerScan);
    const inFlight = { key, cancel: run.cancel };
    regexInFlight = inFlight;
    let meta: RegexAnswerMeta;
    let results: OmniResult[] = [];
    try {
      const outcome = await run.outcome;
      if (outcome.kind === 'cancelled') {
        // Superseded (a new search, Aa, .* off): whatever replaced it answers the panel.
        if (gen !== generation) return null;
        // Stopped from its progress notice: the panel is still showing "Searching…" and needs an answer.
        current = [];
        return buildView(
          [],
          {
            hasMore: false,
            exact: false,
            truncations: [],
            pivot: false,
            notice: STOPPED_NOTICE,
            regexPending: true,
          },
          referenceInfo,
        );
      }
      if (outcome.kind === 'refused') {
        meta = { exact: false, notice: outcome.message, noticeIsError: true };
      } else {
        results = [...outcome.results].sort(compareMethodRows);
        meta = {
          exact: !outcome.truncated,
          notice: regexOutcomeNotice(outcome),
          moreMatch: outcome.truncated || undefined,
        };
      }
    } catch (e: unknown) {
      meta = {
        exact: false,
        notice: `Regex search failed: ${e instanceof Error ? e.message : String(e)}`,
        noticeIsError: true,
      };
    } finally {
      if (regexInFlight === inFlight) regexInFlight = null;
    }
    if (gen !== generation) return null; // superseded while it ran
    regexAnswer = { key, results, meta };
    return regexView(term);
  }

  async function runSearch(
    rawValue: string,
    opts: { runRegex?: boolean } = {},
  ): Promise<OmniViewData | null> {
    // Waits only when a reload is owed or under way: a search that awaits nothing must start before its
    // caller's next line. It claims a generation first, so a newer search made meanwhile wins.
    if ((owed && !onSettingsTab()) || reloading) {
      const gen = nextGeneration();
      if (owed && !onSettingsTab()) {
        const load = reloadCorpora(owed.onError);
        reloading = load;
        try {
          await load;
        } finally {
          if (reloading === load) reloading = null;
        }
      } else {
        await reloading;
      }
      if (gen !== generation) return null;
    }
    // In the reference view, typing filters the loaded rows client-side (no provider fan-out); don't
    // touch `lastRawValue` (it holds the search to restore when the pivot is dismissed).
    if (pivot) {
      pivotFilter = rawValue.trim();
      current = filterPivot(pivot.results, pivotFilter);
      return pivotView();
    }
    if (regex) {
      ++referenceGeneration;
      lastRawValue = rawValue;
      const term = rawValue.trim();
      if (opts.runRegex && term.length > 0) return await runRegexSearch(term);
      // Anything else (a keystroke, a case change, a commit) starts no search. The search still running
      // for the pattern in the box keeps running, and keeps the generation, so its answer still lands.
      if (regexInFlight?.key === regexKey(term)) return regexSearchingView();
      // One for some other pattern (or case) is stopped, even when the box is back on a pattern already
      // answered: otherwise it would keep the session busy for nothing.
      if (regexInFlight) void stopRegexSearch();
      nextGeneration();
      return regexView(term);
    }
    // A new search supersedes any reference load already in flight: otherwise its rows would land in
    // this search's preview under a row id that now points at a different result (ids are array
    // indices), and `referenceResultFor` would then open from that stale list. A reference load
    // started AFTER this point takes a newer token and is unaffected — a search and a later reference
    // load stay independent (see the tests in "out-of-order reference and pivot results").
    ++referenceGeneration;
    const term = rawValue.trim();
    // A genuinely new term restarts at the base cap: load-more/load-all raise `scopeLimit` for the
    // term in the box, but that must not leak into the next search (else every keystroke fans out at
    // LOAD_ALL_LIMIT and the footer falsely reads "exact"). The re-run paths (loadMore/loadAll/
    // setScope/toggleCase/exitPivot) pass the unchanged `lastRawValue`, so they keep their cap.
    if (term !== lastRawValue.trim()) scopeLimit = config.maxResultsPerCategory;
    lastRawValue = rawValue;
    // Empty term shows nothing rather than dumping the whole image (recents is a follow-up). Bump the
    // generation so a slow in-flight query dispatched just before the clear can't repopulate. The
    // Settings tab is the exception: its few dozen rows are the place to start browsing.
    if (term.length === 0 && scopeId !== CATEGORY_BY_ID.settings.id) {
      nextGeneration();
      current = [];
      return buildView([], { hasMore: false, exact: false, truncations: [], pivot: false }, () => ({
        referenceable: false,
      }));
    }
    const gen = nextGeneration();
    const token: OmniCancel = {
      get isCancelled() {
        return gen !== generation;
      },
      onCancelled(listener) {
        if (gen !== generation) {
          listener();
          return () => {};
        }
        supersededListeners.add(listener);
        return () => supersededListeners.delete(listener);
      },
    };
    const inScope = providersInScope(providers, scopeId, excludedFromAll, term);
    // Collected from any provider whose own server fetch ceiling bounded its results (today: methods).
    // A non-empty list means the run can never be an exact total, however high the display cap goes.
    const truncations: OmniViewTruncation[] = [];
    let results: OmniResult[];
    try {
      results = await gatherResults(term, inScope, effectiveConfig(), token, (t) => {
        const label = OMNI_CATEGORIES.find((c) => c.id === t.categoryId)?.label ?? t.categoryId;
        truncations.push({ ...t, categoryLabel: label });
      });
    } catch (e: unknown) {
      if (!(e instanceof OmniStoppedError) || token.isCancelled) throw e;
      current = [];
      return buildView(
        [],
        { hasMore: false, exact: false, truncations: [], pivot: false, notice: STOPPED_NOTICE },
        referenceInfo,
      );
    }
    if (token.isCancelled) return null; // a newer call superseded this run

    // Offer "load more" whenever ANY category filled its cap (so it works in the all-scope too).
    const perCategory = new Map<string, number>();
    for (const r of results) {
      if (CATEGORY_BY_ID[r.categoryId].uncapped) continue;
      perCategory.set(r.categoryId, (perCategory.get(r.categoryId) ?? 0) + 1);
    }
    const hasMore = [...perCategory.values()].some((n) => n >= scopeLimit);
    current = results;
    return buildView(
      results,
      // "Load all" alone does NOT make the count exact: a ceiling-truncated provider leaves rows
      // unfetched that no cap can reach, so claim exactness only when nothing was cut off.
      {
        hasMore,
        exact: scopeLimit >= LOAD_ALL_LIMIT && truncations.length === 0,
        truncations,
        pivot: false,
      },
      referenceInfo,
      term,
    );
  }

  return {
    async prime(onError) {
      if (onSettingsTab()) {
        owed = { onError };
        return;
      }
      await loadingCorpora(
        Promise.all(
          providers.map(async (p) => {
            try {
              await p.prime?.({ isCancelled: false });
            } catch (e: unknown) {
              loadFailed(e, onError);
            }
          }),
        ),
      );
    },
    async applyChange(change) {
      // The owed reload replaces every cache, so folding one class into them now is wasted work.
      if (owed) return null;
      await corporaLoad;
      let changed = false;
      for (const p of providers) {
        if (!p.applyChange) continue;
        try {
          if (await p.applyChange(change, NEVER_CANCELLED)) changed = true;
        } catch {
          // A failed fold just leaves that provider's cache as-is; a later resync will correct it.
        }
      }
      // The caches are now current regardless; the question is only whether the CURRENT view needs
      // redrawing. Never mid-pivot, never on an empty box (shows nothing).
      if (pivot || regex) return null;
      const term = lastRawValue.trim();
      if (term.length === 0) return null;

      // The Categories scope is DERIVED from classes — a class compile can introduce a new category,
      // and we can't cheaply know its name to match, so re-run to reload + re-rank against the term.
      if (scopeId === CATEGORY_BY_ID.categories.id) {
        return change.kind === 'class' ? await runSearch(lastRawValue) : null;
      }
      // Scopes where the changed item's own name is what's shown (the classes scope, and the all-scope
      // which includes classes): skip the redraw when nothing changed or the new name can't match the
      // current term (avoids a needless re-render / scroll reset on an unrelated compile).
      if (scopeId === null || scopeId === changeCategoryId(change)) {
        if (!changed) return null;
        if (!match(term, change.className, { mode: config.matchMode, caseSensitive })) return null;
        return await runSearch(lastRawValue);
      }
      // Any other scope (methods/source/…) is unaffected by this kind of change.
      return null;
    },
    async resync(onError) {
      recheckRegexAvailable();
      // On the Settings tab nothing shown came from the stone, so there is nothing to redraw.
      if (!(await reloadCorpora(onError))) return null;
      // Don't disturb a pivot; otherwise re-run the current term against the rebuilt corpora.
      if (pivot) return null;
      return await runSearch(lastRawValue);
    },
    async refresh(onError) {
      recheckRegexAvailable();
      if (!(await reloadCorpora(onError))) return await runSearch(lastRawValue);
      // A refresh is the user asking for fresh answers, so a regex search that had run for the pattern
      // in the box runs again. One that was typed but never submitted still waits for Enter.
      if (regex && !pivot)
        return await runSearch(lastRawValue, {
          runRegex: regexAnswer?.key === regexKey(lastRawValue.trim()),
        });
      if (!pivot || !pivotSource || !deps.resolveReferences) return await runSearch(lastRawValue);
      // Re-ask the stone who references the row this pivot was taken from. Superseding in-flight work
      // the way `pivot` does, and for the same reason: resolving senders of a common selector is slow,
      // and anything the user does meanwhile must win.
      const gen = nextGeneration();
      const view = await deps.resolveReferences(pivotSource);
      if (gen !== generation) return null;
      if (!view) {
        // The row is no longer referenceable — its method or class was deleted out from under us. Leave
        // the pivot rather than keep showing a list of senders of something that is gone.
        pivot = null;
        pivotSource = null;
        pivotFilter = '';
        return await runSearch(lastRawValue);
      }
      pivot = view;
      current = filterPivot(view.results, pivotFilter);
      return pivotView();
    },
    search: (rawValue) => runSearch(rawValue),
    async setScope(newScope) {
      // Regex searches Source only; the panel greys the other scopes out, so this is a stale click.
      if (regex && newScope !== CATEGORY_BY_ID.source.id) return await runSearch(lastRawValue);
      scopeId = newScope;
      scopeLimit = config.maxResultsPerCategory; // a fresh scope starts at the base cap
      // A scope belongs to the SEARCH, not to a references view, so picking one LEAVES the pivot.
      // Every pivot row is a method (`methodRowsToResults`), so there is nothing meaningful for a
      // Classes/Globals/Dictionaries filter to do to them. Without this the tab lit up as active
      // while `runSearch`'s pivot branch returned the unchanged reference rows — the chrome claimed a
      // filter that was never applied — and the scope then took effect invisibly on the way out,
      // narrowing a restored search the user never asked to narrow.
      pivot = null;
      pivotSource = null;
      pivotFilter = '';
      return await runSearch(lastRawValue);
    },
    async toggleCase() {
      // A regex search showing (or running) for the pattern in the box runs again under the new case;
      // the user already asked for it. A pattern not yet searched stays waiting for Enter.
      const term = lastRawValue.trim();
      const searched =
        regex &&
        !pivot &&
        term.length > 0 &&
        (regexAnswer?.key === regexKey(term) || regexInFlight?.key === regexKey(term));
      caseSensitive = !caseSensitive;
      return await runSearch(lastRawValue, { runRegex: searched });
    },
    async toggleRegex(landOn) {
      // Turning it off is always allowed: the support may have been uninstalled while it was on.
      if (!regex && !regexAvailable()) return await runSearch(lastRawValue);
      pivot = null;
      pivotSource = null;
      pivotFilter = '';
      if (!regex) {
        regex = true;
        scopeBeforeRegex = scopeId;
        scopeId = CATEGORY_BY_ID.source.id;
      } else {
        // The plain search that follows runs on the same session, so it waits for the stone to let go
        // of a stopped regex search rather than being refused as busy. Bumping the generation first
        // keeps the stopped search from answering the panel meanwhile.
        nextGeneration();
        // An Enter pressed while this waits starts another search: stop that one too.
        while (regexInFlight) await stopRegexSearch();
        regex = false;
        scopeId = landOn === undefined ? scopeBeforeRegex : landOn;
        scopeBeforeRegex = null;
      }
      regexAnswer = null;
      scopeLimit = config.maxResultsPerCategory;
      return await runSearch(lastRawValue);
    },
    async submit(rawValue) {
      if (!regex || pivot) return await runSearch(rawValue);
      return await runSearch(rawValue, { runRegex: true });
    },
    async setMatchMode(mode) {
      matchMode = mode;
      // Deliberately does NOT reset the page cap, matching `toggleCase`: changing how the same corpus
      // is matched is not a new question, so if you had loaded more you keep it.
      return await runSearch(lastRawValue);
    },
    async loadMore() {
      scopeLimit += config.maxResultsPerCategory;
      return await runSearch(lastRawValue);
    },
    async loadAll() {
      scopeLimit = LOAD_ALL_LIMIT;
      return await runSearch(lastRawValue);
    },
    async pivot(rowId) {
      if (!deps.resolveReferences) return null;
      const result = current[rowId];
      if (!result) return null;
      // Take a token of our own as we supersede in-flight work. Bumping `generation` stops an older
      // search from landing over this pivot, but the resolve below can be slow (senders of a common
      // selector), and anything the user does while we wait — a new term, another pivot — bumps the
      // generation again. Without re-checking afterwards this call would snap the view back to a pivot
      // that has already been left behind.
      const gen = nextGeneration();
      const view = await deps.resolveReferences(result);
      if (gen !== generation) return null; // a newer call superseded this pivot
      if (!view) return null; // not referenceable — leave the current list as-is
      pivot = view;
      pivotSource = result;
      pivotFilter = '';
      current = view.results;
      return pivotView();
    },
    showList(view) {
      nextGeneration(); // an in-flight search must not land over this list
      pivot = view;
      pivotSource = null; // nothing to re-ask on refresh, which therefore leaves the list
      pivotFilter = '';
      current = view.results;
      return pivotView();
    },
    async exitPivot() {
      if (!pivot) return null;
      pivot = null;
      pivotSource = null;
      pivotFilter = '';
      return await runSearch(lastRawValue);
    },
    async setExcludedFromAll(ids) {
      excludedFromAll = new Set(ids.filter((id) => CATEGORY_BY_ID[id]?.explicitOnly !== true));
      // Re-running with the SAME term must not inherit a raised cap from a previous load-more, and
      // `runSearch` only resets the cap when the term itself changes — so reset it here, as setScope
      // does. Narrowing "All" is a fresh question, not more of the last answer.
      scopeLimit = config.maxResultsPerCategory;
      return await runSearch(lastRawValue);
    },
    async referencesFor(rowId) {
      if (!deps.resolveReferences) return null;
      const result = current[rowId];
      if (!result) return null;
      // `referenceRows` is the single array every preview row id indexes into, so a slow load must not
      // land after a newer one: arrowing from row A to row B while A is still resolving would leave B's
      // list on screen over A's rows, and `referenceResultFor` would then open the wrong method. A new
      // search bumps `referenceGeneration` too (see `runSearch`), so a load the previous term left in
      // flight is discarded rather than dropped over the new results.
      const gen = ++referenceGeneration;
      const view = await deps.resolveReferences(result);
      if (gen !== referenceGeneration) return null; // a newer reference load superseded this one
      if (!view) return null; // not referenceable
      referenceRows = view.results;
      const built = buildView(
        referenceRows,
        { hasMore: false, exact: true, truncations: [], pivot: false },
        () => ({ referenceable: false }),
      );
      return { title: view.title, highlightTerm: view.target, rows: built.rows };
    },
    referenceResultFor: (refId) => referenceRows[refId],
    resultFor: (rowId) => current[rowId],
    lastRegexAnswer: () => regexAnswer,
    reloadOwed: () => owed !== null,
    dispose() {
      const searching = regexInFlight?.key === regexKey(lastRawValue.trim());
      nextGeneration();
      void stopRegexSearch();
      return searching;
    },
    state: () => ({
      scopeId,
      caseSensitive,
      pivot: pivot !== null,
      excludedFromAll: [...excludedFromAll],
      matchMode,
      regex,
      scopeBeforeRegex,
      regexAvailable: regexAvailable(),
      term: lastRawValue,
    }),
  };
}

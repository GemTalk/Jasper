/**
 * Shared types for GemStone Search (issue #378).
 *
 * Providers are written against these types and are injected with their data sources (a class-name
 * loader, a selector-search runner, a tab lister, …) rather than reaching for `vscode` or a stone
 * session directly — so every provider is unit-testable with plain fakes and no stone. The command
 * layer (`omniSearchCommand.ts`) wires the real, session-bound dependencies.
 */

import { MatchMode } from './omniMatch';
import { SYMBOLS } from '../symbolGuide/symbolGuide';

export type OmniCategoryId =
  | 'classes'
  | 'methods'
  | 'dictionaries'
  | 'globals'
  | 'source'
  | 'literals'
  | 'categories'
  | 'settings';

export interface OmniCategory {
  id: OmniCategoryId;
  /** Human label shown as the group separator, e.g. "Classes". */
  label: string;
  /** VS Code codicon id (no `$(...)`), e.g. "symbol-class". Also the scope button's icon. */
  icon: string;
  /** When true, this category is NOT part of the default "all" fan-out — it only runs when the user
   *  explicitly scopes to it. For heavyweight searches (full method-source scan) that shouldn't fire
   *  on every keystroke of a plain search. */
  explicitOnly?: boolean;
  /** Placeholder instruction shown while scoped here — teaches what to type (with an example) for
   *  the explicit-only searches, which start a search rather than filter existing results. */
  searchHint?: string;
  /** An explicitOnly scope that costs nothing to run, so its tab drops the ⌛ marker the others wear. */
  cheap?: boolean;
  /** Small enough to list every match at once: the results cap and "Load more" don't apply. */
  uncapped?: boolean;
  /** What the match algorithm does here, per position, shown under the search box. A single
   *  string means the algorithm has no effect in this scope, and says what it does instead. */
  matchRule: Record<MatchMode, string> | string;
}

/** The scopes that match a name: each position means what it says. */
const NAME_MATCH_RULE: Record<MatchMode, string> = {
  fuzzy: 'Fuzzy: the letters you type, in order, gaps allowed (OC finds OrderedCollection).',
  substring: 'Substring: what you type, as typed, anywhere in the name.',
  prefix: 'Prefix: names that start with what you type.',
};

/** Categories in display order. The order also drives the grouped result layout. */
export const OMNI_CATEGORIES: readonly OmniCategory[] = [
  { id: 'classes', label: 'Classes', icon: SYMBOLS.objectClass.icon, matchRule: NAME_MATCH_RULE },
  { id: 'methods', label: 'Methods', icon: SYMBOLS.objectMethod.icon, matchRule: NAME_MATCH_RULE },
  {
    id: 'dictionaries',
    label: 'Dictionaries',
    icon: SYMBOLS.objectDictionary.icon,
    matchRule: NAME_MATCH_RULE,
  },
  { id: 'globals', label: 'Globals', icon: SYMBOLS.objectGlobal.icon, matchRule: NAME_MATCH_RULE },
  {
    id: 'source',
    label: 'Source',
    icon: 'file-code',
    explicitOnly: true,
    searchHint: 'Type text to find inside method source',
    matchRule: {
      fuzzy:
        'Fuzzy, in Source: the letters you type, in order, within one identifier. A term with anything but letters, digits or _ matches as a substring.',
      substring: 'Substring, in Source: what you type, as typed, anywhere in the method text.',
      prefix: 'Prefix, in Source: what you type, where it starts a word in the method text.',
    },
  },
  {
    id: 'literals',
    label: 'Literals',
    icon: 'symbol-constant',
    explicitOnly: true,
    // Finds LITERAL uses only (not senders / not source text): a #symbol used as data, or a 'string'
    // literal. e.g. #at:put: as a literal, or the string 'no such element'.
    searchHint:
      "Type a symbol literal (#at:put:) or a string literal ('no such element') to find its literal uses",
    matchRule:
      "Literals finds the exact #symbol or 'string' you type, so the match algorithm has no effect here.",
  },
  // Class categories are a whole-image scan to build; explicitOnly + lazy load keeps picker-open fast.
  {
    id: 'categories',
    label: 'Class Categories',
    icon: 'symbol-folder',
    explicitOnly: true,
    searchHint: 'Type a class-category name, e.g. Kernel-Objects',
    matchRule: NAME_MATCH_RULE,
  },
  // Jasper's own settings, read from the extension manifest: no stone, so it is also the one scope a
  // logged-out panel offers. Cheap, but explicitOnly so settings never crowd a code search.
  {
    id: 'settings',
    label: 'Settings',
    icon: 'settings-gear',
    explicitOnly: true,
    cheap: true,
    uncapped: true,
    searchHint:
      "Type words from a Jasper setting's name or description to narrow the list, e.g. auto " +
      'commit. Most names start with gemstone.',
    matchRule:
      "Settings finds each word you type anywhere in a setting's name or description, so the match algorithm has no effect here.",
  },
];

/** Category lookup by id (all ids are known at compile time, so this is total). */
export const CATEGORY_BY_ID: Record<OmniCategoryId, OmniCategory> = Object.fromEntries(
  OMNI_CATEGORIES.map((c) => [c.id, c]),
) as Record<OmniCategoryId, OmniCategory>;

/** What activating a result does. Kept as a serializable descriptor so `runOmniAction` (the one
 *  place that touches `vscode`) is small and tested, and providers stay pure. */
export type OmniAction =
  | { kind: 'openClass'; sessionId: number; dictName: string; className: string; dictIndex: number }
  | {
      kind: 'openMethod';
      sessionId: number;
      dictName: string;
      className: string;
      isMeta: boolean;
      category: string;
      selector: string;
      environmentId: number;
      dictIndex: number;
      /** A regex search's matches in the method's source (0-based, `end` exclusive), in order:
       *  opening selects the first and marks the rest. Absent for every other kind of search. */
      matches?: Array<{ start: number; end: number }>;
    }
  | { kind: 'revealDictionary'; sessionId: number; dictName: string }
  | { kind: 'revealGlobal'; sessionId: number; dictName: string; name: string; className: string }
  | {
      kind: 'revealCategory';
      sessionId: number;
      dictName: string;
      dictIndex: number;
      category: string;
    }
  /** A table row that stands for no class or method: opening it does nothing. */
  | { kind: 'none' }
  /** Opens VS Code's Settings page on one of Jasper's settings. Needs no session. */
  | { kind: 'openSetting'; key: string };

export interface OmniResult {
  categoryId: OmniCategoryId;
  /** Primary text, matched + shown as the row label (e.g. class name, `Class>>selector`). */
  label: string;
  /** Secondary text (e.g. dictionary name, category). */
  description?: string;
  /** More about the row, shown on hovering its description. */
  detail?: string;
  /** Shown indented, as part of the row above it: a method listed under its class. */
  nested?: boolean;
  /** A step of a guided trail: shown in a card under the row while it is selected. */
  coach?: string;
  /** How far a trail step is indented: 0 for a main step, 1 for a method it sends, and so on. */
  depth?: number;
  /** Selectors, space-separated, whose sends the row's source preview marks: in a trail, the sends
   *  that lead to the next steps. */
  highlight?: string;
  /** A trail step's code of interest, copied from its method: marked in the preview, shown on the
   *  card, and where Open puts the cursor. */
  focus?: string;
  /** A table row's cells, drawn under the list's `columns` in place of the label. */
  cells?: string[];
  /** Ranking score from the matcher (higher = better). */
  score: number;
  /** Matched ranges in `label` (for future highlighting). */
  ranges: Array<[number, number]>;
  /** The row IS what was typed (a pasted `Class>>selector`), so it ranks above every scored match. */
  exact?: boolean;
  action: OmniAction;
}

export interface OmniConfig {
  matchMode: MatchMode;
  caseSensitive: boolean;
  /** Start with the .* (regular expression) button on. Has no effect on a session without the server
   *  plugin's regex support. The session owns the button afterwards, as it does `caseSensitive`. */
  regex: boolean;
  enabledCategories: OmniCategoryId[];
  maxResultsPerCategory: number;
  debounceMs: number;
  /** Methods scan the stone per keystroke, so don't scan until the term is at least this long. A
   *  pasted `Class>>selector` is one lookup, not a scan, and ignores it. */
  methodMinQueryLength: number;
  /** How many matches a scope's server-side scan collects before stopping. Bounds the results, not
   *  just the cost: no display cap can reach past it, so the UI reports when a scan stops here. */
  maxServerScan: number;
  /** When true, the references/senders gesture shows the results in the right-hand preview pane (a
   *  sticky list you open source from) instead of pivoting the whole left list. Off = the classic
   *  list pivot. */
  referencesInPreview: boolean;
  /** Show the source-preview pane beside the result list. It takes ~45% of the width, which the
   *  bottom-docked panel (wide but short) can least afford — turning it off hands that room back to
   *  the labels. This is the STARTING value only: the in-panel toggle changes it for the rest of the
   *  session without rewriting settings, exactly as `caseSensitive` does. */
  previewPane: boolean;
  /** Categories left OUT of the "All" fan-out while still reachable by their own tab.
   *
   *  `explicitOnly` categories (Source/Literals/Categories/Settings) are already in that state permanently;
   *  this is what lets the user put an ORDINARY category there too — typically Methods, which queries
   *  the stone on every keystroke. Distinct from `enabledCategories`, which removes a category
   *  altogether (no provider, no tab). Starting value for the in-panel scope filter. */
  excludedFromAll: OmniCategoryId[];
}

/** Minimal cancellation signal so providers need not import `vscode.CancellationToken`. */
export interface OmniCancel {
  readonly isCancelled: boolean;
  /** Calls `listener` the moment the search is superseded (at once, if it already is). Answers a
   *  function that stops listening. Absent where nothing can supersede the search. */
  onCancelled?(listener: () => void): () => void;
}

export const NEVER_CANCELLED: OmniCancel = { isCancelled: false };

/** A search or load the user stopped (Cancel on its progress notice), as opposed to one Search
 *  moved on from. Search says it stopped, rather than reporting an error or showing no matches. */
export class OmniStoppedError extends Error {
  constructor() {
    super('Search stopped.');
    this.name = 'OmniStoppedError';
  }
}

/**
 * A provider's report that its OWN fetch ceiling — not the display cap — bounded the results, so the
 * row count is a floor rather than a total.
 *
 * Only providers with a server-side scan bound have one (today: methods, whose scan hands back at most
 * `maxServerScan` rows); the rest scan exhaustively and cap client-side, so they never report. The
 * engine cannot infer this: the display cap is its own number, and a count below the ceiling proves
 * nothing once the client-side re-filter has dropped rows. Without the report the footer claims an
 * exact total at the very moment the results were cut off, and the UI says nothing about the wall the
 * user just hit.
 *
 * It carries the scope and the number so the UI can name both ("Methods stopped after 200") rather
 * than show an anonymous warning — and so any provider that gains a ceiling later is covered without
 * touching the view.
 */
export interface OmniTruncation {
  /** The category whose own fetch ceiling bound the results. */
  categoryId: OmniCategoryId;
  /** The slice size that bound this run — the number the scan was asked for and stopped at. (Reported
   *  only when the scan came back full, i.e. `rows.length >= serverLimit`, so it equals the rows
   *  collected too, but the slice size is what it names.) */
  scanned: number;
  /** The ceiling to show the user: for Methods the CONFIGURED `maxServerScan`, the one they set; for
   *  Source and Literals the stone's fixed `METHOD_SEARCH_RESULT_LIMIT`. `scanned` can be lower when
   *  the over-fetch was the tighter bound, and it changes as the display cap grows, so showing it
   *  made the message read as a limit nobody configured. */
  ceiling: number;
  /**
   * True when the configured ceiling is what bound the scan, so **Load-more cannot fetch any more** —
   * the only wall worth warning about.
   *
   * False when the smaller over-fetch (`maxResultsPerCategory × SERVER_OVERFETCH`) bound it: results
   * are still incomplete, so the count keeps its `+`, but Load-more genuinely widens the scan and is
   * the honest next step rather than a dead end.
   */
  atCeiling: boolean;
}

/** Called ONCE per truncated provider in a run; never called by a provider that returned everything,
 *  so "no calls" unambiguously means "nothing was cut off". */
export type OmniTruncationSink = (info: OmniTruncation) => void;

/** A single known local structural change to fold into a cached provider's corpus without a full
 *  reload. Today only a class definition produces one (the only granular local signal we have);
 *  other corpora refresh via `reprime` on a session sync instead. */
export interface OmniCorpusChange {
  kind: 'class';
  /** The class that was created or redefined. */
  className: string;
  dictName?: string;
}

/** The category a change belongs to (for deciding whether it can affect the current scope). */
export function changeCategoryId(change: OmniCorpusChange): OmniCategoryId {
  switch (change.kind) {
    case 'class':
      return 'classes';
  }
}

export interface OmniProvider {
  category: OmniCategory;
  /** Optional one-time load when the picker opens (load-once providers cache their corpus here). */
  prime?(token: OmniCancel): Promise<void> | void;
  /** Rebuild a cached corpus from scratch (drop + reload). No-op for per-query providers; used on a
   *  session sync (commit/abort) and on an explicit user refresh, when changes from outside this UI —
   *  including other sessions, and anything done by executing code — may have landed. Defaults to
   *  `prime` when a provider doesn't override it. */
  reprime?(token: OmniCancel): Promise<void> | void;
  /** Fold a single known local change into the cached corpus without a full reload. Returns true if
   *  the corpus actually changed (a new or removed name), so the caller can decide whether to
   *  re-render. Only providers with a granular local signal (classes) implement it. */
  applyChange?(change: OmniCorpusChange, token: OmniCancel): Promise<boolean> | boolean;
  /** True when `query` costs this provider so little that leaving its category out of "All" should
   *  not hide it: the hold-back guards against stone work on every keystroke. Absent means never. */
  runsWhenHeldBack?(query: string): boolean;
  /** Ranked, already-limited results for `query` (the raw, trimmed search term). A provider whose
   *  server fetch is bounded calls `reportTruncated` to say whether that bound cut the results off. */
  search(
    query: string,
    cfg: OmniConfig,
    token: OmniCancel,
    reportTruncated?: OmniTruncationSink,
  ): Promise<OmniResult[]> | OmniResult[];
}

/** What a regex source search answered. `refused` carries a message written for the user: the pattern
 *  could not be used, or the session was busy. */
export type RegexSearchOutcome =
  | {
      kind: 'results';
      results: OmniResult[];
      /** Methods the matcher ran out of stack on (too long to match), so not searched. */
      skipped: number;
      /** Methods the matcher failed on for any other reason, so not searched. */
      failed: number;
      /** More methods matched than were returned. */
      truncated: boolean;
      /** The pattern asked for a line break, so whole methods were matched. */
      wholeMethods: boolean;
    }
  | { kind: 'refused'; message: string }
  | { kind: 'cancelled' };

/** Starts a regex search over method source on the stone, keeping at most `limit` methods. `cancel`
 *  stops it there, not just here: a pattern can run for minutes, and the session stays busy until the
 *  stone lets go of it. */
export type RegexSearchRunner = (
  pattern: string,
  ignoreCase: boolean,
  limit: number,
) => {
  outcome: Promise<RegexSearchOutcome>;
  /** Stops the search; the promise, when there is one, settles once the stone has let go of the
   *  session, so whatever runs next is not refused as busy. */
  cancel: () => void | Promise<void>;
};

/**
 * Settings provider: finds Jasper's own settings by name or by what their description says, so a user
 * who does not know a setting's name can still find it (issue #754).
 *
 * The corpus is the `contributes.configuration` block of Jasper's manifest, so it needs no stone and
 * never lists another extension's settings or VS Code's own. It is the one provider a logged-out panel
 * runs. Activating a row opens VS Code's Settings page on that one setting.
 *
 * A setting matches when any of these holds, and the matches list strictly A–Z by key:
 *   1. the term appears in the key or the Settings-page title (as a prefix of a key segment or title
 *      word under the Prefix algorithm, anywhere otherwise);
 *   2. every word of the term appears in the description, the choice descriptions, the key or the
 *      title (at the start of a word under Prefix) — the "I don't know what it's called" search.
 *      Every setting also answers to "gemstone" and "jasper" here, so either word lists them all;
 *   3. (Fuzzy only) the term's letters appear in order in the key.
 */
import { match, MatchResult } from '../omniMatch';
import { CATEGORY_BY_ID, OmniConfig, OmniProvider, OmniResult } from '../omniTypes';

/** One contributed setting, flattened from the manifest. */
export interface SettingEntry {
  key: string;
  /** The title VS Code's Settings page shows, e.g. "Omni Search: Preview Pane". */
  title: string;
  /** The manifest section it sits in, e.g. "GemStone Search". */
  section: string;
  /** Plain text of the description (markdown punctuation removed), for matching and the row. */
  description: string;
  /** The description as written (markdown when the manifest used `markdownDescription`). */
  rawDescription: string;
  type?: string;
  defaultValue: unknown;
  enumValues?: string[];
  enumDescriptions?: string[];
  deprecationMessage?: string;
}

/** Where a setting's effective value comes from, most specific first, as VS Code resolves it. */
export type SettingSource = 'Folder' | 'Workspace' | 'User' | 'Default';

/** What VS Code's `inspect(key)` reports; a subset, so this file stays free of `vscode`. */
export interface SettingInspection {
  defaultValue?: unknown;
  globalValue?: unknown;
  workspaceValue?: unknown;
  workspaceFolderValue?: unknown;
}

/** Everything the preview pane shows for a selected setting. */
export interface SettingDetails {
  key: string;
  title: string;
  section: string;
  description: string;
  type?: string;
  /** JSON text of the effective value. */
  value: string;
  source: SettingSource;
  /** JSON text of the default; shown only when the value differs from it. */
  defaultValue: string;
  modified: boolean;
  /** The fixed choices, with the current one marked. */
  options?: Array<{ value: string; description?: string; current: boolean }>;
  deprecationMessage?: string;
}

interface ManifestProperty {
  type?: string | string[];
  default?: unknown;
  description?: string;
  markdownDescription?: string;
  enum?: unknown[];
  enumDescriptions?: string[];
  markdownEnumDescriptions?: string[];
  deprecationMessage?: string;
  markdownDeprecationMessage?: string;
}

interface ManifestSection {
  title?: string;
  properties?: Record<string, ManifestProperty>;
}

/** "omniSearch" → "Omni Search", "maxEnvironment" → "Max Environment". */
function humanize(segment: string): string {
  const words = segment.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[\s_-]+/);
  return words
    .filter((w) => w.length > 0)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');
}

/** The title VS Code derives for a setting key: its last segment, prefixed by any segments between
 *  the extension's own first segment and it — `gemstone.omniSearch.previewPane` → "Omni Search:
 *  Preview Pane". */
export function settingTitle(key: string): string {
  const parts = key.split('.');
  const leaf = humanize(parts[parts.length - 1]);
  const middle = parts.slice(1, -1).map(humanize).join(' › ');
  return middle ? `${middle}: ${leaf}` : leaf;
}

/** Markdown reduced to the words a reader sees: code spans, emphasis, links (including VS Code's
 *  `#setting.key#` links) and line breaks collapse to plain text. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`#([^`#]+)#`/g, '$1')
    .replace(/#([A-Za-z][\w.]*\.[\w.]+)#/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(\S.*?)\1/g, '$2')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Flatten a manifest's `contributes.configuration` (one section or a list) into setting entries,
 *  in manifest order. Anything malformed is skipped rather than thrown on. */
export function settingsFromManifest(manifest: unknown): SettingEntry[] {
  const raw = (manifest as { contributes?: { configuration?: unknown } } | undefined)?.contributes
    ?.configuration;
  const sections: ManifestSection[] = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const out: SettingEntry[] = [];
  for (const section of sections) {
    for (const [key, p] of Object.entries(section?.properties ?? {})) {
      if (!p || typeof p !== 'object') continue;
      const rawDescription = p.markdownDescription ?? p.description ?? '';
      const enumDescriptions = p.markdownEnumDescriptions ?? p.enumDescriptions;
      out.push({
        key,
        title: settingTitle(key),
        section: section.title ?? '',
        description: plainText(rawDescription),
        rawDescription,
        type: Array.isArray(p.type) ? p.type.join(' | ') : p.type,
        defaultValue: p.default,
        enumValues: Array.isArray(p.enum) ? p.enum.map((v) => String(v)) : undefined,
        enumDescriptions: enumDescriptions?.map(plainText),
        deprecationMessage:
          p.markdownDeprecationMessage !== undefined
            ? plainText(p.markdownDeprecationMessage)
            : p.deprecationMessage,
      });
    }
  }
  return out;
}

/** The term found in the key itself, with its ranges for highlighting. Under Prefix it must start a
 *  dotted segment (every key starts with `gemstone.`, so prefix-of-the-whole-key says nothing). */
function keyMatch(term: string, key: string, cfg: OmniConfig): MatchResult | null {
  if (cfg.matchMode !== 'prefix')
    return match(term, key, { mode: 'substring', caseSensitive: cfg.caseSensitive });
  let offset = 0;
  for (const segment of key.split('.')) {
    const m = match(term, segment, { mode: 'prefix', caseSensitive: cfg.caseSensitive });
    if (m) return { score: m.score, ranges: m.ranges.map(([a, b]) => [a + offset, b + offset]) };
    offset += segment.length + 1;
  }
  return null;
}

function titleMatches(term: string, title: string, cfg: OmniConfig): boolean {
  const fold = (s: string): string => (cfg.caseSensitive ? s : s.toLowerCase());
  if (cfg.matchMode !== 'prefix') return fold(title).includes(fold(term));
  return title.split(/[\s:›]+/).some((w) => fold(w).startsWith(fold(term)));
}

/** Words every setting answers to, whatever its key or description says, so "gemstone" or "jasper"
 *  lists all of them (`jasper.mcp.*` keys don't say gemstone, and some descriptions don't either). */
const ALWAYS_MATCHES = 'GemStone gemstone Jasper jasper';

/** Every word of the term in the setting's text — anywhere in it, or at the start of one of its words
 *  under Prefix. */
function everyWordIn(term: string, entry: SettingEntry, cfg: OmniConfig): boolean {
  const fold = (s: string): string => (cfg.caseSensitive ? s : s.toLowerCase());
  const text = fold(
    [
      entry.key,
      entry.title,
      entry.description,
      ...(entry.enumDescriptions ?? []),
      ALWAYS_MATCHES,
    ].join(' '),
  );
  const textWords = cfg.matchMode === 'prefix' ? text.split(/[^\p{L}\p{N}]+/u) : [];
  const found = (w: string): boolean =>
    cfg.matchMode === 'prefix' ? textWords.some((t) => t.startsWith(w)) : text.includes(w);
  return fold(term)
    .split(/\s+/)
    .filter((w) => w.length > 0)
    .every(found);
}

/** How well `term` matches `entry`, or null when it does not. Ranges point into the key (the row's
 *  label); a description-only match has none. */
export function matchSetting(
  term: string,
  entry: SettingEntry,
  cfg: OmniConfig,
): MatchResult | null {
  const inKey = keyMatch(term, entry.key, cfg);
  if (inKey) return { score: 0, ranges: inKey.ranges };
  if (titleMatches(term, entry.title, cfg) || everyWordIn(term, entry, cfg))
    return { score: 0, ranges: [] };
  if (cfg.matchMode === 'fuzzy') {
    const m = match(term, entry.key, { mode: 'fuzzy', caseSensitive: cfg.caseSensitive });
    if (m) return { score: 0, ranges: m.ranges };
  }
  return null;
}

/** Settings rows in order: A–Z by key, however well each matched. */
export function compareSettingRows(a: OmniResult, b: OmniResult): number {
  return a.label.localeCompare(b.label);
}

/** First sentence of a description, for the one-line row. */
function firstSentence(text: string): string {
  const end = text.search(/[.!?](\s|$)/);
  return end >= 0 ? text.slice(0, end + 1) : text;
}

const json = (v: unknown): string => (v === undefined ? 'undefined' : JSON.stringify(v));

/** The preview pane's view of a setting: where its value comes from and every choice it offers. */
export function settingDetails(
  entry: SettingEntry,
  inspection: SettingInspection | undefined,
): SettingDetails {
  const i = inspection ?? {};
  const defaultValue = i.defaultValue !== undefined ? i.defaultValue : entry.defaultValue;
  const [source, value]: [SettingSource, unknown] =
    i.workspaceFolderValue !== undefined
      ? ['Folder', i.workspaceFolderValue]
      : i.workspaceValue !== undefined
        ? ['Workspace', i.workspaceValue]
        : i.globalValue !== undefined
          ? ['User', i.globalValue]
          : ['Default', defaultValue];
  return {
    key: entry.key,
    title: entry.title,
    section: entry.section,
    description: entry.description,
    type: entry.type,
    value: json(value),
    source,
    defaultValue: json(defaultValue),
    modified: json(value) !== json(defaultValue),
    options: entry.enumValues?.map((v, n) => ({
      value: v,
      description: entry.enumDescriptions?.[n],
      current: v === String(value),
    })),
    deprecationMessage: entry.deprecationMessage,
  };
}

/** `loadEntries` is called once, on the first search, and again after a refresh. */
export function createSettingsProvider(loadEntries: () => SettingEntry[]): OmniProvider {
  let entries: readonly SettingEntry[] | null = null;
  return {
    category: CATEGORY_BY_ID.settings,
    reprime() {
      entries = null;
    },
    search(query: string, cfg: OmniConfig): OmniResult[] {
      if (entries === null) entries = loadEntries();
      const out: OmniResult[] = [];
      for (const e of entries) {
        const m = matchSetting(query, e, cfg);
        if (!m) continue;
        out.push({
          categoryId: 'settings',
          label: e.key,
          description: firstSentence(e.description),
          score: m.score,
          ranges: m.ranges,
          action: { kind: 'openSetting', key: e.key },
        });
      }
      out.sort(compareSettingRows);
      return out.slice(0, cfg.maxResultsPerCategory);
    },
  };
}

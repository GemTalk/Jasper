/**
 * Settings provider: finds Jasper's own settings by name or by what their description says, so a user
 * who does not know a setting's name can still find it (issue #754).
 *
 * The corpus is the `contributes.configuration` block of Jasper's manifest, so it needs no stone and
 * never lists another extension's settings or VS Code's own. It is the one provider a logged-out panel
 * runs. Activating a row opens VS Code's Settings page on that one setting.
 *
 * An empty search lists every setting. Otherwise a setting matches when every word of the search
 * appears somewhere in its key, Settings-page title, description or choice descriptions, as a plain
 * substring whatever the Match Mode setting says, so typing more can only narrow the list. Matches
 * list strictly A–Z by key.
 */
import { MatchResult } from '../omniMatch';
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

/** Where a setting's effective value comes from, most specific first. No 'Folder': Jasper reads its
 *  settings with no resource, so a folder's own value never applies, and `inspect` never reports it. */
export type SettingSource = 'Workspace' | 'User' | 'Default';

/** What VS Code's `inspect(key)` reports; a subset, so this file stays free of `vscode`. */
export interface SettingInspection {
  defaultValue?: unknown;
  globalValue?: unknown;
  workspaceValue?: unknown;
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
  const linked = markdown
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`#([^`#]+)#`/g, '$1')
    .replace(/#([A-Za-z][\w.]*\.[\w.]+)#/g, '$1');
  // Emphasis is removed only outside code, so a `*` or `_` inside a code span stays.
  return linked
    .split(/`([^`]*)`/)
    .map((part, i) =>
      i % 2
        ? part
        : part
            .replace(/\*\*(.*?)\*\*/g, '$1')
            .replace(/\*(\S.*?)\*/g, '$1')
            // Underscore emphasis only at word edges, as in markdown, so claude_desktop_config
            // survives outside code too.
            .replace(/(^|\W)__(\S.*?)__(?!\w)/g, '$1$2')
            .replace(/(^|\W)_(\S.*?)_(?!\w)/g, '$1$2'),
    )
    .join('')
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

/** The searched words, each found as a substring somewhere in the setting's text; an empty search
 *  matches every setting. Ranges mark where words fall in the key (the row's label). */
export function matchSetting(
  term: string,
  entry: SettingEntry,
  cfg: OmniConfig,
): MatchResult | null {
  const fold = (s: string): string => (cfg.caseSensitive ? s : s.toLowerCase());
  const key = fold(entry.key);
  const text = fold(
    [
      entry.key,
      entry.title,
      entry.description,
      ...(entry.enumValues ?? []),
      ...(entry.enumDescriptions ?? []),
    ].join(' '),
  );
  const ranges: Array<[number, number]> = [];
  for (const word of fold(term)
    .split(/\s+/)
    .filter((w) => w.length > 0)) {
    if (!text.includes(word)) return null;
    const at = key.indexOf(word);
    if (at >= 0) ranges.push([at, at + word.length]);
  }
  return { score: 0, ranges: mergeRanges(ranges) };
}

/** Sorted, with overlapping or touching ranges joined, as the row highlighter expects. */
function mergeRanges(ranges: Array<[number, number]>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** Settings rows in order: A–Z by key, however well each matched. */
export function compareSettingRows(a: OmniResult, b: OmniResult): number {
  return a.label.localeCompare(b.label);
}

/** Abbreviations whose period does not end a sentence. */
const ABBREVIATION = /\b(e\.g|i\.e|vs)\.$/i;

/** First sentence of a description, for the one-line row. */
export function firstSentence(text: string): string {
  for (const m of text.matchAll(/[.!?](?=\s|$)/g)) {
    const sentence = text.slice(0, m.index + 1);
    if (!ABBREVIATION.test(sentence)) return sentence;
  }
  return text;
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
    i.workspaceValue !== undefined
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
      // No `maxResultsPerCategory` cut: the Settings category is `uncapped`.
      return out.sort(compareSettingRows);
    },
  };
}

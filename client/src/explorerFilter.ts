// Filter matching for the GemStone Explorer pane Filter boxes: anchored at the
// start (prefix match, the common case for selectors/names) with '*' as a
// wildcard for any run of characters. Case-insensitive. An empty pattern
// matches everything. Kept vscode-free so it can be unit-tested directly.
export function filterMatches(name: string, pattern: string | undefined): boolean {
  if (!pattern) return true;
  return filterRegExp(pattern)?.test(name) ?? true;
}

/**
 * The match {@link filterMatches} makes, as a RegExp, for a filter applied
 * somewhere else, such as a webview. Not anchored, it matches anywhere, and
 * its match is the text the pattern found. Undefined if it can't be compiled,
 * which matches everything.
 */
export function filterRegExp(pattern: string, anchored = true): RegExp | undefined {
  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&') // escape regex specials (but not '*')
    .replace(/\*/g, '.*');
  try {
    return new RegExp((anchored ? '^' : '') + escaped, 'i');
  } catch {
    return undefined;
  }
}

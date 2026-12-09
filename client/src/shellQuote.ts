/** Wrap a value in single quotes, escaping any single quotes it contains,
 *  so it survives verbatim through a POSIX shell. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Wrap a value in PowerShell single quotes, where nothing expands. PowerShell
 *  also ends a single-quoted string at a typographic single quote, so those
 *  are doubled too. */
export function powerShellQuote(value: string): string {
  return `'${value.replace(/['\u2018\u2019\u201A\u201B]/g, '$&$&')}'`;
}

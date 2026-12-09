import { SYMBOLS, type SymbolEntry, type SymbolName } from './symbolGuide';

/**
 * Each symbol's glyph and VS Code icon by name: what a panel script reads as
 * `JasperSymbols.<name>` and `JasperIcons.<name>`.
 */
export function webviewSymbols(): {
  glyphs: Partial<Record<SymbolName, string>>;
  icons: Partial<Record<SymbolName, string>>;
} {
  const glyphs: Partial<Record<SymbolName, string>> = {};
  const icons: Partial<Record<SymbolName, string>> = {};
  for (const [name, entry] of Object.entries(SYMBOLS) as [SymbolName, SymbolEntry][]) {
    if (entry.glyph) glyphs[name] = entry.glyph;
    if (entry.icon) icons[name] = entry.icon;
  }
  return { glyphs, icons };
}

/**
 * Defines `JasperSymbols` and `JasperIcons` for a panel script. readWebviewScript puts it
 * at the head of every script it reads, so no panel can load a script without the list.
 */
export function webviewSymbolsPreamble(): string {
  const { glyphs, icons } = webviewSymbols();
  return `var JasperSymbols = Object.freeze(${JSON.stringify(glyphs)}); var JasperIcons = Object.freeze(${JSON.stringify(icons)});\n`;
}

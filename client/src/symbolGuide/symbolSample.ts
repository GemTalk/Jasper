import {
  CODE_RUNNING_OPACITY,
  DEBUGGER_ACCENT_RGB,
  DEBUGGER_WASH_STRENGTH,
  DISPLAY_IT_COLORS,
  SEARCH_BUSY_BACKGROUND,
  STEP_LINES_BACKGROUND,
  type SampleClass,
  type SymbolEntry,
} from './symbolGuide';

/**
 * `var(--vscode-…)` for a VS Code theme colour id such as `charts.blue`.
 *
 * A panel gets its colours with only the first dot of the id made a dash, so a longer id such as
 * `jasper.assistantHighlight.border` keeps its other dots, escaped here (as is any backslash).
 * The fully dashed name VS Code uses for its own window is the fallback, should panels ever get
 * that one.
 */
export function themeColorVar(id: string): string {
  const dashed = `--vscode-${id.replace(/\./g, '-')}`;
  const inPanel = `--vscode-${id.replace('.', '-').replace(/[\\.]/g, '\\$&')}`;
  return inPanel === dashed ? `var(${dashed})` : `var(${inPanel}, var(${dashed}))`;
}

/**
 * The symbol as the views draw it: its icon (needs codicon.css on the page), then its
 * glyph or sample text, in its style and colour. `icons: false` leaves the icon out, for
 * a page without codicon.css.
 */
export function renderSample(e: SymbolEntry, opts: { icons: boolean } = { icons: true }): string {
  const text = e.sample?.text ?? (e.icon ? undefined : e.glyph);
  const showIcon = opts.icons && e.icon !== undefined;
  if (!showIcon && text === undefined && !e.sample?.className) return '';
  // A sample's class sets its own colours; the colour is for plain icons and text.
  const color = e.fixedColor ?? (e.color && !e.sample?.className ? themeColorVar(e.color) : '');
  const style = color ? ` style="color: ${color}"` : '';
  let icon = '';
  if (showIcon) {
    const [name, modifier] = e.icon!.split('~');
    icon = `<i class="codicon codicon-${name}${modifier ? ` codicon-modifier-${modifier}` : ''}" aria-hidden="true"></i>`;
  }
  const body = text !== undefined ? `<span>${escapeHtml(text)}</span>` : '';
  const cls = e.sample?.className ? ` ${e.sample.className}` : '';
  return `<span class="cue${cls}"${style}>${icon}${body}</span>`;
}

const STYLE_WORDS: Record<SampleClass, string> = {
  'outline-enabled': 'solid red outline',
  'outline-disabled': 'dashed grey outline',
  dimmed: 'dimmed',
  'display-it': 'blue italic',
  'find-match': 'find-match colour',
  'status-error': 'red background',
  'debugger-border': 'purple border and tint',
  bold: 'bold',
  dim: 'dim',
  italic: 'italic',
  pill: 'dim pill',
  changed: 'coloured',
  shaded: 'shaded',
  outlined: 'outlined',
  square: 'small coloured square',
  step: 'yellow block',
  'busy-field': 'search box with a light band across it',
  'assistant-highlight': 'yellow highlight on a tinted line',
};

export const COLOR_WORDS: Record<string, string> = {
  'jasper.assistantHighlight.border': 'gold',
  'charts.blue': 'blue',
  'charts.green': 'green',
  'charts.red': 'red',
  'charts.purple': 'purple',
  'testing.iconPassed': 'green',
  'testing.iconFailed': 'red',
  'testing.iconErrored': 'orange',
  'gitDecoration.addedResourceForeground': 'green',
  'gitDecoration.deletedResourceForeground': 'red',
  disabledForeground: 'grey',
  'symbolIcon.classForeground': 'orange',
  'symbolIcon.variableForeground': 'blue',
  'symbolIcon.methodForeground': 'purple',
  'symbolIcon.fieldForeground': 'blue',
};

/** The symbol in words, in Markdown, for a page that can't draw it. */
export function describeSample(e: SymbolEntry): string {
  const words: string[] = [];
  const style = e.sample?.className
    ? STYLE_WORDS[e.sample.className]
    : e.color
      ? (COLOR_WORDS[e.color] ?? 'coloured')
      : undefined;
  if (style) words.push(style);
  if (e.icon) words.push(`\`${e.icon.split('~')[0]}\` icon${e.glyph ? `, or \`${e.glyph}\`` : ''}`);
  const text = e.sample?.text ?? (e.icon ? undefined : e.glyph);
  if (text !== undefined) words.push(`\`${text}\``);
  if (e.where) words.push(e.where);
  return words.join(' ');
}

/** Styles for renderSample's output, for any page that shows samples. */
export const SAMPLE_CSS = `
  .cue { display: inline-flex; align-items: center; gap: 4px; }
  .cue .codicon { font-size: 16px; }
  .cue > span { font-family: var(--vscode-editor-font-family); }
  .outline-enabled, .outline-disabled, .find-match, .display-it, .dimmed { padding: 0 2px; }
  .outline-enabled { border: 1px solid var(--vscode-debugIcon-breakpointForeground); border-radius: 2px; }
  .outline-disabled { border: 1px dashed var(--vscode-debugIcon-breakpointDisabledForeground); border-radius: 2px; opacity: 0.75; }
  .dimmed { opacity: ${CODE_RUNNING_OPACITY}; }
  .display-it { font-style: italic; color: ${DISPLAY_IT_COLORS.dark.color}; background: ${DISPLAY_IT_COLORS.dark.background}; }
  body.vscode-light .display-it, body.vscode-high-contrast-light .display-it { color: ${DISPLAY_IT_COLORS.light.color}; background: ${DISPLAY_IT_COLORS.light.background}; }
  .find-match { background: var(--vscode-editor-findMatchHighlightBackground); }
  .status-error { background: var(--vscode-statusBarItem-errorBackground); color: var(--vscode-statusBarItem-errorForeground); padding: 1px 6px; }
  .debugger-border { border: 2px solid var(--vscode-charts-purple, rgb(${DEBUGGER_ACCENT_RGB})); background: color-mix(in srgb, rgb(${DEBUGGER_ACCENT_RGB}) ${DEBUGGER_WASH_STRENGTH * 100}%, var(--vscode-editor-background)); padding: 1px 6px; }
  .bold { font-weight: bold; }
  .dim { color: var(--vscode-descriptionForeground); }
  .italic { font-style: italic; }
  .pill { color: var(--vscode-descriptionForeground); border: 1px solid var(--vscode-panel-border); border-radius: 8px; padding: 0 6px; font-size: 0.9em; }
  .changed { color: var(--vscode-gitDecoration-modifiedResourceForeground); }
  .shaded { background: var(--vscode-list-inactiveSelectionBackground); padding: 1px 6px; }
  .outlined { outline: 1px solid var(--vscode-focusBorder); padding: 0 4px; }
  .square::before { content: ''; display: inline-block; width: 8px; height: 8px; background: var(--vscode-charts-blue); }
  .step { background: ${STEP_LINES_BACKGROUND}; padding: 0 4px; }
  .assistant-highlight { background: ${themeColorVar('jasper.assistantHighlight.background')}; border: 1px solid ${themeColorVar('jasper.assistantHighlight.border')}; border-left-width: 3px; border-radius: 2px; padding: 0 4px; }
  .busy-field { display: inline-block; width: 9em; height: 1.4em; border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); background: ${SEARCH_BUSY_BACKGROUND}; }
`;

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Escapes text and turns `code` spans into <code>. */
export function inlineHtml(text: string): string {
  return escapeHtml(text).replace(/`([^`]+)`/g, '<code>$1</code>');
}

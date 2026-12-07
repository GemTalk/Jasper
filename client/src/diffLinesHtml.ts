/**
 * A line diff as HTML, for webview pages: one `<div class="line add|del|context">` per line,
 * marked `+`/`-`, with the stylesheet that colours them. Pure, so pages and tests share it.
 */
import { lineDiff } from './lineDiff';

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function diffLinesHtml(oldText: string, newText: string): string {
  const prefix = { context: ' ', add: '+', del: '-' };
  return lineDiff(oldText, newText)
    .map((l) => `<div class="line ${l.type}">${escapeHtml(prefix[l.type] + l.text)}</div>`)
    .join('');
}

/** Styles for `pre.diff` and its lines, in the editor's diff colours. */
export const DIFF_LINES_CSS = `
    pre.diff {
      margin: 0; padding: 6px 0; overflow-x: auto;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: var(--vscode-editor-font-size, var(--vscode-font-size));
      border-top: 1px solid var(--vscode-panel-border, rgba(127,127,127,0.2));
    }
    .line { padding: 0 12px; white-space: pre; }
    .line.add {
      background: var(--vscode-diffEditor-insertedTextBackground, rgba(0,180,0,0.15));
      color: var(--vscode-gitDecoration-addedResourceForeground, inherit);
    }
    .line.del {
      background: var(--vscode-diffEditor-removedTextBackground, rgba(220,0,0,0.15));
      color: var(--vscode-gitDecoration-deletedResourceForeground, inherit);
    }`;

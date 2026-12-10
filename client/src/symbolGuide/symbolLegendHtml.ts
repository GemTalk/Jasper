import { symbolArea, type SymbolAreaId } from './symbolGuide';
import { SAMPLE_CSS, escapeHtml, inlineHtml, renderSample } from './symbolSample';

/**
 * A `?` that opens, over the panel, the table of what the panel's symbols mean. The table
 * floats, so opening it never moves the panel's own layout. `opens: 'up'` is for a legend
 * placed at the bottom of a panel. The `<style>` is inline, which every panel's CSP allows.
 */
export function renderSymbolLegendHtml(id: SymbolAreaId, opens: 'up' | 'down' = 'down'): string {
  const area = symbolArea(id);
  const rows = area.entries
    .map(
      (e) =>
        `<tr><td>${renderSample(e, { icons: false })}</td><th scope="row">${inlineHtml(e.where)}</th><td>${inlineHtml(e.meaning)}</td></tr>`,
    )
    .join('');
  const place = opens === 'up' ? 'bottom: calc(100% + 4px);' : 'top: calc(100% + 4px);';
  return `<details class="symbol-legend">
  <summary title="Symbol Guide" aria-label="Symbol guide">?</summary>
  <div class="symbol-legend-body" role="region" aria-label="Symbols in ${escapeHtml(area.title)}">
    <table>${rows}</table>
  </div>
</details>
<style>
  .symbol-legend { position: relative; display: inline-block; font-size: 12px; }
  .symbol-legend > summary { list-style: none; cursor: pointer; width: 18px; height: 18px; line-height: 18px; text-align: center; border-radius: 50%; border: 1px solid var(--vscode-panel-border); opacity: 0.7; user-select: none; }
  .symbol-legend > summary::-webkit-details-marker { display: none; }
  .symbol-legend > summary:hover, .symbol-legend[open] > summary { opacity: 1; }
  .symbol-legend-body { position: absolute; right: 0; ${place} z-index: 2000; width: max-content; max-width: min(34em, 90vw); max-height: 60vh; overflow: auto; padding: 6px 8px; background: var(--vscode-editorWidget-background); color: var(--vscode-editorWidget-foreground, var(--vscode-foreground)); border: 1px solid var(--vscode-editorWidget-border, var(--vscode-panel-border)); border-radius: 3px; box-shadow: 0 2px 8px rgba(0,0,0,0.3); }
  .symbol-legend-body table { border-collapse: collapse; }
  .symbol-legend-body th { font-weight: normal; text-align: left; white-space: nowrap; padding: 2px 12px 2px 0; vertical-align: top; }
  .symbol-legend-body td { padding: 2px 12px 2px 0; vertical-align: top; }
  ${SAMPLE_CSS}
</style>`;
}

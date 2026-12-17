import { SYMBOLS, symbolArea, type SymbolAreaId } from './symbolGuide';
import { SAMPLE_CSS, escapeHtml, inlineHtml, renderSample } from './symbolSample';

/** A panel control the legend names: how it looks, what it is called, and what it does. */
export interface LegendControl {
  look: string;
  name: string;
  meaning: string;
}

/**
 * A `?` that opens, over the panel, the table of what the panel's symbols mean. It is a
 * popover, so it never moves the panel's layout, and a click outside it, Esc or its ×
 * closes it without any script. It hangs from its `?`: `opens: 'up'` is for a `?` near
 * the bottom of a panel, the default for one near the top. The `<style>` is inline, which
 * every panel's CSP allows.
 *
 * `controls` names the panel's own buttons first. The Symbol Guide leaves those out because
 * each has a hover, but a panel whose buttons are bare glyphs needs them named without one.
 */
export function renderSymbolLegendHtml(
  id: SymbolAreaId,
  opens: 'up' | 'down' = 'down',
  controls: LegendControl[] = [],
): string {
  const area = symbolArea(id);
  const symbolRows = area.entries
    .map(
      (e) =>
        `<tr><td>${renderSample(e, { icons: false })}</td><th scope="row">${inlineHtml(e.where)}</th><td>${inlineHtml(e.meaning)}</td></tr>`,
    )
    .join('');
  const controlRows = controls
    .map(
      (c) =>
        `<tr><td><span class="legend-control">${escapeHtml(c.look)}</span></td><th scope="row">${escapeHtml(c.name)}</th><td>${inlineHtml(c.meaning)}</td></tr>`,
    )
    .join('');
  // Two tables, so a long symbol sample doesn't widen the controls' first column.
  const body = controls.length
    ? `<div class="legend-section">Buttons</div><table>${controlRows}</table><div class="legend-section">Symbols</div><table>${symbolRows}</table>`
    : `<table>${symbolRows}</table>`;
  const [tooltip, label, what] = controls.length
    ? ['What the buttons and symbols mean', 'Buttons and symbols', 'Buttons and symbols']
    : ['Symbol Guide', 'Symbol guide', 'Symbols'];
  // A popover sits in the top layer, out of the panel's flow, so it is anchored to its `?`.
  const place =
    opens === 'up'
      ? 'position-area: block-start span-inline-start; align-self: end; margin-bottom: 4px;'
      : 'position-area: block-end span-inline-start; align-self: start; margin-top: 4px;';
  const popId = `symbol-legend-${id}`;
  const anchor = `--${popId}`;
  return `<span class="symbol-legend">
  <button type="button" id="${popId}-toggle" class="symbol-legend-toggle" popovertarget="${popId}" title="${tooltip}" aria-label="${label}">?</button>
  <div id="${popId}" popover class="symbol-legend-body" role="region" aria-label="${what} in ${escapeHtml(area.title)}">
    <button type="button" class="symbol-legend-close" popovertarget="${popId}" popovertargetaction="hide" title="Close (Esc)" aria-label="Close">${SYMBOLS.close.glyph}</button>
    <div class="legend-title">${escapeHtml(area.title)} legend</div>
    ${body}
  </div>
</span>
<style>
  .symbol-legend { display: inline-block; font-size: 12px; }
  .symbol-legend-toggle { cursor: pointer; width: 18px; height: 18px; padding: 0; line-height: 16px; text-align: center; font: inherit; color: inherit; background: transparent; border-radius: 50%; border: 1px solid var(--vscode-panel-border); opacity: 0.7; user-select: none; }
  #${popId}-toggle { anchor-name: ${anchor}; }
  #${popId} { position-anchor: ${anchor}; ${place} }
  .symbol-legend-toggle:hover, .symbol-legend:has(:popover-open) .symbol-legend-toggle { opacity: 1; }
  .symbol-legend-body { position: fixed; inset: auto; justify-self: end; box-sizing: border-box; margin: 0; max-height: calc(100% - 8px); font-size: 12px; width: max-content; max-width: min(34em, calc(100% - 8px)); overflow: auto; padding: 6px 8px; background: var(--vscode-editorWidget-background); color: var(--vscode-editorWidget-foreground, var(--vscode-foreground)); border: 1px solid var(--vscode-editorWidget-border, var(--vscode-panel-border)); border-radius: 3px; box-shadow: 0 2px 8px rgba(0,0,0,0.3); }
  .symbol-legend-close { float: right; position: sticky; top: 0; margin: 0 0 4px 8px; padding: 0 4px; font: inherit; font-size: 14px; line-height: 1; color: inherit; background: transparent; border: none; cursor: pointer; opacity: 0.7; }
  .symbol-legend-close:hover { opacity: 1; }
  .symbol-legend-body table { border-collapse: collapse; }
  .symbol-legend-body th { font-weight: normal; text-align: left; min-width: 6em; padding: 2px 12px 2px 0; vertical-align: top; }
  .symbol-legend-body td:first-child { white-space: nowrap; }
  .symbol-legend-body td { padding: 2px 12px 2px 0; vertical-align: top; }
  .symbol-legend-body .legend-section { font-weight: 600; padding: 6px 0 2px; }
  .symbol-legend-body .legend-title { font-weight: 600; font-size: 13px; padding: 0 0 4px; }
  .symbol-legend-body .legend-control { display: inline-block; min-width: 1.4em; padding: 0 4px; text-align: center; border: 1px solid var(--vscode-panel-border); border-radius: 3px; white-space: nowrap; }
  ${SAMPLE_CSS}
</style>`;
}

import * as crypto from 'crypto';
import { readWebviewScript } from '../webviewAssets';

const chartViewJs = readWebviewScript('chartView.js', 'assistant');

/** The chart tab's page: a toolbar above the chart, which chartView.js draws. */
export function chartHtml(): string {
  const nonce = crypto.randomBytes(16).toString('hex');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src 'unsafe-inline'; img-src blob: data:; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    body { margin: 0; padding: 16px 20px; background: var(--vscode-editor-background); color: var(--vscode-foreground); font-family: var(--vscode-font-family); font-size: 13px; }
    #barTools, #lineTools { display: inline-flex; align-items: center; gap: 12px; }
    #barTools[hidden], #lineTools[hidden] { display: none; }
    #toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-bottom: 14px; }
    .seg { display: inline-flex; border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8884)); border-radius: 4px; overflow: hidden; }
    .seg button, #toolbar > button { background: transparent; color: inherit; border: none; padding: 3px 10px; font: inherit; cursor: pointer; }
    .seg button + button { border-left: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8884)); }
    .seg button[aria-pressed="true"] { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
    .seg button:hover:not([aria-pressed="true"]), #toolbar > button:hover { background: var(--vscode-toolbar-hoverBackground, #8882); }
    #toolbar > button { border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8884)); border-radius: 4px; }
    select { background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground); border: 1px solid var(--vscode-dropdown-border, transparent); padding: 2px 4px; font: inherit; }
    .spacer { flex: 1; }
    #plot { width: 100%; overflow-x: auto; }
    #plot svg { display: block; }
    #plot .opens { cursor: pointer; }
    #plot .legend-item { cursor: pointer; }
    #plot .crosshair { cursor: crosshair; }
    #tip { position: fixed; z-index: 10; min-width: 160px; max-width: 280px; padding: 8px 10px; border-radius: 4px; background: var(--vscode-editorHoverWidget-background, var(--vscode-editor-background)); color: var(--vscode-editorHoverWidget-foreground, inherit); border: 1px solid var(--vscode-editorHoverWidget-border, #8884); pointer-events: none; font-size: 12px; }
    .tip-head { font-weight: 600; margin-bottom: 4px; }
    .tip-line { display: grid; grid-template-columns: 12px 1fr auto; gap: 6px; align-items: center; }
    .tip-total { border-top: 1px solid var(--vscode-editorHoverWidget-border, #8884); margin-top: 4px; padding-top: 3px; font-weight: 600; }
    .tip-value { text-align: right; font-variant-numeric: tabular-nums; }
    .swatch { width: 10px; height: 10px; border-radius: 2px; }
    .tip-hint { margin-top: 4px; color: var(--vscode-descriptionForeground); }
  </style>
</head>
<body>
  <div id="toolbar">
    <span id="barTools">
    <span class="seg" role="group" aria-label="Layout">
        <button type="button" data-orientation="vertical" title="Upright columns">Columns</button>
        <button type="button" data-orientation="horizontal" title="Bars lying flat, for many rows or long names">Bars</button>
      </span>
      <span class="seg" id="modes" role="group" aria-label="How the series are drawn">
        <button type="button" data-mode="stacked" title="Each series stacked on the last: the bar is the total">Stacked</button>
        <button type="button" data-mode="grouped" title="Each series a bar of its own, side by side">Side by side</button>
        <button type="button" data-mode="percent" title="Each bar the same length, split by share">100%</button>
      </span>
      <label>Sort <select id="sort" aria-label="Sort"></select></label>
    </span>
    <span id="lineTools" hidden>
      <span class="seg"><button type="button" id="steps" aria-pressed="false" title="Draw each change as a step, as a count sampled over time changes">Steps</button></span>
      <span class="seg"><button type="button" id="logScale" aria-pressed="false" title="Space the values by powers of ten, for numbers that grow fast">Log scale</button></span>
    </span>
    <span class="spacer"></span>
    <button type="button" id="savePng" title="Save the chart as a PNG image">Save PNG</button>
    <button type="button" id="saveSvg" title="Save the chart as an SVG image">Save SVG</button>
  </div>
  <div id="plot"></div>
  <div id="tip" role="tooltip" hidden></div>
  <script nonce="${nonce}">${chartViewJs}</script>
</body>
</html>`;
}

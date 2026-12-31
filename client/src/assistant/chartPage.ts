import * as crypto from 'crypto';
import { readWebviewScript } from '../webviewAssets';
import { ASK_POPUP_CSS, askPopupJs } from './askPopupPage';
import { COLOUR_BY, COLOUR_BY_WORDS } from './queries/methodMeasures';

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
    #barTools, #lineTools, #flameTools, #graphTools { display: inline-flex; align-items: center; gap: 12px; }
    #barTools[hidden], #lineTools[hidden], #flameTools[hidden], #graphTools[hidden] { display: none; }
    #toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-bottom: 14px; }
    .seg { display: inline-flex; border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8884)); border-radius: 4px; overflow: hidden; }
    .seg button, #toolbar > button { background: transparent; color: inherit; border: none; padding: 3px 10px; font: inherit; cursor: pointer; }
    .seg button + button { border-left: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8884)); }
    #zoomLevel { width: 4.5em; text-align: right; font: inherit; color: var(--vscode-input-foreground, inherit); background: var(--vscode-input-background, transparent); border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, #8884)); border-radius: 2px; padding: 2px 4px; }
    .seg button[aria-pressed="true"] { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
    .seg button:hover:not([aria-pressed="true"]), #toolbar > button:hover { background: var(--vscode-toolbar-hoverBackground, #8882); }
    #toolbar > button { border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8884)); border-radius: 4px; }
    select { background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground); border: 1px solid var(--vscode-dropdown-border, transparent); padding: 2px 4px; font: inherit; }
    .spacer { flex: 1; }
    #promptBox { margin: 0 0 12px; border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8884)); border-radius: 4px; }
    #promptBox[hidden], #showPrompt[hidden], #zoomAll[hidden] { display: none; }
    #promptBox .prompt-head { display: flex; align-items: center; gap: 8px; padding: 4px 8px; color: var(--vscode-descriptionForeground); }
    #promptBox .prompt-head span { flex: 1; }
    #promptBox button { background: transparent; color: var(--vscode-foreground); border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8884)); border-radius: 4px; padding: 2px 10px; font: inherit; cursor: pointer; }
    #promptBox button:hover { background: var(--vscode-toolbar-hoverBackground, #8882); }
    #promptText { margin: 0; padding: 8px 12px; max-height: 16em; overflow: auto; white-space: pre-wrap; border-top: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8884)); font: inherit; user-select: text; }
    #toolbar > button[aria-pressed="true"] { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
    #plot { width: 100%; overflow-x: auto; }
    /* A call graph can outgrow the tab both ways: the graph scrolls within the tab, so both its
       scroll bars stay at the tab's edges, rather than the sideways one at the graph's foot. */
    html.fill-tab body { display: flex; flex-direction: column; height: 100vh; box-sizing: border-box; }
    html.fill-tab #plot { flex: 1 1 auto; min-height: 0; overflow: auto; }
    #plot svg.grab { cursor: grab; }
    #plot svg.grabbing, #plot svg.grabbing .method { cursor: grabbing; }
    #plot svg { display: block; }
    #tourBar { display: flex; align-items: center; gap: 12px; margin: 0 0 12px; padding: 6px 10px; border-left: 3px solid var(--vscode-focusBorder, #0078d4); background: var(--vscode-textBlockQuote-background, #8881); }
    #tourBar[hidden] { display: none; }
    #tourBar button { background: transparent; color: inherit; border: none; padding: 3px 10px; font: inherit; cursor: pointer; }
    #tourBar button:disabled { opacity: .4; cursor: default; }
    #tourBar button[aria-pressed="true"] { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
    #tourBar #tourAll { border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8884)); border-radius: 4px; }
    #tourText { flex: 1; }
    #tourCount { color: var(--vscode-descriptionForeground); white-space: nowrap; }
    #plot svg.touring g.method:not(.lit), #plot svg.touring g.call:not(.lit), #plot svg.touring g.step:not(.lit), #plot svg.touring g.lane:not(.lit) { opacity: .55; }
    #plot svg.touring g.method:hover, #plot svg.touring g.call:hover, #plot svg.touring g.step:hover, #plot svg.touring g.lane:hover { opacity: 1; }
    #plot svg.touring g.step.hover-lit { opacity: 1; }
    #plot text.frame-holder:hover { text-decoration: underline; fill: var(--vscode-textLink-foreground, #0078d4); }
    #plot g.frame.hover-lit .frame-tag text, #plot g.frame.hover-lit text.condition { font-weight: bold; }
    #plot g.frame.hover-lit:not([data-frame="break"]) .frame-tag text, #plot g.frame.hover-lit text.condition:not(.unchecked) { fill: var(--vscode-foreground); }
    #plot svg.touring g.method.lit > rect:first-of-type { stroke: var(--vscode-focusBorder, #0078d4); stroke-width: 3; }
    #plot svg.touring:not(.all-stops) g.frame, #plot svg.touring:not(.all-stops) g.zone, #plot svg.touring:not(.all-stops) g.wait { opacity: .6; }
    #plot svg.touring g { transition: opacity .12s; }
    #plot svg.touring g.frame:hover, #plot svg.touring g.zone:hover, #plot svg.touring g.wait:hover { opacity: 1; }
    #plot svg.touring g.lane.lit > .lane-rule { stroke: var(--vscode-focusBorder, #0078d4); stroke-width: 2.5; stroke-opacity: 1; }
    #plot .opens { cursor: pointer; }
    #plot .legend-item { cursor: pointer; }
    #plot .crosshair { cursor: crosshair; }
    #plot .frame, #plot .crumb, #plot .method { cursor: pointer; }
    #report { margin: 0; padding: 10px 12px; overflow: auto; font-family: var(--vscode-editor-font-family, monospace); font-size: var(--vscode-editor-font-size, 12px); background: var(--vscode-textCodeBlock-background, transparent); border-radius: 4px; user-select: text; }
    #growTools[hidden], #graphDir[hidden], #colourTools[hidden], .seg:has(> button[hidden]), #saveSvg[hidden], #savePng[hidden], #codeBox[hidden] { display: none; }
    #codeBox { margin: 0 0 12px; border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8884)); border-radius: 4px; }
    #codeBox summary { display: flex; align-items: center; gap: 8px; padding: 4px 8px; cursor: pointer; color: var(--vscode-descriptionForeground); }
    #codeBox .code-head { flex: 1; }
    #codeBox summary button { background: transparent; color: var(--vscode-foreground); border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8884)); border-radius: 4px; padding: 2px 10px; font: inherit; cursor: pointer; }
    #codeBox summary button:hover { background: var(--vscode-toolbar-hoverBackground, #8882); }
    #codeText { margin: 0; padding: 8px 12px; max-height: 12em; overflow: auto; border-top: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8884)); font-family: var(--vscode-editor-font-family, monospace); font-size: var(--vscode-editor-font-size, 12px); user-select: text; }
    #plot .crumb:hover { text-decoration: underline; }
    #tip { position: fixed; z-index: 10; min-width: 160px; max-width: 280px; padding: 8px 10px; border-radius: 4px; background: var(--vscode-editorHoverWidget-background, var(--vscode-editor-background)); color: var(--vscode-editorHoverWidget-foreground, inherit); border: 1px solid var(--vscode-editorHoverWidget-border, #8884); pointer-events: none; font-size: 12px; }
    .tip-head { font-weight: 600; margin-bottom: 4px; }
    .tip-line { display: grid; grid-template-columns: 12px 1fr auto; gap: 6px; align-items: center; }
    .tip-total { border-top: 1px solid var(--vscode-editorHoverWidget-border, #8884); margin-top: 4px; padding-top: 3px; font-weight: 600; }
    .tip-value { text-align: right; font-variant-numeric: tabular-nums; }
    .swatch { width: 10px; height: 10px; border-radius: 2px; }
    #menu { position: fixed; z-index: 20; min-width: 150px; padding: 4px 0; border-radius: 5px; background: var(--vscode-menu-background, var(--vscode-editor-background)); color: var(--vscode-menu-foreground, inherit); border: 1px solid var(--vscode-menu-border, var(--vscode-widget-border, #8884)); box-shadow: 0 2px 8px var(--vscode-widget-shadow, #0004); }
    #menu[hidden] { display: none; }
    #menu button { display: block; width: 100%; text-align: left; background: none; border: none; color: inherit; font: inherit; padding: 4px 14px; cursor: pointer; }
    #menu button:hover { background: var(--vscode-menu-selectionBackground, var(--vscode-list-hoverBackground)); color: var(--vscode-menu-selectionForeground, inherit); }
    .tip-hint { margin-top: 4px; color: var(--vscode-descriptionForeground); }
    .tip-note { margin-top: 2px; }
  ${ASK_POPUP_CSS}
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
    <span id="flameTools" hidden>
      <span class="seg" role="group" aria-label="Graph or the profiler's report">
        <button type="button" data-view="graph" title="The flame graph">Graph</button>
        <button type="button" data-view="report" title="The profiler's own printed report">Report</button>
      </span>
      <span class="seg" id="growTools" role="group" aria-label="Which way the graph grows">
        <button type="button" data-grow="down" title="The run at the top, what it calls below it, read like a call stack">Top down</button>
        <button type="button" data-grow="up" title="The run at the bottom, what it calls above it, as a classic flame graph">Bottom up</button>
      </span>
    </span>
    <span id="graphTools" hidden>
      <span class="seg" id="graphDir" role="group" aria-label="Which way the call graph is laid out">
        <button type="button" data-graphdir="across" title="Each arrow's start left of its end: a caller left of what it calls">Left to right</button>
        <button type="button" data-graphdir="down" title="Each arrow's start above its end: a caller above what it calls, a superclass above its subclasses">Top down</button>
      </span>
      <span class="seg"><button type="button" id="showUses" aria-pressed="true" hidden title="Show which classes a class's code uses, besides what it inherits from and holds">Uses</button></span>
      <span class="seg"><button type="button" id="showTests" aria-pressed="false" hidden title="Show the test classes too, and what they use">Tests</button></span>
      <label id="colourTools" hidden title="Colour the methods by what Jasper reads from the stone">Colour by <select id="colourBy" aria-label="Colour by">
        <option value="">Nothing</option>
        ${COLOUR_BY.map((by) => `<option value="${by}">${COLOUR_BY_WORDS[by]}</option>`).join('\n        ')}
      </select></label>
      <span class="seg" role="group" aria-label="Zoom">
        <button type="button" id="zoomOut" title="Zoom out (or Ctrl and the mouse wheel)">-</button>
        <button type="button" id="zoomFit" aria-pressed="false" title="Fit the whole graph in the tab">Fit</button>
        <button type="button" id="zoomIn" title="Zoom in (or Ctrl and the mouse wheel)">+</button>
      </span>
      <input type="text" id="zoomLevel" value="100%" size="4" aria-label="Zoom level" title="Type a zoom level, such as 100, and press Enter">
    </span>
    <span class="spacer"></span>
    <button type="button" id="zoomAll" hidden title="Zoom back out to the whole timeline">Show all</button>
    <button type="button" id="showPrompt" aria-pressed="false" hidden title="Show the prompt to the Jasper Assistant that made this chart">Prompt</button>
    <button type="button" id="savePng" title="Save the chart as a PNG image">Save PNG</button>
    <button type="button" id="saveSvg" title="Save the chart as an SVG image">Save SVG</button>
  </div>
  <div id="tourBar" hidden role="group" aria-label="Tour through the answer">
    <span class="seg">
      <button type="button" id="tourBack" title="The stop before">Back</button>
      <button type="button" id="tourNext" title="The next stop">Next</button>
    </span>
    <span id="tourCount"></span>
    <span id="tourText"></span>
    <button type="button" id="tourAll" aria-pressed="false" title="Light every stop at once">Show all</button>
  </div>
  <div id="promptBox" hidden>
    <div class="prompt-head"><span>Prompt</span>
      <button type="button" id="editPrompt" title="Put this prompt in the Jasper Assistant's message box, to change it and send it again">Edit in Assistant</button>
      <button type="button" id="copyPrompt" title="Copy the prompt">Copy</button>
    </div>
    <pre id="promptText"></pre>
  </div>
  <details id="codeBox" open hidden>
    <summary><span class="code-head">Profiled code</span>
      <button type="button" id="openCode" title="Open the profiled code in a new Workspace">Open in Workspace</button>
      <button type="button" id="copyCode" title="Copy the profiled code, to change it or paste it into the chat">Copy</button>
    </summary>
    <pre id="codeText"></pre>
  </details>
  <div id="plot"></div>
  <pre id="report" hidden></pre>
  <div id="tip" role="tooltip" hidden></div>
  <div id="menu" role="menu" hidden></div>
  <script nonce="${nonce}">${askPopupJs}</script>
  <script nonce="${nonce}">${chartViewJs}</script>
</body>
</html>`;
}

import * as crypto from 'crypto';
import { readWebviewScript } from '../webviewAssets';
import { ASK_POPUP_CSS, askPopupJs } from './askPopupPage';

const cardsViewJs = readWebviewScript('cardsView.js', 'assistant');

const HINT =
  "Click a message in a card's code to open the method it runs as a card, a line to see both its " +
  "ends, a card's name to mark where the other cards send it, or its Ask to ask the Assistant " +
  'about it. Drag a card by its title or its corner to move or resize it, the background to ' +
  'move around; Ctrl and the mouse wheel zoom.';

/** The method cards' page: a toolbar above a canvas, which cardsView.js fills. */
export function cardsHtml(): string {
  const nonce = crypto.randomBytes(16).toString('hex');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    html, body { height: 100%; }
    body { margin: 0; display: flex; flex-direction: column; background: var(--vscode-editor-background); color: var(--vscode-foreground); font-family: var(--vscode-font-family); font-size: 13px; }
    #toolbar { display: flex; flex-wrap: wrap; align-items: baseline; gap: 12px; padding: 10px 16px 8px; border-bottom: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8884)); }
    #title { font-size: 15px; font-weight: 600; }
    #subtitle, #source { color: var(--vscode-descriptionForeground); }
    .spacer { flex: 1; }
    .seg { display: inline-flex; border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8884)); border-radius: 4px; overflow: hidden; align-self: center; }
    .seg button { background: transparent; color: inherit; border: none; padding: 3px 10px; font: inherit; cursor: pointer; }
    .seg button + button { border-left: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8884)); }
    .seg button:hover { background: var(--vscode-toolbar-hoverBackground, #8882); }
    #zoomLevel { width: 4.5em; text-align: right; font: inherit; color: var(--vscode-input-foreground, inherit); background: var(--vscode-input-background, transparent); border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, #8884)); border-radius: 2px; padding: 2px 4px; align-self: center; }
    #key { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 20px; padding: 6px 16px; border-bottom: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8884)); }
    #reading { font-size: 13px; }
    #classes { display: inline-flex; flex-wrap: wrap; gap: 4px 12px; }
    .class-chip { display: inline-flex; align-items: center; gap: 5px; font-weight: 600; }
    .class-chip::before { content: ''; width: 10px; height: 10px; border-radius: 2px; background: var(--class-colour); }
    .key-lines { display: inline-flex; gap: 14px; color: var(--vscode-descriptionForeground); margin-left: auto; }
    .key-line { display: inline-flex; align-items: center; gap: 5px; }
    .key-line line { stroke-width: 2; }
    .key-line.sent line { stroke: var(--vscode-descriptionForeground, #888); }
    .key-line.followed line { stroke: var(--vscode-focusBorder, #0078d4); }
    .key-line.unfound line { stroke: var(--vscode-descriptionForeground, #888); stroke-dasharray: 5 3; }
    #canvas { position: relative; flex: 1 1 auto; min-height: 0; overflow: hidden; cursor: grab; background-image: radial-gradient(var(--vscode-editorIndentGuide-background1, #8883) 1px, transparent 1px); background-size: 22px 22px; }
    #canvas.panning { cursor: grabbing; }
    #world { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
    #lines { position: absolute; left: 0; top: 0; width: 1px; height: 1px; overflow: visible; pointer-events: none; }
    .link-line { fill: none; stroke-width: 1.5; }
    .link.muted .link-line { stroke: var(--vscode-descriptionForeground, #888); }
    .link.followed .link-line { stroke: var(--vscode-focusBorder, #0078d4); stroke-width: 2; }
    .link.unfound .link-line { stroke-dasharray: 6 4; }
    .link-hit { fill: none; stroke: transparent; stroke-width: 14; pointer-events: stroke; cursor: pointer; }
    .link-label, .link-selector { pointer-events: auto; cursor: pointer; }
    .link.lit .link-line { stroke: #d08c1f; stroke-width: 3; }
    .arrow-lit { fill: #d08c1f; }
    .arrow-muted { fill: var(--vscode-descriptionForeground, #888); }
    .arrow-followed { fill: var(--vscode-focusBorder, #0078d4); }
    .link-label { font-size: 12.5px; fill: var(--vscode-foreground); paint-order: stroke; stroke: var(--vscode-editor-background); stroke-width: 5px; stroke-linejoin: round; }
    .link-selector { font-size: 11px; font-family: var(--vscode-editor-font-family, monospace); fill: var(--vscode-descriptionForeground); paint-order: stroke; stroke: var(--vscode-editor-background); stroke-width: 5px; stroke-linejoin: round; }
    .card { position: absolute; width: max-content; min-width: 300px; max-width: 640px; border-left: 4px solid var(--class-colour, #888); background: var(--vscode-editorWidget-background, var(--vscode-editor-background)); border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8886)); border-radius: 6px; box-shadow: 0 2px 8px var(--vscode-widget-shadow, #0003); cursor: default; }
    .card.flash { animation: flash 1.2s ease-out; }
    @keyframes flash { 0% { box-shadow: 0 0 0 3px var(--vscode-focusBorder, #0078d4); } 100% { box-shadow: 0 2px 8px var(--vscode-widget-shadow, #0003); } }
    .card-head { display: flex; align-items: center; gap: 8px; padding: 6px 8px 6px 10px; border-bottom: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8884)); cursor: move; user-select: none; }
    .card-title { flex: 1; display: flex; flex-direction: column; min-width: 0; line-height: 1.25; }
    .card-class { font-size: 11px; font-weight: 600; color: var(--class-colour); white-space: nowrap; }
    .card-selector { font-size: 14px; font-weight: 600; font-family: var(--vscode-editor-font-family, monospace); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .card-order { flex: none; width: 20px; height: 20px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; font-size: 11px; font-weight: 700; color: #fff; background: var(--class-colour, #888); }
    .card.followed .card-order { background: var(--vscode-focusBorder, #0078d4); }
    .card.start { border-width: 2px 2px 2px 4px; border-color: var(--class-colour, #888); }
    .card.start::before { content: 'Start here'; position: absolute; top: -20px; left: 0; font-size: 11px; font-weight: 600; color: var(--class-colour, #888); }
    .card-head button { background: transparent; color: inherit; border: 1px solid transparent; border-radius: 3px; padding: 1px 6px; font: inherit; font-size: 12px; cursor: pointer; }
    .card-resize { position: absolute; right: 0; bottom: 0; width: 14px; height: 14px; cursor: nwse-resize; background: linear-gradient(135deg, transparent 50%, var(--vscode-descriptionForeground, #888) 50%, transparent 60%, transparent 70%, var(--vscode-descriptionForeground, #888) 70%, transparent 80%); opacity: 0.6; border-bottom-right-radius: 6px; }
    .card-resize:hover { opacity: 1; }
    .card-head .card-ask { color: var(--vscode-textLink-foreground, #3794ff); font-weight: 600; }
    .card-head button:hover { border-color: var(--vscode-widget-border, #8886); background: var(--vscode-toolbar-hoverBackground, #8882); }
    .card-note { padding: 7px 10px 0; max-width: 560px; }
    .card-code { margin: 0; padding: 8px 10px 10px; max-height: 270px; overflow: auto; font-family: var(--vscode-editor-font-family, monospace); font-size: var(--vscode-editor-font-size, 12px); line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; cursor: text; }
    /* The editor's own token colours are not exposed to webviews; these are VS Code's defaults. */
    .tk-comment { color: #6a9955; }
    .tk-string, .tk-char { color: #ce9178; }
    .tk-symbol, .tk-number { color: #b5cea8; }
    body.vscode-light .tk-comment { color: #008000; }
    body.vscode-light .tk-string, body.vscode-light .tk-char { color: #a31515; }
    body.vscode-light .tk-symbol, body.vscode-light .tk-number { color: #098658; }
    .focus { background: var(--vscode-editor-findMatchHighlightBackground, #ea5c0055); }
    .send { cursor: pointer; text-decoration: underline dotted; text-underline-offset: 3px; }
    .sender-hit { background: #f2c94c66; outline: 2px solid #d08c1f; border-radius: 2px; }
    .card.called { box-shadow: 0 0 0 3px #d08c1f; }
    .card-title { cursor: pointer; }
    .send:hover { color: var(--vscode-textLink-activeForeground, #3794ff); text-decoration: underline solid; }
    #status { padding: 4px 16px; color: var(--vscode-descriptionForeground); border-top: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, #8884)); min-height: 1.4em; }
    #menu { position: fixed; z-index: 100000; min-width: 180px; max-height: 60vh; overflow: auto; padding: 4px 0; border-radius: 5px; background: var(--vscode-menu-background, var(--vscode-editor-background)); color: var(--vscode-menu-foreground, inherit); border: 1px solid var(--vscode-menu-border, var(--vscode-widget-border, #8884)); box-shadow: 0 2px 8px var(--vscode-widget-shadow, #0004); }
    #menu[hidden] { display: none; }
    #menu .menu-head { padding: 4px 14px; color: var(--vscode-descriptionForeground); }
    #menu button { display: block; width: 100%; text-align: left; background: none; border: none; color: inherit; font: inherit; padding: 4px 14px; cursor: pointer; }
    #menu button:hover { background: var(--vscode-menu-selectionBackground, var(--vscode-list-hoverBackground)); color: var(--vscode-menu-selectionForeground, inherit); }
  ${ASK_POPUP_CSS}
  </style>
</head>
<body data-vscode-context='{"preventDefaultContextMenuItems": true}'>
  <div id="toolbar">
    <span id="title"></span>
    <span id="subtitle"></span>
    <span class="spacer"></span>
    <span id="source"></span>
    <span class="seg" role="group" aria-label="Zoom">
      <button type="button" id="zoomOut" title="Zoom out (or Ctrl and the mouse wheel)">-</button>
      <button type="button" id="zoomFit" title="Fit every card in the tab">Fit</button>
      <button type="button" id="zoomIn" title="Zoom in (or Ctrl and the mouse wheel)">+</button>
    </span>
    <input type="text" id="zoomLevel" value="100%" size="4" aria-label="Zoom level" title="Type a zoom level, such as 100, and press Enter">
  </div>
  <div id="key">
    <span id="reading"></span>
    <span id="classes"></span>
    <span class="key-lines">
      <span class="key-line sent"><svg width="28" height="8"><line x1="0" y1="4" x2="28" y2="4"/></svg>sends</span>
      <span class="key-line followed"><svg width="28" height="8"><line x1="0" y1="4" x2="28" y2="4"/></svg>you followed</span>
      <span class="key-line unfound"><svg width="28" height="8"><line x1="0" y1="4" x2="28" y2="4"/></svg>not found in its code</span>
    </span>
  </div>
  <div id="canvas">
    <div id="world"><svg id="lines" xmlns="http://www.w3.org/2000/svg"></svg></div>
  </div>
  <div id="status" data-hint="${HINT}"></div>
  <div id="menu" role="menu" hidden></div>
  <script nonce="${nonce}">${askPopupJs}</script>
  <script nonce="${nonce}">${cardsViewJs}</script>
</body>
</html>`;
}

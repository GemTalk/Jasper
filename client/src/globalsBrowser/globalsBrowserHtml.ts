import { readWebviewScript } from '../webviewAssets';
import { SYMBOLS } from '../symbolGuide/symbolGuide';

const globalsBrowserViewJs = readWebviewScript('globalsBrowserView.js', 'globalsBrowser');

/** The Globals tab's page: the table, with its script from globalsBrowserView.js. No
 *  `vscode` import, so the page can be run under jsdom in tests. */
export function globalsBrowserHtml(nonce: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <title>Globals</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-editor-foreground);
      background: var(--vscode-editor-background);
      height: 100vh;
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }
    .table-wrap {
      flex: 1;
      overflow: auto;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
    }
    colgroup col:nth-child(1) { width: 20%; }
    colgroup col:nth-child(2) { width: 18%; }
    colgroup col:nth-child(3) { width: 10%; }
    colgroup col:nth-child(4) { width: 52%; }
    thead th {
      position: sticky;
      top: 0;
      z-index: 1;
      background: var(--vscode-editor-background);
      padding: 4px 8px;
      text-align: left;
      cursor: pointer;
      user-select: none;
      border-bottom: 2px solid var(--vscode-panel-border);
      white-space: nowrap;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      font-size: 0.85em;
      color: var(--vscode-descriptionForeground);
    }
    thead th:hover { background: var(--vscode-list-hoverBackground); }
    .sort-arrow { margin-left: 4px; font-size: 0.75em; }
    td {
      padding: 2px 8px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    tr:hover td { background: var(--vscode-list-hoverBackground); }
    .col-class { color: var(--vscode-descriptionForeground); }
    .col-oop {
      color: var(--vscode-descriptionForeground);
      font-family: var(--vscode-editor-font-family);
      text-align: right;
    }
    .col-value {
      font-family: var(--vscode-editor-font-family);
      font-size: var(--vscode-editor-font-size);
    }
    .empty {
      padding: 16px;
      color: var(--vscode-descriptionForeground);
      font-style: italic;
    }
  </style>
</head>
<body data-vscode-context='{"preventDefaultContextMenuItems": true}'>
  <div class="table-wrap">
    <table>
      <colgroup><col><col><col><col></colgroup>
      <thead>
        <tr>
          <th data-col="0">Name<span class="sort-arrow" id="arr0">${SYMBOLS.sortAscending.glyph}</span></th>
          <th data-col="1">Class<span class="sort-arrow" id="arr1"></span></th>
          <th data-col="2">OOP<span class="sort-arrow" id="arr2"></span></th>
          <th data-col="3">Value<span class="sort-arrow" id="arr3"></span></th>
        </tr>
      </thead>
      <tbody id="tbody"></tbody>
    </table>
  </div>
  <script nonce="${nonce}">${globalsBrowserViewJs}</script>
</body>
</html>`;
}

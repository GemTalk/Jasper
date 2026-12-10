/**
 * Webview-side behavior for the Globals tab (globalsBrowserHtml.ts): the sortable
 * table, and the double-click and right-click that ask the extension to inspect a row.
 *
 * Read at runtime with readWebviewScript and injected as a <script> tag, not
 * bundled, so it must stay listed in .vscodeignore's re-includes. Tested in
 * jsdom by globalsBrowserView.test.ts.
 */
const vscode = acquireVsCodeApi();
let rows = [];
let tabId = 0;
let errorText = '';
let sortCol = 0;
let sortAsc = true;

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// An OOP arrives as a decimal string: many exceed 2^53 (a SmallDouble's, a large
// SmallInteger's), so a JavaScript number would print and sort them wrongly.
function compareOops(a, b) {
  if (a.length !== b.length) return a.length - b.length;
  return a < b ? -1 : a > b ? 1 : 0;
}

function render() {
  const sorted = [...rows].sort((a, b) => {
    const cmp =
      sortCol === 2
        ? compareOops(a.oop, b.oop)
        : ([a.name, a.className, '', a.value][sortCol] ?? '').localeCompare(
            [b.name, b.className, '', b.value][sortCol] ?? '',
          );
    return sortAsc ? cmp : -cmp;
  });

  const tbody = document.getElementById('tbody');
  if (errorText) {
    tbody.innerHTML = '<tr><td colspan="4" class="empty">' + esc(errorText) + '</td></tr>';
  } else if (sorted.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4" class="empty">No globals in this dictionary.</td></tr>';
  } else {
    tbody.innerHTML = sorted
      .map(
        (r) =>
          '<tr data-name="' +
          esc(r.name) +
          '" data-vscode-context="' +
          esc(JSON.stringify({ webviewSection: 'globalRow', tabId, globalName: r.name })) +
          '">' +
          '<td>' +
          esc(r.name) +
          '</td>' +
          '<td class="col-class">' +
          esc(r.className) +
          '</td>' +
          '<td class="col-oop">' +
          esc(r.oop) +
          '</td>' +
          '<td class="col-value" title="' +
          esc(r.value) +
          '">' +
          esc(r.value) +
          '</td>' +
          '</tr>',
      )
      .join('');
    tbody.querySelectorAll('tr').forEach((tr) => {
      tr.addEventListener('dblclick', () => {
        vscode.postMessage({ command: 'inspectGlobal', name: tr.dataset.name });
      });
    });
  }

  [0, 1, 2, 3].forEach((i) => {
    document.getElementById('arr' + i).innerHTML =
      i === sortCol ? (sortAsc ? JasperSymbols.sortAscending : JasperSymbols.sortDescending) : '';
  });
}

document.querySelectorAll('thead th').forEach((th) => {
  th.addEventListener('click', () => {
    const col = parseInt(th.dataset.col, 10);
    if (sortCol === col) {
      sortAsc = !sortAsc;
    } else {
      sortCol = col;
      sortAsc = true;
    }
    render();
  });
});

window.addEventListener('message', (ev) => {
  const msg = ev.data;
  if (msg.command === 'loadGlobals') {
    rows = msg.items;
    tabId = msg.tabId;
    errorText = '';
    render();
  } else if (msg.command === 'loadError') {
    errorText = msg.message;
    render();
  }
});

vscode.postMessage({ command: 'ready' });

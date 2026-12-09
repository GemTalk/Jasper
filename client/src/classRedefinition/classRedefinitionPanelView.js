// Runs inside the class-redefinition webview: Revert and Close, and the host's word on whether
// Revert can still run. Kept as its own file so the host can unit-test it against a DOM.
(function () {
  function wire(doc, vscode, win) {
    const revert = doc.getElementById('revert');
    const status = doc.getElementById('status');
    revert.addEventListener('click', function () {
      revert.disabled = true;
      vscode.postMessage({ command: 'revert' });
    });
    doc.getElementById('close').addEventListener('click', function () {
      vscode.postMessage({ command: 'close' });
    });
    win.addEventListener('message', function (event) {
      const m = event.data;
      if (!m || m.type !== 'revertState') return;
      revert.disabled = !m.available;
      status.textContent = m.status || '';
    });
  }

  const root = typeof globalThis !== 'undefined' ? globalThis : window;
  root.ClassRedefinitionPanel = { wire: wire };

  if (typeof acquireVsCodeApi === 'function') {
    wire(document, acquireVsCodeApi(), window);
  }
})();

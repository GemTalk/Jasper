// Runs Jasper's own chart save (ChartPanels in client/src/assistant/chartPanel.ts) in a real
// VS Code: shows a chart, sends its tab the message the Save SVG button sends, and records
// where the dialog suggested and whether the file was written. Results go to $PROBE_OUT.
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { ChartPanels } from '../../client/src/assistant/chartPanel';

const chart = {
  title: 'Methods per class',
  labelColumn: 'Class',
  series: ['Methods'],
  rows: [
    { label: 'Bag', values: [3] },
    { label: 'Set', values: [2] },
  ],
};

export async function activate(context) {
  const out = process.env.PROBE_OUT;
  const result = {
    platform: process.platform,
    vscode: vscode.version,
    workspaceFolder: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
  };
  const record = () =>
    fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(result, null, 2));

  const win = vscode.window;
  const realSaveDialog = win.showSaveDialog;
  win.showSaveDialog = (options) => {
    result.suggested = options?.defaultUri?.fsPath;
    fs.writeFileSync(path.join(out, 'dialog-opening'), String(result.suggested));
    return realSaveDialog(options);
  };
  const realError = win.showErrorMessage;
  win.showErrorMessage = (message, ...rest) => {
    result.error = message;
    return realError(message, ...rest);
  };

  let send;
  const realCreate = win.createWebviewPanel;
  win.createWebviewPanel = (...args) => {
    const panel = realCreate(...args);
    const webview = new Proxy(panel.webview, {
      get(target, key) {
        if (key === 'onDidReceiveMessage') {
          return (listener, thisArg, d) => {
            send = listener;
            return target.onDidReceiveMessage(listener, thisArg, d);
          };
        }
        const value = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
      set: (target, key, value) => Reflect.set(target, key, value),
    });
    return new Proxy(panel, {
      get(target, key) {
        if (key === 'webview') return webview;
        const value = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  };

  const charts = new ChartPanels({
    openRow: async () => {},
    openWorkspace: async () => {},
    editPrompt: () => {},
    store: context.globalState,
  });
  charts.show(chart, 'probe');
  if (!send) {
    result.probe = 'could not reach the chart tab';
    return record();
  }
  send({ command: 'save', format: 'svg', data: '<svg xmlns="http://www.w3.org/2000/svg"/>' });

  // The save runs on its own; wait for the dialog, the Return the runner presses, and the write.
  for (let i = 0; i < 240 && !result.error; i++) {
    const target = result.suggested;
    if (target && fs.existsSync(target)) {
      result.saved = target;
      break;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  await new Promise((r) => setTimeout(r, 500));
  result.remembered = context.globalState.get('gemstone.fileInOut.lastDirectory');
  record();
}

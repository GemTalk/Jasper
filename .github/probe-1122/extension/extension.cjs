// Runs the chart save from client/src/assistant/chartPanel.ts (issue 1122) in a real VS Code,
// line for line, and writes what happened to $PROBE_OUT.
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

exports.activate = async () => {
  const out = process.env.PROBE_OUT;
  const record = (o) => fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(o, null, 2));
  const name = 'Methods per class';
  const format = 'svg';
  const defaultUri = vscode.Uri.file(`${name}.${format}`);
  fs.writeFileSync(path.join(out, 'dialog-opening'), defaultUri.fsPath);
  const uri = await vscode.window.showSaveDialog({
    title: 'Save the chart',
    defaultUri,
    filters: { 'SVG image': ['svg'] },
  });
  const result = {
    platform: process.platform,
    vscode: vscode.version,
    workspaceFolder: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
    suggested: defaultUri.fsPath,
    chosen: uri?.fsPath ?? null,
  };
  if (uri) {
    try {
      await vscode.workspace.fs.writeFile(uri, Buffer.from('<svg/>', 'utf8'));
      result.write = 'saved';
    } catch (e) {
      result.write = e instanceof Error ? e.message : String(e);
      // What chartPanel's onMessage catch shows the user.
      void vscode.window.showErrorMessage(result.write);
    }
  }
  record(result);
};

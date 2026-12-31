import * as vscode from 'vscode';
import { isExplorerRowUri } from './activeEditorDecoration';
import { parseUri } from './gemstoneFileSystemProvider';

// Marks a class-side method's editor tab. The tab's label is the selector alone, so
// `Foo>>new` and `Foo class>>new` open as two identical tabs; the badge tells them
// apart and the hover names the method in full. VS Code joins badges from several
// providers ("C, 2" beside the session badge), so this doesn't take the session's slot.
// Explorer rows are left alone: their icon already shows the side.
//
// The side is in the URI's path, so a tab's answer never changes and there is no
// change event to fire.
export class ClassSideEditorDecorationProvider implements vscode.FileDecorationProvider {
  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== 'gemstone' || isExplorerRowUri(uri)) return undefined;
    let parsed;
    try {
      parsed = parseUri(uri);
    } catch {
      return undefined;
    }
    if (parsed.kind === 'method' && parsed.isMeta) {
      return {
        badge: 'C',
        tooltip: `${parsed.className} class>>${parsed.selector}`,
        propagate: false,
      };
    }
    if (parsed.kind === 'new-method' && parsed.isMeta) {
      return { badge: 'C', tooltip: `New method on ${parsed.className} class`, propagate: false };
    }
    return undefined;
  }
}

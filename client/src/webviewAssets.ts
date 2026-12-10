import * as fs from 'fs';
import * as path from 'path';
import { webviewSymbolsPreamble } from './symbolGuide/webviewSymbols';

// Loads a webview script — plain JS that runs in the webview DOM and is
// deliberately NOT bundled into the extension (read at runtime, see the client
// workspace conventions). The scripts live alongside their owning panels, so a
// feature folder passes its own directory name as `subdir`.
//
// The lookup has to work in three layouts:
//   • Bundled runtime — `extension.js` sits in `client/out/`, so `__dirname` is
//     `client/out` and the scripts are at `../src/<subdir>/`.
//   • From source (unit tests, ts-node) — `__dirname` is `client/src` and the
//     scripts sit in `<subdir>/` beside this module; `../src/<subdir>/` collapses
//     back to the same place.
//   • tsc's per-file `client/out` emit (the F5 debug build) — `allowJs` compiles
//     these scripts into `client/out/<subdir>/` too, but that copy is stamped as
//     a CJS module (`exports` reference) and throws in the webview DOM, which has
//     no module system. We must not pick it up, so we always resolve against
//     `../src/` first and never fall back to the `__dirname`-adjacent path.
//
// Each script is preceded by the symbol list (`JasperSymbols`, `JasperIcons`), so a
// script draws its symbols from the same list as the rest of Jasper.
export function readWebviewScript(fileName: string, subdir?: string): string {
  return (
    webviewSymbolsPreamble() +
    fs.readFileSync(path.join(__dirname, '..', 'src', subdir ?? '', fileName), 'utf8')
  );
}

// A preview panel's script, preceded by the held-Enter guard (webview/enterToApply.js) that it
// calls as soon as it wires itself.
export function readPreviewPanelScript(fileName: string, subdir: string): string {
  return readWebviewScript('enterToApply.js', 'webview') + readWebviewScript(fileName, subdir);
}

// Panel scripts read their symbols from `JasperSymbols` and `JasperIcons`, which each
// panel's page defines before them (webviewSymbolsScript). Tests that run a panel
// script without its page get the same values here.
import { webviewSymbols } from '../symbolGuide/webviewSymbols';

const { glyphs, icons } = webviewSymbols();
Object.assign(globalThis, {
  JasperSymbols: Object.freeze(glyphs),
  JasperIcons: Object.freeze(icons),
});

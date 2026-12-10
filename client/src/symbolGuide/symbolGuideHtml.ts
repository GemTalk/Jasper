import { GUIDE_INTRO, sortedAreas, type SymbolArea } from './symbolGuide';
import { SAMPLE_CSS, escapeHtml, inlineHtml, renderSample } from './symbolSample';

export interface SymbolGuideHtmlOptions {
  /** The webview URI of codicon.css, which draws VS Code's icons in the theme's colours. */
  codiconCssUri: string;
  cspSource: string;
  nonce: string;
  /** The section to scroll to when the page loads. */
  area?: string;
}

/** The Symbol Guide panel's page. Pure, so it can be tested without VS Code. */
export function renderSymbolGuideHtml(opts: SymbolGuideHtmlOptions): string {
  const areas = sortedAreas();
  const links = areas
    .map((a) => `<a href="#${a.id}" data-area="${a.id}">${escapeHtml(a.title)}</a>`)
    .join(' · ');
  const sections = areas.map(renderArea).join('\n');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src ${opts.cspSource} 'unsafe-inline'; font-src ${opts.cspSource}; script-src 'nonce-${opts.nonce}';">
  <title>Symbol Guide</title>
  <link rel="stylesheet" href="${opts.codiconCssUri}">
  <style>${CSS}</style>
</head>
<body>
  <h1>Symbol Guide</h1>
  ${GUIDE_INTRO.map((p) => `<p class="intro">${escapeHtml(p)}</p>`).join('\n  ')}
  <nav>${links}</nav>
  ${sections}
  <script nonce="${opts.nonce}">
    function show(area) {
      var el = area && document.getElementById(area);
      if (el) el.scrollIntoView({ block: 'start' });
    }
    document.querySelectorAll('nav a').forEach(function (a) {
      a.addEventListener('click', function (e) { e.preventDefault(); show(a.dataset.area); });
    });
    window.addEventListener('message', function (e) {
      if (e.data && e.data.command === 'show') show(e.data.area);
    });
    show(${JSON.stringify(opts.area ?? '')});
  </script>
</body>
</html>`;
}

function renderArea(area: SymbolArea): string {
  const rows = area.entries
    .map(
      (e) =>
        `<tr><td class="sample">${renderSample(e)}</td><th scope="row">${inlineHtml(e.where)}</th><td>${inlineHtml(e.meaning)}</td></tr>`,
    )
    .join('');
  return `<section id="${area.id}">
  <h2>${escapeHtml(area.title)}</h2>
  <table><thead><tr><th>You see</th><th>Where</th><th>It means</th></tr></thead><tbody>${rows}</tbody></table>
</section>`;
}

const CSS = `
  body { padding: 0 20px 40px; font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); background: var(--vscode-editor-background); }
  h1 { font-size: 1.6em; font-weight: 600; }
  h2 { font-size: 1.25em; font-weight: 600; margin-top: 1.6em; padding-bottom: 4px; border-bottom: 1px solid var(--vscode-panel-border); }
  .intro { max-width: 60em; }
  nav { line-height: 1.8; }
  a { color: var(--vscode-textLink-foreground); text-decoration: none; }
  a:hover { text-decoration: underline; }
  table { border-collapse: collapse; }
  thead th { text-align: left; font-weight: 600; border-bottom: 1px solid var(--vscode-panel-border); padding: 4px 16px 4px 0; }
  tbody th { font-weight: normal; text-align: left; }
  tbody th, tbody td { padding: 5px 16px 5px 0; vertical-align: top; border-bottom: 1px solid var(--vscode-widget-border, transparent); }
  code { font-family: var(--vscode-editor-font-family); background: var(--vscode-textCodeBlock-background); padding: 0 3px; border-radius: 3px; }
  td.sample { white-space: nowrap; min-width: 2em; }
  ${SAMPLE_CSS}
`;

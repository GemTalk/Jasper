import { describe, it, expect } from 'vitest';
import { renderSymbolGuideHtml } from '../symbolGuideHtml';

const html = renderSymbolGuideHtml({
  codiconCssUri: 'webview:/codicon.css',
  cspSource: 'webview:',
  nonce: 'abc',
  area: 'databases',
});

describe("the Symbol Guide panel's page", () => {
  it('draws VS Code icons in the colours the views use', () => {
    expect(html).toContain('<link rel="stylesheet" href="webview:/codicon.css">');
    expect(html).toContain(
      '<span class="cue" style="color: var(--vscode-testing-iconPassed)"><i class="codicon codicon-circle-filled" aria-hidden="true"></i><span>Running</span></span>',
    );
  });

  it('draws a symbol in its style rather than naming the style', () => {
    expect(html).toContain('<span class="cue bold"');
    expect(html).toContain('<span class="cue dim"><span>[3]</span></span>');
    expect(html).not.toMatch(/<th scope="row">(bold|dim) /);
  });

  it('draws the Enhanced Inspector type icons in their own colours', () => {
    expect(html).toContain('<span class="cue" style="color: #808080"><span>∅</span></span>');
  });

  it('draws a spinning icon as it spins in the view', () => {
    expect(html).toContain('codicon codicon-loading codicon-modifier-spin');
  });

  it('shows a style on sample text, for cues that are a style rather than a symbol', () => {
    expect(html).toContain('<span class="cue dimmed"><span>3 + 4</span></span>');
  });

  it('lists its sections in alphabetical order', () => {
    const headings = [...html.matchAll(/<h2>(.+?)<\/h2>/g)].map((m) => m[1]);
    expect(headings).toEqual([...headings].sort((a, b) => a.localeCompare(b)));
  });

  it('scrolls to the section it was opened for', () => {
    expect(html).toContain('show("databases");');
  });

  it('runs only its own script', () => {
    expect(html).toContain("script-src 'nonce-abc'");
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html).toContain('<script nonce="abc">');
  });
});

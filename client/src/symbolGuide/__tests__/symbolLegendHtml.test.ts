import { describe, it, expect } from 'vitest';
import { symbolArea } from '../symbolGuide';
import { renderSymbolLegendHtml } from '../symbolLegendHtml';
import { renderOmniHtml } from '../../omniSearch/omniSearchShared';

describe("a panel's symbol legend", () => {
  it('lists every symbol the guide gives for that panel', () => {
    const html = renderSymbolLegendHtml('enhanced-inspector');
    const rows = html.match(/<tr>/g) ?? [];
    expect(rows).toHaveLength(symbolArea('enhanced-inspector').entries.length);
    expect(html).toContain('<span>∅</span>');
    expect(html).toContain('nil.');
  });

  it('draws each symbol as it looks, escaping its text', () => {
    const html = renderSymbolLegendHtml('debugger');
    expect(html).toContain('<span>&lt;frame 4&gt;</span>');
    expect(html).not.toContain('<frame 4>');
  });

  it('gives screen readers words for the ? and for the table', () => {
    const html = renderSymbolLegendHtml('search');
    expect(html).toContain('aria-label="Symbol guide"');
    expect(html).toContain('aria-label="Symbols in GemStone Search"');
  });

  it('opens upward when the legend sits at the bottom of a panel', () => {
    expect(renderSymbolLegendHtml('search', 'up')).toContain('bottom: calc(100% + 4px)');
    expect(renderSymbolLegendHtml('search')).toContain('top: calc(100% + 4px)');
  });

  it('appears in the GemStone Search footer', () => {
    const footer = renderOmniHtml({ showPin: false }).split('<div id="footer">')[1];
    expect(footer).toContain('aria-label="Symbols in GemStone Search"');
  });
});

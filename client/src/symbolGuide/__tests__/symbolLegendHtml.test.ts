// @vitest-environment jsdom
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

  it('is titled with the name of its panel', () => {
    expect(renderSymbolLegendHtml('debugger')).toContain(
      '<div class="legend-title">Debugger legend</div>',
    );
  });

  it('hangs from its own ?, above it at the bottom of a panel and below it at the top', () => {
    const up = renderSymbolLegendHtml('search', 'up');
    expect(up).toContain('#symbol-legend-search-toggle { anchor-name: --symbol-legend-search; }');
    expect(up).toContain(
      '#symbol-legend-search { position-anchor: --symbol-legend-search; position-area: block-start',
    );
    expect(renderSymbolLegendHtml('debugger')).toContain(
      '#symbol-legend-debugger { position-anchor: --symbol-legend-debugger; position-area: block-end',
    );
  });

  it('closes on a click outside it or Esc, and from its own close button', () => {
    document.body.innerHTML = renderSymbolLegendHtml('debugger');
    const toggle = document.querySelector('.symbol-legend-toggle') as HTMLButtonElement;
    const body = document.getElementById(toggle.getAttribute('popovertarget')!) as HTMLElement;
    // A popover in automatic mode is what gives the click outside and Esc, with no script.
    expect(body.getAttribute('popover')).toBe('');
    const close = body.querySelector('.symbol-legend-close') as HTMLButtonElement;
    expect(close.getAttribute('popovertarget')).toBe(body.id);
    expect(close.getAttribute('popovertargetaction')).toBe('hide');
  });

  it('appears in the GemStone Search footer', () => {
    const footer = renderOmniHtml({ showPin: false }).split('<div id="footer">')[1];
    expect(footer).toContain('aria-label="Buttons and symbols in GemStone Search"');
  });
});

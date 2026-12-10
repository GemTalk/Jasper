import { describe, it, expect } from 'vitest';
import { renderOmniHtml } from '../omniSearchShared';
import { SYMBOLS } from '../../symbolGuide/symbolGuide';

// The slow scopes (Source, Literals, Categories: the `.tab.explicit` tabs) scan the whole image,
// so they carry an hourglass rather than a plain search's magnifier. jsdom has no pseudo-element
// engine, so this checks the CSS rule's text rather than a rendered glyph.
describe('the mark on a slow search scope', () => {
  for (const showPin of [false, true]) {
    it(`is the hourglass from the symbol list, not the magnifier (showPin=${showPin})`, () => {
      const html = renderOmniHtml({ showPin });

      expect(html).toContain(`.tab.explicit::before { content: '${SYMBOLS.slowScope.glyph}`);
      expect(SYMBOLS.slowScope.glyph).toBe('⌛');
      expect(html).not.toContain('\\1F50D');
    });
  }
});

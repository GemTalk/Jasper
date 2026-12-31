import { describe, expect, it, vi } from 'vitest';
import { CARDS_LIMIT, cardsFromNamed, parseCards } from '../methodCards';

const row = (sel: string, step: number) => `UserGlobals\tOrder\t0\t${sel}\tx\t0\t${step}`;

/** A stone that finds `found` methods of Order, in the order named, and answers `cards` for the
 *  read of their code. */
function stone(found: string[], cards: string) {
  return vi.fn((code: string) => {
    if (code.includes('found doWithIndex:')) {
      const named = [...code.matchAll(/compiledMethodAt: #'([^']+)'/g)].map((m) => m[1]);
      return named
        .map((sel, i) => (found.includes(sel) ? row(sel, i + 1) : ''))
        .filter(Boolean)
        .join('\n');
    }
    if (code.includes('withValue: 30')) return cards;
    return '';
  });
}

describe("method cards' code read from the stone", () => {
  it('reads each card as its sends, then its source, a gone method as none', () => {
    expect(parseCards('a b\nfoo\n\t^1\u001e\u001e\nbar', 3)).toEqual([
      { sends: ['a', 'b'], source: 'foo\n\t^1' },
      undefined,
      { sends: [], source: 'bar' },
    ]);
  });

  it('gives a method named twice one card, and a line to it from either name', () => {
    const execute = stone(['receive'], 'check\nreceive');

    const { cards } = cardsFromNamed(execute, [
      { method: 'Order>>receive' },
      { method: '`Order >> receive`' },
    ]);

    expect(cards.cards).toHaveLength(1);
  });

  it('lays out no more than the most cards allowed, and says so', () => {
    const sels = Array.from({ length: CARDS_LIMIT + 2 }, (_, i) => `m${i}`);
    const reads = sels
      .slice(0, CARDS_LIMIT)
      .map((s) => `\n${s}`)
      .join('\u001e');
    const execute = stone(sels, reads);

    const { cards, overLimit } = cardsFromNamed(
      execute,
      sels.map((s) => ({ method: `Order>>${s}` })),
    );

    expect(cards.cards).toHaveLength(CARDS_LIMIT);
    expect(overLimit).toBe(true);
  });

  it('leaves out a card whose method went away between finding and reading it', () => {
    const execute = stone(['receive', 'check'], '\u001e\ncheck');

    const { cards, unknown } = cardsFromNamed(execute, [
      { method: 'Order>>receive' },
      { method: 'Order>>check' },
    ]);

    expect(cards.cards.map((c) => c.method.selector)).toEqual(['check']);
    expect(unknown).toEqual(['Order>>receive']);
  });
});

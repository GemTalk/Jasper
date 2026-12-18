import { describe, it, expect } from 'vitest';

import { isAscii, symbolExpression, textExpression } from '../util';

describe('typed text as Smalltalk the 3.6.x compiler accepts', () => {
  it('counts only the 128 ASCII characters as ASCII', () => {
    expect(isAscii('')).toBe(true);
    expect(isAscii('plain \t\r\n~\x7f')).toBe(true);
    expect(isAscii('\x80')).toBe(false);
    expect(isAscii('café')).toBe(false);
    expect(isAscii('😀')).toBe(false);
  });

  it('quotes ASCII text as a literal, doubling its quotes', () => {
    expect(textExpression('')).toBe("''");
    expect(textExpression("it's")).toBe("'it''s'");
  });

  it('spells non-ASCII text out as code points, building an ordinary String and never Unicode', () => {
    const expr = textExpression("l'été");

    expect(expr).toBe(
      '(String withAll: (#(108 39 233 116 233) collect: [:c | Character codePoint: c]))',
    );
    expect(isAscii(expr)).toBe(true);
    expect(expr).not.toContain('Unicode');
  });

  it('takes a character outside the 16-bit range as one code point, not two halves', () => {
    expect(textExpression('a😀')).toBe(
      '(String withAll: (#(97 128512) collect: [:c | Character codePoint: c]))',
    );
  });

  it('makes a non-ASCII Symbol from the same ordinary String', () => {
    expect(symbolExpression('café')).toBe(
      '((String withAll: (#(99 97 102 233) collect: [:c | Character codePoint: c])) asSymbol)',
    );
  });
});

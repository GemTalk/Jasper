import { describe, it, expect } from 'vitest';
import { checkPreserved } from '../formatPreservation';
import { unformattedLog, unformattedMessage } from '../formatting';

describe('the check that formatting changed only layout', () => {
  it('accepts re-indented code with the same comments', () => {
    expect(checkPreserved('foo "c" ^self   bar', 'foo\n  "c"\n\n  ^self bar', true)).toBeNull();
  });

  it('accepts the changes formatting makes on purpose', () => {
    // a parenthesis precedence doesn't need, `_` for `:=`, and periods around the last statement
    expect(checkPreserved('foo a _ (b size). ^a.', 'foo\n  a := b size.\n  ^a', true)).toBeNull();
    expect(checkPreserved('foo [:x | x]', 'foo\n  [:x | x.]', true)).toBeNull();
  });

  it('catches a lost comment', () => {
    expect(checkPreserved('foo ^1 "one"', 'foo\n  ^1', true)).toBe('comment');
  });

  it('catches a lost statement', () => {
    expect(checkPreserved('foo a := 1 b := 2', 'foo\n  a := 1 b.', true)).toBe('code');
  });

  it('catches a parenthesis removed where precedence needs it', () => {
    expect(checkPreserved('foo ^(1 + 2) * 3', 'foo\n  ^1 + 2 * 3', true)).toBeNull();
    expect(checkPreserved('foo ^1 + (2 * 3)', 'foo\n  ^1 + 2 * 3', true)).toBe('code');
  });

  it('catches two operators run apart', () => {
    expect(checkPreserved('foo ^a >> b', 'foo\n  ^a > > b', true)).toBe('code');
  });

  it('catches a Symbol in a literal array turned into a String', () => {
    expect(checkPreserved("foo ^#(#'a b')", "foo\n  ^#('a b')", true)).toBe('code');
  });

  it('catches a nested literal array regrouped', () => {
    expect(checkPreserved('foo ^#(#(1 2) 3)', 'foo\n  ^#(#(1 2 3))', true)).toBe('code');
    expect(checkPreserved('foo ^#((1 2) 3)', 'foo\n  ^#((1 2 3))', true)).toBe('code');
  });

  it('checks a run chunk, which has no method pattern', () => {
    expect(checkPreserved('| a | a := 3. a', '| a |\na := 3.\na.', false)).toBeNull();
    expect(checkPreserved('3 "x" printString', '3 printString.', false)).toBe('comment');
  });
});

describe('what Format Document tells the user about methods it left alone', () => {
  it('says nothing when every method was formatted', () => {
    expect(unformattedMessage([])).toBeUndefined();
  });

  it('names the one method it left alone, and why', () => {
    expect(unformattedMessage([{ line: 1, selector: 'bar', reason: 'comment' }])).toBe(
      'Format Document left #bar unchanged (comment inside an expression).',
    );
  });

  it('lists each method it left alone with its line and reason', () => {
    expect(
      unformattedMessage([
        { line: 1, selector: 'a', reason: 'syntax' },
        { line: 9, reason: 'code' },
      ]),
    ).toBe(
      'Format Document left 2 methods and code chunks unchanged: #a (line 2, syntax error), a code chunk (line 10, its code would change).',
    );
  });

  it('names three in the notification and the rest in the output', () => {
    const many = ['a', 'b', 'c', 'd', 'e'].map((selector, i) => ({
      line: i * 10,
      selector,
      reason: 'comment' as const,
    }));
    expect(unformattedMessage(many)).toBe(
      'Format Document left 5 methods unchanged: #a (line 1, comment inside an expression), #b (line 11, comment inside an expression), #c (line 21, comment inside an expression), and 2 more (listed in the GemStone Smalltalk Language Server output).',
    );
    expect(unformattedLog('file:///x.gs', many).split('\n')).toHaveLength(6);
  });
});

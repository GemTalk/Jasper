import { describe, it, expect } from 'vitest';
import { messageOf } from '../messageOf';

describe('the text shown for a thrown value', () => {
  it("is an error's message, without its class name", () => {
    expect(messageOf(new TypeError('no such class'))).toBe('no such class');
  });

  it('is the value itself as text when something other than an error was thrown', () => {
    expect(messageOf('session lost')).toBe('session lost');
    expect(messageOf(42)).toBe('42');
  });
});

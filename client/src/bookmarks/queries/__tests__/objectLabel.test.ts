import { describe, it, expect, vi } from 'vitest';
import { OBJECT_LABEL_MAX_CHARS, objectLabel } from '../objectLabel';

describe('the label of an object bookmark', () => {
  it('is the object’s printString', async () => {
    const execute = vi.fn().mockResolvedValue('an Account');

    expect(await objectLabel(execute, 5001n)).toBe('an Account');
    expect(execute.mock.calls[0][0]).toContain('Object _objectForOop: 5001');
  });

  it('is cut short, and says so, when the print runs long', async () => {
    const execute = vi.fn().mockResolvedValue('x'.repeat(OBJECT_LABEL_MAX_CHARS + 1));

    expect(await objectLabel(execute, 5001n)).toBe(`${'x'.repeat(OBJECT_LABEL_MAX_CHARS)}…`);
  });

  it('keeps a long print on one line', async () => {
    const execute = vi.fn().mockResolvedValue('a\nb\r\nc');

    expect(await objectLabel(execute, 5001n)).toBe('a b c');
  });
});

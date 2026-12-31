import { describe, it, expect, vi } from 'vitest';
import { locateBookmark } from '../locateBookmark';
import type { CodeBookmark } from '../../bookmarkStore';

const method: CodeBookmark = {
  kind: 'method',
  dictionary: 'UserGlobals',
  className: 'Account',
  isMeta: false,
  selector: 'deposit:',
};

describe('finding a bookmark on the stone', () => {
  it('answers where a found method lives and its category', async () => {
    const execute = vi.fn().mockResolvedValue('found\t3\tUserGlobals\taccessing');

    expect(await locateBookmark(execute, method)).toEqual({
      found: true,
      dictIndex: 3,
      dictName: 'UserGlobals',
      category: 'accessing',
    });
  });

  it('says whether the class or only the method is missing', async () => {
    const missingClass = vi.fn().mockResolvedValue('missing-class');
    const missingMethod = vi.fn().mockResolvedValue('missing-method');

    expect(await locateBookmark(missingClass, method)).toEqual({ found: false, missing: 'class' });
    expect(await locateBookmark(missingMethod, method)).toEqual({
      found: false,
      missing: 'method',
    });
  });

  it('keeps a category whole even when it holds a tab', async () => {
    const execute = vi.fn().mockResolvedValue('found\t3\tUserGlobals\tpublic\taccess');

    expect(await locateBookmark(execute, method)).toMatchObject({ category: 'public\taccess' });
  });

  it('keeps a selector with non-ASCII characters out of the source, which 3.6.x cannot compile', async () => {
    const execute = vi.fn().mockResolvedValue('missing-method');

    await locateBookmark(execute, { ...method, selector: 'dépôt:' });

    const source = execute.mock.calls[0][0] as string;
    expect([...source].every((c) => c.charCodeAt(0) < 128)).toBe(true);
  });

  it('refuses an answer it does not understand rather than guessing', async () => {
    const execute = vi.fn().mockResolvedValue('something else');

    await expect(locateBookmark(execute, method)).rejects.toThrow(/unexpected answer/i);
  });
});

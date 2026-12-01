import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import { getGlobalsForDictionary } from '../../browserQueries';
import { fakeActiveSession } from '../../__tests__/fakeActiveSession';

/**
 * The Globals tab reads the stone without freezing VS Code: its read goes through the
 * session's non-blocking query queue, never the blocking call.
 */

// A gci with only the non-blocking execute path; the blocking one throws if reached.
function fakeSession(answer: string) {
  const gci = {
    utf8ClassOop: vi.fn(() => 7n),
    GciTsNbExecute: vi.fn((_session: unknown, _code: string) => ({
      success: true,
      err: { number: 0 },
    })),
    isAvailable: vi.fn(() => true),
    GciTsNbPoll: vi.fn(() => ({ result: 1, err: { number: 0 } })),
    GciTsNbResult: vi.fn(() => ({ result: 42n, err: { number: 0 } })),
    fetchStringAndRelease: vi.fn(() => answer),
    executeAndFetchString: vi.fn(() => {
      throw new Error('the blocking call was used');
    }),
  };
  const session = fakeActiveSession({
    id: -727,
    handle: { fake: true },
    login: { stone: 'test-stone' },
    gci,
  });
  return { session, gci };
}

describe("reading a dictionary's globals for the Globals tab", () => {
  it('uses the non-blocking call, never the blocking one', async () => {
    const { session, gci } = fakeSession('X\tSmallInteger\t10\t1\n');

    const rows = await getGlobalsForDictionary(session, 2, 'UserGlobals');

    expect(rows).toEqual([{ name: 'X', className: 'SmallInteger', oop: '10', value: '1' }]);
    expect(gci.GciTsNbExecute).toHaveBeenCalledOnce();
    expect(gci.GciTsNbExecute.mock.calls[0][1]).toContain("name = #'UserGlobals'");
    expect(gci.executeAndFetchString).not.toHaveBeenCalled();
  });

  it('lets two reads on one session wait their turn, so neither is refused', async () => {
    const { session, gci } = fakeSession('');

    const both = await Promise.all([
      getGlobalsForDictionary(session, 1, 'Globals'),
      getGlobalsForDictionary(session, 2, 'UserGlobals'),
    ]);

    expect(both).toEqual([[], []]);
    expect(gci.GciTsNbExecute).toHaveBeenCalledTimes(2);
    expect(gci.GciTsNbExecute.mock.calls[0][1]).toContain("#'Globals'");
    expect(gci.GciTsNbExecute.mock.calls[1][1]).toContain("#'UserGlobals'");
  });
});

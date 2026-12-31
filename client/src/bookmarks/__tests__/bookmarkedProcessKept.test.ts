import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ActiveSession } from '../../activeSession';
import { sessionOn } from '../../__tests__/fakeActiveSession';
import { forgetBookmarkedObjects, markBookmarked } from '../bookmarkedObjects';

const noError = { number: 0, message: '' };

function library() {
  return {
    GciTsClearStack: vi.fn(() => ({ success: true, err: noError })),
    GciTsClearStackAsync: vi.fn(async () => ({ success: true, err: noError })),
  };
}

type Clear = (p: bigint) => unknown;

describe('a bookmarked process is never ended by Jasper', () => {
  afterEach(() => forgetBookmarkedObjects(1));

  it.each(['GciTsClearStack', 'GciTsClearStackAsync'])(
    '%s leaves a process bookmarked in that session running',
    async (name) => {
      const gci = library();
      const session = sessionOn(gci, { id: 1 });
      markBookmarked(1, 7001n);

      const answer = await (session as unknown as Record<string, Clear>)[name](7001n);

      expect(answer).toMatchObject({ success: true });
      expect(gci[name as keyof typeof gci]).not.toHaveBeenCalled();
    },
  );

  it.each(['GciTsClearStack', 'GciTsClearStackAsync'])(
    '%s still ends a process that is not bookmarked',
    async (name) => {
      const gci = library();
      const session: ActiveSession = sessionOn(gci, { id: 1 });
      markBookmarked(1, 7001n);

      await (session as unknown as Record<string, Clear>)[name](7002n);

      expect(gci[name as keyof typeof gci]).toHaveBeenCalledOnce();
    },
  );

  it('still ends a process with the same OOP bookmarked in another session', () => {
    const gci = library();
    const session = sessionOn(gci, { id: 2 });
    markBookmarked(1, 7001n);

    session.GciTsClearStack(7001n);

    expect(gci.GciTsClearStack).toHaveBeenCalledOnce();
  });
});

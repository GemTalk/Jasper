import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  bookmarkedOops,
  forgetBookmarkedObjects,
  markBookmarked,
  onBookmarkedObjectsChange,
  unmarkBookmarked,
} from '../bookmarkedObjects';

beforeEach(() => {
  forgetBookmarkedObjects(1);
  forgetBookmarkedObjects(2);
});

describe('the objects bookmarked in a session', () => {
  it('lists only that session’s objects', () => {
    markBookmarked(1, 5001n);
    markBookmarked(2, 6001n);

    expect(bookmarkedOops(1)).toEqual([5001n]);
  });

  it('lists nothing for a session with none', () => {
    expect(bookmarkedOops(1)).toEqual([]);
  });

  it('tells a listener the session whenever one is added or removed, or the session is forgotten', () => {
    const listener = vi.fn();
    const stop = onBookmarkedObjectsChange(listener);

    markBookmarked(1, 5001n);
    unmarkBookmarked(1, 5001n);
    forgetBookmarkedObjects(2);

    expect(listener.mock.calls).toEqual([[1], [1], [2]]);
    stop();
  });

  it('stops telling a listener once it stops listening', () => {
    const listener = vi.fn();
    onBookmarkedObjectsChange(listener)();

    markBookmarked(1, 5001n);

    expect(listener).not.toHaveBeenCalled();
  });
});

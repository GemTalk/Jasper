import { describe, it, expect, vi } from 'vitest';
import { SessionPanelRegistry } from '../sessionPanelRegistry';

/**
 * The open panels of one kind, by session: what a logout closes, and what an
 * abort refreshes. A panel leaves the registry on its own dispose path, which
 * runs in the middle of a close-all, so closing must not skip one.
 */

/** A panel that, like the real ones, takes itself out of the registry when closed. */
function panel(registry: SessionPanelRegistry<Fake>, sessionId: number, name: string): Fake {
  const p: Fake = {
    name,
    close: vi.fn(() => registry.remove(sessionId, p)),
  };
  registry.add(sessionId, p);
  return p;
}
interface Fake {
  name: string;
  close: () => void;
}

describe('the per-session panel registry', () => {
  it("lists a session's panels in the order they opened", () => {
    const registry = new SessionPanelRegistry<Fake>();
    panel(registry, 1, 'a');
    panel(registry, 1, 'b');

    expect(registry.of(1).map((p) => p.name)).toEqual(['a', 'b']);
  });

  it("keeps each session's panels apart", () => {
    const registry = new SessionPanelRegistry<Fake>();
    panel(registry, 1, 'mine');
    panel(registry, 2, 'theirs');

    expect(registry.of(1).map((p) => p.name)).toEqual(['mine']);
    expect(registry.of(2).map((p) => p.name)).toEqual(['theirs']);
  });

  it('lists nothing for a session that never opened a panel', () => {
    expect(new SessionPanelRegistry<Fake>().of(9)).toEqual([]);
  });

  it('forgets a panel once it is removed, and only that one', () => {
    const registry = new SessionPanelRegistry<Fake>();
    const a = panel(registry, 1, 'a');
    panel(registry, 1, 'b');

    registry.remove(1, a);
    registry.remove(1, a);

    expect(registry.of(1).map((p) => p.name)).toEqual(['b']);
  });

  it('closes every panel of a session, though each removes itself as it closes', () => {
    const registry = new SessionPanelRegistry<Fake>();
    const all = ['a', 'b', 'c'].map((n) => panel(registry, 1, n));

    registry.closeAll(1);

    for (const p of all) expect(p.close).toHaveBeenCalledTimes(1);
    expect(registry.of(1)).toEqual([]);
  });

  it('forgets a closed session even when its panels do not remove themselves', () => {
    const registry = new SessionPanelRegistry<Fake>();
    const stubborn: Fake = { name: 'x', close: vi.fn() };
    registry.add(1, stubborn);

    registry.closeAll(1);

    expect(stubborn.close).toHaveBeenCalledTimes(1);
    expect(registry.of(1)).toEqual([]);
  });

  it("leaves another session's panels open when closing one session", () => {
    const registry = new SessionPanelRegistry<Fake>();
    panel(registry, 1, 'mine');
    const theirs = panel(registry, 2, 'theirs');

    registry.closeAll(1);

    expect(theirs.close).not.toHaveBeenCalled();
    expect(registry.of(2)).toEqual([theirs]);
  });

  it('closes nothing, and does not fail, for a session with no panels', () => {
    expect(() => new SessionPanelRegistry<Fake>().closeAll(9)).not.toThrow();
  });

  it('hands out a listing that a close during the walk cannot shorten', () => {
    const registry = new SessionPanelRegistry<Fake>();
    panel(registry, 1, 'a');
    panel(registry, 1, 'b');
    const seen: string[] = [];

    for (const p of registry.of(1)) {
      seen.push(p.name);
      p.close();
    }

    expect(seen).toEqual(['a', 'b']);
  });
});

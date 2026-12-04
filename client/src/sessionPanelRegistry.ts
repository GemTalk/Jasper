/**
 * The open panels of one kind, by the session they belong to, so a logout can
 * close them all and an abort can refresh them all.
 *
 * A panel removes itself on its own dispose path, which `close()` triggers, so
 * {@link closeAll} and every listing work on a copy: a removal mid-walk cannot
 * skip the next panel.
 */
export class SessionPanelRegistry<T extends { close(): void }> {
  private readonly bySession = new Map<number, Set<T>>();

  add(sessionId: number, panel: T): void {
    let set = this.bySession.get(sessionId);
    if (!set) {
      set = new Set();
      this.bySession.set(sessionId, set);
    }
    set.add(panel);
  }

  remove(sessionId: number, panel: T): void {
    this.bySession.get(sessionId)?.delete(panel);
  }

  /** The session's panels, in the order they opened. */
  of(sessionId: number): T[] {
    return [...(this.bySession.get(sessionId) ?? [])];
  }

  closeAll(sessionId: number): void {
    for (const panel of this.of(sessionId)) panel.close();
    this.bySession.delete(sessionId);
  }
}

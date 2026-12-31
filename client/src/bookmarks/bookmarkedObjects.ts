/**
 * The objects bookmarked in each session, by OOP. Apart from the store and free of imports, so
 * `ActiveSession` (which must stay free of `vscode`) can refuse to end a bookmarked process.
 */
const bySession = new Map<number, Set<bigint>>();
const listeners = new Set<(sessionId: number) => void>();

function changed(sessionId: number): void {
  for (const listener of listeners) listener(sessionId);
}

export function markBookmarked(sessionId: number, oop: bigint): void {
  const set = bySession.get(sessionId) ?? new Set<bigint>();
  bySession.set(sessionId, set.add(oop));
  changed(sessionId);
}

export function unmarkBookmarked(sessionId: number, oop: bigint): void {
  bySession.get(sessionId)?.delete(oop);
  changed(sessionId);
}

export function isBookmarkedObject(sessionId: number, oop: bigint): boolean {
  return bySession.get(sessionId)?.has(oop) ?? false;
}

export function bookmarkedOops(sessionId: number): bigint[] {
  return [...(bySession.get(sessionId) ?? [])];
}

export function forgetBookmarkedObjects(sessionId: number): void {
  bySession.delete(sessionId);
  changed(sessionId);
}

/** Calls `listener` with the session whose bookmarked objects changed; answers how to stop. */
export function onBookmarkedObjectsChange(listener: (sessionId: number) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

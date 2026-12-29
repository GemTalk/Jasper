/**
 * How many holders pin each OOP into a session's export set; see `exportSetPins`,
 * which keeps the counts. Apart from it, with no imports, so `ActiveSession`
 * (which must stay free of `vscode`) can leave pinned objects exported.
 */

/** sessionId → (oop → how many holders are keeping it pinned). */
export const pinsBySession = new Map<number, Map<bigint, number>>();

/** How many holders currently pin `oop` on this session. */
export function pinCount(sessionId: number, oop: bigint): number {
  return pinsBySession.get(sessionId)?.get(oop) ?? 0;
}

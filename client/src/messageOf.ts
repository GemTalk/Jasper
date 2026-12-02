/** An error's message, or the thrown value as text when it isn't an Error. */
export function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

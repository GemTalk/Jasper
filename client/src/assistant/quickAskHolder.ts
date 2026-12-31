// Kept apart from quickAsk.ts, which needs VS Code, so code that only asks whether quick
// questions can be answered (the search pages' settings message) does not.
import type { QuickAsk } from './quickAsk';

let current: QuickAsk | undefined;

/** Make `quick` what answers the Ask questions of views built without it in their
 *  dependencies (GemStone Search, Assistant Results, the editor); undefined while the Jasper
 *  Assistant is off. */
export function setQuickAsk(quick: QuickAsk | undefined): void {
  current = quick;
}

export function quickAskNow(): QuickAsk | undefined {
  return current;
}

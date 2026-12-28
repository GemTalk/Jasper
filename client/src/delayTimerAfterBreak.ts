// Must stay free of `vscode`: `activeSession.ts` imports it (see the note there).

import { compareGemStoneVersions } from './gemStoneVersion';
import { normalizeGemStoneVersion } from './gemStoneVersionParsing';

/**
 * Whether a break can leave this gem's timer wrong: GemStone before 3.7.5.
 *
 * A break that lands while a run waits, with a timed wait pending, makes the gem's
 * timer thread wait 500 ms once and then take its pending wake-up time as reached,
 * however far off it is. If the session is idle by then, the scheduler's next
 * reading of the clock answers that time, so every timed wait due by then ends at
 * once, in any process: a `Delay` returns early, and a `Semaphore` or socket wait
 * with a timeout fails. Seen in the gem's system calls on 3.6.2, and only once per
 * break. Measured on 3.6.2, 3.6.8, 3.7.2 and 3.7.4.3; 3.7.5 and 3.7.6 keep time
 * (issue #1102).
 *
 * @param stoneVersion - The session's raw `GciTsVersion` string.
 */
export function breakUpsetsDelayTimer(stoneVersion: string): boolean {
  const version = normalizeGemStoneVersion(stoneVersion);
  return version !== undefined && compareGemStoneVersions(version, '3.7.5') < 0;
}

/**
 * Puts the gem's timer right after a break, for {@link breakUpsetsDelayTimer}.
 * Run before anything else after the break, early or late:
 * - `_timeoutNow:` answers a wrong time once, then the true one, so reading it
 *   here throws away a wrong time already waiting;
 * - a new wake-up time sent before the 500 ms are up stops the timer thread
 *   taking the old one as reached. It skips a time it already has, hence -1
 *   first; the queue's earliest time then goes back, or a process waiting in a
 *   Delay sleeps on through a busy run (the scheduler only resends it when it
 *   next looks at the queue).
 *
 * Calls only primitives: a `Delay` would let other processes run, and its reading
 * of a wrong time would wake theirs. 15 is the user priority, as GemStone's own
 * `_checkForExpiredDelays:` passes it. Answers nil, so nothing is exported.
 */
export const SETTLE_DELAY_TIMER = `| sched queue |
sched := ProcessorScheduler scheduler.
queue := sched instVarAt: (sched class allInstVarNames indexOf: #delayQueue).
sched _timeoutNow: queue size.
sched _updateTimerThread: -1 priority: 15.
queue isEmpty ifFalse: [
  sched _updateTimerThread: queue first _signalTime priority: queue first priority].
nil`;

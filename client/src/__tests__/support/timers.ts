import { expect } from 'vitest';

const WINDOWS_TIMER_TICK_MS = 16;

/**
 * Asserts that the event loop stays free to do other work while `callback`'s
 * returned promise is pending: a timer set every `pollTimeMs` must keep firing
 * within one interval and one Windows clock tick of the last firing, for at
 * least `expectedResponsiveTimeMs` of the operation.
 *
 * Each firing, and the stretch after the last one, is credited with at most
 * `pollTimeMs` plus that tick. Whatever a late firing's gap holds beyond that
 * is time the loop was held, and must not count as responsive. The tick is
 * allowed because Windows rounds timers up to its 15.6 ms clock: a free loop's
 * 100 ms timer fires about every 109 ms there.
 * Times come from `performance.now()`, which a wall-clock change can't move.
 *
 * @param pollTimeMs - how often, in milliseconds, a free event loop fires the timer.
 * @param expectedResponsiveTimeMs - the minimum responsive time, in milliseconds.
 * @param callback - the operation to run and await while sampling.
 */
export async function expectEventLoopToRemainResponsiveDuring(
  pollTimeMs: number,
  expectedResponsiveTimeMs: number,
  callback: () => Promise<unknown>,
) {
  let responsiveTimeMs = 0;
  let lastSampleAt = performance.now();
  const sample = () => {
    const now = performance.now();
    responsiveTimeMs += Math.min(now - lastSampleAt, pollTimeMs + WINDOWS_TIMER_TICK_MS);
    lastSampleAt = now;
  };
  const timer = setInterval(sample, pollTimeMs);

  try {
    await callback();
  } finally {
    clearInterval(timer);
  }
  sample();

  expect(responsiveTimeMs).toBeGreaterThanOrEqual(expectedResponsiveTimeMs);
}

/**
 * Asserts that the event loop is blocked from doing other work for the
 * entire duration of `callback`'s returned promise, by checking that a timer
 * sampled every `pollTimeMs` never gets a chance to fire before `callback`
 * settles. The operation must also last at least `pollTimeMs`: one that ends
 * sooner never gave the timer its chance, so it proves nothing.
 *
 * @param pollTimeMs - how often, in milliseconds, a responsive event loop
 *   would let the sampling timer fire.
 * @param callback - the operation to run and await while sampling.
 */
export async function expectEventLoopToBeBlockedDuring(
  pollTimeMs: number,
  callback: () => Promise<unknown>,
) {
  let timerWasRun = false;
  const timer = setInterval(() => (timerWasRun = true), pollTimeMs);
  const startedAt = performance.now();

  try {
    await callback();
  } finally {
    clearInterval(timer);
  }
  const elapsedMs = performance.now() - startedAt;

  expect(timerWasRun).toBe(false);
  expect(elapsedMs).toBeGreaterThanOrEqual(pollTimeMs);
}

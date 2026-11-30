import { onTestFinished } from 'vitest';
import type { ActiveSession } from '../activeSession';
import { reportedSerialOf, reportSessionClosed } from './sessionGateClient';

// Gems are told apart by their login's serial number, which GemStone never gives
// another login, not by session number, which the next login gets once the gem
// has gone: a test that goes by number can check, or end, another test's session.

/** Smalltalk answering whether the login with serial number `serial` is still on the stone ('true' or 'false'); needs SessionAccess. */
function stillOnStoneCode(serial: string): string {
  return `(((System descriptionOfSessionSerialNum: ${serial}) at: 10) > 0) printString`;
}

/** Whether the login with serial number `serial` is still on the stone, asked from `admin`. */
function stillOnStone(admin: ActiveSession, serial: string): boolean {
  return admin.executeAndFetchString(stillOnStoneCode(serial)) === 'true';
}

/** The stone's own description of the login with serial number `serial`, for a failure or warning about it. */
function describeLogin(admin: ActiveSession, serial: string): string {
  try {
    return admin.executeAndFetchString(
      `(System descriptionOfSessionSerialNum: ${serial}) printString`,
    );
  } catch (error) {
    // The caller's own message is the signal; a failed read of the description must not replace it.
    return `unavailable (${error instanceof Error ? error.message : String(error)})`;
  }
}

// A gem that takes longer than this to leave is reported even when it makes the deadline, so a
// near miss shows up in the CI log of a passing run too.
const SLOW_LEAVE_MS = 2_000;

/**
 * Polls from `admin` until the login with serial number `serial` is off the stone; past `ms` it
 * throws with the stone's own description of that login, read after the last check so it may differ from it.
 * A login that leaves after more than 2 s is logged with how long it took, measured from this call.
 */
export async function waitUntilOffTheStone(
  admin: ActiveSession,
  serial: string,
  ms: number,
): Promise<void> {
  const startedAt = Date.now();
  const deadline = startedAt + ms;
  while (stillOnStone(admin, serial)) {
    if (Date.now() >= deadline) {
      throw new Error(
        `Login ${serial} had not left the stone after ${ms} ms; it now reads: ${describeLogin(admin, serial)}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const tookMs = Date.now() - startedAt;
  if (tookMs > SLOW_LEAVE_MS) {
    console.warn(`Login ${serial} took ${tookMs} ms to leave the stone.`);
  }
}

/**
 * Waits until `ms` have passed since `loggedInAt`, or not at all if they already have. A gem
 * stopped or logged out within moments of logging in sometimes misses it and stays on the stone
 * (#852, #963), so tests that end a gem right after its login wait for this first.
 */
export async function waitUntilSinceLogin(loggedInAt: number, ms: number): Promise<void> {
  const left = loggedInAt + ms - Date.now();
  if (left > 0) await new Promise((resolve) => setTimeout(resolve, left));
}

// The GemStone 3.6.2 stone now and then drops a stopSession: (about 1 in 600 gems
// in CI): the gem stays, idle, until it is sent again, which then ends it within a
// second. Healthy gems leave within about 1 s.
const RESEND_STOP_AFTER_MS = 2_000;

/** End `own`'s gem when the test finishes, if it is still on the stone, from `admin`. `own` must have been reported to the session gate. */
export function endGemAfterTest(admin: () => ActiveSession, own: ActiveSession): void {
  const serial = reportedSerialOf(own);
  const stop = () =>
    admin().executeAndFetchString(
      `| now | now := (System descriptionOfSessionSerialNum: ${serial}) at: 10. ` +
        `now > 0 ifTrue: [System stopSession: now]. 'ok'`,
    );
  onTestFinished(async () => {
    stop();
    reportSessionClosed(serial);
    // Waits for the gem to leave, so the next test starts without it holding a slot.
    const deadline = Date.now() + 10_000;
    let resendAt = Date.now() + RESEND_STOP_AFTER_MS;
    let resent = false;
    let onStone = stillOnStone(admin(), serial);
    while (onStone && Date.now() < deadline) {
      if (Date.now() >= resendAt) {
        stop();
        resendAt = Date.now() + RESEND_STOP_AFTER_MS;
        if (!resent) {
          // Once per gem, so the count of these lines is the count of gems still there
          // after 2 s; nearly all are dropped stops, but a gem can just be slow to leave.
          // The test passes, so this line is the only sign; see the #983 marker in
          // sunitRunNb.integration.test.ts for why it goes to stdout.
          const annotation = process.env.GITHUB_ACTIONS ? '::warning title=Absorbed flake::' : '';
          process.stdout.write(
            `${annotation}[absorbed flake #1002] login ${serial} was still on the stone ${RESEND_STOP_AFTER_MS} ms after it was stopped, possibly a dropped stop; stopped it again\n`,
          );
        }
        resent = true;
      }
      await new Promise((r) => setTimeout(r, 25));
      onStone = stillOnStone(admin(), serial);
    }
    if (onStone) {
      console.warn(
        `Login ${serial} was still on the stone 10000 ms after its test ended it, so it may still hold a session; it reads: ${describeLogin(admin(), serial)}`,
      );
    }
    // vitest's default hookTimeout (10 s) starts earlier and would end this hook before the deadline above.
  }, 15_000);
}

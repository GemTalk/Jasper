// A test file's side of the session gate (see sessionGate.globalSetup.ts).
import { readFileSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { inject } from 'vitest';
import type { ActiveSession } from '../activeSession';
import { GciLibrary } from '../gciLibrary';
import { LOGIN_SERIAL_CODE } from './sessionGateLedger';
import { LOGIN_ERRORS } from '../loginFailureMessage';
import { GCI_ERR_OP_IN_PROGRESS } from '../gciConstants';

declare module 'vitest' {
  export interface ProvidedContext {
    sessionGateSocket: string;
    sessionGateLook: string;
    sessionGateWaitLimitMs: number;
  }
}

/** Sends `message` to the gate and resolves with its one-line reply. */
function request<T>(socket: Socket, message: object): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let buffer = '';
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString();
      const nl = buffer.indexOf('\n');
      if (nl < 0) return;
      socket.off('data', onData);
      resolve(JSON.parse(buffer.slice(0, nl)) as T);
    };
    socket.on('data', onData);
    socket.once('error', reject);
    socket.write(JSON.stringify(message) + '\n');
  });
}

// One per useIntegrationTest call that is running; nested describes can hold several.
const held: Socket[] = [];

export type Booking = {
  n: number;
  /** Each reported login serial still on the stone, as far as the watcher has shown, and when it was reported. */
  mine: Map<string, number>;
  closed: Set<string>;
};
const bookings = new WeakMap<Socket, Booking>();

/** Waits until the stone has room for `n` sessions, then holds them until {@link releaseSessions}. */
export async function acquireSessions(file: string, n: number): Promise<Socket | undefined> {
  const path = inject('sessionGateSocket');
  if (!path) return undefined;
  const socket = createConnection(path);
  const answer = await request<{ granted?: boolean; error?: string }>(socket, {
    op: 'acquire',
    file,
    n,
    pid: process.pid,
  });
  if (answer.error) {
    socket.destroy();
    throw new Error(`Session gate: ${answer.error}`);
  }
  held.push(socket);
  bookings.set(socket, { n, mine: new Map(), closed: new Set() });
  return socket;
}

const ROOM_WAIT_LIMIT_MS = 10_000;

/** A look at the stone: when it began (`Date.now()`), and the login serials it saw. */
export type Look = { at: number; serials: string[] };

/** The watcher's latest look, as the gate publishes it; undefined while the file is missing. */
function latestLook(path: string): Look | undefined {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Look;
  } catch {
    return undefined;
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Waits until this file can log in one more session without going over its
 * booking. A gem stays on the stone for a moment after its logout returns, and
 * the stone counts it until it leaves, so logging in again at once holds one
 * more session than the file booked, after the gate has handed the rest to other
 * files: the stone can then refuse whichever login comes next. Synchronous,
 * because tests log out and back in within a synchronous test body. It waits
 * only for gems still leaving; one still logged in won't leave by waiting.
 */
export function waitForRoomToLogIn(socket = held.at(-1)): void {
  const booking = socket && bookings.get(socket);
  const lookPath = inject('sessionGateLook');
  if (!booking || !lookPath) return;
  const deadline = Date.now() + ROOM_WAIT_LIMIT_MS;
  while (!roomToLogIn(booking, latestLook(lookPath))) {
    if (Date.now() >= deadline) {
      console.warn(
        `Session gate: logged-out login(s) ${[...booking.closed].join(', ')} were still on the stone ${ROOM_WAIT_LIMIT_MS} ms later; logging in anyway, over this file's booking of ${booking.n}.`,
      );
      return;
    }
    sleepSync(10);
  }
}

/**
 * Whether `booking` has room for one more login, forgetting each of its gems
 * that `look` shows has left. Only a look begun after a serial was reported
 * can show that: an earlier one may predate the login.
 */
export function roomToLogIn(booking: Booking, look: Look | undefined): boolean {
  if (look) {
    const listed = new Set(look.serials);
    for (const [serial, reportedAt] of booking.mine) {
      if (look.at > reportedAt && !listed.has(serial)) {
        booking.mine.delete(serial);
        booking.closed.delete(serial);
      }
    }
  }
  return booking.mine.size < booking.n || booking.closed.size === 0;
}

/**
 * Tells the gate that a session with login serial `serial` belongs to this file,
 * and when, by this worker's clock: the message can reach the gate late.
 */
export function reportSession(serial: string | bigint, socket = held.at(-1)): void {
  const key = String(serial);
  if (!socket || announced.has(key)) return;
  announced.add(key);
  bookings.get(socket)?.mine.set(key, Date.now());
  socket.write(JSON.stringify({ op: 'opened', serial: key, at: Date.now() }) + '\n');
}

/** Each login serial already reported: a repeat would move the time the gate has for it, and so when this file forgets it. */
const announced = new Set<string>();

/**
 * Tells the gate the session with login serial `serial` has logged out, or its
 * gem was ended. Its gem may linger on the stone a moment longer, and counts
 * against this file's booking until it leaves (see {@link waitForRoomToLogIn}).
 */
export function reportSessionClosed(serial: string | bigint, socket = held.at(-1)): void {
  const booking = socket && bookings.get(socket);
  if (booking) noteLoggedOut(booking, String(serial));
  socket?.write(JSON.stringify({ op: 'closed', serial: String(serial) }) + '\n');
}

/**
 * Adds `serial` to the gems `booking` waits on, unless a look has already shown
 * it gone: added then, nothing would ever take it off again.
 */
export function noteLoggedOut(booking: Booking, serial: string): void {
  if (booking.mine.has(serial)) booking.closed.add(serial);
}

/**
 * Tells the gate a login begun at `startedAt` (`Date.now()`) failed with
 * `error`. A login the stone refuses (see {@link deniedByStone}), such as one
 * with a wrong password, still uses up a login serial, which the gate would
 * otherwise read as a login it never saw. The serial is used when the login
 * begins, and the refusal can take seconds to come back, so the gate needs both
 * ends. Any other failure uses no serial; the gate only lists it if it blames
 * this file.
 */
export function reportFailedLogin(startedAt: number, error: unknown, socket = held.at(-1)): void {
  const { number, message } = (error ?? {}) as { number?: unknown; message?: unknown };
  socket?.write(
    JSON.stringify({
      op: 'loginFailed',
      denied: deniedByStone(error),
      startedAt,
      failedAt: Date.now(),
      number: typeof number === 'number' ? number : undefined,
      message: typeof message === 'string' ? message : String(error),
    }) + '\n',
  );
}

const { GS_ERR_LOGIN_DENIAL } = LOGIN_ERRORS;

/**
 * Whether `error` is the stone refusing a login, a wrong user or password,
 * which uses up a login serial. A login that never reached the stone, to an
 * unknown stone or NetLDI, uses none, nor does an error thrown before or after
 * the GCI login call itself.
 */
export function deniedByStone(error: unknown): boolean {
  return (error as { number?: unknown } | undefined)?.number === GS_ERR_LOGIN_DENIAL;
}

/** A logged-in session the gate was told about, and the booking it was reported to. */
type Reported = { serial: string; socket: Socket };
const reported = new Map<unknown, Reported>();
/** Non-blocking logins still under way: when each began, and the booking it was made for. */
type Pending = { startedAt: number; socket: Socket };
const loggingIn = new Map<unknown, Pending>();
let bookingOverride: Socket | undefined;

function currentBooking(): Socket | undefined {
  return bookingOverride ?? held.at(-1);
}

/**
 * Runs `login` with every GCI login it makes reported to `socket`'s booking,
 * not the innermost one held: a suite's own logins belong to its own booking,
 * even while a nested describe holds another.
 */
export function loggingInFor<T>(socket: Socket | undefined, login: () => T): T {
  const outer = bookingOverride;
  bookingOverride = socket;
  try {
    return login();
  } finally {
    bookingOverride = outer;
  }
}

/**
 * The login serial `own` was reported to the gate with, without asking the
 * stone again. Ask before logging it out: a logged-out session has no handle
 * to look it up by.
 */
export function reportedSerialOf(own: ActiveSession): string {
  if (own.isLoggedOut()) {
    throw new Error("Session gate: ask for a session's serial before logging it out");
  }
  const serial = reported.get(own['handle']())?.serial;
  if (serial === undefined) {
    throw new Error(
      'Session gate: this session was never reported; it logged in while this file held no booking',
    );
  }
  return serial;
}

/**
 * Tells the gate about each non-blocking login made for `socket`'s booking that
 * never finished, such as one whose test timed out while polling it: a login
 * the stone refuses uses up a serial whether or not anyone polls for the answer.
 */
export function reportUnfinishedLogins(socket: Socket): void {
  for (const [session, pending] of loggingIn) {
    if (pending.socket !== socket) continue;
    loggingIn.delete(session);
    reportFailedLogin(pending.startedAt, new Error('a non-blocking login never finished'), socket);
  }
}

/**
 * The GCI library calls that log a session in or out, and the one that reads
 * its login serial. Named here so a rename fails to compile.
 */
export type GciLoginCalls = Pick<
  GciLibrary,
  | 'GciTsLogin'
  | 'GciTsLogin_'
  | 'GciTsNbLogin'
  | 'GciTsNbLogin_'
  | 'GciTsNbLoginFinished'
  | 'GciTsLogout'
  | 'GciTsNbLogout'
  | 'executeAndFetchInteger'
>;

/**
 * Reports to the session gate every login and logout made through `gci`, the
 * GCI library's prototype in a test run, whoever makes it: a test, the harness,
 * or app code the test calls. Each login waits first for room in the booking,
 * and notes when it began, because a login the stone refuses uses up a serial
 * then. Does nothing while this file holds no booking. `waitForRoom` is a
 * parameter only so a test can see when it runs.
 */
export function reportLoginsThrough(
  gci: GciLoginCalls,
  waitForRoom: (socket: Socket) => void = waitForRoomToLogIn,
): void {
  type Login<R> = (this: GciLoginCalls, ...args: never[]) => R;
  type Logout = GciLoginCalls['GciTsLogout'];
  const { GciTsNbLoginFinished, GciTsNbLogout } = gci;

  // A serial that can't be read leaves a session the caller never gets back to
  // log out, so it is logged out here, and the login fails.
  function reportOpened(lib: GciLoginCalls, session: unknown, { startedAt, socket }: Pending) {
    let serial: string;
    try {
      serial = String(lib.executeAndFetchInteger(session, LOGIN_SERIAL_CODE));
    } catch (error) {
      GciTsNbLogout.call(lib, session);
      reportFailedLogin(startedAt, error, socket);
      throw error;
    }
    reported.set(session, { serial, socket });
    reportSession(serial, socket);
  }

  const blocking = <F>(login: F): F => {
    const call = login as Login<{ session: unknown; err: unknown }>;
    return function (this: GciLoginCalls, ...args: never[]) {
      const socket = currentBooking();
      if (!socket) return call.apply(this, args);
      waitForRoom(socket);
      const startedAt = Date.now();
      const result = call.apply(this, args);
      if (result.session) reportOpened(this, result.session, { startedAt, socket });
      else reportFailedLogin(startedAt, result.err, socket);
      return result;
    } as F;
  };

  const nonBlocking = <F>(login: F): F => {
    const call = login as Login<{ session: unknown }>;
    return function (this: GciLoginCalls, ...args: never[]) {
      const socket = currentBooking();
      if (!socket) return call.apply(this, args);
      waitForRoom(socket);
      const startedAt = Date.now();
      const result = call.apply(this, args);
      if (result.session) loggingIn.set(result.session, { startedAt, socket });
      else reportFailedLogin(startedAt, new Error('a non-blocking login did not start'), socket);
      return result;
    } as F;
  };

  // Freed as GciLibrary.logout counts it, except a failure with no error
  // number: on 3.7.6 that can be a refusal (GemStone bug 52223), which leaves
  // the gem logged in, so the watcher's next look settles it instead.
  const logout = (call: Logout): Logout =>
    function (this: GciLoginCalls, session: unknown) {
      const result = call.call(this, session);
      const { number } = result.err ?? {};
      const freed = result.success || (number !== GCI_ERR_OP_IN_PROGRESS && !!number);
      if (!freed) return result;
      const pending = loggingIn.get(session);
      if (pending) {
        loggingIn.delete(session);
        reportFailedLogin(
          pending.startedAt,
          new Error('a non-blocking login was logged out before it finished'),
          pending.socket,
        );
      }
      const own = reported.get(session);
      if (own) {
        reported.delete(session);
        reportSessionClosed(own.serial, own.socket);
      }
      return result;
    };

  gci.GciTsLogin = blocking(gci.GciTsLogin);
  gci.GciTsLogin_ = blocking(gci.GciTsLogin_);
  gci.GciTsNbLogin = nonBlocking(gci.GciTsNbLogin);
  gci.GciTsNbLogin_ = nonBlocking(gci.GciTsNbLogin_);
  gci.GciTsNbLoginFinished = function (this: GciLoginCalls, session: unknown) {
    const result = GciTsNbLoginFinished.call(this, session);
    const pending = loggingIn.get(session);
    if (pending && result.result !== 0) {
      loggingIn.delete(session);
      if (result.result === 1) reportOpened(this, session, pending);
      else reportFailedLogin(pending.startedAt, result.err, pending.socket);
    }
    return result;
  };
  gci.GciTsLogout = logout(gci.GciTsLogout);
  gci.GciTsNbLogout = logout(gci.GciTsNbLogout);
}

reportLoginsThrough(GciLibrary.prototype);

const testsStarted: { name: string; at: number }[] = [];

/** Notes when each test starts, so an unreported login can be traced to its test. */
export function noteTestStarted(name: string): void {
  testsStarted.push({ name, at: Date.now() });
}

function testRunningAt(time: number): string {
  return testsStarted.findLast((t) => t.at <= time)?.name ?? "the file's beforeAll";
}

type GateVerdict = {
  error?: string;
  unreported: { serial: string; firstSeen: number }[];
  /** What the gate knew of this file's logins, when it blames it for any. */
  loginsAround?: string[];
  overBudget?: { booked: number; seen: number };
};

/**
 * Throws if this file broke the gate's rules: its worker logged in a session
 * the gate was never told about (the watcher saw it on the stone, but no
 * `reportSession` named it; a login made by app code the test called counts
 * too), or it had more sessions logged in at once than it booked.
 */
export async function assertBookingKept(socket: Socket | undefined): Promise<void> {
  if (!socket) return;
  reportUnfinishedLogins(socket);
  const answer = await request<GateVerdict>(socket, { op: 'check' });
  if (answer.error) throw new Error(`Session gate: ${answer.error}`);
  const problems: string[] = [];
  if (answer.unreported.length > 0) {
    const where = answer.unreported
      .map((u) => `login serial ${u.serial}, first seen during "${testRunningAt(u.firstSeen)}"`)
      .join('; ');
    problems.push(
      `this file logged in ${answer.unreported.length} session(s) it never reported: ${where}. ` +
        `The gate can't count a session it doesn't know is yours, so it may give that slot to another file, ` +
        `whose login the stone then refuses. Every login through the GCI library is reported for you ` +
        `(reportLoginsThrough in sessionGateClient.ts); a gem started any other way, such as a fork, ` +
        `has to be reported with reportSession.` +
        (answer.loginsAround?.length
          ? `\nWhat the gate knew of the logins from this test worker (seconds into the run):\n${answer.loginsAround.map((l) => `  ${l}`).join('\n')}`
          : ''),
    );
  }
  if (answer.overBudget) {
    const { booked, seen } = answer.overBudget;
    problems.push(
      `this file had ${seen} sessions logged in at once, but booked ${booked}. ` +
        `Book ${seen}: pass { sessions: ${seen} } to the useIntegrationTest call that holds them.`,
    );
  }
  if (problems.length > 0) throw new Error(`Session gate: ${problems.join(' Also, ')}`);
}

/**
 * `from.transientLogin(login)`. The GCI library reports the login to the gate
 * (see {@link reportLoginsThrough}); this is the one place lint lets a test call
 * transientLogin.
 */
export function reportedTransientLogin(
  from: ActiveSession,
  login = from.login,
): ReturnType<ActiveSession['transientLogin']> {
  // eslint-disable-next-line no-restricted-syntax -- the one place a test's transientLogin is allowed
  return from.transientLogin(login);
}

/** Gives the file's sessions back; the gate frees them once their gems have left the stone. */
export function releaseSessions(socket: Socket | undefined): void {
  if (!socket) return;
  const i = held.indexOf(socket);
  if (i >= 0) held.splice(i, 1);
  socket.end();
}

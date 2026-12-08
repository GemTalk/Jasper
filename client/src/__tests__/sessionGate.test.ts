import { describe, it, expect, beforeEach, afterEach, inject, vi } from 'vitest';
import { createConnection, type Socket } from 'node:net';
import type { ActiveSession } from '../activeSession';
import type { GciError } from '../gciLibrary';
import setup, {
  gateSocketPath,
  startGate,
  type StartWatcher,
  type Watcher,
} from './sessionGate.globalSetup';
import {
  assertBookingKept,
  deniedByStone,
  loggingInFor,
  noteLoggedOut,
  reportedSerialOf,
  reportLoginsThrough,
  reportSession,
  reportUnfinishedLogins,
  roomToLogIn,
  type Booking,
  type GciLoginCalls,
} from './sessionGateClient';

// The gate's sockets with a stand-in watcher, driven by hand: no stone needed.
describe('the session gate', () => {
  let socketPath: string;
  let look: (sessions: Map<string, number>) => void;
  let fail: (error: unknown) => void;
  let watcher: Partial<Watcher>;
  let watchersStarted: number;
  let teardown: (() => Promise<void>) | undefined;
  const files: Socket[] = [];

  const startWatcher: StartWatcher = (onSample, onFail) => {
    watchersStarted++;
    look = onSample;
    fail = onFail;
    onSample(new Map());
    return {
      serial: 1,
      sessionLimit: 2,
      lookMs: [],
      stop: () => {},
      freshLoginSerial: () => 2,
      ...watcher,
    };
  };

  const start = async (overrides: Partial<Watcher> = {}, waitLimitMs = 60_000) => {
    watcher = overrides;
    teardown = await startGate(socketPath, startWatcher, { waitLimitMs });
  };

  const connect = async (): Promise<Socket> => {
    const socket = createConnection(socketPath);
    await new Promise((resolve) => socket.once('connect', resolve));
    files.push(socket);
    return socket;
  };

  const nextAnswer = (socket: Socket) =>
    new Promise<Record<string, unknown>>((resolve) =>
      socket.once('data', (chunk) => resolve(JSON.parse(chunk.toString().split('\n')[0]))),
    );

  const send = (socket: Socket, msg: object) => socket.write(JSON.stringify(msg) + '\n');

  const ask = async (n: number): Promise<{ socket: Socket; answer: Record<string, unknown> }> => {
    const socket = await connect();
    const answer = nextAnswer(socket);
    send(socket, { op: 'acquire', file: 'a.test.ts', pid: process.pid, n });
    return { socket, answer: await answer };
  };

  const booked = async (n = 1): Promise<Socket> => (await ask(n)).socket;

  /** Every answer the gate sends `socket`, in order. */
  const answersOf = (socket: Socket): Record<string, unknown>[] => {
    const answers: Record<string, unknown>[] = [];
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      for (let nl; (nl = buffer.indexOf('\n')) >= 0; buffer = buffer.slice(nl + 1)) {
        answers.push(JSON.parse(buffer.slice(0, nl)));
      }
    });
    return answers;
  };

  // Refused at once without touching the bookings, so its answer proves that
  // every message sent before it on the same socket has arrived.
  const overLimit = { op: 'acquire', file: 'a.test.ts', pid: process.pid, n: 99 };
  const overLimitAnswer = { error: expect.stringContaining('declares 99 stone sessions') };

  beforeEach(() => {
    socketPath = gateSocketPath(`jasper-gate-test-${process.pid}-${Date.now()}`);
    watchersStarted = 0;
    teardown = undefined;
  });

  afterEach(async () => {
    for (const socket of files.splice(0)) socket.destroy();
    await teardown?.().catch(() => {});
  });

  describe('starting', () => {
    it("gives tests the stone's session limit, less the watcher's own session", async () => {
      await start({ sessionLimit: 4 });

      const { answer } = await ask(4);

      expect(answer).toEqual({
        error: 'a.test.ts declares 4 stone sessions; only 3 are available to tests',
      });
    });

    it('does not log in to the stone until a file books', async () => {
      await start();

      await connect();

      expect(watchersStarted).toBe(0);
    });

    it('logs in to the stone once, for the first file that books', async () => {
      await start({ sessionLimit: 3 });

      await ask(1);
      await ask(1);

      expect(watchersStarted).toBe(1);
    });

    it('ends a run no file booked in without logging in to the stone', async () => {
      await start();

      const ending = teardown!();

      await expect(ending).resolves.toBeUndefined();
      expect(watchersStarted).toBe(0);
    });

    describe('when its watcher cannot log in', () => {
      beforeEach(async () => {
        teardown = await startGate(
          socketPath,
          () => {
            watchersStarted++;
            throw new Error('no such stone');
          },
          { waitLimitMs: 60_000 },
        );
      });

      it('refuses the booking, saying why', async () => {
        const { answer } = await ask(1);

        expect(answer).toEqual({
          error: expect.stringMatching(/could not start the session that watches.*no such stone/),
        });
      });

      it('does not try to log in again for a later booking', async () => {
        await ask(1);

        const { answer } = await ask(1);

        expect(watchersStarted).toBe(1);
        expect(answer).toEqual({ error: expect.stringMatching(/could not start/) });
      });

      it('fails the run at teardown', async () => {
        (await ask(1)).socket.destroy();

        const ending = teardown!();

        await expect(ending).rejects.toThrow(/session gate: could not start.*no such stone/);
      });
    });
  });

  describe('when the stone is full', () => {
    // sessionLimit 2 leaves 1 for tests, once the watcher has its own.
    // Wrapped, so awaiting the connection doesn't also await the answer.
    const waitingFor = async (file: string) => {
      const waiting = await connect();
      const answer = nextAnswer(waiting);
      send(waiting, { op: 'acquire', file, pid: process.pid, n: 1 });
      return { answer };
    };

    it('gives a file that is waiting the slots of a test worker that went away', async () => {
      await start();
      const holder = await booked(1);
      const waiting = await connect();
      const answers = answersOf(waiting);
      send(waiting, { op: 'acquire', file: 'b.test.ts', pid: process.pid, n: 1 });
      send(waiting, overLimit);
      await vi.waitFor(() => expect(answers).toHaveLength(1));

      holder.destroy();

      await vi.waitFor(() => expect(answers).toHaveLength(2));
      expect(answers).toEqual([overLimitAnswer, { granted: true }]);
    });

    it('tells a file that waited too long how many slots are taken and which files hold them', async () => {
      await start({}, 50);
      await booked(1);

      const { answer } = await waitingFor('b.test.ts');

      expect(await answer).toEqual({
        error: 'waited 0.05 s for 1 stone session(s); 1 of 1 taken, held by a.test.ts (1)',
      });
    });
  });

  it("answers a file's end-of-file check only after its next look at the stone", async () => {
    await start({ sessionLimit: 3 });
    const file = await booked();
    const answers = answersOf(file);

    send(file, { op: 'check' });
    send(file, overLimit);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    look(new Map());
    await vi.waitFor(() => expect(answers).toHaveLength(2));

    expect(answers).toEqual([overLimitAnswer, { unreported: [], loginsAround: [] }]);
  });

  describe("its wait limit, from vitest's config", () => {
    it('is given to test files from the root of the config, which every project inherits', () => {
      const limit = inject('sessionGateWaitLimitMs');

      expect(limit).toBeGreaterThan(0);
    });

    it.each([
      ['left out', undefined],
      ['not a number', '60000'],
      ['zero', 0],
      ['negative', -1],
      ['not whole', 1.5],
    ])('stops the run before any file books when it is %s', async (_, limit) => {
      const project = {
        viteConfig: { env: {} },
        provide: () => {},
        getProvidedContext: () => ({ sessionGateWaitLimitMs: limit }),
      };

      const starting = setup(project);

      await expect(starting).rejects.toThrow(/sessionGateWaitLimitMs as .*expected a whole number/);
    });
  });

  it('drops a file that sends a message it cannot read', async () => {
    await start();
    const file = await connect();
    const closed = new Promise((resolve) => file.once('close', resolve));

    file.write('not json\n');

    await expect(closed).resolves.toBeDefined();
  });

  it('fails the run on a login it never saw, naming the known serials either side', async () => {
    await start({ freshLoginSerial: () => 4 });
    const file = await booked();
    send(file, { op: 'opened', serial: '2' });
    look(new Map([['2', process.pid]]));
    file.destroy();

    const ending = teardown!();

    await expect(ending).rejects.toThrow(
      /login serial 3: between 2 \(seen .* into the run\) and 4 \(run edge .* into the run\), while .* ran\. Refusals reported near it: none\./,
    );
  });

  it("tells a file it blames what it knew of the file's logins, the failures it reported included", async () => {
    await start();
    const file = await booked();
    const onStone = new Map([['5', process.pid]]);
    send(file, {
      op: 'loginFailed',
      denied: false,
      startedAt: Date.now(),
      failedAt: Date.now(),
      number: 4100,
      message: 'no NetLDI',
    });
    look(onStone);
    let answer: Record<string, unknown> | undefined;
    void nextAnswer(file).then((a) => (answer = a));

    send(file, { op: 'check' });
    // The gate answers a check after its next look, which has to follow the check's arrival.
    await vi.waitFor(() => {
      look(onStone);
      expect(answer).toBeDefined();
    });

    expect(answer).toMatchObject({
      unreported: [{ serial: '5' }],
      loginsAround: expect.arrayContaining([
        expect.stringContaining('error 4100: no NetLDI; not refused by the stone'),
        expect.stringMatching(/^login serial 5: seen .* from this test worker, blamed$/),
      ]),
    });
  });

  describe('when its watcher fails', () => {
    let file: Socket;

    beforeEach(async () => {
      await start();
      file = await booked();
    });

    it('answers the check of a file holding a booking with the failure', async () => {
      const answer = nextAnswer(file);
      send(file, { op: 'check' });

      fail(new Error('Your session has been forcibly terminated'));

      expect(await answer).toEqual({
        error: expect.stringMatching(/session watching the test stone failed.*forcibly terminated/),
      });
    });

    it('fails the end-of-file check of a file holding a booking', async () => {
      fail(new Error('Your session has been forcibly terminated'));

      const check = assertBookingKept(file);

      await expect(check).rejects.toThrow(
        /Session gate: the session watching the test stone failed/,
      );
    });

    it('gives a file still waiting for room the failure', async () => {
      const waiting = await connect();
      const answer = nextAnswer(waiting);
      send(waiting, { op: 'acquire', file: 'b.test.ts', pid: process.pid, n: 1 });

      fail(new Error('stone stopped'));

      expect(await answer).toEqual({ error: expect.stringMatching(/stone stopped/) });
    });

    it('refuses a booking asked for after the failure', async () => {
      fail(new Error('stone stopped'));

      const { answer } = await ask(1);

      expect(answer).toEqual({ error: expect.stringMatching(/stone stopped/) });
    });

    it('fails the run at teardown', async () => {
      fail(new Error('stone stopped'));
      file.destroy();

      const ending = teardown!();

      await expect(ending).rejects.toThrow(/session gate: .*stone stopped/);
    });

    it('ends a run whose watcher kept looking without failing it', async () => {
      look(new Map());
      file.destroy();

      const ending = teardown!();

      await expect(ending).resolves.toBeUndefined();
    });
  });
});

describe("a test file's side of the session gate", () => {
  it('counts a wrong user or password as refused by the stone', () => {
    const denied = deniedByStone({ number: 4051 });

    expect(denied).toBe(true);
  });

  it.each([
    ['an unknown stone', { number: 4065 }],
    ['an unknown NetLDI', { number: 4147 }],
    ['an error with no GemStone number', new Error('single session only')],
    ['no error at all', undefined],
  ])('does not count %s as refused by the stone', (_, error) => {
    const denied = deniedByStone(error);

    expect(denied).toBe(false);
  });

  // A stand-in GCI library and gate socket: no stone needed.
  describe('reporting GCI logins', () => {
    const REFUSED = {
      number: 4051,
      message: 'the userId/password combination is invalid',
    } as GciError;
    const NO_ERROR = { number: 0 } as GciError;

    // Serials go on rising from test to test: a serial is reported once per file.
    let nextSerial = 40;
    let firstSerial: string;
    let gci: GciLoginCalls;
    let loginAnswer: { session: unknown; err: GciError };
    let finishedAnswer: number;
    let logoutSucceeds: boolean;
    let logoutError: GciError;
    let serialUnreadable: boolean;
    let loginTakesMs: number;
    let calls: string[];

    const fakeGate = () => {
      const sent: Record<string, unknown>[] = [];
      const socket = {
        write: (line: string) => sent.push(JSON.parse(line) as Record<string, unknown>),
      } as unknown as Socket;
      return { socket, sent };
    };

    const login = () => {
      calls.push('log in');
      vi.advanceTimersByTime(loginTakesMs);
      return { ...loginAnswer, executedSessionInit: false };
    };

    const startLogin = () => {
      calls.push('log in');
      return { session: loginAnswer.session, loginPollSocket: 0 };
    };

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: 1_000 });
      firstSerial = String(nextSerial);
      loginAnswer = { session: {}, err: NO_ERROR };
      finishedAnswer = 1;
      logoutSucceeds = true;
      logoutError = NO_ERROR;
      serialUnreadable = false;
      loginTakesMs = 0;
      const serials = new Map<unknown, bigint>();
      const serialOf = (session: unknown) => {
        if (!serials.has(session)) serials.set(session, BigInt(nextSerial++));
        return serials.get(session)!;
      };
      gci = {
        GciTsLogin: login,
        GciTsLogin_: login,
        GciTsNbLogin: startLogin,
        GciTsNbLogin_: startLogin,
        GciTsNbLoginFinished: () => {
          vi.advanceTimersByTime(loginTakesMs);
          return { result: finishedAnswer, executedSessionInit: false, err: loginAnswer.err };
        },
        GciTsLogout: () => ({ success: logoutSucceeds, err: logoutError }),
        GciTsNbLogout: () => {
          calls.push('log out');
          return { success: logoutSucceeds, err: logoutError };
        },
        executeAndFetchInteger: (session: unknown) => {
          if (serialUnreadable) throw new Error('the session halted at login');
          calls.push('ask its serial');
          return serialOf(session);
        },
      };
      calls = [];
      reportLoginsThrough(gci, () => calls.push('wait for room'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    // The raw logins below reach only the stand-in library, never a stone, so there is no session to arm.
    const blockingLogin = () =>
      // eslint-disable-next-line no-restricted-syntax -- a stand-in library; see above
      gci.GciTsLogin(null, null, null, false, null, 'user', 'password', 0, 0).session;

    const nonBlockingLogin = () =>
      // eslint-disable-next-line no-restricted-syntax -- a stand-in library; see above
      gci.GciTsNbLogin(null, null, null, false, null, 'user', 'password', 0, 0).session;

    // eslint-disable-next-line no-restricted-syntax -- a stand-in library; see above
    const finish = (session: unknown) => gci.GciTsNbLoginFinished(session);

    it('reports a login, with its login serial, to the booking it was made for', () => {
      const { socket, sent } = fakeGate();

      loggingInFor(socket, blockingLogin);

      expect(sent).toEqual([{ op: 'opened', serial: firstSerial, at: 1_000 }]);
    });

    it('reports a refused login with the time it began, not the time the refusal came back', () => {
      const { socket, sent } = fakeGate();
      loginAnswer = { session: null, err: REFUSED };
      loginTakesMs = 3_000;

      loggingInFor(socket, blockingLogin);

      expect(sent).toEqual([
        expect.objectContaining({
          op: 'loginFailed',
          denied: true,
          startedAt: 1_000,
          failedAt: 4_000,
        }),
      ]);
    });

    it('reports a non-blocking login only once it has finished', () => {
      const { socket, sent } = fakeGate();
      const session = loggingInFor(socket, nonBlockingLogin);
      const beforeFinishing = [...sent];

      finish(session);

      expect({ beforeFinishing, sent }).toEqual({
        beforeFinishing: [],
        sent: [{ op: 'opened', serial: firstSerial, at: 1_000 }],
      });
    });

    it('dates a refused non-blocking login from when the login began, not from when it was polled', () => {
      const { socket, sent } = fakeGate();
      loginAnswer = { session: {}, err: REFUSED };
      finishedAnswer = -1;
      const session = loggingInFor(socket, nonBlockingLogin);
      loginTakesMs = 3_000;

      finish(session);

      expect(sent).toEqual([
        expect.objectContaining({
          op: 'loginFailed',
          denied: true,
          startedAt: 1_000,
          failedAt: 4_000,
        }),
      ]);
    });

    it('says nothing while a non-blocking login is still under way', () => {
      const { socket, sent } = fakeGate();
      finishedAnswer = 0;
      const session = loggingInFor(socket, nonBlockingLogin);

      finish(session);

      expect(sent).toEqual([]);
    });

    it.each([
      ['blocking', 'GciTsLogout'],
      ['non-blocking', 'GciTsNbLogout'],
    ] as const)(
      'reports a %s logout GemStone confirms, to the booking the login was reported to',
      (_, call) => {
        const { socket, sent } = fakeGate();
        const session = loggingInFor(socket, blockingLogin);

        gci[call](session);

        expect(sent.at(-1)).toEqual({ op: 'closed', serial: firstSerial });
      },
    );

    it('does not report a logout GemStone did not confirm, whose gem may still be logged in', () => {
      const { socket, sent } = fakeGate();
      const session = loggingInFor(socket, blockingLogin);
      logoutSucceeds = false;

      gci.GciTsNbLogout(session);

      expect(sent.map((m) => m.op)).toEqual(['opened']);
    });

    it('reports a logout once, though the session is logged out twice', () => {
      const { socket, sent } = fakeGate();
      const session = loggingInFor(socket, blockingLogin);

      gci.GciTsNbLogout(session);
      gci.GciTsLogout(session);

      expect(sent.map((m) => m.op)).toEqual(['opened', 'closed']);
    });

    it('neither waits for room nor asks for a serial while the file holds no booking', () => {
      const session = blockingLogin();
      gci.GciTsNbLogout(session);

      expect(calls).toEqual(['log in', 'log out']);
    });

    it('neither waits for room nor asks for a serial for a non-blocking login made while the file holds no booking', () => {
      const session = nonBlockingLogin();
      finish(session);

      expect(calls).toEqual(['log in']);
    });

    it('waits for room in the booking before each login, blocking or not', () => {
      const { socket } = fakeGate();

      loggingInFor(socket, blockingLogin);
      loggingInFor(socket, nonBlockingLogin);

      expect(calls).toEqual([
        'wait for room',
        'log in',
        'ask its serial',
        'wait for room',
        'log in',
      ]);
    });

    it('reports a non-blocking login that never started as failed, but not refused by the stone', () => {
      const { socket, sent } = fakeGate();
      loginAnswer = { session: null, err: NO_ERROR };

      loggingInFor(socket, nonBlockingLogin);

      expect(sent).toEqual([
        expect.objectContaining({
          op: 'loginFailed',
          denied: false,
          startedAt: 1_000,
          message: 'a non-blocking login did not start',
        }),
      ]);
    });

    it.each(['GciTsLogin', 'GciTsLogin_'] as const)('reports a login made through %s', (call) => {
      const { socket, sent } = fakeGate();

      loggingInFor(socket, () => (gci[call] as unknown as () => unknown)());

      expect(sent).toEqual([{ op: 'opened', serial: firstSerial, at: 1_000 }]);
    });

    it.each(['GciTsNbLogin', 'GciTsNbLogin_'] as const)(
      'reports a login made through %s once it finishes',
      (call) => {
        const { socket, sent } = fakeGate();
        const { session } = loggingInFor(socket, () =>
          (gci[call] as unknown as () => { session: unknown })(),
        );

        finish(session);

        expect(sent).toEqual([{ op: 'opened', serial: firstSerial, at: 1_000 }]);
      },
    );

    it('goes back to the outer booking once an inner one is done, even when its login throws', () => {
      const outer = fakeGate();
      const inner = fakeGate();

      loggingInFor(outer.socket, () => {
        try {
          loggingInFor(inner.socket, () => {
            throw new Error('the login failed');
          });
        } catch {
          // The inner login's failure; the outer login below must still go to the outer booking.
        }
        blockingLogin();
      });

      expect({ outer: outer.sent.map((m) => m.op), inner: inner.sent }).toEqual({
        outer: ['opened'],
        inner: [],
      });
    });

    it('sends a login serial to the gate once, though it is reported twice', () => {
      const { socket, sent } = fakeGate();

      const serial = String(nextSerial++);

      reportSession(serial, socket);
      reportSession(serial, socket);

      expect(sent).toEqual([{ op: 'opened', serial, at: 1_000 }]);
    });

    it('logs out a session whose serial cannot be read, and fails its login', () => {
      const { socket, sent } = fakeGate();
      serialUnreadable = true;

      const logIn = () => loggingInFor(socket, blockingLogin);

      expect(logIn).toThrow('the session halted at login');
      expect({ calls, sent: sent.map((m) => m.op) }).toEqual({
        calls: ['wait for room', 'log in', 'log out'],
        sent: ['loginFailed'],
      });
    });

    it.each([
      [
        'counts a failed logout that GemStone says freed the session as a logout',
        4100,
        ['opened', 'closed'],
      ],
      ['does not count a logout refused while a call is in progress', 2203, ['opened']],
      [
        'does not count a failed logout with no error number, which 3.7.6 answers for a refusal',
        0,
        ['opened'],
      ],
    ])('%s', (_, number, ops) => {
      const { socket, sent } = fakeGate();
      const session = loggingInFor(socket, blockingLogin);
      logoutSucceeds = false;
      logoutError = { number, message: 'logout failed' } as GciError;

      gci.GciTsNbLogout(session);

      expect(sent.map((m) => m.op)).toEqual(ops);
    });

    it('reports a non-blocking login logged out before it finished as failed', () => {
      const { socket, sent } = fakeGate();
      finishedAnswer = 0;
      const session = loggingInFor(socket, nonBlockingLogin);
      finish(session);

      gci.GciTsNbLogout(session);

      expect(sent).toEqual([
        expect.objectContaining({
          op: 'loginFailed',
          startedAt: 1_000,
          message: 'a non-blocking login was logged out before it finished',
        }),
      ]);
    });

    it("reports a non-blocking login nobody polled to the end, once its file's booking is checked", () => {
      const { socket, sent } = fakeGate();
      finishedAnswer = 0;
      loggingInFor(socket, nonBlockingLogin);

      reportUnfinishedLogins(socket);
      reportUnfinishedLogins(socket);

      expect(sent).toEqual([
        expect.objectContaining({
          op: 'loginFailed',
          startedAt: 1_000,
          message: 'a non-blocking login never finished',
        }),
      ]);
    });

    it('asks for a serial to be taken before its session logs out', () => {
      const own = {
        isLoggedOut: () => true,
        handle: () => {
          throw new Error('logged out');
        },
      } as unknown as ActiveSession;

      const asking = () => reportedSerialOf(own);

      expect(asking).toThrow("ask for a session's serial before logging it out");
    });

    it('remembers the serial a session was reported with', () => {
      const { socket } = fakeGate();
      const handle = loggingInFor(socket, blockingLogin);
      const own = { isLoggedOut: () => false, handle: () => handle } as unknown as ActiveSession;

      const serial = reportedSerialOf(own);

      expect(serial).toBe(firstSerial);
    });

    it('refuses the serial of a session that was never reported', () => {
      const handle = blockingLogin();
      const own = { isLoggedOut: () => false, handle: () => handle } as unknown as ActiveSession;

      const asking = () => reportedSerialOf(own);

      expect(asking).toThrow('this session was never reported');
    });
  });

  describe('before a login', () => {
    // Booked 2: login 10 still logged in, login 11 logged out, both reported at time 100.
    const fullWithOneLeaving = (): Booking => ({
      n: 2,
      mine: new Map([
        ['10', 100],
        ['11', 100],
      ]),
      closed: new Set(['11']),
    });

    it('waits while a logged-out gem is still on the stone and the booking is full', () => {
      const booking = fullWithOneLeaving();

      const room = roomToLogIn(booking, { at: 200, serials: ['10', '11'] });

      expect(room).toBe(false);
    });

    it('has room once a look begun after the logout no longer shows the gem', () => {
      const booking = fullWithOneLeaving();

      const room = roomToLogIn(booking, { at: 200, serials: ['10'] });

      expect(room).toBe(true);
    });

    it('does not take a look begun before the login was reported as showing its gem gone', () => {
      const booking = fullWithOneLeaving();

      const room = roomToLogIn(booking, { at: 50, serials: ['10'] });

      expect(room).toBe(false);
    });

    it('waits while there is no look to go by', () => {
      const booking = fullWithOneLeaving();

      const room = roomToLogIn(booking, undefined);

      expect(room).toBe(false);
    });

    it('does not wait for gems still logged in, which waiting cannot free', () => {
      const booking: Booking = { ...fullWithOneLeaving(), closed: new Set() };

      const room = roomToLogIn(booking, { at: 200, serials: ['10', '11'] });

      expect(room).toBe(true);
    });

    it('has room while a logged-out gem leaves if the booking is not full', () => {
      const booking: Booking = { ...fullWithOneLeaving(), n: 3 };

      const room = roomToLogIn(booking, { at: 200, serials: ['10', '11'] });

      expect(room).toBe(true);
    });

    it('forgets a gem that left without a logout being reported, as a forked one does', () => {
      const booking: Booking = { ...fullWithOneLeaving(), closed: new Set(['10']) };

      roomToLogIn(booking, { at: 200, serials: ['10'] });

      expect([...booking.mine.keys()]).toEqual(['10']);
    });

    it('ignores a logout reported after a look showed its gem gone', () => {
      const booking: Booking = { ...fullWithOneLeaving(), closed: new Set() };
      roomToLogIn(booking, { at: 200, serials: ['11'] });

      noteLoggedOut(booking, '10');

      expect([...booking.closed]).toEqual([]);
    });

    it('waits on a logout reported while its gem is still known', () => {
      const booking: Booking = { ...fullWithOneLeaving(), closed: new Set() };

      noteLoggedOut(booking, '10');

      expect([...booking.closed]).toEqual(['10']);
    });
  });
});

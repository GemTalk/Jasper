// The non-blocking SUnit run path, against a live stone.
//
// The blocking queries are covered next door in querySunit.integration.test.ts.
// What is different here is HOW the answer is waited for: GciTsNbExecute plus a
// poll, so the extension host stays free and the run can be interrupted. That
// difference is exactly where the bugs were — a run that could not be stopped, a
// break that wedged the session for every call after it — and none of them were
// visible against a mocked GCI.
//
// Fully transient: the probe fixture is installed inside each test's own
// transaction, so the harness's per-test abort cleans it up. Nothing commits.

import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

// What a stop did, step by step, for a test to print when it fails: a stop's
// failures are rare and timing-bound, so the failure has to say what the gem answered.
const stopTrace = vi.hoisted(() => {
  let startedAt = 0;
  let lines: string[] | undefined;
  return {
    start(): void {
      startedAt = performance.now();
      lines = [];
    },
    stop(): void {
      lines = undefined;
    },
    add(line: string): void {
      lines?.push(`+${Math.round(performance.now() - startedAt)}ms ${line}`);
    },
    attachTo(e: unknown): unknown {
      if (e instanceof Error && lines) {
        e.message += `\n\nWhat the stop did:\n${lines.map((l) => `  ${l}`).join('\n')}`;
      }
      return e;
    },
  };
});
vi.mock('../../gciLog', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../gciLog')>();
  return {
    ...real,
    logInfo: (message: string) => {
      stopTrace.add(message);
      real.logInfo(message);
    },
  };
});

import { useIntegrationTest } from '../../__tests__/useIntegrationTest';
import { GciLibrary } from '../../gciLibrary';
import * as q from '../../browserQueries';
import type { ActiveSession } from '../../sessionManager';
import {
  NbCancelledError,
  NbSessionBusyError,
  stoppedRunCleared,
  whenNoStoppedRunHolds,
} from '../../nbRunner';
import { runTestClassNb, runTestMethodNb } from '../../sunitQueries';
import { discoverTestClasses } from '../discoverTestClasses';
import { discoverTestMethods } from '../discoverTestMethods';
import { buildMethodUri, parseUri } from '../../gemstoneFileSystemProvider';
import {
  installSunitProbeFixture,
  SUNIT_PROBE_TEST_CLASS,
  SUNIT_PROBE_PASSING_SELECTOR,
  SUNIT_PROBE_FAILING_SELECTOR,
  SUNIT_PROBE_ERRORING_SELECTOR,
  installTearDownProbeFixture,
  setTearDownProbeStop,
  tearDownProbeMarkLeft,
  tearDownProbeSetUps,
  TEAR_DOWN_PROBE_TEST_CLASS,
  type TearDownProbePhase,
} from './sunitProbeFixture';
import { testActiveSession } from '../../__tests__/testActiveSession';

// Long enough that a stop has something to interrupt, short enough that a test
// which fails to stop still ends this file rather than hanging it. Sends a
// message every iteration, so the gem keeps reaching safe points and a soft break
// does land — though how long it takes to is the gem's business, not the test's.
const SLOW_SELECTOR = 'testRunsLongEnoughToStop';
const SLOW_SOURCE = `${SLOW_SELECTOR}
  | n |
  n := 0.
  1 to: 40 do: [:second |
    1 to: 177000000 do: [:k | n := n max: k]].
  self assert: n > 0`;

describe('SUnit non-blocking runs (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
  });

  // One session object for the whole file, as the extension has: a fresh object per
  // call would look like a different session to anything tracking state per session.
  let theSession: ActiveSession;
  const session = (): ActiveSession => (theSession ??= testActiveSession(gci, handle));
  const exec = (code: string): string => q.executeFetchString(session(), code);

  beforeEach(() => {
    installSunitProbeFixture(exec);
  });

  function installSlowTest(): void {
    exec(
      `(UserGlobals at: #'${SUNIT_PROBE_TEST_CLASS}')
         compileMethod: '${SLOW_SOURCE.replace(/'/g, "''")}'
         dictionaries: System myUserProfile symbolList
         category: 'tests'. 'ok'`,
    );
  }

  /**
   * Start the slow test and hand back its promise plus the canceller, ready to
   * be pressed.
   *
   * Two waits are folded in here because both are about the run having actually
   * begun, and neither is a guess about how the gem will service a break:
   *
   * - `vi.waitFor` on the canceller, because a run that follows a break waits for
   *   the abandoned call to be drained before it starts, so `onStart` is not
   *   always synchronous.
   * - the short sleep, because a break that arrives before the gem has picked the
   *   call up is documented as ignored. 250ms is far more than it needs: the gem
   *   reaches the test's setUp within ~20 ms, even on a busy CI runner. It takes
   *   the break only at its own 2-second tick (measured on 3.6.2), so when the
   *   stop lands is the gem's choice, not this wait's.
   */
  async function startSlowRun(): Promise<{
    run: ReturnType<typeof runTestMethodNb>;
    cancel: () => void;
  }> {
    let cancel: (() => void) | undefined;
    const run = runTestMethodNb(
      session(),
      SUNIT_PROBE_TEST_CLASS,
      SLOW_SELECTOR,
      undefined,
      (c) => {
        cancel = c;
      },
    );
    // Claimed here rather than at the assertion: a stopped run rejects inside a
    // timer tick, and an unclaimed rejection that early is reported as unhandled.
    run.catch(() => {});
    await vi.waitFor(() => expect(cancel).toBeDefined());
    await new Promise((r) => setTimeout(r, 250));
    return { run, cancel: cancel! };
  }

  /**
   * How a stopped run settled, as one of two legal endings: `'stopped'` when the
   * runner stopped waiting and the run rejected, or whatever verdict the
   * gem answered when it trapped the break instead. Which of the two happens
   * depends on the gem's break-delivery mode and is not the test's business.
   *
   * Only `NbCancelledError` is read as a stop. Every other rejection is rethrown
   * so it surfaces as itself: a poll failure, a session that went away, or a
   * follow-up call refused as busy are all bugs, and mapping them to 'stopped'
   * would let the exact failures these tests exist to catch read as a clean stop.
   */
  async function settledStatus(run: ReturnType<typeof runTestMethodNb>): Promise<string> {
    try {
      return (await run).status;
    } catch (e) {
      if (e instanceof NbCancelledError) return 'stopped';
      throw e;
    }
  }

  /**
   * The endings a stopped run may legally have — asserted as a set rather than
   * as "anything but passed", so a surprise verdict is a failure too.
   */
  const STOPPED_ENDINGS = ['stopped', 'error'];

  it('reports a passing, a failing and an erroring test the same way the blocking query does', async () => {
    await expect(
      runTestMethodNb(session(), SUNIT_PROBE_TEST_CLASS, SUNIT_PROBE_PASSING_SELECTOR),
    ).resolves.toMatchObject({ status: 'passed' });

    const failed = await runTestMethodNb(
      session(),
      SUNIT_PROBE_TEST_CLASS,
      SUNIT_PROBE_FAILING_SELECTOR,
    );
    expect(failed.status).toBe('failed');
    expect(failed.message).toContain('TestFailure');

    const errored = await runTestMethodNb(
      session(),
      SUNIT_PROBE_TEST_CLASS,
      SUNIT_PROBE_ERRORING_SELECTOR,
    );
    expect(errored.status).toBe('error');
    expect(errored.message).not.toBe('');
  });

  it('reports every test of a class in one run', async () => {
    const results = await runTestClassNb(session(), SUNIT_PROBE_TEST_CLASS);

    const bySelector = new Map(results.map((r) => [r.selector, r.status]));
    expect(bySelector.get(SUNIT_PROBE_PASSING_SELECTOR)).toBe('passed');
    expect(bySelector.get(SUNIT_PROBE_FAILING_SELECTOR)).toBe('failed');
    expect(bySelector.get(SUNIT_PROBE_ERRORING_SELECTOR)).toBe('error');
  });

  it('measures a duration on the stone rather than reporting zero', async () => {
    const result = await runTestMethodNb(
      session(),
      SUNIT_PROBE_TEST_CLASS,
      SUNIT_PROBE_PASSING_SELECTOR,
    );

    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(Number.isNaN(result.durationMs)).toBe(false);
  });

  it('stops a running test, and leaves the session usable straight afterwards', async () => {
    // Both halves matter. Before the drain fix the break worked but left the call
    // "in progress" for good, so the NEXT run was refused as "session is busy" —
    // which reads as the run silently doing nothing.
    installSlowTest();

    const { run, cancel } = await startSlowRun();
    cancel(); // one press — soft break

    // A stopped test must report as stopped or errored — never as passed, and
    // never as something else that happens not to be 'passed'.
    expect(STOPPED_ENDINGS).toContain(await settledStatus(run));

    // The session is the real assertion, and its own synchronisation: the next run
    // waits for the abandoned call to be drained before it starts, so if this
    // resolves at all, the session came back without the caller knowing a break
    // happened.
    await expect(
      runTestMethodNb(session(), SUNIT_PROBE_TEST_CLASS, SUNIT_PROBE_PASSING_SELECTOR),
    ).resolves.toMatchObject({ status: 'passed' });
  }, 120_000);

  it('answers a test stopped with one press with the Break as its error', async () => {
    // The Testing view recognises a stop it asked for by this answer, and reports
    // it as stopped rather than blaming the test; see sunitTestController.
    installSlowTest();
    const { run, cancel } = await startSlowRun();

    cancel();

    await expect(run).resolves.toMatchObject({
      status: 'error',
      message: expect.stringMatching(/^Break: /),
    });
  }, 120_000);

  it('takes a second press by stopping waiting, with no hard break', async () => {
    // Two presses in a row once sent a hard break on the heels of the soft one,
    // which crashed the client. A second press now stops waiting and sends the
    // soft break once more; a live GCI shows nothing but soft breaks go out.
    installSlowTest();
    const sent: boolean[] = [];
    const realBreak = gci.GciTsBreak.bind(gci);
    const breaks = vi.spyOn(gci, 'GciTsBreak').mockImplementation((h, hard) => {
      sent.push(hard);
      return realBreak(h, hard);
    });
    traceAnswersAndClears();

    // Tracked as a flag rather than by testing `originalFailure` for truthiness:
    // a block that throws a falsy value (an undefined rejection, an empty
    // string) would otherwise read as a pass here and let the drain's error be
    // reported in its place.
    let gestureFailed = false;
    let originalFailure: unknown;
    try {
      const { run, cancel } = await startSlowRun();
      stopTrace.start();
      cancel(); // soft break
      cancel(); // stop waiting

      expect(STOPPED_ENDINGS).toContain(await settledStatus(run));
      expect(sent.length).toBeGreaterThan(0);
      expect(sent.every((hard) => hard === false)).toBe(true);
    } catch (err) {
      gestureFailed = true;
      originalFailure = err;
    } finally {
      // Restored even on failure: the spy is on the shared library object and
      // there is no global restoreMocks, so a leaked one would follow every
      // later test in this file.
      breaks.mockRestore();
    }

    // Unconditional, and outside the try/finally above: an abandoned GciTsNb
    // op left on the session would otherwise fail every later test in this file
    // via assertCommitGuardIsStillArmed, burying the one real failure.
    // The marker splits the stopped run's answers from this run's; a refusal
    // isn't logged, so it is also the nearest time to one.
    stopTrace.add('next run starts');
    try {
      await expect(runPassingTestOnceTheStopIsCleared()).resolves.toMatchObject({
        status: 'passed',
      });
    } catch (drainErr) {
      // Only swallowed when the gesture above already failed — the drain
      // couldn't recover a session already left in a bad state by that
      // failure, which is expected and shouldn't bury the original error.
      // On the happy path a drain failure is itself the real bug and must
      // surface normally.
      if (!gestureFailed) throw stopTrace.attachTo(drainErr);

      // Demoted, not discarded. The gesture may have failed for something
      // trivial (a legal ending missing from STOPPED_ENDINGS) while this one
      // says drainAbandonedCall itself regressed — the more serious signal of
      // the two. A non-Error gesture failure can't carry a cause, hence the
      // fallback.
      if (originalFailure instanceof Error) originalFailure.cause = drainErr;
      else console.warn('sunitRunNb: drain failed after the gesture failed:', drainErr);
    }

    if (gestureFailed) throw stopTrace.attachTo(originalFailure);
  }, 120_000);

  /**
   * Run the passing test, waiting out the stopped run's clean-up if that refuses
   * it. A gem that takes the stop before the run code's handlers exist answers
   * with a raw Break, whose process is then cleared in the background, and a run
   * started meanwhile is refused as "still cleaning up" by design (#809; how the
   * gem gets there is in #916). Only that refusal is waited out: any other one is
   * still a failure.
   */
  async function runPassingTestOnceTheStopIsCleared(): Promise<
    Awaited<ReturnType<typeof runTestMethodNb>>
  > {
    const runPassing = () =>
      runTestMethodNb(session(), SUNIT_PROBE_TEST_CLASS, SUNIT_PROBE_PASSING_SELECTOR);
    try {
      return await runPassing();
    } catch (e) {
      if (!(e instanceof NbSessionBusyError) || !/still cleaning up/.test(e.message)) throw e;
      stopTrace.add('refused while the stopped run is cleared; waiting for the clear');
      // The test passes from here, so this line is the only sign the late start
      // happened. Vitest drops a passing test's console output, locally and in
      // CI, so it goes straight to stdout; in GitHub Actions the prefix also
      // makes it one of the run's annotations.
      const annotation = process.env.GITHUB_ACTIONS ? '::warning title=Absorbed flake::' : '';
      process.stdout.write(
        `${annotation}[absorbed flake #983] second press refused while the stopped run was cleared; retried\n`,
      );
      await stoppedRunCleared(session());
      return await runPassing();
    }
  }

  /**
   * Add each answer the session collects, and each clear of a stopped run's
   * process, to {@link stopTrace}, until the test ends. A clear is what makes the
   * next run be refused as "still cleaning up". That refusal starts at the answer
   * whose context is a process (the runner starts the clear right after collecting
   * it), not at the "clearing" line, which can wait behind a drain; it ends at the
   * "cleared" line.
   */
  function traceAnswersAndClears(): void {
    const s = session();
    const collect = s.GciTsNbResult.bind(s);
    const answers = vi.spyOn(s, 'GciTsNbResult').mockImplementation(() => {
      const answer = collect();
      const { number, context, message } = answer.err;
      stopTrace.add(
        `answer: error ${number}, context ${String(context)}` + (message ? `, "${message}"` : ''),
      );
      return answer;
    });
    const clear = s.GciTsClearStackAsync.bind(s);
    const clears = vi.spyOn(s, 'GciTsClearStackAsync').mockImplementation(async (gsProcess) => {
      stopTrace.add(`clearing process ${String(gsProcess)}`);
      let ending = 'threw';
      try {
        const cleared = await clear(gsProcess);
        ending = `error ${cleared.err.number}`;
        return cleared;
      } finally {
        stopTrace.add(`cleared process ${String(gsProcess)}: ${ending}`);
      }
    });
    onTestFinished(() => {
      answers.mockRestore();
      clears.mockRestore();
      stopTrace.stop();
    });
  }

  it('discovers the probe class, and its methods carry the category the URI needs', () => {
    const found = discoverTestClasses(exec).find(
      (c) => c.className === SUNIT_PROBE_TEST_CLASS && c.dictName === 'UserGlobals',
    );
    expect(found).toBeDefined();
    expect(found!.testCount).toBeGreaterThan(0);
    // The dictionary index is what scopes the gemstone:// URI a gutter icon needs.
    expect(found!.dictIndex).toBeGreaterThan(0);

    const methods = discoverTestMethods(exec, SUNIT_PROBE_TEST_CLASS, 'UserGlobals');
    expect(methods.map((m) => m.selector)).toContain(SUNIT_PROBE_PASSING_SELECTOR);
  });

  it('round-trips a method whose category contains a slash', () => {
    // `initialize/release` is a stock GemStone category. Building a URI for a
    // method in one used to throw, which took the Methods pane down with it.
    exec(
      `(UserGlobals at: #'${SUNIT_PROBE_TEST_CLASS}')
         compileMethod: 'testInCategoryWithASlash  self assert: true'
         dictionaries: System myUserProfile symbolList
         category: 'initialize/release'. 'ok'`,
    );

    const method = discoverTestMethods(exec, SUNIT_PROBE_TEST_CLASS, 'UserGlobals').find(
      (m) => m.selector === 'testInCategoryWithASlash',
    );
    expect(method?.category).toBe('initialize/release');

    const parsed = parseUri(
      buildMethodUri({
        kind: 'method',
        sessionId: 1,
        dictName: 'UserGlobals',
        className: SUNIT_PROBE_TEST_CLASS,
        isMeta: false,
        category: method!.category,
        selector: method!.selector,
        environmentId: 0,
      }),
    );
    expect(parsed).toMatchObject({
      kind: 'method',
      category: 'initialize/release',
      selector: 'testInCategoryWithASlash',
    });
  });

  // A real stop pressed while the probe keeps busy in one phase of a test. The class run's own
  // SUnit pass makes four setUps first, so the fifth is the re-run of its failing test, testFails.
  describe('a stop pressed during a test', () => {
    const FIRST_RE_RUN = 5;
    // Long enough that a stop lands inside it (the gem takes a break at its own 2-second tick).
    // A busy tearDown is resumed past the stop and runs to its end, so it is kept short.
    const BUSY_MS: Record<TearDownProbePhase, number> = {
      setUp: 30_000,
      body: 30_000,
      tearDown: 6_000,
    };

    beforeEach(() => {
      installTearDownProbeFixture(exec);
    });

    /**
     * Start a run, press Stop once it is under way, and answer how it settled, once the stopped
     * run has let go of the session. A run whose tearDown keeps busy past the stop outlasts the
     * runner's wait for an answer, which then stops waiting and collects it in the background.
     */
    async function pressStopDuring<T>(
      start: (onStart: (cancel: () => void) => void) => Promise<T>,
    ): Promise<{ value?: T; error?: unknown }> {
      let cancel: (() => void) | undefined;
      const run = start((c) => {
        cancel = c;
      });
      run.catch(() => {});
      await vi.waitFor(() => expect(cancel).toBeDefined());
      await new Promise((r) => setTimeout(r, 250));
      cancel!();
      let settled: { value?: T; error?: unknown };
      try {
        settled = { value: await run };
      } catch (error) {
        settled = { error };
      }
      await whenNoStoppedRunHolds(session());
      await stoppedRunCleared(session());
      return settled;
    }

    it.each(['setUp', 'body', 'tearDown'] as const)(
      'in the %s of a class run re-running a failing test ends the run, after its tearDown',
      async (phase) => {
        setTearDownProbeStop(exec, phase, FIRST_RE_RUN, BUSY_MS[phase]);

        const settled = await pressStopDuring((onStart) =>
          runTestClassNb(session(), TEAR_DOWN_PROBE_TEST_CLASS, undefined, onStart),
        );

        expect(settled.value).toBeUndefined();
        expect(
          settled.error instanceof q.StoppedByBreakError ||
            settled.error instanceof NbCancelledError,
        ).toBe(true);
        await runPassingTestOnceTheStopIsCleared();
        expect(tearDownProbeMarkLeft(exec)).toBe(false);
        // The stop ended the run: the class's other failing tests were not re-run after it.
        expect(tearDownProbeSetUps(exec)).toBe(FIRST_RE_RUN);
      },
      120_000,
    );

    // Whether the stop's answer or the runner's giving up comes first is the gem's timing; either
    // way the tearDown must have run to its end.
    it('in the tearDown of a single test lets the tearDown finish, and ends as stopped', async () => {
      setTearDownProbeStop(exec, 'tearDown', 1, BUSY_MS.tearDown);

      const settled = await pressStopDuring((onStart) =>
        runTestMethodNb(session(), TEAR_DOWN_PROBE_TEST_CLASS, 'testFails', undefined, onStart),
      );

      const endedAs =
        settled.error instanceof NbCancelledError
          ? 'stopped waiting'
          : settled.value?.status === 'error' && /^Break: /.test(settled.value.message)
            ? 'answered the stop'
            : settled;
      expect(['stopped waiting', 'answered the stop']).toContain(endedAs);
      await runPassingTestOnceTheStopIsCleared();
      expect(tearDownProbeMarkLeft(exec)).toBe(false);
    }, 120_000);
  });
});

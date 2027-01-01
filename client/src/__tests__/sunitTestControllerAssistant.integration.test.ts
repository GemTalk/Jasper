// Tests the Jasper Assistant runs go through the Test Explorer's own controller, against a live
// stone: discovery, the run and the outcomes are all real; only VS Code is mocked. Fully
// transient: the probe class is installed in each test's own transaction, which the harness aborts.

import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import { useIntegrationTest } from './useIntegrationTest';
import { GciLibrary } from '../gciLibrary';
import * as q from '../browserQueries';
import type { ActiveSession, SessionManager } from '../sessionManager';
import { SunitTestController } from '../sunitTestController';
import {
  installSunitProbeFixture,
  SUNIT_PROBE_TEST_CLASS,
  SUNIT_PROBE_PASSING_SELECTOR,
  SUNIT_PROBE_FAILING_SELECTOR,
  SUNIT_PROBE_ERRORING_SELECTOR,
} from '../queries/__tests__/sunitProbeFixture';
import { testActiveSession } from './testActiveSession';

describe('tests the Assistant runs, on a live stone', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
  });

  let theSession: ActiveSession;
  const session = (): ActiveSession => (theSession ??= testActiveSession(gci, handle));
  const sessionManager = () =>
    ({
      getSelectedSession: () => session(),
      onDidChangeSelection: () => ({ dispose: () => {} }),
    }) as unknown as SessionManager;

  beforeEach(() => {
    installSunitProbeFixture((code) => q.executeFetchString(session(), code));
  });

  it("answers every outcome of a class's tests, with the stone's message for each failure", async () => {
    const ctrl = new SunitTestController(sessionManager());

    const run = await ctrl.runForAssistant([{ className: SUNIT_PROBE_TEST_CLASS }]);
    ctrl.dispose();

    const outcome = new Map(run.tests.map((t) => [t.selector, t]));
    expect(run.notFound).toEqual([]);
    expect(run.tests.every((t) => t.dictName === 'UserGlobals')).toBe(true);
    expect(outcome.get(SUNIT_PROBE_PASSING_SELECTOR)?.outcome).toBe('passed');
    expect(outcome.get(SUNIT_PROBE_FAILING_SELECTOR)).toMatchObject({ outcome: 'failed' });
    expect(outcome.get(SUNIT_PROBE_FAILING_SELECTOR)?.message).toContain('TestFailure');
    expect(outcome.get(SUNIT_PROBE_ERRORING_SELECTOR)).toMatchObject({ outcome: 'error' });
    expect(outcome.get(SUNIT_PROBE_ERRORING_SELECTOR)?.message).toContain(
      'doesNotUnderstandWHATEVER',
    );
  });

  it('runs only the selectors named, and says which named tests do not exist', async () => {
    const ctrl = new SunitTestController(sessionManager());

    const run = await ctrl.runForAssistant([
      {
        className: SUNIT_PROBE_TEST_CLASS,
        selectors: [SUNIT_PROBE_FAILING_SELECTOR, 'testNoSuchThing'],
      },
    ]);
    ctrl.dispose();

    expect(run.tests.map((t) => [t.selector, t.outcome])).toEqual([
      [SUNIT_PROBE_FAILING_SELECTOR, 'failed'],
    ]);
    expect(run.notFound).toEqual([
      `${SUNIT_PROBE_TEST_CLASS}>>testNoSuchThing is not a test of ${SUNIT_PROBE_TEST_CLASS}.`,
    ]);
  });
});

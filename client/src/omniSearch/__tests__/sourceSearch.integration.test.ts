import { describe, it, expect, vi, onTestFinished } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import { useIntegrationTest } from '../../__tests__/useIntegrationTest';
import { GciLibrary } from '../../gciLibrary';
import * as q from '../../browserQueries';
import type { ActiveSession } from '../../sessionManager';
import { testActiveSession } from '../../__tests__/testActiveSession';
import { setRunInProgressHandler } from '../../nbRunner';
import { searchMethodSourceAsync } from '../../queries/methodSearch';
import { buildProviders, sourceSearchUsing } from '../omniSearchCommand';
import { createOmniEngine } from '../omniEngine';
import { createSourceProvider } from '../providers/sourceProvider';
import { OMNI_DEFAULTS } from '../omniConfig';
import { NEVER_CANCELLED } from '../omniTypes';

/**
 * GemStone Search's plain Source search against a live stone: it runs without blocking VS Code,
 * finds what the old blocking search found, and waits out a user's run rather than being refused.
 *
 * Each test works on its own transient session with a fixture class compiled there and never
 * committed.
 */
describe('GemStone Search source search (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest(
    (testContext) => {
      gci = testContext.gciLibrary;
      handle = testContext.session;
    },
    { sessions: 2 },
  );
  const session = (): ActiveSession => testActiveSession(gci, handle);

  const FIXTURE = 'JasperSourceSearchFixture';
  const MARK = 'srcSearchNonBlockingMark';

  function fixtureSession(): ActiveSession {
    const from = session();
    const { session: transient, err } = from.transientLogin(from.login);
    if (!transient) throw new Error(`Transient login failed: ${err.message}`);
    onTestFinished(() => {
      transient.logout();
    });
    q.executeFetchString(
      transient,
      `| cls lf |
lf := String with: Character lf.
cls := Object subclass: '${FIXTURE}' instVarNames: #() classVars: #() classInstVars: #()
  poolDictionaries: #() inDictionary: UserGlobals.
cls compileMethod: 'alpha', lf, '  ^#${MARK}'
  dictionaries: System myUserProfile symbolList category: 'fixture'.
cls class compileMethod: 'beta', lf, '  ^#${MARK}'
  dictionaries: System myUserProfile symbolList category: 'fixture'.
'ok'`,
    );
    return transient;
  }

  /** A user's run, through the executor Search Method Source uses, holding the session for `ms`. */
  const startRun = (s: ActiveSession, ms: number) =>
    q.nbQueryExecutorUsing(s)(`(Delay forMilliseconds: ${ms}) wait. 'ran'`);

  it('finds the methods the blocking search finds, with a call that does not block VS Code', async () => {
    const s = fixtureSession();
    const blockingRead = q.defaultQueryExecutorUsing(s);
    const blocking = await searchMethodSourceAsync(async (code) => blockingRead(code), MARK, true);
    const blockingCalls = vi.spyOn(s, 'executeAndFetchString');
    const nonBlockingCalls = vi.spyOn(s, 'GciTsNbExecute');

    const rows = await sourceSearchUsing(s)(MARK, true, 'substring', NEVER_CANCELLED);

    const names = (list: typeof rows) =>
      list.map((r) => `${r.className}${r.isMeta ? ' class' : ''}>>${r.selector}`).sort();
    expect(names(rows)).toEqual(names(blocking));
    expect(rows).toHaveLength(2);
    expect(nonBlockingCalls).toHaveBeenCalledTimes(1);
    expect(blockingCalls).not.toHaveBeenCalled();
  });

  it("waits for a user's run, with no busy notice, then lists what it finds", async () => {
    const s = fixtureSession();
    const runInProgress = vi.fn();
    setRunInProgressHandler(runInProgress);
    onTestFinished(() => setRunInProgressHandler(undefined));
    const order: string[] = [];
    const run = startRun(s, 600).then(() => order.push('run'));

    const results = await createSourceProvider(s.id, sourceSearchUsing(s)).search(
      MARK,
      { ...OMNI_DEFAULTS, methodMinQueryLength: 3 },
      NEVER_CANCELLED,
    );
    order.push('search');
    await run;

    expect(order).toEqual(['run', 'search']);
    expect(results.map((r) => r.label).sort()).toEqual([
      `${FIXTURE} class>>beta`,
      `${FIXTURE}>>alpha`,
    ]);
    expect(runInProgress).not.toHaveBeenCalled();
  });

  it('sends only the latest of searches typed during a run', async () => {
    const s = fixtureSession();
    const search = sourceSearchUsing(s);
    const sent = vi.spyOn(s, 'GciTsNbExecute');
    const run = startRun(s, 500);
    await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(1));

    const older = search('srcSearch', true, 'substring', NEVER_CANCELLED);
    const newer = search(MARK, true, 'substring', NEVER_CANCELLED);
    await run;

    await expect(older).resolves.toEqual([]);
    await expect(newer).resolves.toHaveLength(2);
    expect(sent).toHaveBeenCalledTimes(2);
  });

  it('answers a search under All typed during a run once the run ends, rather than refusing it', async () => {
    const s = fixtureSession();
    const engine = createOmniEngine({
      providers: buildProviders(s, ['classes', 'methods', 'globals', 'dictionaries']),
      config: { ...OMNI_DEFAULTS, methodMinQueryLength: 3 },
    });
    await engine.prime();
    const blockingCalls = vi.spyOn(s, 'executeAndFetchString');
    const order: string[] = [];
    const run = startRun(s, 600).then(() => order.push('run'));

    const view = await engine.search('alpha');
    order.push('search');
    await run;

    expect(order).toEqual(['run', 'search']);
    expect(view?.rows.map((r) => r.label)).toContain(`${FIXTURE}>>alpha`);
    expect(blockingCalls).not.toHaveBeenCalled();
  });
});

import { describe, it, expect, onTestFinished, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import { GciLibrary } from '../../gciLibrary';
import { OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL } from '../../gciConstants';
import { runNbCall, setRunInProgressHandler } from '../../nbRunner';
import * as queries from '../../browserQueries';
import type { ActiveSession, SessionManager } from '../../sessionManager';
import { useIntegrationTest } from '../../__tests__/useIntegrationTest';
import { testActiveSession } from '../../__tests__/testActiveSession';
import { BreakpointManager } from '../breakpointManager';
import { BreakpointTreeProvider } from '../breakpointTreeProvider';
import { getAllBreakpoints } from '../queries/getAllBreakpoints';
import { StepPointModel } from '../stepPointModel';
import { buildMethodUri } from '../../gemstoneFileSystemProvider';
import {
  debug,
  EventEmitter,
  FunctionBreakpoint,
  Location,
  Position,
  SourceBreakpoint,
} from '../../__mocks__/vscode';

/**
 * A run (Execute It, a test, a method search) holds the session, and the gem
 * refuses every other call until it ends. Each test changes breakpoints while
 * a real run holds a real gem, then checks the gem itself once the run ends.
 * Each runs on its own transient session, so the fixture class, the run and the
 * gem's breakpoints never reach the harness session, and logging out discards them.
 */
describe('breakpoint changes made during a run (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;

  useIntegrationTest(
    (testContext) => {
      gci = testContext.gciLibrary;
      handle = testContext.session;
    },
    { sessions: 2 },
  );

  const TEST_CLASS = 'VsCodeBreakDuringRun';
  const SELECTOR = 'ping';
  const SOURCE = `${SELECTOR}\n  | a |\n  a := 1.\n  a := a + 1.\n  a := a * 10.\n  ^ a`;
  const lineOf = (needle: string): number =>
    SOURCE.slice(0, SOURCE.indexOf(needle)).split('\n').length - 1;

  interface Fixture {
    on: ActiveSession;
    manager: BreakpointManager;
    sessionManager: SessionManager;
    uri: ReturnType<typeof buildMethodUri>;
    /** Breakpoints the gem holds on the fixture method. */
    inGem: () => Promise<queries.GemStoneBreakpoint[]>;
    /** A gutter click on the line holding `needle`. */
    dotOn: (needle: string) => SourceBreakpoint;
  }

  function fixture(): Fixture {
    const from = testActiveSession(gci, handle);
    const { session: on, err } = from.transientLogin(from.login);
    if (!on) throw new Error(`Transient login failed: ${err.message}`);

    queries.compileClassDefinition(
      on,
      `Object subclass: '${TEST_CLASS}'
  instVarNames: #()
  classVars: #()
  classInstVars: #()
  poolDictionaries: #()
  inDictionary: UserGlobals
  options: #()`,
    );
    queries.compileMethod(on, TEST_CLASS, false, 'test', SOURCE);

    // As SessionManager does: the free-up fires on a later task.
    const freed = new EventEmitter<number>();
    on.onFreed(() => setTimeout(() => freed.fire(on.id), 0));
    const sessionManager = {
      getSelectedSession: () => on,
      getSession: () => on,
      getSessions: () => [on],
      onDidChangeSelection: () => ({ dispose: () => {} }),
      onDidFreeSession: freed.event,
    } as unknown as SessionManager;
    const manager = new BreakpointManager(sessionManager, new StepPointModel(sessionManager));
    driveLikeVsCode(manager);

    const uri = buildMethodUri({
      kind: 'method',
      sessionId: on.id,
      dictName: 'UserGlobals',
      className: TEST_CLASS,
      isMeta: false,
      category: 'test',
      selector: SELECTOR,
      environmentId: 0,
    });
    debug.breakpoints = [];

    return {
      on,
      manager,
      sessionManager,
      uri,
      // A blocking read: a queued one frees the session as it ends, which would keep putting
      // off the manager's catch-up, since that waits for the session to stay free.
      inGem: async () =>
        (await getAllBreakpoints(async (code) => queries.executeFetchString(on, code))).filter(
          (b) => b.className === TEST_CLASS && b.selector === SELECTOR,
        ),
      dotOn: (needle) => new SourceBreakpoint(new Location(uri, new Position(lineOf(needle), 0))),
    };
  }

  /**
   * Make the mock's add and remove tell the manager, as VS Code's do, so a
   * function breakpoint's conversion reaches the gem the way it really does.
   */
  function driveLikeVsCode(manager: BreakpointManager): void {
    const add = vi.mocked(debug.addBreakpoints).getMockImplementation();
    const remove = vi.mocked(debug.removeBreakpoints).getMockImplementation();
    onTestFinished(() => {
      vi.mocked(debug.addBreakpoints).mockImplementation(add!);
      vi.mocked(debug.removeBreakpoints).mockImplementation(remove!);
    });
    vi.mocked(debug.onDidChangeBreakpoints).mockClear();
    manager.register({ subscriptions: [] } as never);
    const changed = vi.mocked(debug.onDidChangeBreakpoints).mock.calls[0][0];
    vi.mocked(debug.addBreakpoints).mockImplementation((bps: unknown[]) => {
      debug.breakpoints = [...debug.breakpoints, ...bps];
      changed({ added: bps, removed: [], changed: [] });
    });
    vi.mocked(debug.removeBreakpoints).mockImplementation((bps: unknown[]) => {
      debug.breakpoints = debug.breakpoints.filter((bp) => !bps.includes(bp));
      changed({ added: [], removed: bps, changed: [] });
    });
  }

  /** Hold `on` with a Delay, as a long Execute It does. */
  function runFor(on: ActiveSession, seconds: number): Promise<unknown> {
    const run = runNbCall(
      on,
      () =>
        on.GciTsNbExecute(
          `(Delay forSeconds: ${seconds}) wait`,
          OOP_CLASS_UTF8,
          OOP_ILLEGAL,
          OOP_NIL,
          0,
          0,
        ),
      () => on.GciTsNbResult(),
      { suppressNotification: true },
    );
    onTestFinished(async () => {
      await run.catch(() => {});
      on.logout();
    });
    return run;
  }

  it('disables a breakpoint in the gem once the run that refused the change ends', async () => {
    const f = fixture();
    const dot = f.dotOn('a := a + 1');
    debug.addBreakpoints([dot]);
    const run = runFor(f.on, 1);
    dot.enabled = false;
    const changed = vi.mocked(debug.onDidChangeBreakpoints).mock.calls[0][0];

    changed({ added: [], removed: [], changed: [dot] });
    await run;

    await vi.waitFor(async () => expect((await f.inGem()).map((b) => b.disabled)).toEqual([true]), {
      timeout: 3000,
    });
  });

  it('removes a breakpoint from the gem once the run that refused the change ends', async () => {
    const f = fixture();
    const dot = f.dotOn('a := a + 1');
    debug.addBreakpoints([dot]);
    const run = runFor(f.on, 1);

    debug.removeBreakpoints([dot]);
    expect(f.manager.appliedFor(f.uri)).toHaveLength(1);
    await run;

    await vi.waitFor(() => expect(f.manager.appliedFor(f.uri)).toHaveLength(0), { timeout: 3000 });
    expect(await f.inGem()).toEqual([]);
  });

  it('empties the gem for Remove All once the run that refused it ends', async () => {
    const f = fixture();
    debug.addBreakpoints([f.dotOn('a := 1'), f.dotOn('a := a * 10')]);
    expect(await f.inGem()).toHaveLength(2);
    const run = runFor(f.on, 1);

    f.manager.removeAll();
    await run;

    await vi.waitFor(async () => expect(await f.inGem()).toEqual([]), { timeout: 3000 });
  });

  it('keeps a breakpoint set after Remove All in the same run, and only that one', async () => {
    const f = fixture();
    debug.addBreakpoints([f.dotOn('a := 1')]);
    const run = runFor(f.on, 1);

    f.manager.removeAll();
    debug.addBreakpoints([f.dotOn('a := a * 10')]);
    await run;

    await vi.waitFor(() => expect(f.manager.appliedFor(f.uri)).toHaveLength(1), { timeout: 3000 });
    const [applied] = f.manager.appliedFor(f.uri);
    expect(applied.line).toBe(lineOf('a := a * 10') + 1);
    expect((await f.inGem()).map((b) => b.stepPoint)).toEqual([applied.stepPoint]);
  });

  it('sets a breakpoint named during a run on the method entry once the run ends', async () => {
    const f = fixture();
    const named = new FunctionBreakpoint(`${TEST_CLASS}>>${SELECTOR}`);
    const run = runFor(f.on, 1);

    debug.addBreakpoints([named]);
    expect(debug.breakpoints).toEqual([named]);
    await run;

    await vi.waitFor(async () => expect(await f.inGem()).toHaveLength(1), { timeout: 3000 });
    expect(debug.breakpoints).not.toContain(named);
  });

  it("shows the gem's breakpoints in the GemStone Breakpoints view once the run that refused it ends", async () => {
    const f = fixture();
    debug.addBreakpoints([f.dotOn('a := 1')]);
    const view = new BreakpointTreeProvider(f.sessionManager, f.manager);
    const redrawn = vi.fn();
    view.onDidChangeTreeData(redrawn);
    const run = runFor(f.on, 1);

    expect(await view.getChildren()).toMatchObject([{ kind: 'notice' }]);
    await run;

    await vi.waitFor(() => expect(redrawn).toHaveBeenCalled(), { timeout: 3000 });
    expect(await view.getChildren()).toMatchObject([{ kind: 'session' }]);
  });

  it('lists the gem\'s breakpoints, with no "run is still going" notice, when it redraws during a document read', async () => {
    const f = fixture();
    // No run here, so nothing else logs this test's session out.
    onTestFinished(() => {
      f.on.logout();
    });
    debug.addBreakpoints([f.dotOn('a := 1')]);
    expect(await f.inGem()).toHaveLength(1);
    const runInProgressNotice = vi.fn();
    setRunInProgressHandler(runInProgressNotice);
    onTestFinished(() => setRunInProgressHandler(undefined));
    const view = new BreakpointTreeProvider(f.sessionManager, f.manager);

    // A queued read like an opening editor's, made long enough that the redraw always lands
    // inside it: a method's own source comes back here within the tick that asked for it.
    const documentRead = queries.queuedNbQueryExecutorUsing(f.on)(
      `(Delay forMilliseconds: 200) wait. 'source'`,
    );
    const [source, roots] = await Promise.allSettled([documentRead, view.getChildren()]);

    expect(source).toEqual({ status: 'fulfilled', value: 'source' });
    expect(runInProgressNotice).not.toHaveBeenCalled();
    expect(roots).toMatchObject({ status: 'fulfilled', value: [{ kind: 'session' }] });
  });
});

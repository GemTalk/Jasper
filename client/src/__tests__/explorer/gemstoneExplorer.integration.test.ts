import { describe, it, expect, onTestFinished, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import { GciLibrary } from '../../gciLibrary';
import { OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL } from '../../gciConstants';
import { isRunning, runNbCall } from '../../nbRunner';
import * as queries from '../../browserQueries';
import { ClassItem, ExplorerController, HierarchyItem } from '../../gemstoneExplorer';
import type { SessionManager, ActiveSession } from '../../sessionManager';
import { useIntegrationTest } from '../useIntegrationTest';
import { testActiveSession } from '../testActiveSession';

/**
 * The Classes pane remembers each class's variables and subclasses. A query
 * refused because a run holds the session must not be remembered as "none",
 * or the class keeps looking empty after the run ends. Each test runs on its
 * own transient session, so the fixture classes and the run never reach the
 * harness session, and logging out discards them.
 */
describe("the Classes pane's lookups (integration)", () => {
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

  const PARENT = 'VsCodeExplorerBusyParent';
  const CHILD = 'VsCodeExplorerBusyChild';

  function transientSession(): ActiveSession {
    const from = session();
    const { session: transient, err } = from.transientLogin(from.login);
    if (!transient) throw new Error(`Transient login failed: ${err.message}`);
    return transient;
  }

  function defineFixture(on: ActiveSession): void {
    queries.compileClassDefinition(
      on,
      `Object subclass: '${PARENT}'
  instVarNames: #(vsCodeIvar)
  classVars: #(VsCodeClassVar)
  classInstVars: #()
  poolDictionaries: #()
  inDictionary: UserGlobals
  options: #()`,
    );
    queries.compileClassDefinition(
      on,
      `${PARENT} subclass: '${CHILD}'
  instVarNames: #()
  classVars: #()
  classInstVars: #()
  poolDictionaries: #()
  inDictionary: UserGlobals
  options: #()`,
    );
  }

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
    // A logout is refused while the call is still on the session.
    onTestFinished(async () => {
      await run.catch(() => {});
      on.logout();
    });
    return run;
  }

  // Reads the way an opening tab does, holding the session long enough for a click to
  // arrive while it runs.
  function readDocumentSlowly(on: ActiveSession): Promise<string> {
    const read = queries.queuedNbQueryExecutorUsing(on)(
      `(Delay forMilliseconds: 300) wait. 'document'`,
    );
    onTestFinished(async () => {
      await read.catch(() => {});
      on.logout();
    });
    return read;
  }

  function controllerOn(on: ActiveSession): ExplorerController {
    const sessionManager = {
      getSelectedSession: () => on,
      getSession: () => on,
      // A read a run refuses is read again once the session is free; these tests stop at the refusal.
      onDidFreeSession: () => ({ dispose: () => {} }),
    } as unknown as SessionManager;
    const ctl = new ExplorerController(sessionManager);
    ctl.state.dictName = 'UserGlobals';
    ctl.state.dictIndex = queries.getDictionaryNames(on).indexOf('UserGlobals') + 1;
    return ctl;
  }

  it('shows a class row expanded during a run once the run ends, without expanding it again', async () => {
    const transient = transientSession();
    defineFixture(transient);
    const ctl = controllerOn(transient);
    const order: string[] = [];
    void runFor(transient, 1).then(() => order.push('run'));

    const row = await ctl.classRow(PARENT);
    order.push('row');

    expect(order).toEqual(['run', 'row']);
    expect(row).toEqual({
      instVarNames: ['vsCodeIvar'],
      classVarNames: ['VsCodeClassVar'],
      ivarsCanMoveDown: true,
    });
  });

  it('loads the rows of classes expanded at the same time', async () => {
    const transient = transientSession();
    onTestFinished(() => {
      transient.logout();
    });
    defineFixture(transient);
    const ctl = controllerOn(transient);

    const [, parent] = await Promise.all([ctl.classRow(CHILD), ctl.classRow(PARENT)]);

    expect(parent.instVarNames).toEqual(['vsCodeIvar']);
  });

  it('loads a class row without a call that blocks until GemStone answers', async () => {
    const transient = transientSession();
    onTestFinished(() => {
      transient.logout();
    });
    defineFixture(transient);
    const ctl = controllerOn(transient);
    const blocking = vi.spyOn(transient, 'executeAndFetchString');
    const nonBlocking = vi.spyOn(transient, 'GciTsNbExecute');

    await ctl.classRow(PARENT);

    expect(nonBlocking).toHaveBeenCalledTimes(1);
    expect(blocking).not.toHaveBeenCalled();
  });

  it('selects a clicked class without a call that blocks until GemStone answers', async () => {
    const transient = transientSession();
    onTestFinished(() => {
      transient.logout();
    });
    defineFixture(transient);
    const ctl = controllerOn(transient);
    const blocking = vi.spyOn(transient, 'executeAndFetchString');

    await ctl.selectClassFromTree(new ClassItem(CHILD));

    expect(blocking).not.toHaveBeenCalled();
    expect(ctl.state.className).toBe(CHILD);
    expect(ctl.hierarchyChildren()).not.toEqual([]);
  });

  it('selects a class clicked during a run once the run ends, without clicking it again', async () => {
    const transient = transientSession();
    defineFixture(transient);
    const ctl = controllerOn(transient);
    ctl.selectClass(new ClassItem(PARENT), false);
    const order: string[] = [];
    void runFor(transient, 1).then(() => order.push('run'));

    await ctl.selectClassFromTree(new ClassItem(CHILD));
    order.push('click');

    expect(order).toEqual(['run', 'click']);
    expect(ctl.state.className).toBe(CHILD);
  });

  it('selects a class clicked in the Hierarchy pane during a run once the run ends', async () => {
    const transient = transientSession();
    defineFixture(transient);
    const ctl = controllerOn(transient);
    ctl.selectClass(new ClassItem(PARENT), false);
    const order: string[] = [];
    void runFor(transient, 1).then(() => order.push('run'));

    await ctl.selectHierarchyNode(new HierarchyItem(CHILD, 'UserGlobals', 'subclass', -1, false));
    order.push('click');

    expect(order).toEqual(['run', 'click']);
    expect(ctl.state.className).toBe(CHILD);
  });

  it('selects a clicked dictionary without a call that blocks until GemStone answers', async () => {
    const transient = transientSession();
    onTestFinished(() => {
      transient.logout();
    });
    const ctl = controllerOn(transient);
    const globals = queries.getDictionaryNames(transient).indexOf('Globals') + 1;
    const blocking = vi.spyOn(transient, 'executeAndFetchString');

    await ctl.selectDictFromTree({ dictName: 'Globals', dictIndex: globals });

    expect(blocking).not.toHaveBeenCalled();
    expect(ctl.state.dictName).toBe('Globals');
    expect(ctl.filteredCategoryPaths()).not.toEqual([]);
  });

  it('selects a dictionary clicked during a run once the run ends, without clicking it again', async () => {
    const transient = transientSession();
    const ctl = controllerOn(transient);
    const globals = queries.getDictionaryNames(transient).indexOf('Globals') + 1;
    const order: string[] = [];
    void runFor(transient, 1).then(() => order.push('run'));

    await ctl.selectDictFromTree({ dictName: 'Globals', dictIndex: globals });
    order.push('click');

    expect(order).toEqual(['run', 'click']);
    expect(ctl.state.dictName).toBe('Globals');
  });

  it('selects a class clicked while a document is still loading', async () => {
    const transient = transientSession();
    defineFixture(transient);
    const ctl = controllerOn(transient);
    ctl.selectClass(new ClassItem(PARENT), false);
    const documentRead = readDocumentSlowly(transient);
    await vi.waitFor(() => expect(isRunning(transient)).toBe(true));

    await ctl.selectClassFromTree(new ClassItem(CHILD));

    await documentRead;
    expect(ctl.state.className).toBe(CHILD);
  });

  it('selects a dictionary clicked while a document is still loading', async () => {
    const transient = transientSession();
    const ctl = controllerOn(transient);
    const globals = queries.getDictionaryNames(transient).indexOf('Globals') + 1;
    const documentRead = readDocumentSlowly(transient);
    await vi.waitFor(() => expect(isRunning(transient)).toBe(true));

    await ctl.selectDictFromTree({ dictName: 'Globals', dictIndex: globals });

    await documentRead;
    expect(ctl.state.dictName).toBe('Globals');
  });

  it('keeps the Hierarchy pane when a refresh is refused during a run', async () => {
    const transient = transientSession();
    defineFixture(transient);
    const ctl = controllerOn(transient);
    ctl.selectClass(new ClassItem(CHILD), false);
    void runFor(transient, 1);

    await ctl.refreshRetainingSelection({ reveal: false });

    expect(ctl.hierarchyChildren()).not.toEqual([]);
  });

  it('selects a class clicked again once the run that refused it ends', async () => {
    const transient = transientSession();
    defineFixture(transient);
    const ctl = controllerOn(transient);
    ctl.selectClass(new ClassItem(PARENT), false);
    const run = runFor(transient, 1);
    await ctl.selectClassFromTree(new ClassItem(CHILD));
    await run;

    await ctl.selectClassFromTree(new ClassItem(CHILD));

    expect(ctl.state.className).toBe(CHILD);
  });

  it('remembers a class row that failed for a reason other than a busy session', async () => {
    const transient = transientSession();
    onTestFinished(() => {
      transient.logout();
    });
    defineFixture(transient);
    const ctl = controllerOn(transient);
    const dictIndex = ctl.state.dictIndex;
    ctl.state.dictIndex = 9999;
    expect((await ctl.classRow(PARENT)).instVarNames).toEqual([]);
    ctl.state.dictIndex = dictIndex;

    const row = await ctl.classRow(PARENT);

    expect(row.instVarNames).toEqual([]);
  });
});

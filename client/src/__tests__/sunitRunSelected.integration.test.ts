import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import { GciLibrary } from '../gciLibrary';
import * as queries from '../browserQueries';
import { SunitTestController } from '../sunitTestController';
import type { SessionManager, ActiveSession } from '../sessionManager';
import { useIntegrationTest } from './useIntegrationTest';
import { testActiveSession } from './testActiveSession';

/**
 * Run Test(s) on several selected test methods, end to end: the Explorer hands the selected
 * selectors to the SUnit controller's runTestsByName, which runs each on the stone. The
 * fixture has three tests; two are selected, one passing and one failing, and the third must
 * not run.
 *
 * Ungated: SUnit is in the base image. The harness aborts afterward, so the fixture class
 * never reaches the repository.
 */
describe('running several selected tests (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
  });

  const session = (): ActiveSession => testActiveSession(gci, handle);
  const CLASS = 'JasperRunSelectedTestsFixture';

  const defineFixture = (): void => {
    queries.compileClassDefinition(
      session(),
      `TestCase subclass: '${CLASS}' instVarNames: #() classVars: #() ` +
        'classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals',
    );
    queries.compileMethod(session(), CLASS, false, 'tests', 'testPasses\n\tself assert: true');
    queries.compileMethod(session(), CLASS, false, 'tests', 'testFails\n\tself assert: false');
    queries.compileMethod(session(), CLASS, false, 'tests', 'testNotSelected\n\tself assert: true');
  };

  const controller = (): SunitTestController =>
    new SunitTestController({
      getSelectedSession: () => session(),
      onDidChangeSelection: () => ({ dispose: () => {} }),
    } as unknown as SessionManager);

  it('runs every selected test, and only those, reporting each one', async () => {
    defineFixture();
    const ctl = controller();
    try {
      await ctl.runTestsByName('UserGlobals', CLASS, ['testPasses', 'testFails']);

      expect(ctl.resultFor('UserGlobals', CLASS, 'testPasses')?.outcome).toBe('passed');
      expect(ctl.resultFor('UserGlobals', CLASS, 'testFails')?.outcome).toBe('failed');
      expect(ctl.resultFor('UserGlobals', CLASS, 'testNotSelected')).toBeUndefined();
    } finally {
      ctl.dispose();
    }
  }, 60_000);
});

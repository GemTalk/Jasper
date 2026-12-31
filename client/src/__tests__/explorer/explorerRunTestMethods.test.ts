import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', () => ({}));

import * as vscode from 'vscode';
import { ExplorerController, MethodItem } from '../../gemstoneExplorer';
import type { SessionManager, ActiveSession } from '../../sessionManager';

/**
 * Running the selected test methods from the Methods pane. The run goes through the same
 * command every other Run Test uses, so the results land in the Testing view; what the
 * Explorer decides is which selectors to hand it.
 */

const row = (selector: string, isMeta = false) => ({ info: { selector }, isMeta }) as never;

function makeController(isTestClass = true) {
  const sessionManager = {
    getSelectedSession: () => ({ id: 1 }) as ActiveSession,
  } as unknown as SessionManager;
  const ctl = new ExplorerController(sessionManager, undefined, undefined, undefined, {
    isTestClass: () => isTestClass,
    isTestItemUri: () => false,
    resultFor: () => undefined,
    onDidChangeResults: () => ({ dispose: () => {} }),
    revealInTestExplorer: () => Promise.resolve(true),
  });
  ctl.state.dictName = 'UserGlobals';
  ctl.state.dictIndex = 1;
  ctl.state.className = 'AccountTest';
  return ctl;
}

beforeEach(() => vi.clearAllMocks());

describe('running the selected test methods', () => {
  it('runs every selected test in one run', async () => {
    await makeController().runTestMethods([row('testDeposit'), row('testWithdraw')]);

    expect(vscode.commands.executeCommand).toHaveBeenCalledTimes(1);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'gemstone.runSunitMethods',
      'UserGlobals',
      'AccountTest',
      ['testDeposit', 'testWithdraw'],
    );
  });

  it('leaves out selected methods that are not tests, such as setUp', async () => {
    await makeController().runTestMethods([row('setUp'), row('testDeposit'), row('helper')]);

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'gemstone.runSunitMethods',
      'UserGlobals',
      'AccountTest',
      ['testDeposit'],
    );
  });

  it('leaves out class-side methods, which SUnit does not run', async () => {
    await makeController().runTestMethods([row('testDeposit'), row('testHelper', true)]);

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'gemstone.runSunitMethods',
      'UserGlobals',
      'AccountTest',
      ['testDeposit'],
    );
  });

  it('runs nothing, and says so, when no selected method is a test', async () => {
    await makeController().runTestMethods([row('setUp'), row('helper')]);

    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'None of the selected methods is a test.',
    );
  });

  it('runs nothing in a class that is not a test class', async () => {
    await makeController(false).runTestMethods([row('testDeposit')]);

    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });
});

describe('offering Run Test(s) for a selection', () => {
  const KEY = 'gemstone.explorer.methodSelectionHasTest';
  const methodRow = (selector: string, isMeta = false) =>
    new MethodItem(isMeta, { selector, category: 'tests', overrideBits: 0, sessionBit: 0 });

  it('offers it when the selection holds a test, even if a non-test is in it too', () => {
    makeController().syncMethodSelectionContext([methodRow('tearDown'), methodRow('testDeposit')]);

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', KEY, true);
  });

  it('does not offer it when nothing selected is a test', () => {
    makeController().syncMethodSelectionContext([
      methodRow('setUp'),
      methodRow('testHelper', true),
    ]);

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', KEY, false);
  });

  it('does not offer it in a class that is not a test class', () => {
    makeController(false).syncMethodSelectionContext([methodRow('testDeposit')]);

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', KEY, false);
  });

  it('does not offer it for an empty selection', () => {
    makeController().syncMethodSelectionContext([]);

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', KEY, false);
  });
});

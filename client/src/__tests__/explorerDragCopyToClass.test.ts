import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../browserQueries', () => ({
  copyMethodToClass: vi.fn(),
  getClassEnvironments: vi.fn(() => []),
  defaultQueryExecutorUsing: vi.fn(() => () => ''),
}));

import * as vscode from 'vscode';
import * as queries from '../browserQueries';
import { ExplorerController } from '../gemstoneExplorer';
import type { SessionManager } from '../sessionManager';
import {
  _resetAutoCommitStateForTests,
  registerSessionAutoCommit,
} from '../autoCommit/autoCommitState';
import { autoCommitAfterWrite, setAutoCommitFailureHandler } from '../autoCommit/autoCommitRunner';
import { fakeActiveSession } from './fakeActiveSession';

/**
 * Copying dragged methods onto a class. The copy query answers `Copied: …` when the method
 * landed, and a plain sentence when it did not (`Method not found: …`, a class that is gone), so
 * the answer has to be read, not just awaited. A compile the target refuses raises instead.
 * Either way the rest of the drop is still copied, and the notice names what was not.
 */

const payload = (selector: string, isMeta = false) => ({
  selector,
  isMeta,
  category: 'accessing',
  className: 'Source',
  dictName: 'UserGlobals',
  dictIndex: 3,
});

const COMMIT_OK = { success: true, err: { number: 0, message: '' } };
let commit = vi.fn(() => COMMIT_OK);
const session = fakeActiveSession({
  id: 1,
  gci: {
    get GciTsCommit() {
      return commit;
    },
  },
  handle: {},
});

function makeController() {
  const sessionManager = {
    getSelectedSession: () => session,
  } as unknown as SessionManager;
  const ctl = new ExplorerController(sessionManager);
  const reload = vi
    .spyOn(ctl as unknown as { reloadIfCurrent: () => void }, 'reloadIfCurrent')
    .mockImplementation(() => {});
  return { ctl, reload };
}

const copied = (selector: string) => `Copied: Target >> ${selector}`;

/** The copy answers per selector: a string to answer, an Error to throw, or a plain copy. */
function answering(outcomes: Record<string, string | Error> = {}) {
  vi.mocked(queries.copyMethodToClass).mockImplementation((_s, _src, _tgt, _m, selector) => {
    autoCommitAfterWrite(session, 'test write');
    const outcome = outcomes[selector];
    if (outcome instanceof Error) throw outcome;
    return outcome ?? copied(selector);
  });
}

const errorText = () => String(vi.mocked(vscode.window.showErrorMessage).mock.calls[0]?.[0]);

beforeEach(() => {
  vi.clearAllMocks();
  _resetAutoCommitStateForTests();
  setAutoCommitFailureHandler(undefined);
  commit = vi.fn(() => COMMIT_OK);
  answering();
});

describe('ExplorerController.dragCopyToClass', () => {
  it('copies every method and says how many', async () => {
    const { ctl, reload } = makeController();

    await ctl.dragCopyToClass([payload('one'), payload('two')], 'Target');

    expect(queries.copyMethodToClass).toHaveBeenCalledTimes(2);
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      'Copied 2 methods to Target.',
    );
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledWith('Target', 3);
  });

  it('does not claim a copy the stone answered was not made', async () => {
    answering({ two: 'Method not found: two' });
    const { ctl } = makeController();

    await ctl.dragCopyToClass([payload('one'), payload('two')], 'Target');

    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
    expect(errorText()).toContain('Copied 1 of 2 methods from Source to Target: #one.');
    expect(errorText()).toContain('Not copied: #two (Method not found: two).');
  });

  it('still copies the methods after one that failed to compile, and says which in plain words', async () => {
    answering({
      two: new Error('a CompileError occurred (error 1001), undefined symbol  balance'),
    });
    const { ctl } = makeController();

    await ctl.dragCopyToClass([payload('one'), payload('two'), payload('three')], 'Target');

    expect(queries.copyMethodToClass).toHaveBeenCalledTimes(3);
    expect(errorText()).toBe(
      'Copied 2 of 3 methods from Source to Target: #one, #three. ' +
        'Not copied: #two (undefined symbol balance).',
    );
  });

  it('says the class side when the method that failed is on it', async () => {
    answering({ make: 'Method not found: make' });
    const { ctl } = makeController();

    await ctl.dragCopyToClass([payload('make', true), payload('one')], 'Target');

    expect(errorText()).toContain('Not copied: class #make (Method not found: make).');
  });

  it('refreshes the target for the methods that were copied', async () => {
    answering({ two: 'Method not found: two' });
    const { ctl, reload } = makeController();

    await ctl.dragCopyToClass([payload('one'), payload('two')], 'Target');

    expect(reload).toHaveBeenCalledWith('Target', 3);
  });

  it('says plainly that none were copied when every one failed, and refreshes nothing', async () => {
    answering({ one: 'Method not found: one', two: new Error('session gone') });
    const { ctl, reload } = makeController();

    await ctl.dragCopyToClass([payload('one'), payload('two')], 'Target');

    expect(errorText()).toContain('Copied 0 of 2 methods from Source to Target.');
    expect(reload).not.toHaveBeenCalled();
  });

  it('skips methods already in the target class', async () => {
    const { ctl } = makeController();

    await ctl.dragCopyToClass([{ ...payload('one'), className: 'Target' }], 'Target');

    expect(queries.copyMethodToClass).not.toHaveBeenCalled();
  });
});

describe('dragCopyToClass and auto-commit', () => {
  it('commits once for a drop that copied several methods', async () => {
    registerSessionAutoCommit(1, true);
    const { ctl } = makeController();

    await ctl.dragCopyToClass([payload('one'), payload('two'), payload('three')], 'Target');

    expect(commit).toHaveBeenCalledTimes(1);
  });

  it('commits nothing when part of the drop failed, and says so', async () => {
    registerSessionAutoCommit(1, true);
    answering({ two: 'Method not found: two' });
    const { ctl } = makeController();

    await ctl.dragCopyToClass([payload('one'), payload('two')], 'Target');

    expect(commit).not.toHaveBeenCalled();
    expect(errorText()).toContain('Nothing was committed');
  });
});

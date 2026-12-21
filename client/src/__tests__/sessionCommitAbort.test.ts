import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../browserQueries', () => ({
  sessionNeedsCommit: vi.fn(() => false),
  transactionConflicts: vi.fn(() => undefined),
}));

import * as vscode from 'vscode';
import * as queries from '../browserQueries';
import {
  abortConfirmMessage,
  commitConfirmation,
  commitUnsavedWarning,
  createSessionCommitAbort,
  sessionActionConfirmation,
  unsavedTabsOn,
} from '../sessionCommitAbort';
import type { SessionTransactions, TransactionResult } from '../sessionTransactions';
import { parseTransactionConflicts } from '../queries/transactionConflicts';
import { WRITE_WRITE_ANSWER } from '../queries/__tests__/conflictFixtures';
import { DEFAULT_LOGIN } from '../loginTypes';
import { fakeActiveSession } from './fakeActiveSession';

const session = fakeActiveSession({ id: 6, login: { ...DEFAULT_LOGIN, label: 'Test' } });
const OK: TransactionResult = { success: true, err: { number: 0, message: '' } };
const REFUSED: TransactionResult = { success: false, err: { number: 0, message: '' } };
const NOT_IN_TRANSACTION: TransactionResult = {
  success: false,
  err: { number: 2030, message: 'not in a transaction' },
};
const DESCRIPTION = expect.stringMatching(/^Session 6 — /);

function setUp({ tabs = [] as string[] } = {}) {
  const steps: string[] = [];
  const end =
    (action: string) =>
    async (_s: unknown, onLanded?: () => void): Promise<TransactionResult> => {
      steps.push(action);
      onLanded?.();
      return OK;
    };
  const transactions = {
    abort: vi.fn<SessionTransactions['abort']>(end('abort')),
    commit: vi.fn<SessionTransactions['commit']>(end('commit')),
  };
  const announce = vi.fn((action: string) => void steps.push(`announce ${action}`));
  const buttons = createSessionCommitAbort({
    sessionManager: { getSession: () => session },
    transactions,
    announce,
    unsavedTabs: () => tabs,
  });
  return { steps, transactions, announce, buttons };
}

const answer = (choice: string | undefined) =>
  vi
    .mocked(vscode.window.showWarningMessage)
    .mockResolvedValueOnce(choice as unknown as vscode.MessageItem);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(vscode.window.showWarningMessage).mockReset();
  vi.mocked(queries.sessionNeedsCommit).mockReturnValue(false);
});

// The Commit and Abort a person clicks: on a session row, in the Databases panel, on the
// Explorer toolbar or in the Command Palette. Each ends the transaction through the same shared
// commit or abort an agent uses, so Jasper refreshes the same way whoever asked.
describe('the Commit button', () => {
  it('commits through the shared commit and says it succeeded', async () => {
    const { steps, transactions, announce, buttons } = setUp();

    const committed = await buttons.commit(session);

    expect(committed).toBe(true);
    expect(transactions.commit).toHaveBeenCalledWith(session, expect.any(Function));
    expect(steps).toEqual(['commit', 'announce Commit']);
    expect(announce).toHaveBeenCalledWith('Commit', DESCRIPTION, { success: true });
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
  });

  it('from the Command Palette, names the session first and commits nothing if declined', async () => {
    const { transactions, buttons } = setUp();
    answer(undefined);

    const committed = await buttons.commit(session, { ask: true });

    expect(committed).toBe(false);
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      'Commit session 6?',
      expect.objectContaining({ modal: true }),
      'Commit',
    );
    expect(transactions.commit).not.toHaveBeenCalled();
  });

  it('warns that unsaved tabs are left out, and commits once told to go ahead', async () => {
    const { transactions, buttons } = setUp({ tabs: ['Array>>at:'] });
    answer('Commit Anyway');

    const committed = await buttons.commit(session);

    expect(committed).toBe(true);
    const [, options] = vi.mocked(vscode.window.showWarningMessage).mock.calls[0] as unknown as [
      string,
      { detail: string },
    ];
    expect(options.detail).toContain('won’t be committed');
    expect(transactions.commit).toHaveBeenCalled();
  });

  it('names what a refused commit collided on, and offers to open it', async () => {
    const { transactions, announce, buttons } = setUp();
    transactions.commit.mockResolvedValueOnce(REFUSED);
    vi.mocked(queries.transactionConflicts).mockReturnValueOnce(
      parseTransactionConflicts(WRITE_WRITE_ANSWER),
    );

    const committed = await buttons.commit(session);

    expect(committed).toBe(false);
    expect(announce).toHaveBeenCalledWith('Commit', DESCRIPTION, {
      success: false,
      verb: 'refused',
      reason: expect.stringContaining('Write-Write on 2 objects'),
      details: expect.stringContaining('12086785  SymbolDictionary'),
      inspect: expect.any(Function),
    });
  });

  it('says why a commit failed, without reading a conflict set it does not have', async () => {
    const { transactions, announce, buttons } = setUp();
    transactions.commit.mockResolvedValueOnce(NOT_IN_TRANSACTION);

    await buttons.commit(session);

    expect(announce).toHaveBeenCalledWith('Commit', DESCRIPTION, {
      success: false,
      verb: 'failed',
      reason: expect.stringContaining('Begin Transaction'),
      details: undefined,
      inspect: undefined,
    });
    expect(queries.transactionConflicts).not.toHaveBeenCalled();
  });

  it('names the session when it has gone', async () => {
    const { transactions, announce, buttons } = setUp();
    transactions.commit.mockRejectedValueOnce(new Error('Session not found'));

    const committed = await buttons.commit(session);

    expect(committed).toBe(false);
    expect(announce).toHaveBeenCalledWith('Commit', DESCRIPTION, {
      success: false,
      reason: 'Session not found',
    });
  });
});

describe('the Abort button', () => {
  it('aborts a clean transaction through the shared abort without asking, and says so', async () => {
    const { steps, transactions, announce, buttons } = setUp();

    await buttons.abort(session);

    expect(transactions.abort).toHaveBeenCalledWith(session, expect.any(Function));
    expect(steps).toEqual(['abort', 'announce Abort']);
    expect(announce).toHaveBeenCalledWith('Abort', DESCRIPTION, { success: true });
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
  });

  it('warns before discarding uncommitted changes, and discards nothing if declined', async () => {
    const { transactions, buttons } = setUp();
    vi.mocked(queries.sessionNeedsCommit).mockReturnValue(true);
    answer(undefined);

    await buttons.abort(session);

    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      'Abort session 6?',
      expect.objectContaining({ modal: true }),
      'Abort Anyway',
    );
    expect(transactions.abort).not.toHaveBeenCalled();
  });

  it('aborts once told to go ahead', async () => {
    const { transactions, buttons } = setUp();
    vi.mocked(queries.sessionNeedsCommit).mockReturnValue(true);
    answer('Abort Anyway');

    await buttons.abort(session);

    expect(transactions.abort).toHaveBeenCalled();
  });

  it('asks nothing more when the loss was already confirmed', async () => {
    const { transactions, buttons } = setUp();
    vi.mocked(queries.sessionNeedsCommit).mockReturnValue(true);

    await buttons.abort(session, { uncommittedAlreadyConfirmed: true });

    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(queries.sessionNeedsCommit).not.toHaveBeenCalled();
    expect(transactions.abort).toHaveBeenCalled();
  });

  it('from the Command Palette, names the session first', async () => {
    const { transactions, buttons } = setUp();
    answer('Abort');

    await buttons.abort(session, { ask: true });

    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      'Abort session 6?',
      expect.objectContaining({ modal: true }),
      'Abort',
    );
    expect(transactions.abort).toHaveBeenCalled();
  });

  it('says why an abort failed, in words a user can act on', async () => {
    const { transactions, announce, buttons } = setUp();
    transactions.abort.mockResolvedValueOnce(NOT_IN_TRANSACTION);

    await buttons.abort(session);

    expect(announce).toHaveBeenCalledWith('Abort', DESCRIPTION, {
      success: false,
      reason: expect.stringContaining('Begin Transaction'),
    });
  });

  it('names the session when it has gone', async () => {
    const { transactions, announce, buttons } = setUp();
    transactions.abort.mockRejectedValueOnce(new Error('Session not found'));

    await buttons.abort(session);

    expect(announce).toHaveBeenCalledWith('Abort', DESCRIPTION, {
      success: false,
      reason: 'Session not found',
    });
  });
});

describe('the question before a Commit or Abort', () => {
  const LABEL = 'DataCurator on gs64stone (localhost)';

  // A session row, the Databases panel and the Explorer title bar all name the
  // session by where the click landed, so they only interrupt for a loss.
  it('puts up nothing when the caller named the session and nothing is at stake', () => {
    expect(
      sessionActionConfirmation({
        action: 'Commit',
        sessionId: 3,
        sessionLabel: LABEL,
        warning: null,
        ask: false,
      }),
    ).toBeNull();
  });

  // The Command Palette invokes with no argument and acts in the current
  // session — which the palette does not show — so it says which one.
  it.each(['Commit', 'Abort'] as const)('asks which session a palette %s will act on', (action) => {
    expect(
      sessionActionConfirmation({
        action,
        sessionId: 3,
        sessionLabel: LABEL,
        warning: null,
        ask: true,
      }),
    ).toEqual({
      message: `${action} session 3?`,
      detail: LABEL,
      confirmLabel: action,
    });
  });

  it('keeps the warning under the session it belongs to', () => {
    expect(
      sessionActionConfirmation({
        action: 'Abort',
        sessionId: 7,
        sessionLabel: LABEL,
        warning: 'This discards this session’s uncommitted changes.',
        ask: true,
      }),
    ).toEqual({
      message: 'Abort session 7?',
      detail: `${LABEL}\n\nThis discards this session’s uncommitted changes.`,
      confirmLabel: 'Abort Anyway',
    });
  });

  // A row's Abort still warns, and still names the session while doing it.
  it('warns without being asked to, when the caller named the session', () => {
    const confirmation = sessionActionConfirmation({
      action: 'Abort',
      sessionId: 7,
      sessionLabel: LABEL,
      warning: 'This discards this session’s uncommitted changes.',
      ask: false,
    });

    expect(confirmation?.message).toBe('Abort session 7?');
    expect(confirmation?.detail).toContain(LABEL);
    expect(confirmation?.confirmLabel).toBe('Abort Anyway');
  });
});

describe('what the question before an Abort warns about', () => {
  it('needs no confirmation when the transaction is clean', () => {
    expect(abortConfirmMessage(false, [])).toBeNull();
  });

  it('warns about the transaction when there are uncommitted changes', () => {
    expect(abortConfirmMessage(true, [])).toMatch(/uncommitted changes/);
  });

  it('warns that it cannot be sure when the commit state is unknown', () => {
    expect(abortConfirmMessage(undefined, [])).toMatch(/could not be checked/);
  });

  it('asks nothing when unsaved method tabs are all there is, since the abort leaves them alone', () => {
    expect(abortConfirmMessage(false, ['Array>>at:', 'Account comment'])).toBeNull();
  });

  it('names unsaved method tabs beside a loss, and says they keep their text', () => {
    const message = abortConfirmMessage(true, ['Array>>at:', 'Account comment']);

    expect(message).toBe(
      'This discards this session’s uncommitted changes.\n' +
        '2 unsaved edits (Array>>at:, Account comment) stay in their tabs.',
    );
  });

  it('says a single unsaved tab stays in its tab', () => {
    const message = abortConfirmMessage(undefined, ['Array>>at:']);

    expect(message).toContain('1 unsaved edit (Array>>at:) stays in its tab.');
  });
});

describe('what the question before a Commit says about unsaved tabs', () => {
  it('asks nothing when no tab is unsaved', () => {
    expect(commitUnsavedWarning([])).toBeNull();
  });

  it('names unsaved method tabs and says the commit leaves them out', () => {
    expect(commitUnsavedWarning(['Array>>at:'])).toBe(
      '1 unsaved edit (Array>>at:) won’t be committed.',
    );
  });
});

describe("the Commit question names only the committing session's unsaved tabs", () => {
  const sessionNumbered = (id: number) =>
    fakeActiveSession({ id, login: { ...DEFAULT_LOGIN, label: 'Test' } });
  const dirtyTab = (sessionId: number, selector: string) =>
    ({
      uri: vscode.Uri.parse(`gemstone://${sessionId}/Globals/Array/instance/accessing/${selector}`),
      isDirty: true,
      getText: () => '',
    }) as unknown as vscode.TextDocument;
  const documents = [dirtyTab(1, 'at%3A'), dirtyTab(2, 'size')];

  it("names the committing session's own unsaved tabs, never another session's", () => {
    const tabs = unsavedTabsOn(sessionNumbered(1), documents);

    const confirmation = commitConfirmation(sessionNumbered(1), tabs, false);

    expect(confirmation?.detail).toContain('1 unsaved edit (Array>>at:) won’t be committed.');
    expect(confirmation?.detail).not.toContain('size');
    expect(confirmation?.confirmLabel).toBe('Commit Anyway');
  });

  it('commits without asking when only another session has unsaved tabs', () => {
    const tabs = unsavedTabsOn(sessionNumbered(3), documents);

    const confirmation = commitConfirmation(sessionNumbered(3), tabs, false);

    expect(confirmation).toBeNull();
  });
});

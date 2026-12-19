import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../browserQueries', () => ({
  executeFetchString: vi.fn((_session: unknown, _code: string) => ''),
  transactionConflicts: vi.fn(() => undefined),
  BrowserQueryError: class BrowserQueryError extends Error {},
}));

import * as queries from '../browserQueries';
import { registerMcpTools } from '../mcpTools';
import { SESSION_BUSY_MESSAGE } from '../gciLibraryError';
import { createSessionTransactions, type SessionTransactions } from '../sessionTransactions';
import {
  _resetAutoCommitStateForTests,
  getAutoCommitStatus,
  registerSessionAutoCommit,
  setAutoCommitStatus,
} from '../autoCommit/autoCommitState';
import { parseTransactionConflicts } from '../queries/transactionConflicts';
import { WRITE_WRITE_ANSWER } from '../queries/__tests__/conflictFixtures';
import { fakeActiveSession } from './fakeActiveSession';

type Handler = (
  args: Record<string, unknown>,
) => Promise<{ content: Array<{ type: string; text: string }>; isError?: boolean }>;

const session = fakeActiveSession({ id: 7, gci: {}, handle: {}, stoneVersion: '3.7.4' });
const OK = { success: true, err: { number: 0, message: '' } };
const REFUSED = { success: false, err: { number: 0, message: '' } };
const BUSY = { success: false, err: { number: 2203, message: 'call in progress' } };
const NOT_IN_TRANSACTION = {
  success: false,
  err: { number: 2030, message: 'not in a transaction' },
};

function register(transactions: SessionTransactions, moved: number[] = []) {
  const tools = new Map<string, Handler>();
  const server = {
    tool: (name: string, _description: string, _schema: unknown, handler: Handler) =>
      tools.set(name, handler),
  };
  registerMcpTools(
    server as unknown as Parameters<typeof registerMcpTools>[0],
    () => session,
    (id) => moved.push(id),
    undefined,
    undefined,
    undefined,
    transactions,
  );
  return tools;
}

// An agent's abort or commit goes through the same abort and commit as the buttons, so it
// refreshes Jasper the same way; only what it says back is its own.
describe("an agent's abort and commit end the transaction as the buttons do", () => {
  let transactions: {
    abort: Mock<SessionTransactions['abort']>;
    commit: Mock<SessionTransactions['commit']>;
  };
  let tools: Map<string, Handler>;

  beforeEach(() => {
    vi.clearAllMocks();
    transactions = {
      abort: vi.fn<SessionTransactions['abort']>(async () => OK),
      commit: vi.fn<SessionTransactions['commit']>(async () => OK),
    };
    tools = register(transactions);
  });

  it('an abort goes through the shared abort, for the selected session', async () => {
    const result = await tools.get('abort')!({});

    expect(transactions.abort).toHaveBeenCalledWith(session);
    expect(result).toEqual({ content: [{ type: 'text', text: 'Transaction aborted' }] });
  });

  it('a commit goes through the shared commit, for the selected session', async () => {
    const result = await tools.get('commit')!({});

    expect(transactions.commit).toHaveBeenCalledWith(session);
    expect(result).toEqual({ content: [{ type: 'text', text: 'Transaction committed' }] });
  });

  it('neither runs Smalltalk of its own to end the transaction', async () => {
    await tools.get('abort')!({});
    await tools.get('commit')!({});

    expect(queries.executeFetchString).not.toHaveBeenCalled();
  });

  it('an abort that fails is an error that says why, in the words the buttons use', async () => {
    transactions.abort.mockResolvedValueOnce(BUSY);

    const result = await tools.get('abort')!({});

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(`Abort failed — ${SESSION_BUSY_MESSAGE}`);
  });

  it('a refused commit names what it collided on, and is not an error', async () => {
    transactions.commit.mockResolvedValueOnce(REFUSED);
    vi.mocked(queries.transactionConflicts).mockReturnValueOnce(
      parseTransactionConflicts(WRITE_WRITE_ANSWER),
    );

    const result = await tools.get('commit')!({});

    expect(result.isError).toBeUndefined();
    expect(result.content[0].text).toContain('Commit refused — Write-Write on 2 objects');
    expect(result.content[0].text).toContain('12086785  SymbolDictionary');
  });

  it('a refused commit is still reported when its conflicts cannot be read', async () => {
    transactions.commit.mockResolvedValueOnce(REFUSED);

    const result = await tools.get('commit')!({});

    expect(result.content[0].text).toMatch(/^Commit refused — /);
  });

  it('a commit that errors is an error that names the remedy', async () => {
    transactions.commit.mockResolvedValueOnce(NOT_IN_TRANSACTION);

    const result = await tools.get('commit')!({});

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/^Commit failed — /);
    expect(result.content[0].text).toContain('Begin Transaction');
    expect(queries.transactionConflicts).not.toHaveBeenCalled();
  });

  it('a session that has gone is an error', async () => {
    transactions.commit.mockRejectedValueOnce(new Error('Session not found'));

    const result = await tools.get('commit')!({});

    expect(result).toEqual({
      content: [{ type: 'text', text: 'Error: Session not found' }],
      isError: true,
    });
  });

  // The refresh that matters to an agent's next call is the editors and undo list being back in
  // step, which the shared abort does; run the real one, not a stand-in for it.
  it('the agent hears back only once the shared abort has refreshed Jasper', async () => {
    let refreshed = false;
    const own = register(
      createSessionTransactions({
        sessionManager: { abort: () => OK, commit: () => OK },
        refreshAfterAbort: async () => {
          await new Promise((resolve) => setTimeout(resolve, 0));
          refreshed = true;
        },
        refreshAfterCommit: async () => {},
      }),
    );

    await own.get('abort')!({});

    expect(refreshed).toBe(true);
  });
});

// A connection with no window behind it still ends the transaction through the shared code, so
// it still settles a failed auto-commit and re-reads the transaction state.
describe("an agent's abort and commit with no window to refresh", () => {
  function registerWindowless(answer: typeof OK, moved: number[]) {
    const gciSession = fakeActiveSession({
      id: 9,
      gci: { GciTsAbort: () => answer, GciTsCommit: () => answer },
      handle: {},
      stoneVersion: '3.7.4',
    });
    const tools = new Map<string, Handler>();
    const server = {
      tool: (name: string, _description: string, _schema: unknown, handler: Handler) =>
        tools.set(name, handler),
    };
    registerMcpTools(
      server as unknown as Parameters<typeof registerMcpTools>[0],
      () => gciSession,
      (id) => moved.push(id),
    );
    return tools;
  }

  beforeEach(() => _resetAutoCommitStateForTests());

  it.each(['abort', 'commit'])('%s re-reads the transaction state, landed or not', async (tool) => {
    for (const answer of [OK, NOT_IN_TRANSACTION]) {
      const moved: number[] = [];

      await registerWindowless(answer, moved).get(tool)!({});

      expect(moved).toEqual([9]);
    }
  });

  it.each(['abort', 'commit'])('%s that lands resumes a failed auto-commit', async (tool) => {
    registerSessionAutoCommit(9, true);
    setAutoCommitStatus(9, 'failed');

    const result = await registerWindowless(OK, []).get(tool)!({});

    expect(result.isError).toBeUndefined();
    expect(getAutoCommitStatus(9)).toBe('on');
  });
});

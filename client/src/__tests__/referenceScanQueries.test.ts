import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../nbRunner', async (orig) => ({
  ...(await orig()),
  runNbCall: vi.fn(() => Promise.resolve('')),
}));

import * as queries from '../browserQueries';
import { runNbCall, type NbRunOptions } from '../nbRunner';
import type { ActiveSession } from '../sessionManager';

/**
 * The searches behind a guarded delete run under the Explorer's own notification, which has the
 * Cancel. The runner's notification would be a second one, saying the same thing, with a Cancel
 * of its own.
 */
const session = { id: -483 } as ActiveSession;
const optionsOfLastRun = (): NbRunOptions | undefined =>
  vi.mocked(runNbCall).mock.calls.at(-1)?.[3];

beforeEach(() => {
  vi.mocked(runNbCall).mockClear();
});

describe('the searches behind a guarded delete', () => {
  it.each([
    ['senders of a method', () => queries.sendersOfAsync(session, 'at:', 0)],
    ['references to a class', () => queries.referencesToClassInDictAsync(session, 'Account', 1)],
    [
      'methods using an instance variable',
      () => queries.methodsAccessingInstVarAsync(session, 'Account', 'balance', 1),
    ],
    [
      'methods using a class variable',
      () => queries.methodsAccessingClassVarAsync(session, 'Account', 'Registry', 1),
    ],
  ])('show no notification of their own: %s', async (_name, search) => {
    await search();

    expect(optionsOfLastRun()?.suppressNotification).toBe(true);
  });

  it('leave other queued queries their notification', async () => {
    await queries.queuedNbQueryExecutorUsing(session, 'GemStone: Reading…')('1');

    expect(optionsOfLastRun()?.suppressNotification).toBe(false);
  });
});

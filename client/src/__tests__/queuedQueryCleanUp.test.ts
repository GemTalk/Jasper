import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../nbRunner', async (orig) => ({
  ...(await orig()),
  sayStillRunningUnlessItEnds: vi.fn(),
  stoppedRunLetGo: vi.fn(),
}));

import type * as vscode from 'vscode';
import { queuedNbQueryExecutorUsing } from '../browserQueries';
import { NbCancelledError, sayStillRunningUnlessItEnds, stoppedRunLetGo } from '../nbRunner';
import type { ActiveSession } from '../sessionManager';

const cancelled = {
  isCancellationRequested: true,
  onCancellationRequested: () => ({ dispose: () => {} }),
} as unknown as vscode.CancellationToken;

describe('a query queued behind a cancelled one', () => {
  it('calls off the "still running" notice once the clean-up lets go, so a later stop is not reported early', async () => {
    const callOff = vi.fn();
    vi.mocked(sayStillRunningUnlessItEnds).mockReturnValueOnce(callOff);
    let letGo: () => void = () => {};
    vi.mocked(stoppedRunLetGo).mockReturnValueOnce(new Promise<void>((r) => (letGo = r)));
    const session = { id: -992 } as ActiveSession;
    const query = queuedNbQueryExecutorUsing(session, 'Finding references…', cancelled);

    const first = query('1');
    const second = query('2');
    await expect(first).rejects.toBeInstanceOf(NbCancelledError);

    expect(sayStillRunningUnlessItEnds).toHaveBeenCalledWith(session);
    expect(callOff).not.toHaveBeenCalled();
    letGo();
    await expect(second).rejects.toBeInstanceOf(NbCancelledError);
    expect(callOff).toHaveBeenCalledTimes(1);
  });
});

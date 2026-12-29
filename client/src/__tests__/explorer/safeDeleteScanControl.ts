import { vi, type Mock, type MockInstance } from 'vitest';
import { CancellationTokenSource, window } from '../../__mocks__/vscode';
import { NbCancelledError, whenSessionFreeOrRefused } from '../../nbRunner';

type Task = (progress: unknown, token: unknown) => Promise<unknown>;

/**
 * Makes the next progress notification's Cancel get pressed while `scan` runs: the notification's
 * token turns cancelled, and the query rejects as a cancelled non-blocking query does.
 */
export function cancelDuringScan(scan: MockInstance): void {
  const cancel = new CancellationTokenSource();
  (window.withProgress as Mock).mockImplementationOnce((_opts: unknown, task: Task) =>
    task({ report: vi.fn() }, cancel.token),
  );
  scan.mockImplementation(() => {
    cancel.cancel();
    return Promise.reject(new NbCancelledError());
  });
}

/**
 * Makes `scan` run `during` before it answers `rows`, standing in for whatever the user does
 * while the editor stays responsive.
 */
export function whileScanning(scan: MockInstance, during: () => void, rows: unknown[] = []): void {
  scan.mockImplementation(async () => {
    await Promise.resolve();
    during();
    return rows;
  });
}

/**
 * A removal's turn comes with the session free, so the next mocked wait is its delete's. For a
 * test file that mocks nbRunner's `whenSessionFreeOrRefused`.
 */
export function turnComesFree(): void {
  vi.mocked(whenSessionFreeOrRefused).mockImplementationOnce((_session, start) =>
    Promise.resolve({ started: true, value: start() } as never),
  );
}

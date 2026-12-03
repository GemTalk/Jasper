import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', () => ({
  getMethodHistory: vi.fn(() =>
    JSON.stringify([
      {
        index: 2,
        timeStamp: '2026-12-02T10:11:12',
        userId: 'DataCurator',
        category: 'accessing',
        isCurrent: true,
        source: 'total ^ 2',
      },
      {
        index: 1,
        timeStamp: '2026-11-30T09:00:00',
        userId: 'Alice',
        category: 'accessing',
        isCurrent: false,
        source: 'total ^ 1',
      },
    ]),
  ),
}));

import * as vscode from 'vscode';
import { ExplorerController } from '../../gemstoneExplorer';
import type { SessionManager, ActiveSession } from '../../sessionManager';

function controller(session: ActiveSession | undefined): ExplorerController {
  const sessionManager = { getSelectedSession: () => session } as unknown as SessionManager;
  return new ExplorerController(sessionManager);
}

describe("a method's history, opened for the Jasper Assistant", () => {
  it('opens the panel without a message of its own, and says it did', async () => {
    const ctl = controller({ id: 1 } as ActiveSession);

    const told = await ctl.showMethodHistoryForAssistant('OrderLine', 'total', false);

    expect(vscode.window.createWebviewPanel).toHaveBeenCalledWith(
      'gemstoneMethodHistory',
      'Method History: OrderLine>>total',
      expect.anything(),
      expect.anything(),
    );
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
    expect(told).toBe('Opened the Method History of OrderLine>>total.');
  });

  it('says so when no session is selected', async () => {
    const told = await controller(undefined).showMethodHistoryForAssistant(
      'OrderLine',
      'total',
      false,
    );

    expect(told).toBe('No GemStone session is selected.');
  });
});

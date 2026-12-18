import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', () => ({
  getAllClassNamesAsync: vi.fn(),
  isQuietEnding: vi.fn(
    (e: unknown) => (e instanceof Error && e.message === 'busy') || e instanceof NbCancelledError,
  ),
}));

import * as vscode from 'vscode';
import * as queries from '../../browserQueries';
import { NbCancelledError } from '../../nbRunner';
import { ActiveSession } from '../../sessionManager';
import { loadClassPickItems } from '../classPicker';

const session = {} as ActiveSession;

describe('loadClassPickItems', () => {
  beforeEach(() => vi.clearAllMocks());

  it('lists classes alphabetically, not in the order the stone answers them', async () => {
    vi.mocked(queries.getAllClassNamesAsync).mockResolvedValue([
      { dictIndex: 1, dictName: 'SdScanOtherDict', className: 'SdScanTwin2bbc' },
      { dictIndex: 1, dictName: 'SdScanOtherDict', className: 'Apple' },
      { dictIndex: 2, dictName: 'Globals', className: 'Zebra' },
      { dictIndex: 2, dictName: 'Globals', className: 'Mango' },
    ]);

    const items = await loadClassPickItems(session);

    expect(items?.map((i) => i.label)).toEqual(['Apple', 'Mango', 'SdScanTwin2bbc', 'Zebra']);
  });

  it('lists same-named classes by dictionary name, not symbol-list order', async () => {
    vi.mocked(queries.getAllClassNamesAsync).mockResolvedValue([
      { dictIndex: 1, dictName: 'Published', className: 'Twin' },
      { dictIndex: 3, dictName: 'GsEnhancedInspector', className: 'Twin' },
    ]);

    const items = await loadClassPickItems(session);

    expect(items?.map((i) => [i.label, i.description, i.entry.dictIndex])).toEqual([
      ['Twin', 'GsEnhancedInspector', 3],
      ['Twin', 'Published', 1],
    ]);
  });

  it('answers undefined and says why when the class list fails to load', async () => {
    vi.mocked(queries.getAllClassNamesAsync).mockRejectedValue(new Error('stone gone'));

    expect(await loadClassPickItems(session)).toBeUndefined();
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      'Failed to load classes: stone gone',
    );
  });

  it('answers undefined without a second message when the session is busy', async () => {
    vi.mocked(queries.getAllClassNamesAsync).mockRejectedValue(new Error('busy'));

    expect(await loadClassPickItems(session)).toBeUndefined();
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it('answers undefined quietly when the user cancels the load', async () => {
    vi.mocked(queries.getAllClassNamesAsync).mockRejectedValue(new NbCancelledError());

    expect(await loadClassPickItems(session)).toBeUndefined();
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });
});

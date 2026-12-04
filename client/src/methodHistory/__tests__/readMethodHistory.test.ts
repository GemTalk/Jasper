import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', () => ({ getMethodHistory: vi.fn() }));
vi.mock('../methodHistoryServer', () => ({ installMethodHistory: vi.fn(() => true) }));

import { getMethodHistory } from '../../browserQueries';
import { installMethodHistory } from '../methodHistoryServer';
import { methodHistoryLines, readMethodHistory } from '../readMethodHistory';
import { HELPER_MISSING } from '../queries/methodHistory';
import type { ActiveSession } from '../../sessionManager';
import type { MethodVersion } from '../methodHistoryModel';

const session = { id: 1 } as ActiveSession;
const version = (index: number, more: Partial<MethodVersion> = {}): MethodVersion => ({
  index,
  timeStamp: '',
  userId: '',
  category: '',
  isCurrent: false,
  source: '',
  notInHistory: false,
  ...more,
});

describe('reading a method history', () => {
  beforeEach(() => vi.clearAllMocks());

  it('installs the recording helper only when the stone says it is missing, then reads again', () => {
    vi.mocked(getMethodHistory)
      .mockReturnValueOnce(JSON.stringify({ error: HELPER_MISSING }))
      .mockReturnValueOnce(JSON.stringify([version(1, { isCurrent: true })]));

    const versions = readMethodHistory(session, 'OrderLine', 'total', false, undefined);

    expect(installMethodHistory).toHaveBeenCalledTimes(1);
    expect(versions.map((v) => v.index)).toEqual([1]);
  });

  it('passes on any other failure', () => {
    vi.mocked(getMethodHistory).mockReturnValueOnce(JSON.stringify({ error: 'class not found' }));

    expect(() => readMethodHistory(session, 'Nope', 'total', false, undefined)).toThrow(
      'class not found',
    );
    expect(installMethodHistory).not.toHaveBeenCalled();
  });
});

describe('the versions as the assistant is told them', () => {
  it('names each with when, by whom and where it was filed, marking the current one', () => {
    const lines = methodHistoryLines([
      version(2, {
        timeStamp: '2026-12-02T10:11:12',
        userId: 'Ann',
        category: 'accessing',
        isCurrent: true,
      }),
      version(1, { timeStamp: '2026-11-30T09:00:00', userId: 'Bo' }),
    ]);

    expect(lines).toEqual([
      '- [2] 2026-12-02T10:11:12 by Ann, in accessing (current)',
      '- [1] 2026-11-30T09:00:00 by Bo',
    ]);
  });

  it('lists at most a dozen, and counts the older ones', () => {
    const lines = methodHistoryLines(Array.from({ length: 15 }, (_, i) => version(15 - i)));

    expect(lines).toHaveLength(13);
    expect(lines.at(-1)).toBe('- and 3 older');
  });
});

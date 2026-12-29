/** GemStone Search's error toast: a busy session is reported in the results list instead. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import * as vscode from 'vscode';
import { showOmniError } from '../omniSearchCommand';
import { SESSION_BUSY_MESSAGE } from '../../gciLibraryError';

beforeEach(() => vi.mocked(vscode.window.showErrorMessage).mockClear());

describe("GemStone Search's error toast", () => {
  it('stays away for a busy session, which the results list already reports', () => {
    showOmniError(SESSION_BUSY_MESSAGE);
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it('stays away for a busy session even when the message has been wrapped', () => {
    showOmniError(`Search failed: ${SESSION_BUSY_MESSAGE}`);
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it('still shows any other failure', () => {
    showOmniError('The stone went away.');
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      'GemStone Search: The stone went away.',
    );
  });
});

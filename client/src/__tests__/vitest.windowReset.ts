import { beforeEach } from 'vitest';
// The mock itself, not `vscode`: a test file that doesn't mock `vscode` can't import it, and
// `vi.mock` keeps a test file's `vscode` the same object as this one, even after `vi.resetModules()`.
import { __resetWindow } from '../__mocks__/vscode.js';

// Runs before each test file's own hooks, so a test that wants an editor open still sets it there.
beforeEach(() => {
  __resetWindow();
});

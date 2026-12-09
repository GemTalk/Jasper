import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
import * as vscode from 'vscode';

// Tests run in random order, so whichever of these runs second finds what the first one left
// behind unless every test starts with the window empty.
const window = vscode.window as unknown as {
  activeTextEditor: unknown;
  activeNotebookEditor: unknown;
  visibleTextEditors: unknown[];
};

function expectEmptyThenOpenOne(): void {
  expect(window.activeTextEditor).toBeUndefined();
  expect(window.activeNotebookEditor).toBeUndefined();
  expect(window.visibleTextEditors).toEqual([]);
  const editor = { document: {} };
  window.activeTextEditor = editor;
  window.activeNotebookEditor = { notebook: {} };
  window.visibleTextEditors = [editor];
}

describe('every test starts with no editor or notebook open', () => {
  it('finds no editor open, whatever ran before it (first)', expectEmptyThenOpenOne);
  it('finds no editor open, whatever ran before it (second)', expectEmptyThenOpenOne);
  it('finds no editor open, whatever ran before it (third)', expectEmptyThenOpenOne);
});

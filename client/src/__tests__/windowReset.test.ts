import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
import * as vscode from 'vscode';

// Tests run in random order, so whichever of these runs second finds what the first one left
// behind unless every test starts with the window empty.
const window = vscode.window as unknown as {
  activeTextEditor: unknown;
  activeNotebookEditor: unknown;
  visibleTextEditors: unknown[];
  tabGroups: { all: unknown[] };
};

function expectEmptyThenOpenOne(): void {
  expect(window.activeTextEditor).toBeUndefined();
  expect(window.activeNotebookEditor).toBeUndefined();
  expect(window.visibleTextEditors).toEqual([]);
  expect(window.tabGroups.all).toEqual([]);
  const editor = { document: {} };
  window.activeTextEditor = editor;
  window.activeNotebookEditor = { notebook: {} };
  window.visibleTextEditors = [editor];
  window.tabGroups.all = [{ tabs: [{ input: {} }] }];
}

describe('every test starts with no editor, notebook or tab open', () => {
  it('finds the window empty, whatever ran before it (first)', expectEmptyThenOpenOne);
  it('finds the window empty, whatever ran before it (second)', expectEmptyThenOpenOne);
  it('finds the window empty, whatever ran before it (third)', expectEmptyThenOpenOne);
});

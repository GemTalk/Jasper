import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', () => ({
  getClassesWithCategory: vi.fn(() => []),
  getClassEnvironments: vi.fn(() => []),
  getDictionaryNames: vi.fn(() => []),
  getDefinedInstVarCounts: vi.fn(() => new Map()),
  getDefinedClassVarCounts: vi.fn(() => new Map()),
  getClassHierarchy: vi.fn(() => []),
  getClassDescendantNames: vi.fn(() => []),
  getMethodInstVarAccess: vi.fn(() => []),
}));
vi.mock('../../refactoring/extractSuperclassCommand', () => ({
  insertSuperclassCommand: vi.fn(async () => ({ newClass: 'Inserted', applied: 1 })),
  extractSuperclassCommand: vi.fn(),
}));

import * as vscode from 'vscode';
import {
  ExplorerController,
  HierarchyItem,
  registerGemStoneExplorer,
} from '../../gemstoneExplorer';
import type { ActiveSession, SessionManager } from '../../sessionManager';

/**
 * Every Explorer command that reshapes a class (Rename Class, Insert or Extract Superclass, Split
 * Class, a Class History revert) ends in the same refresh, and any of them can rename a class or
 * add one. The hover and Go to Definition find classes in a cached list of names, so that refresh
 * has to tell the list to drop what it holds.
 */
describe('reshaping a class tells the class-name list it may be out of date', () => {
  it('tells it once per reshape', async () => {
    const classNamesChanged = vi.fn();
    const ctl = new ExplorerController(
      { getSelectedSession: () => undefined } as unknown as SessionManager,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      classNamesChanged,
    );

    await (
      ctl as unknown as { refreshAfterClassReshape: (c: string) => Promise<void> }
    ).refreshAfterClassReshape('Renamed');

    expect(classNamesChanged).toHaveBeenCalledTimes(1);
  });
});

describe('the Explorer passes on that it may be out of date', () => {
  it('tells whoever registered it when Insert Superclass adds a class', async () => {
    vi.mocked(vscode.window.createTreeView).mockImplementation(
      () =>
        ({
          onDidChangeVisibility: vi.fn(),
          onDidChangeCheckboxState: vi.fn(),
          onDidChangeSelection: vi.fn(),
          onDidCollapseElement: vi.fn(),
          onDidExpandElement: vi.fn(),
          reveal: vi.fn(),
          dispose: vi.fn(),
          selection: [],
        }) as never,
    );
    const session = { id: 1 } as ActiveSession;
    const classNamesChanged = vi.fn();
    registerGemStoneExplorer(
      {
        subscriptions: [],
        globalState: { get: vi.fn(), update: vi.fn(async () => {}), keys: () => [] },
        extensionPath: '/x',
      } as unknown as vscode.ExtensionContext,
      {
        getSelectedSession: () => session,
        resolveSession: () => Promise.resolve(session),
        onDidChangeSelection: vi.fn(() => ({ dispose: vi.fn() })),
        onDidRemoveSession: vi.fn(() => ({ dispose: vi.fn() })),
      } as unknown as SessionManager,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      classNamesChanged,
    );
    const insertSuperclass = vi
      .mocked(vscode.commands.registerCommand)
      .mock.calls.find((c) => c[0] === 'gemstone.explorer.insertSuperclass')![1];

    insertSuperclass(new HierarchyItem('Circle', 'UserGlobals', 'self', 0, false));

    await vi.waitFor(() => expect(classNamesChanged).toHaveBeenCalledTimes(1));
  });
});

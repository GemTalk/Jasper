import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
import * as vscode from 'vscode';
import { registerBookmarks } from '../registerBookmarks';
import { bookmarkCommands, CommandDeps } from '../bookmarkCommands';
import { forgetBookmarkedObjects, isBookmarkedObject, markBookmarked } from '../bookmarkedObjects';
import type { SessionManager } from '../../sessionManager';

function memento(): vscode.Memento {
  const values = new Map<string, unknown>();
  return {
    get: <T>(key: string, d?: T) => (values.has(key) ? values.get(key) : d) as T,
    update: async (key: string, value: unknown) => void values.set(key, value),
    keys: () => [...values.keys()],
  };
}

function setUp() {
  const removed = new vscode.EventEmitter<number>();
  const sessionManager = {
    getSelectedSession: () => undefined,
    onDidChangeSelection: new vscode.EventEmitter<number | null>().event,
    onDidRemoveSession: removed.event,
  } as unknown as SessionManager;
  const explorer = {
    bookmarkFor: vi.fn(),
    revealDocument: vi.fn(),
    watchBookmarks: vi.fn(() => ({ dispose: () => {} })),
  };
  const context = {
    globalState: memento(),
    subscriptions: [] as vscode.Disposable[],
  } as unknown as vscode.ExtensionContext;
  registerBookmarks(context, sessionManager, explorer);
  return { removed, explorer, context };
}

beforeEach(() => {
  vi.clearAllMocks();
  forgetBookmarkedObjects(1);
});

describe('turning bookmarks on at activation', () => {
  it('registers every bookmark command', () => {
    setUp();

    const registered = vi.mocked(vscode.commands.registerCommand).mock.calls.map((c) => c[0]);

    expect(registered.sort()).toEqual(Object.keys(bookmarkCommands({} as CommandDeps)).sort());
  });

  it('has the Explorer mark the rows of saved bookmarks', () => {
    const { explorer } = setUp();

    expect(explorer.watchBookmarks).toHaveBeenCalledOnce();
  });

  it('forgets a session’s object bookmarks once the session is gone', () => {
    const { removed } = setUp();
    markBookmarked(1, 5001n);

    removed.fire(1);

    expect(isBookmarkedObject(1, 5001n)).toBe(false);
  });
});

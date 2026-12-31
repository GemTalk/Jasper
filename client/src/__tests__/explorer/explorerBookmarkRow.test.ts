import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', () => ({
  getClassEnvironments: vi.fn(() => []),
}));

import * as vscode from 'vscode';
import { ClassItem, ExplorerController, HierarchyItem, MethodItem } from '../../gemstoneExplorer';
import type { SessionManager, ActiveSession } from '../../sessionManager';

function makeController() {
  const session = { id: 1 } as unknown as ActiveSession;
  const sessionManager = { getSelectedSession: () => session } as unknown as SessionManager;
  const ctl = new ExplorerController(sessionManager);
  ctl.state.dictName = 'UserGlobals';
  ctl.state.dictIndex = 2;
  ctl.state.className = 'Account';
  return ctl;
}

const methodRow = (isMeta: boolean, selector: string) =>
  new MethodItem(isMeta, { selector } as ConstructorParameters<typeof MethodItem>[1]);

beforeEach(() => {
  vi.clearAllMocks();
});

describe('what an Explorer row bookmarks', () => {
  it('bookmarks a class row as that class in the dictionary the Explorer shows', () => {
    expect(makeController().bookmarkFor(new ClassItem('Account'))).toEqual({
      kind: 'class',
      dictionary: 'UserGlobals',
      className: 'Account',
    });
  });

  it('bookmarks a Hierarchy row in the dictionary that holds that class', () => {
    const row = new HierarchyItem('Object', 'Globals', 'ancestor', 0, true);

    expect(makeController().bookmarkFor(row)).toEqual({
      kind: 'class',
      dictionary: 'Globals',
      className: 'Object',
    });
  });

  it('bookmarks a method row as the method on the side it is listed under', () => {
    expect(makeController().bookmarkFor(methodRow(true, 'new'))).toEqual({
      kind: 'method',
      dictionary: 'UserGlobals',
      className: 'Account',
      isMeta: true,
      selector: 'new',
    });
  });

  it('refuses a Hierarchy row no dictionary holds, and says why', () => {
    const row = new HierarchyItem('Gone', 'Globals', 'ancestor', 0, true, undefined, 3, 'unbound');

    expect(makeController().bookmarkFor(row)).toBeUndefined();
    expect(vi.mocked(vscode.window.showWarningMessage)).toHaveBeenCalledWith(
      expect.stringContaining('Bookmark is not available here.'),
    );
  });

  it('bookmarks nothing for a row that stands for no class or method', () => {
    expect(makeController().bookmarkFor({})).toBeUndefined();
  });
});

describe('how an Explorer row shows it is bookmarked', () => {
  const bookmarkedOnly = (...names: string[]) => {
    const changed = new vscode.EventEmitter<void>();
    return {
      changed,
      isBookmarked: (b: { className: string; selector?: string }) =>
        names.includes(b.selector ?? b.className),
      onDidChange: changed.event,
    };
  };

  it('marks a bookmarked class row, so its menu offers Remove Bookmark', () => {
    const ctl = makeController();
    ctl.watchBookmarks(bookmarkedOnly('Account'));
    const row = new ClassItem('Account');

    ctl.markBookmarked(row);

    expect(row.contextValue).toBe('explorerClass.novars.bookmarked');
  });

  it('leaves a row that is not bookmarked as it was', () => {
    const ctl = makeController();
    ctl.watchBookmarks(bookmarkedOnly('Ledger'));
    const row = new ClassItem('Account');

    ctl.markBookmarked(row);

    expect(row.contextValue).toBe('explorerClass.novars');
  });

  it('puts the mark after a test row’s own, which its menus anchor on', () => {
    const ctl = makeController();
    ctl.watchBookmarks(bookmarkedOnly('Account'));
    const row = new ClassItem('Account');
    row.contextValue = 'explorerClass.novars.test.running';

    ctl.markBookmarked(row);

    expect(row.contextValue).toBe('explorerClass.novars.test.running.bookmarked');
  });

  it('takes the mark off once the bookmark is removed, and never doubles it', () => {
    const ctl = makeController();
    const source = bookmarkedOnly('Account');
    ctl.watchBookmarks(source);
    const row = new ClassItem('Account');
    ctl.markBookmarked(row);
    ctl.markBookmarked(row);
    expect(row.contextValue).toBe('explorerClass.novars.bookmarked');

    ctl.watchBookmarks(bookmarkedOnly());
    ctl.markBookmarked(row);

    expect(row.contextValue).toBe('explorerClass.novars');
  });

  it('marks a bookmarked method row', () => {
    const ctl = makeController();
    ctl.watchBookmarks(bookmarkedOnly('deposit:'));
    const row = methodRow(false, 'deposit:');

    ctl.markBookmarked(row);

    expect(row.contextValue).toMatch(/^explorerMethod.*\.bookmarked$/);
  });

  it('never marks a Hierarchy row no dictionary holds, and says nothing about it', () => {
    const ctl = makeController();
    ctl.watchBookmarks(bookmarkedOnly('Gone'));
    const row = new HierarchyItem('Gone', 'Globals', 'ancestor', 0, true, undefined, 3, 'unbound');

    ctl.markBookmarked(row);

    expect(row.contextValue).toBe('explorerHierClassUnbound');
    expect(vi.mocked(vscode.window.showWarningMessage)).not.toHaveBeenCalled();
  });

  it('keeps a bookmarked row’s own icon', () => {
    const ctl = makeController();
    ctl.watchBookmarks(bookmarkedOnly('Account'));
    const row = new ClassItem('Account');
    const own = row.iconPath;

    ctl.markBookmarked(row);

    expect(row.iconPath).toBe(own);
  });

  it('marks bookmarked rows as the Classes, Hierarchy and Methods panes draw them', () => {
    const ctl = makeController();
    ctl.watchBookmarks(bookmarkedOnly('Account', 'deposit:'));

    const drawn = [
      ctl.classProvider.getTreeItem(new ClassItem('Account')),
      ctl.hierarchyProvider.getTreeItem(
        new HierarchyItem('Account', 'UserGlobals', 'self', 0, true, undefined, 2, 'bound'),
      ),
      ctl.methodProvider.getTreeItem(methodRow(false, 'deposit:')),
    ];

    expect(drawn.map((row) => row.contextValue?.endsWith('.bookmarked'))).toEqual([
      true,
      true,
      true,
    ]);
  });

  it('redraws the class, Hierarchy and method panes when bookmarks change', () => {
    const ctl = makeController();
    const source = bookmarkedOnly();
    ctl.watchBookmarks(source);
    const redraws = [ctl.classProvider, ctl.hierarchyProvider, ctl.methodProvider].map((p) =>
      vi.spyOn(p, 'refresh'),
    );

    source.changed.fire();

    for (const redraw of redraws) expect(redraw).toHaveBeenCalledOnce();
  });
});

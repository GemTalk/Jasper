import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
import * as fs from 'fs';
import * as path from 'path';
import { bookmarkCommands, CommandDeps } from '../bookmarkCommands';

/** Where bookmarks appear in VS Code: the manifest wiring no unit test reaches otherwise. */

interface MenuEntry {
  command: string;
  when?: string;
  group?: string;
}

const root = path.resolve(__dirname, '..', '..', '..', '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8')) as {
  contributes: {
    commands: { command: string; title: string; icon?: string | { light: string; dark: string } }[];
    menus: Record<string, MenuEntry[]>;
    views: Record<string, { id: string; name: string }[]>;
    viewsWelcome: { view: string; contents: string; when?: string }[];
  };
};
const { commands, menus, views, viewsWelcome } = pkg.contributes;
const titleOf = (id: string) => commands.find((c) => c.command === id)?.title;
const entries = (menu: string, id: string) => (menus[menu] ?? []).filter((e) => e.command === id);

/** Whether a menu's `when` picks the row; clauses about anything but the row count as true. */
function matchesRow(when: string, view: string, viewItem: string): boolean {
  return when.split('&&').every((clause) => {
    const c = clause.trim();
    const anyView = /^\((view == \S+(?: \|\| view == \S+)*)\)$/.exec(c);
    if (anyView) return anyView[1].split(' || ').some((v) => v === `view == ${view}`);
    const eq = /^(view|viewItem) == (\S+)$/.exec(c);
    if (eq) return (eq[1] === 'view' ? view : viewItem) === eq[2];
    const re = /^(view|viewItem) =~ \/(.*)\/$/.exec(c);
    if (re) return new RegExp(re[2]).test(re[1] === 'view' ? view : viewItem);
    return true;
  });
}

describe('the Bookmarks view', () => {
  it('sits in the GemStone side bar just below Breakpoints, named Bookmarks', () => {
    const ids = views.gemstone.map((v) => v.id);

    expect(ids.indexOf('gemstoneBookmarks')).toBe(ids.indexOf('gemstoneBreakpoints') + 1);
    expect(views.gemstone.find((v) => v.id === 'gemstoneBookmarks')?.name).toBe('Bookmarks');
  });

  it('says how to add one when there are none, unless the saved ones cannot be read', () => {
    const welcome = viewsWelcome.filter((w) => w.view === 'gemstoneBookmarks');

    expect(welcome).toHaveLength(1);
    expect(welcome[0].contents).toBe(
      'No bookmarks yet. Add one from a class or method in the GemStone Explorer, or from an Inspector.',
    );
    expect(welcome[0].when).toBe('!gemstone.bookmarksUnreadable');
  });

  it('offers Remove Bookmark on every row, as a button and in the right-click menu', () => {
    const remove = entries('view/item/context', 'gemstone.bookmarks.remove');

    for (const viewItem of ['gemstoneBookmark', 'gemstoneBookmarkObject']) {
      const groups = remove
        .filter((e) => matchesRow(e.when ?? '', 'gemstoneBookmarks', viewItem))
        .map((e) => e.group);
      expect(groups.some((g) => g?.startsWith('inline'))).toBe(true);
      expect(groups.some((g) => !g?.startsWith('inline'))).toBe(true);
    }
  });
});

describe('the bookmark commands', () => {
  it('are named in plain words', () => {
    expect(titleOf('gemstone.bookmarks.show')).toBe('Bookmarks');
    expect(titleOf('gemstone.bookmarks.add')).toBe('Add Bookmark');
    expect(titleOf('gemstone.bookmarks.remove')).toBe('Remove Bookmark');
    expect(titleOf('gemstone.bookmarks.removeHere')).toBe('Remove Bookmark');
  });

  it('each have a handler', () => {
    const handlers = Object.keys(bookmarkCommands({} as CommandDeps));
    const declared = commands
      .map((c) => c.command)
      .filter((c) => c.startsWith('gemstone.bookmarks.'));

    expect(handlers.sort()).toEqual(declared.sort());
  });

  it('hide from the Command Palette the ones that need a row or a panel', () => {
    const hidden = (menus.commandPalette ?? [])
      .filter((e) => e.when === 'false')
      .map((e) => e.command);

    expect(hidden).toEqual(
      expect.arrayContaining([
        'gemstone.bookmarks.open',
        'gemstone.bookmarks.removeHere',
        'gemstone.bookmarks.toggleObject',
      ]),
    );
  });
});

const explorerRows: [string, string, string][] = [
  ['a class', 'gemstoneExplorerClasses', 'explorerClass'],
  [
    'a commented class with no variables',
    'gemstoneExplorerClasses',
    'explorerClass.novars.commented',
  ],
  ['a test class', 'gemstoneExplorerClasses', 'explorerClass.novars.test'],
  ['a running test class', 'gemstoneExplorerClasses', 'explorerClass.test.running'],
  ['a class in the Hierarchy pane', 'gemstoneExplorerClassHierarchy', 'explorerHierClass'],
  [
    'a test class in the Hierarchy pane',
    'gemstoneExplorerClassHierarchy',
    'explorerHierClass.test',
  ],
  ['a method', 'gemstoneExplorerMethods', 'explorerMethod.up.session'],
  ['a test method', 'gemstoneExplorerMethods', 'explorerMethod.test'],
  ['an instance method listed side by side', 'gemstoneExplorerInstanceMethods', 'explorerMethod'],
  ['a class method listed side by side', 'gemstoneExplorerClassMethods', 'explorerMethod.test'],
];

describe('a bookmarked row in the Explorer', () => {
  const others = (menus['view/item/context'] ?? []).filter(
    (e) => !e.command.startsWith('gemstone.bookmarks.'),
  );

  it.each(explorerRows)('keeps every other action on %s row', (_what, view, viewItem) => {
    const before = others.filter((e) => matchesRow(e.when ?? '', view, viewItem));
    const after = others.filter((e) => matchesRow(e.when ?? '', view, `${viewItem}.bookmarked`));

    expect(after).toEqual(before);
  });

  it.each(explorerRows)(
    'offers Remove Bookmark as a filled-bookmark button and in the menu on %s row, and no Add Bookmark',
    (_what, view, viewItem) => {
      const bookmarked = `${viewItem}.bookmarked`;
      const groups = (id: string) =>
        entries('view/item/context', id)
          .filter((e) => matchesRow(e.when ?? '', view, bookmarked))
          .map((e) => (e.group?.startsWith('inline') ? 'button' : 'menu'))
          .sort();

      expect(groups('gemstone.bookmarks.removeHere')).toEqual(['button']);
      expect(groups('gemstone.bookmarks.remove')).toEqual(['menu']);
      expect(groups('gemstone.bookmarks.add')).toEqual([]);
    },
  );

  it('removes from an Explorer row with the filled bookmark, as the Inspector does', () => {
    const removeHere = commands.find((c) => c.command === 'gemstone.bookmarks.removeHere');

    expect(removeHere?.title).toBe('Remove Bookmark');
    expect(removeHere?.icon).toEqual({
      light: 'resources/icons/bookmark-filled-light.svg',
      dark: 'resources/icons/bookmark-filled-dark.svg',
    });
  });

  it('keeps the row button out of the Command Palette', () => {
    expect(entries('commandPalette', 'gemstone.bookmarks.removeHere')).toEqual([
      expect.objectContaining({ when: 'false' }),
    ]);
  });

  it('removes from the Bookmarks view with an X, so a row never shows the bookmark twice', () => {
    expect(commands.find((c) => c.command === 'gemstone.bookmarks.remove')?.icon).toBe('$(close)');
  });
});

describe('Add Bookmark in the Explorer', () => {
  const add = entries('view/item/context', 'gemstone.bookmarks.add');

  it.each(explorerRows)(
    'is a bookmark button and a menu item on %s row that is not bookmarked',
    (_what, view, viewItem) => {
      const groups = add
        .filter((e) => matchesRow(e.when ?? '', view, viewItem))
        .map((e) => (e.group?.startsWith('inline') ? 'button' : 'menu'))
        .sort();

      expect(groups).toEqual(['button', 'menu']);
    },
  );

  it('is never offered on a Hierarchy row no dictionary holds', () => {
    expect(
      add.filter((e) =>
        matchesRow(e.when ?? '', 'gemstoneExplorerClassHierarchy', 'explorerHierClassUnbound'),
      ),
    ).toEqual([]);
  });

  it.each([
    ['a dictionary', 'gemstoneExplorerDicts', 'explorerDict'],
    ['a class category', 'gemstoneExplorerCategories', 'explorerCategory'],
    ['an instance variable', 'gemstoneExplorerClasses', 'explorerIvar'],
    ['a method category', 'gemstoneExplorerMethods', 'explorerProtocol'],
  ])('does not appear on %s row, which is no class or method', (_what, view, viewItem) => {
    expect(add.filter((e) => matchesRow(e.when ?? '', view, viewItem))).toEqual([]);
  });
});

describe('bookmarks in the method and class definition editors', () => {
  it('offers Add Bookmark when what it shows is not bookmarked, and Remove Bookmark when it is', () => {
    expect(entries('editor/context', 'gemstone.bookmarks.add').map((e) => e.when)).toEqual([
      'gemstone.bookmarkableEditorActive && !gemstone.activeEditorBookmarked',
    ]);
    expect(entries('editor/context', 'gemstone.bookmarks.remove').map((e) => e.when)).toEqual([
      'gemstone.bookmarkableEditorActive && gemstone.activeEditorBookmarked',
    ]);
  });
});

describe('the bookmark button on a method or class definition tab', () => {
  it('is the outline bookmark on a tab whose method or class is not bookmarked', () => {
    expect(entries('editor/title', 'gemstone.bookmarks.add').map((e) => e.when)).toEqual([
      'resourcePath in gemstone.bookmarkableEditorPaths && resourcePath not in gemstone.bookmarkedEditorPaths',
    ]);
    expect(commands.find((c) => c.command === 'gemstone.bookmarks.add')?.icon).toBe('$(bookmark)');
  });

  it('is the filled bookmark, which removes it, on a tab whose method or class is bookmarked', () => {
    expect(entries('editor/title', 'gemstone.bookmarks.removeHere').map((e) => e.when)).toEqual([
      'resourcePath in gemstone.bookmarkedEditorPaths',
    ]);
  });

  it('sits in the title bar itself, not its … menu', () => {
    const groups = ['gemstone.bookmarks.add', 'gemstone.bookmarks.removeHere'].flatMap((id) =>
      entries('editor/title', id).map((e) => e.group),
    );

    expect(groups.every((g) => g?.startsWith('navigation'))).toBe(true);
  });
});

describe('the Inspectors', () => {
  it('have no bookmark button on their title bar, since each column has its own', () => {
    const inspectorEntries = (menus['editor/title'] ?? []).filter(
      (e) => e.command.startsWith('gemstone.bookmarks.') && (e.when ?? '').includes('Inspector'),
    );

    expect(inspectorEntries).toEqual([]);
  });

  it('draw the filled bookmark that also exists as an icon file', () => {
    const icon = commands.find((c) => c.command === 'gemstone.bookmarks.removeHere')?.icon;

    for (const file of Object.values(icon as object)) {
      expect(fs.existsSync(path.join(root, file as string))).toBe(true);
    }
  });
});

describe('the extension’s wiring of bookmarks', () => {
  const extension = fs.readFileSync(path.join(root, 'client', 'src', 'extension.ts'), 'utf-8');

  it('registers the bookmarks at activation', () => {
    expect(extension).toContain('registerBookmarks(');
  });
});

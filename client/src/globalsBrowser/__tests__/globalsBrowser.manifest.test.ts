import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Where the Globals tab's two commands appear, and the extension wiring no unit test
 * can reach without starting the whole extension.
 *
 * Menu placement is a manifest-only choice. Show Globals belongs on dictionary rows
 * and nowhere else; Inspect belongs on a Globals tab row, where it replaces VS Code's
 * Cut / Copy / Paste. Neither can run from the Command Palette, since each needs the
 * row it was invoked on.
 */

interface MenuEntry {
  command: string;
  when?: string;
  group?: string;
}

const root = path.resolve(__dirname, '..', '..', '..', '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8')) as {
  contributes: {
    commands: { command: string; title: string }[];
    menus: Record<string, MenuEntry[]>;
  };
};
const menus = pkg.contributes.menus;
const entriesFor = (menu: string, command: string): MenuEntry[] =>
  (menus[menu] ?? []).filter((e) => e.command === command);

describe('Show Globals in the menus', () => {
  it('is a command titled Show Globals', () => {
    expect(pkg.contributes.commands).toContainEqual(
      expect.objectContaining({ command: 'gemstone.explorer.showGlobals', title: 'Show Globals' }),
    );
  });

  it('appears on dictionary rows of the Dictionaries pane, and on no other row', () => {
    const entries = entriesFor('view/item/context', 'gemstone.explorer.showGlobals');

    expect(entries).toHaveLength(1);
    expect(entries[0].when).toBe('view == gemstoneExplorerDicts && viewItem == explorerDict');
  });

  it('is a right-click item, not an icon on the row', () => {
    const [entry] = entriesFor('view/item/context', 'gemstone.explorer.showGlobals');

    expect(entry.group).not.toMatch(/^inline/);
  });

  it('is hidden from the Command Palette', () => {
    expect(entriesFor('commandPalette', 'gemstone.explorer.showGlobals')).toEqual([
      { command: 'gemstone.explorer.showGlobals', when: 'false' },
    ]);
  });
});

describe('Inspect in the Globals tab menu', () => {
  it('is a command titled Inspect', () => {
    expect(pkg.contributes.commands).toContainEqual(
      expect.objectContaining({ command: 'gemstone.globals.inspect', title: 'Inspect' }),
    );
  });

  it('appears only over a global’s row in a Globals tab', () => {
    expect(entriesFor('webview/context', 'gemstone.globals.inspect')).toEqual([
      {
        command: 'gemstone.globals.inspect',
        when: "webviewId == 'gemstoneGlobalsBrowser' && webviewSection == 'globalRow'",
      },
    ]);
  });

  it('is hidden from the Command Palette', () => {
    expect(entriesFor('commandPalette', 'gemstone.globals.inspect')).toEqual([
      { command: 'gemstone.globals.inspect', when: 'false' },
    ]);
  });
});

describe('the extension’s wiring of the Globals tab', () => {
  const extension = fs.readFileSync(path.join(root, 'client', 'src', 'extension.ts'), 'utf-8');

  it('registers the tab’s commands, inspecting in the session it is given', () => {
    expect(extension).toMatch(
      /GlobalsBrowser\.registerCommands\(\{\s*reveal: revealInspect,\s*inspect: \(session, code, label\) => codeExecutor\.inspectExpressionIn\(session, code, label\),\s*\}\)/,
    );
  });

  it('re-reads open Globals tabs whenever the session’s view is replaced, as an abort does', () => {
    const start = extension.indexOf('const refreshAfterViewReplaced = async');
    const end = extension.indexOf('\n  };\n', start);
    expect(start).toBeGreaterThan(-1);

    expect(extension.slice(start, end)).toContain('GlobalsBrowser.refreshForSession(session.id);');
  });
});

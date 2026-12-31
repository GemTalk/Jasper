import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

/**
 * An instance-variable row's two removals are separate commands, as the Methods pane's are
 * (explorerRemoveMethods.manifest.test.ts): the inline 🗑 (`removeInstVar`) acts on its own row,
 * and the context menu's entry (`removeInstVars`) acts on the selection.
 */

interface MenuEntry {
  command: string;
  when?: string;
  group?: string;
}

const pkg = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'package.json'), 'utf-8'),
) as {
  contributes: {
    commands: { command: string; title?: string }[];
    menus: Record<string, MenuEntry[]>;
  };
};

const itemContext = pkg.contributes.menus['view/item/context'];
const palette = pkg.contributes.menus['commandPalette'];
const REMOVE_ROW = 'gemstone.explorer.removeInstVar';
const REMOVE_SELECTION = 'gemstone.explorer.removeInstVars';
const isInline = (e: MenuEntry) => (e.group ?? '').startsWith('inline');
const entries = (command: string) => itemContext.filter((e) => e.command === command);

describe('Removing instance variables from the Classes pane', () => {
  it('offers the trash button inline, and only inline', () => {
    expect(entries(REMOVE_ROW).filter(isInline)).toHaveLength(1);
    expect(entries(REMOVE_ROW).filter((e) => !isInline(e))).toHaveLength(0);
  });

  it('offers the selection removal on the right-click menu, and only there', () => {
    expect(entries(REMOVE_SELECTION).filter((e) => !isInline(e))).toHaveLength(1);
    expect(entries(REMOVE_SELECTION).filter(isInline)).toHaveLength(0);
  });

  it('offers both on the same rows', () => {
    const rowWhen = entries(REMOVE_ROW)[0].when;
    expect(entries(REMOVE_SELECTION)[0].when).toBe(rowWhen);
  });

  it('titles the menu item for one or several, ending in … since it asks first', () => {
    const title = pkg.contributes.commands.find((c) => c.command === REMOVE_SELECTION)?.title;
    expect(title).toBe('Remove Instance Variable(s)…');
  });

  it('keeps both out of the Command Palette', () => {
    expect(palette.find((e) => e.command === REMOVE_ROW)?.when).toBe('false');
    expect(palette.find((e) => e.command === REMOVE_SELECTION)?.when).toBe('false');
  });
});

import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

type Menu = { command: string; when?: string; group?: string };
type Command = { command: string; icon?: string };
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../package.json'), 'utf8'));
const COMMAND = 'gemstone.explorer.searchClassMethods';

describe("the Methods pane's search button", () => {
  it('sits on the Methods pane title bar, among its buttons', () => {
    const entries = (manifest.contributes.menus['view/title'] as Menu[]).filter(
      (m) => m.command === COMMAND,
    );
    expect(entries).toHaveLength(1);
    // Hidden while the side-by-side lists are open: they have their own.
    expect(entries[0].when).toBe(
      'view == gemstoneExplorerMethods && !gemstone.explorer.sideBySide',
    );
    expect(entries[0].group).toMatch(/^navigation/);
  });

  it('shows a magnifier, the find icon', () => {
    const command = (manifest.contributes.commands as Command[]).find((c) => c.command === COMMAND);
    expect(command?.icon).toBe('$(search)');
  });
});

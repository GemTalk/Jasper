import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

type Menu = { command: string; when?: string; group?: string };
const root = path.join(__dirname, '../../../..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const menus = manifest.contributes.menus as Record<string, Menu[]>;

describe("GemStone Search button in VS Code's own Search view", () => {
  const entries = menus['view/title'].filter((m) =>
    m.when?.includes('view == workbench.view.search'),
  );
  const command = manifest.contributes.commands.find(
    (c: { command: string }) => c.command === 'gemstone.search.fromSearchView',
  );

  it('is one button that shows whether or not a session is logged in', () => {
    expect(entries).toEqual([
      {
        command: 'gemstone.search.fromSearchView',
        when: 'view == workbench.view.search',
        group: 'navigation',
      },
    ]);
  });

  it('shows the GemStone gem, so it reads as GemStone and not as one of VS Code’s own buttons', () => {
    expect(command).toMatchObject({
      title: 'Search the editor selection in GemStone Search',
      icon: 'resources/gemstone-icon.png',
    });
    expect(fs.existsSync(path.join(root, command.icon))).toBe(true);
  });

  it('stays out of the Command Palette, where GemStone Search… already is', () => {
    expect(menus.commandPalette).toContainEqual({
      command: 'gemstone.search.fromSearchView',
      when: 'false',
    });
  });
});

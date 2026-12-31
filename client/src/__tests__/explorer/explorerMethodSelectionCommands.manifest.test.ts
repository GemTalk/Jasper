import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Run Test, Push Up and Push Down: the button on a method row acts on that row, and a
 * right-click entry acts on the selection (explorerMethodSelectionCommands.test.ts). The
 * entries for the selection are on the right-click menu only, and not in the Command Palette.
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
const isInline = (e: MenuEntry) => (e.group ?? '').startsWith('inline');
const entries = (command: string) => itemContext.filter((e) => e.command === command);
const titleOf = (command: string) =>
  pkg.contributes.commands.find((c) => c.command === command)?.title;

describe.each([
  [
    'Run Test',
    'gemstone.explorer.runTestMethod',
    'gemstone.explorer.runTestMethods',
    'Run Test(s)',
  ],
  [
    'Push Up',
    'gemstone.explorer.pushUpMethod',
    'gemstone.explorer.pushUpMethods',
    'Push Up Method(s)…',
  ],
  [
    'Push Down',
    'gemstone.explorer.pushDownMethod',
    'gemstone.explorer.pushDownMethods',
    'Push Down Method(s)…',
  ],
])('%s in the Methods pane', (_name, rowCommand, selectionCommand, title) => {
  it('keeps the button on the row, and only there', () => {
    expect(entries(rowCommand).filter(isInline)).toHaveLength(1);
    expect(entries(rowCommand).filter((e) => !isInline(e))).toHaveLength(0);
  });

  it('offers the selection on the right-click menu, and only there', () => {
    expect(entries(selectionCommand).filter((e) => !isInline(e))).toHaveLength(1);
    expect(entries(selectionCommand).filter(isInline)).toHaveLength(0);
  });

  it('offers the selection wherever the button is', () => {
    expect(entries(selectionCommand)[0].when).toContain(entries(rowCommand)[0].when ?? '');
  });

  it('titles the right-click entry for one or several', () => {
    expect(titleOf(selectionCommand)).toBe(title);
  });

  it('keeps the selection entry out of the Command Palette', () => {
    expect(palette.find((e) => e.command === selectionCommand)?.when).toBe('false');
  });
});

describe('Run Test(s) with a non-test in the selection', () => {
  it('is offered on any method row while the selection holds a test', () => {
    const when = entries('gemstone.explorer.runTestMethods')[0].when ?? '';

    const methodPanes =
      '(view == gemstoneExplorerMethods || view == gemstoneExplorerInstanceMethods || ' +
      'view == gemstoneExplorerClassMethods)';

    expect(when).toBe(
      `${methodPanes} && viewItem =~ /\\.test$/ || ` +
        `${methodPanes} && viewItem =~ /^explorerMethod/ && gemstone.explorer.methodSelectionHasTest`,
    );
  });
});

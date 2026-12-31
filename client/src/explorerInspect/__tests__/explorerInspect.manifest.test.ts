import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { classInspectTarget, dictionaryInspectTarget, methodInspectTarget } from '../inspectTarget';

/**
 * Where the Explorer's Inspect appears, the extension wiring no unit test can reach without
 * starting the whole extension, and the names its Inspectors carry.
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
const rowMenu = (pkg.contributes.menus['view/item/context'] ?? []).filter(
  (e) => e.command === 'gemstone.explorer.inspect',
);

describe('Inspect in the Explorer menus', () => {
  it('is a command titled Inspect', () => {
    expect(pkg.contributes.commands).toContainEqual(
      expect.objectContaining({ command: 'gemstone.explorer.inspect', title: 'Inspect' }),
    );
  });

  it.each([
    ['a dictionary', 'gemstoneExplorerDicts', 'explorerDict'],
    ['a class', 'gemstoneExplorerClasses', 'explorerClass'],
    ['a test class', 'gemstoneExplorerClasses', 'explorerClass.novars.test'],
    ['a class in the Hierarchy pane', 'gemstoneExplorerClassHierarchy', 'explorerHierClass'],
    ['a method', 'gemstoneExplorerMethods', 'explorerMethod.up.session'],
    ['a method in the Class Methods pane', 'gemstoneExplorerClassMethods', 'explorerMethod'],
  ])('appears on %s row', (_what, view, viewItem) => {
    const matching = rowMenu.filter((e) => matchesRow(e.when ?? '', view, viewItem));

    expect(matching).toHaveLength(1);
  });

  it.each([
    ['a class category', 'gemstoneExplorerCategories', 'explorerCategory'],
    ['an instance variable', 'gemstoneExplorerClasses', 'explorerIvar'],
    ['a method category', 'gemstoneExplorerMethods', 'explorerProtocol'],
  ])('does not appear on %s row, which stands for no object', (_what, view, viewItem) => {
    expect(rowMenu.filter((e) => matchesRow(e.when ?? '', view, viewItem))).toEqual([]);
  });

  it('sits at the bottom of the right-click menu, not as an icon on the row', () => {
    expect(rowMenu.map((e) => e.group)).toEqual(rowMenu.map(() => '9_inspect@0'));
  });

  it('is hidden from the Command Palette, since it needs the row it was invoked on', () => {
    expect(
      pkg.contributes.menus.commandPalette.filter((e) => e.command === 'gemstone.explorer.inspect'),
    ).toEqual([{ command: 'gemstone.explorer.inspect', when: 'false' }]);
  });
});

describe('the extension’s wiring of the Explorer’s Inspect', () => {
  const extension = fs.readFileSync(path.join(root, 'client', 'src', 'extension.ts'), 'utf-8');
  const start = extension.indexOf("'gemstone.explorer.inspect'");
  const handler = extension.slice(start, extension.indexOf('}),', start));

  it('inspects in the Explorer’s session', () => {
    expect(handler).toContain(
      'codeExecutor.inspectExpressionIn(session, target.code, target.label)',
    );
  });

  it('never brings back an Inspector by its name, which two dictionaries can share', () => {
    expect(handler).not.toContain('revealInspect');
  });
});

describe('the name an Explorer Inspector carries', () => {
  it('names a dictionary as it is listed', () => {
    expect(dictionaryInspectTarget('UserGlobals', 3).label).toBe('UserGlobals');
  });

  it('names a class with the dictionary it was found in', () => {
    expect(classInspectTarget('Object', 2, 'Globals').label).toBe('Object (Globals)');
  });

  it('names a method with its class, side and dictionary', () => {
    expect(methodInspectTarget('Object', 2, 'Globals', false, 'printString').label).toBe(
      'Object>>printString (Globals)',
    );
    expect(methodInspectTarget('Object', 2, 'Globals', true, 'new').label).toBe(
      'Object class>>new (Globals)',
    );
  });
});

/** Evaluates a `when` clause of the form `view == X && viewItem == Y` / `viewItem =~ /re/`,
 *  where the view part may be a parenthesized `(view == X || view == Y)`. */
function matchesRow(when: string, view: string, viewItem: string): boolean {
  return when.split('&&').every((clause) => {
    const c = clause.trim();
    const anyOf = /^\((.*)\)$/.exec(c);
    if (anyOf) return anyOf[1].split('||').some((alt) => matchesRow(alt.trim(), view, viewItem));
    const eq = /^(view|viewItem) == (\S+)$/.exec(c);
    if (eq) return (eq[1] === 'view' ? view : viewItem) === eq[2];
    const re = /^(view|viewItem) =~ \/(.*)\/$/.exec(c);
    if (re) return new RegExp(re[2]).test(re[1] === 'view' ? view : viewItem);
    return false;
  });
}

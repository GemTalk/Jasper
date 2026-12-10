import * as fs from 'fs';
import * as path from 'path';
import ts from 'typescript';
import { describe, it, expect } from 'vitest';
import { PUNCTUATION, SYMBOL_AREAS, SYMBOLS, type SymbolEntry } from '../symbolGuide';
import { COLOR_WORDS, renderSample } from '../symbolSample';
import { renderSymbolGuideMarkdown } from '../symbolGuideMarkdown';

const repoRoot = path.resolve(__dirname, '..', '..', '..', '..');
const clientSrc = path.join(repoRoot, 'client', 'src');

// The System Browser is frozen and documented nowhere, so its own files are not scanned.
const FROZEN = new Set([
  'systemBrowser.ts',
  'methodListView.js',
  'commentBrowser.ts',
  'listFilter.js',
]);

function productionFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!['__tests__', '__mocks__', 'symbolGuide'].includes(entry.name))
        productionFiles(full, out);
    } else if (
      /\.(ts|js)$/.test(entry.name) &&
      !/\.test\.|\.d\.ts$/.test(entry.name) &&
      !FROZEN.has(entry.name)
    ) {
      out.push(full);
    }
  }
  return out;
}

/** The text of every string and template literal, with HTML entities and CSS escapes decoded. */
function literalTexts(file: string): { text: string; line: number }[] {
  const source = ts.createSourceFile(
    file,
    fs.readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.js') ? ts.ScriptKind.JS : ts.ScriptKind.TS,
  );
  const texts: { text: string; line: number }[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateLiteralToken(node)
    ) {
      const text = node.text
        .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
        .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
        .replace(/\\([0-9a-f]{4,6})/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)));
      texts.push({ text, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1 });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return texts;
}

describe('the symbol guide', () => {
  it('docs/reference/symbols.md is the page generated from the symbol list', () => {
    const onDisk = fs.readFileSync(path.join(repoRoot, 'docs', 'reference', 'symbols.md'), 'utf8');
    expect(onDisk, 'docs/reference/symbols.md is stale: run `npm run generate:symbol-guide`').toBe(
      renderSymbolGuideMarkdown(),
    );
  });

  it('is where production code takes every symbol from', () => {
    const written = new Set<string>();
    for (const file of productionFiles(clientSrc)) {
      for (const { text, line } of literalTexts(file)) {
        for (const ch of text) {
          if (ch.codePointAt(0)! > 127 && !(ch in PUNCTUATION)) {
            written.add(
              `${ch} (U+${ch.codePointAt(0)!.toString(16).toUpperCase()}) ${path.relative(repoRoot, file)}:${line}`,
            );
          }
        }
      }
    }
    expect(
      [...written],
      'Draw each symbol from client/src/symbolGuide/symbolGuide.ts: SYMBOLS.<name>.glyph in extension code, JasperSymbols.<name> in a panel script. Add an entry, saying what it means, for a new one; add the character to PUNCTUATION only if it has no meaning of its own',
    ).toEqual([]);
  });

  it('is where the buttons declared in package.json take their listed icons from', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
      contributes: { commands: { command: string; icon?: string }[] };
    };
    const iconOf = (command: string) =>
      pkg.contributes.commands.find((c) => c.command === command)?.icon;
    const buttons: [string, string][] = [
      ['gemstone.autoCommit.recover', SYMBOLS.autoCommitFailed.icon],
      ['gemstone.explorer.openMethodToSide', SYMBOLS.keepOpen.icon],
      ['gemstone.autoCommit.turnOn', SYMBOLS.turnAutoCommitOn.icon],
      ['gemstone.autoCommit.turnOff', SYMBOLS.turnAutoCommitOff.icon],
      ['gemstone.stopDatabase', SYMBOLS.stopServer.icon],
      ['gemstone.stopStone', SYMBOLS.stopServer.icon],
      ['gemstone.stopNetldi', SYMBOLS.stopServer.icon],
    ];
    for (const [command, icon] of buttons) expect(iconOf(command), command).toBe(`$(${icon})`);
  });

  it('shows every named symbol in some section of the guide, unless its own hover explains it', () => {
    const shown = new Set<SymbolEntry>(SYMBOL_AREAS.flatMap((a) => a.entries));
    const entries = Object.entries(SYMBOLS) as [string, SymbolEntry][];
    const missing = entries.filter(([, e]) => !e.hasHover && !shown.has(e)).map(([name]) => name);
    const explainedTwice = entries
      .filter(([, e]) => e.hasHover && shown.has(e))
      .map(([name]) => name);
    expect(missing).toEqual([]);
    expect(explainedTwice).toEqual([]);
  });

  it('never gives one look two rows in the same section', () => {
    const clashes = SYMBOL_AREAS.flatMap((a) => {
      const looks = a.entries.map((e) => renderSample(e));
      return looks.filter((look, i) => looks.indexOf(look) !== i).map((look) => `${a.id}: ${look}`);
    });
    expect(clashes).toEqual([]);
  });

  it('names the colour of every symbol it shows, so the doc page never says just "coloured"', () => {
    const unnamed = SYMBOL_AREAS.flatMap((a) => a.entries)
      .filter((e) => e.color && !e.sample?.className && !(e.color in COLOR_WORDS))
      .map((e) => e.color);
    expect(unnamed).toEqual([]);
  });

  it('lists the sections in alphabetical order', () => {
    const headings = [...renderSymbolGuideMarkdown().matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    expect(headings).toEqual([...headings].sort((a, b) => a.localeCompare(b)));
    expect(headings).toHaveLength(SYMBOL_AREAS.length);
  });

  it('gives each area a unique anchor and at least one entry', () => {
    const ids = SYMBOL_AREAS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const area of SYMBOL_AREAS) expect(area.entries.length, area.id).toBeGreaterThan(0);
  });
});

describe('the ? buttons that open the symbol guide', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
    contributes: {
      commands: { command: string }[];
      menus: Record<string, { command: string; when?: string }[]>;
    };
  };
  const areaCommands = pkg.contributes.commands
    .map((c) => c.command)
    .filter((c) => c.startsWith('gemstone.showSymbolGuide.'));
  const titleBarEntries = [
    ...pkg.contributes.menus['view/title'],
    ...pkg.contributes.menus['editor/title'],
  ].filter((m) => m.command.startsWith('gemstone.showSymbolGuide.'));

  it('open a section that exists on the page', () => {
    const ids = new Set(SYMBOL_AREAS.map((a) => a.id));
    for (const command of areaCommands) {
      expect(ids.has(command.slice('gemstone.showSymbolGuide.'.length) as never), command).toBe(
        true,
      );
    }
  });

  it('appear in a title bar for every section command, and stay out of the Command Palette', () => {
    const hidden = new Set(
      pkg.contributes.menus.commandPalette.filter((m) => m.when === 'false').map((m) => m.command),
    );
    for (const command of areaCommands) {
      expect(
        titleBarEntries.some((m) => m.command === command),
        command,
      ).toBe(true);
      expect(hidden.has(command), command).toBe(true);
    }
  });

  it('cover every GemStone Explorer pane', () => {
    const explorer = titleBarEntries.find((m) => m.command === 'gemstone.showSymbolGuide.explorer');
    for (const view of [
      'gemstoneExplorerDicts',
      'gemstoneExplorerCategories',
      'gemstoneExplorerClasses',
      'gemstoneExplorerClassHierarchy',
      'gemstoneExplorerMethods',
    ]) {
      expect(explorer?.when, view).toContain(`view == ${view}`);
    }
  });
});

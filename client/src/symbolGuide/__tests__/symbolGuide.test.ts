import * as fs from 'fs';
import * as path from 'path';
import ts from 'typescript';
import { describe, it, expect } from 'vitest';
import { PUNCTUATION, SYMBOL_AREAS, SYMBOLS, type SymbolEntry } from '../symbolGuide';
import { COLOR_WORDS, renderSample } from '../symbolSample';
import { renderSymbolGuideMarkdown } from '../symbolGuideMarkdown';

const repoRoot = path.resolve(__dirname, '..', '..', '..', '..');
const SCANNED = ['client/src', 'client/bin', 'server/src', 'mcp-server/src'].map((dir) =>
  path.join(repoRoot, dir),
);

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
      /\.(ts|js|mjs)$/.test(entry.name) &&
      !/\.test\.|\.d\.ts$/.test(entry.name) &&
      !FROZEN.has(entry.name)
    ) {
      out.push(full);
    }
  }
  return out;
}

// Taken out of `ts` once: under vitest every `ts.…` lookup is about 50 times slower than a local one.
const {
  createScanner,
  createSourceFile,
  forEachChild,
  isNoSubstitutionTemplateLiteral,
  isStringLiteral,
  isTemplateLiteralToken,
  LanguageVariant,
  ScriptKind,
  ScriptTarget,
  SyntaxKind,
} = ts;

const ENDS_EXPRESSION = new Set([
  SyntaxKind.Identifier,
  SyntaxKind.PrivateIdentifier,
  SyntaxKind.CloseParenToken,
  SyntaxKind.CloseBracketToken,
  SyntaxKind.CloseBraceToken,
  SyntaxKind.StringLiteral,
  SyntaxKind.NumericLiteral,
  SyntaxKind.BigIntLiteral,
  SyntaxKind.NoSubstitutionTemplateLiteral,
  SyntaxKind.TemplateTail,
  SyntaxKind.RegularExpressionLiteral,
  SyntaxKind.PlusPlusToken,
  SyntaxKind.MinusMinusToken,
]);

const KEYWORDS_BEFORE_AN_OPERAND = new Set([
  SyntaxKind.AwaitKeyword,
  SyntaxKind.CaseKeyword,
  SyntaxKind.DefaultKeyword,
  SyntaxKind.DeleteKeyword,
  SyntaxKind.DoKeyword,
  SyntaxKind.ElseKeyword,
  SyntaxKind.InKeyword,
  SyntaxKind.InstanceOfKeyword,
  SyntaxKind.NewKeyword,
  SyntaxKind.OfKeyword,
  SyntaxKind.ReturnKeyword,
  SyntaxKind.ThrowKeyword,
  SyntaxKind.TypeOfKeyword,
  SyntaxKind.VoidKeyword,
  SyntaxKind.YieldKeyword,
]);

// Whether a `/` after this token divides rather than starting a regex. Other keywords count as
// names: `this`, `null`, and words like `number` or `type` that are names (`e.number / 1000`) in
// most places. Wrong for a regex straight after the `)` of `if (…)` or the `}` that ends a block;
// see the fallback below.
const endsExpression = (kind: ts.SyntaxKind) =>
  ENDS_EXPRESSION.has(kind) ||
  (kind >= SyntaxKind.FirstKeyword &&
    kind <= SyntaxKind.LastKeyword &&
    !KEYWORDS_BEFORE_AN_OPERAND.has(kind));

const LITERAL_TOKENS = new Set([
  SyntaxKind.StringLiteral,
  SyntaxKind.NoSubstitutionTemplateLiteral,
  SyntaxKind.TemplateHead,
  SyntaxKind.TemplateMiddle,
  SyntaxKind.TemplateTail,
]);

// The named entities production code may write. Any other is reported as it stands, rather than
// carrying a table of every name HTML knows.
const NAMED_ENTITIES: Record<string, string> = {
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  rarr: '\u2192',
  hellip: '\u2026',
  mdash: '\u2014',
  ndash: '\u2013',
};

// A CSS escape takes one to six hex digits and swallows one space after them.
const decoded = (text: string) =>
  text
    .replace(/&#(\d+);?/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&([a-z][a-z0-9]*);/gi, (m, name: string) => NAMED_ENTITIES[name] ?? m)
    .replace(/\\([0-9a-f]{1,6}) ?/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)));

/** The symbols a string literal writes itself: each character that is neither ASCII nor listed
 *  in PUNCTUATION once entities and CSS escapes are decoded, and each named entity not in
 *  NAMED_ENTITIES. */
const symbolsWrittenIn = (text: string) => [
  ...[...text.matchAll(/&([a-z][a-z0-9]*);/gi)]
    .filter(([, name]) => !(name in NAMED_ENTITIES))
    .map(([entity]) => entity),
  ...[...decoded(text)].filter((ch) => ch.codePointAt(0)! > 127 && !(ch in PUNCTUATION)),
];

function parsedLiteralTexts(file: string, source: string): { text: string; line: number }[] {
  const tree = createSourceFile(
    file,
    source,
    ScriptTarget.Latest,
    false,
    file.endsWith('.js') ? ScriptKind.JS : ScriptKind.TS,
  );
  const texts: { text: string; line: number }[] = [];
  const visit = (node: ts.Node) => {
    if (
      isStringLiteral(node) ||
      isNoSubstitutionTemplateLiteral(node) ||
      isTemplateLiteralToken(node)
    )
      texts.push({
        text: node.text,
        line: tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1,
      });
    forEachChild(node, visit);
  };
  visit(tree);
  return texts;
}

/**
 * The text of every string and template literal.
 * Scans tokens rather than parsing: parsing every production file takes about three times as
 * long, which left little margin under the 5 s limit on slow CI runners (issue #1156). A scan that
 * misreads a regex usually leaves a literal unterminated, so a file the scanner reports an error in
 * is parsed instead. Not always: a misread can also hide code as a comment or a regex with no
 * error, as after `if (a) /[//]/` or with a variable named `of`, and that code's strings go unchecked.
 */
function literalTexts(file: string): { text: string; line: number }[] {
  const source = fs.readFileSync(file, 'utf8');
  let misread = false;
  const scanner = createScanner(
    ScriptTarget.Latest,
    true,
    LanguageVariant.Standard,
    source,
    () => (misread = true),
  );
  // The line breaks TypeScript counts, so a reported line matches the editor's.
  const lineStarts = [
    0,
    ...[...source.matchAll(/\r\n?|[\n\u2028\u2029]/g)].map((m) => m.index + m[0].length),
  ];
  const lineOf = (pos: number) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (lineStarts[mid] <= pos) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
  // A `}` closes either a block or a template's `${…}`; only the second resumes the template.
  const openBraces: ('block' | 'template')[] = [];
  const texts: { text: string; line: number }[] = [];
  let slashDivides = false;
  let afterDot = false;
  for (let token = scanner.scan(); token !== SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    if ((token === SyntaxKind.SlashToken || token === SyntaxKind.SlashEqualsToken) && !slashDivides)
      token = scanner.reScanSlashToken();
    if (token === SyntaxKind.OpenBraceToken) openBraces.push('block');
    if (token === SyntaxKind.TemplateHead) openBraces.push('template');
    if (token === SyntaxKind.CloseBraceToken && openBraces.pop() === 'template') {
      token = scanner.reScanTemplateToken(false);
      if (token === SyntaxKind.TemplateMiddle) openBraces.push('template');
    }
    if (LITERAL_TOKENS.has(token))
      texts.push({
        text: scanner.getTokenValue(),
        line: lineOf(scanner.getTokenStart()),
      });
    // A `!` after a value is the non-null assertion (`x! / 2`) and leaves it a value; any word
    // after `.` or `?.` is a property name (`opts.default / 2`), even a keyword.
    if (token !== SyntaxKind.ExclamationToken)
      slashDivides =
        endsExpression(token) ||
        (afterDot && token >= SyntaxKind.FirstKeyword && token <= SyntaxKind.LastKeyword);
    afterDot = token === SyntaxKind.DotToken || token === SyntaxKind.QuestionDotToken;
  }
  return misread ? parsedLiteralTexts(file, source) : texts;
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
    for (const file of SCANNED.flatMap((dir) => productionFiles(dir))) {
      for (const { text, line } of literalTexts(file)) {
        for (const symbol of symbolsWrittenIn(text)) {
          const what = symbol.startsWith('&')
            ? `${symbol} (a named entity)`
            : `${symbol} (U+${symbol.codePointAt(0)!.toString(16).toUpperCase()})`;
          written.add(`${what} ${path.relative(repoRoot, file)}:${line}`);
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

describe('the check for symbols written outside the guide', () => {
  it.each([
    ['as the character itself', '\u25cf'],
    ['as a decimal entity', '&#9679;'],
    ['as a decimal entity without its semicolon', '&#9679'],
    ['as a hex entity', '&#x25cf;'],
    ['as a hex entity without its semicolon', '&#x25CF'],
    ['as a named entity', '&cir;'],
    ['as a six-digit CSS escape', '\\0025cf'],
    ['as a three-digit CSS escape', '\\2cf'],
  ])('finds a symbol written %s', (_, text) => {
    expect(symbolsWrittenIn(`<span>${text}</span>`)).toHaveLength(1);
  });

  it('finds a two-digit CSS escape, the shortest that reaches past ASCII', () => {
    expect(symbolsWrittenIn('.x::before { content: "\\d7"; }')).toEqual(['\u00d7']);
  });

  it.each([
    ['markup escapes', '&lt;b&gt; &amp; &quot;x&quot; &apos;'],
    ['punctuation written as named entities', 'a &rarr; b&hellip;&nbsp;&mdash;&ndash;'],
    ['punctuation written as a CSS escape', 'content: "\\2014"'],
    ['an escaped regex character class', '\\d+\\s*'],
  ])('lets through %s', (_, text) => {
    expect(symbolsWrittenIn(text)).toEqual([]);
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

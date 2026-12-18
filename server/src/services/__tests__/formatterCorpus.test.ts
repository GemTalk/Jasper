import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { DocumentManager } from '../../utils/documentManager';
import { Lexer } from '../../lexer/lexer';
import { TokenType } from '../../lexer/tokens';
import { formatDocument, FormatResult } from '../formatting';
import { checkPreserved } from '../formatPreservation';
import { DEFAULT_SETTINGS, FormatterSettings } from '../formatterSettings';

// Every method here must format, keep every comment and token, and come out the same when
// formatted again. Add a method whenever Format Document mishandles a kind of source.
const METHODS: Record<string, string> = {
  'a comment after the selector': 'foo\n  "Answer foo."\n  ^1',
  'two comments after the selector': 'foo\n  "first"\n  "second"\n  ^1',
  'a comment on its own line after the temporaries': 'foo\n  | a |\n  "set it up"\n  a := 1.\n  ^a',
  'a comment before the temporaries': 'foo\n  "header"\n  | a |\n  a := 1.\n  ^a',
  'a comment at the end of a statement line': 'foo\n  | a |\n  a := 1. "one"\n  ^a "done"',
  'comments between statements': 'foo\n  self a.\n  "then b"\n  self b.\n\n  "and c"\n  self c',
  'a comment after the last statement': 'foo\n  ^self\n  "TODO remove"',
  'a comment inside a block': 'foo\n  ^#(1 2) collect: [:x | "double it" x * 2]',
  'comments in both branches of ifTrue:ifFalse:':
    'foo: x\n  ^x\n    ifTrue: [\n      "yes"\n      1]\n    ifFalse: [\n      "no"\n      2]',
  'a block that holds only a comment': 'foo\n  ^[ "nothing yet" ]',
  'a comment with doubled quotes': 'foo\n  "say ""hi"" twice"\n  ^1',
  'a comment over several lines': 'foo\n  "line one\n   line two"\n  ^1',
  'a method that is only a comment': 'foo\n  "nothing here"',
  'a comment beside a primitive': 'foo\n  <primitive: 50>\n  "fallback"\n  ^self error',
  'a primitive': 'at: i\n  <primitive: 60>\n  ^self _primitiveFailed: #at:',
  'a protected primitive': 'at: i\n  <protected primitive: 60>\n  ^nil',
  'a pragma': "foo\n  <category: 'accessing'>\n  ^1",
  'returning an assignment': 'foo\n  ^cache := self compute',
  'returning a chained assignment': 'foo: x\n  ^a := b := x',
  'the old underscore assignment': 'foo\n  | a |\n  a _ 3.\n  ^a',
  'symbols inside a literal array': "foo\n  ^#(#'hello world' #true #nil foo #bar:baz: #+)",
  'a nested literal array without inner hashes': "foo\n  ^#((1 2) (3 4) $a 's')",
  'a byte array': 'foo\n  ^#[1 2 255]',
  'number literals': 'foo\n  ^{16rFF. 1.5s2. 2e10. -3. 1/3. 100 factorial}',
  'character literals that look like delimiters': 'foo\n  ^{$\'. $". $ . $$}',
  'a string with a doubled quote': "foo\n  ^'it''s'",
  symbols: "foo\n  ^{#foo. #foo:bar:. #+. #'with space'}",
  'a cascade': 'foo\n  ^OrderedCollection new add: 1; add: 2; yourself',
  'a keyword message with an environment': 'foo\n  ^self @env0:at: 1 put: 2',
  'unary and binary messages with an environment': 'foo\n  ^3 @env1:+ 4 @env2:squared',
  'parentheses that precedence needs': 'foo\n  ^(1 + 2) * 3',
  'parentheses that can go': 'foo\n  ^(self size) + (self at: 1) foo',
  'a block with parameters and temporaries': 'foo\n  ^[:a :b | | t | t := a + b. t * 2]',
  'block temporaries written against the parameter bar': 'foo\n  ^[:a || t | t := a. t]',
  'nested blocks': 'foo\n  ^[:a | [:b | a + b]]',
  'ifTrue:ifFalse: with simple blocks': 'foo: x\n  ^x ifTrue: [1] ifFalse: [2]',
  'a long keyword message': 'foo\n  ^Dictionary new at: 1 put: 2; at: 3 put: 4; yourself',
  'whileTrue: with a block receiver':
    'foo\n  | i |\n  i := 0.\n  [i < 10] whileTrue: [i := i + 1].\n  ^i',
  'binary selectors': "foo: x\n  ^{x -> 1. x == 2. x ~= 3. x >= 4. x , 'y'. x // 5. x \\\\ 6}",
  'a brace array': 'foo\n  ^{1. 2. 3}',
  'an empty block': 'foo\n  ^[]',
  'an empty method': 'foo',
  'a binary method': '+ other\n  ^self value + other value',
  'a keyword method': 'at: i put: v\n  ^self basicAt: i put: v',
  'a selection block': 'foo: coll\n  ^coll select: {:e | e.age > 3}',
  'a parenthesised cascade': 'foo\n  ^(Set new add: 1; yourself) size',
  'a statement that ends with a period before the return': 'foo\n  self bar.\n  ^self.',
};

// Format Document must leave these alone, rather than lose or change anything, and say why.
const LEFT_ALONE: Record<string, { source: string; reason: string }> = {
  'a comment inside an expression': {
    source: 'foo\n  ^self at: 1 "the first" put: 2',
    reason: 'comment',
  },
  'a missing period between statements': {
    source: 'foo\n  | a b |\n  a := 1\n  b := 2.\n  ^a + b',
    reason: 'syntax',
  },
  'a pragma after the temporaries, which the parser drops': {
    source: 'foo\n  | a |\n  <foo>\n  a := 1.\n  ^a',
    reason: 'code',
  },
  'a syntax error': { source: 'foo\n  ^(1 + ', reason: 'syntax' },
};

function topazMethod(body: string): string {
  return `method: Foo\n${body}\n%`;
}

function format(text: string, settings: FormatterSettings = DEFAULT_SETTINGS): FormatResult {
  return formatDocument(new DocumentManager().update('test://corpus', 1, text), settings);
}

function formatted(text: string, settings: FormatterSettings = DEFAULT_SETTINGS): string {
  const { edits } = format(text, settings);
  return edits.length === 0 ? text : edits[0].newText;
}

function comments(text: string): string[] {
  return new Lexer(text)
    .tokenize()
    .filter((t) => t.type === TokenType.Comment)
    .map((t) => t.text);
}

/** Smalltalk methods in a Topaz file, each without its `method:` line and closing `%`. */
function methodsInTopazFile(file: string): string[] {
  const doc = new DocumentManager().update(`file://${file}`, 1, fs.readFileSync(file, 'utf8'));
  return doc.topazRegions.filter((r) => r.kind === 'smalltalk-method').map((r) => r.text);
}

/** A method body formatted on its own, without the Topaz lines around it. */
function formattedBody(body: string, settings: FormatterSettings): string {
  return formatted(topazMethod(body), settings).split('\n').slice(1, -1).join('\n');
}

const STONE_PAIRS_FILE = path.resolve(__dirname, '../../../../test-fixtures/formatterPairs.json');
const STONE_PAIRS_COMMENT =
  'Generated by server/src/services/__tests__/formatterCorpus.test.ts (rerun it with UPDATE_FORMATTER_PAIRS=1); compiled on a stone by client/src/__tests__/formatterCompiles.integration.test.ts, which checks each formatted method compiles to the same code as its original.';

const SETTINGS_VARIANTS: Record<string, FormatterSettings> = {
  'the default settings': DEFAULT_SETTINGS,
  'tabs, spaces inside brackets and parentheses kept': {
    ...DEFAULT_SETTINGS,
    insertSpaces: false,
    spacesInsideBrackets: true,
    spacesInsideParens: true,
    spacesInsideBraces: true,
    removeUnnecessaryParens: false,
    spaceAfterCaret: true,
    multiKeywordThreshold: 3,
  },
};

describe('Format Document loses nothing', () => {
  for (const [settingsName, settings] of Object.entries(SETTINGS_VARIANTS)) {
    describe(`with ${settingsName}`, () => {
      for (const [name, body] of Object.entries(METHODS)) {
        it(`keeps every comment and token of a method with ${name}`, () => {
          const source = topazMethod(body);
          const result = format(source, settings);
          expect(result.unformatted).toEqual([]);
          const out = result.edits.length === 0 ? source : result.edits[0].newText;
          expect(comments(out)).toEqual(comments(source));
          expect(checkPreserved(body, out.split('\n').slice(1, -1).join('\n'), true)).toBeNull();
        });

        it(`formats a method with ${name} the same way a second time`, () => {
          const once = formatted(topazMethod(body), settings);
          expect(formatted(once, settings)).toBe(once);
        });
      }
    });
  }

  for (const [name, { source, reason }] of Object.entries(LEFT_ALONE)) {
    it(`leaves a method with ${name} exactly as it was, and says why`, () => {
      const text = topazMethod(source);
      const result = format(text);
      expect(result.edits).toEqual([]);
      expect(result.unformatted).toEqual([{ line: 1, selector: 'foo', reason }]);
    });
  }

  it('still formats the other methods in a file when it must leave one alone', () => {
    const text = `${topazMethod('foo\n  ^self at: 1 "c" put: 2')}\n${topazMethod('bar   ^1')}`;
    const result = format(text);
    expect(result.unformatted.map((u) => u.selector)).toEqual(['foo']);
    expect(result.edits[0].newText).toContain('%\nmethod: Foo\nbar\n\n  ^1\n%');
    expect(result.edits[0].newText).toContain('^self at: 1 "c" put: 2');
  });

  it('keeps the temporaries and comments of a run chunk', () => {
    const text = 'run\n| a |\n"set up"\na := 3. "three"\na printString\n%';
    const result = format(text);
    expect(result.unformatted).toEqual([]);
    expect(result.edits[0].newText).toBe(
      'run\n| a |\n"set up"\na := 3. "three"\na printString.\n%',
    );
  });

  // Jasper's own GemStone code is real Smalltalk in the style its users write.
  const gsSrc = path.resolve(__dirname, '../../../../gs-src');
  const topazFiles = fs
    .readdirSync(gsSrc, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.gs'))
    .map((f) => path.join(gsSrc, f));

  /** The file's path under `gs-src` with `/` on every OS, since the shared pairs file records it. */
  const relativeName = (file: string): string =>
    path.relative(gsSrc, file).split(path.sep).join('/');

  it("finds Jasper's own GemStone source to check", () => {
    expect(topazFiles.length).toBeGreaterThan(0);
  });

  // The stone check in the client (formatterCompiles.integration.test.ts) has the GemStone
  // compiler judge that each pair is the same code. This keeps its pairs in step with the formatter.
  it('keeps the pairs the stone check compiles in step with the formatter', () => {
    const pairs: { name: string; original: string; formatted: string }[] = [];
    for (const [settingsName, settings] of Object.entries(SETTINGS_VARIANTS)) {
      for (const [name, body] of Object.entries(METHODS)) {
        pairs.push({
          name: `${name}, with ${settingsName}`,
          original: body,
          formatted: formattedBody(body, settings),
        });
      }
    }
    for (const file of topazFiles) {
      methodsInTopazFile(file).forEach((body, i) => {
        pairs.push({
          name: `method ${i + 1} of ${relativeName(file)}`,
          original: body,
          formatted: formattedBody(body, DEFAULT_SETTINGS),
        });
      });
    }
    const expected = JSON.stringify({ $comment: STONE_PAIRS_COMMENT, pairs }, null, 2) + '\n';
    if (process.env.UPDATE_FORMATTER_PAIRS) fs.writeFileSync(STONE_PAIRS_FILE, expected);
    expect(
      fs.readFileSync(STONE_PAIRS_FILE, 'utf8'),
      'Out of date: rerun this test with UPDATE_FORMATTER_PAIRS=1 to rewrite it',
    ).toBe(expected);
  });

  for (const file of topazFiles) {
    const name = relativeName(file);
    it(`formats every method in ${name} without losing anything, the same way twice`, () => {
      for (const body of methodsInTopazFile(file)) {
        const source = topazMethod(body);
        const result = format(source);
        const out = result.edits.length === 0 ? source : result.edits[0].newText;
        expect(result.unformatted).toEqual([]);
        expect(comments(out)).toEqual(comments(source));
        expect(checkPreserved(body, out.split('\n').slice(1, -1).join('\n'), true)).toBeNull();
        expect(formatted(out)).toBe(out);
      }
    });
  }
});

import { TextEdit } from 'vscode-languageserver';
import { Lexer } from '../lexer/lexer';
import { SourceRange, Token, TokenType } from '../lexer/tokens';
import { DOIT_PREFIX, ParsedDocument, ParsedRegion } from '../utils/documentManager';
import {
  MethodNode,
  MethodBodyNode,
  MessagePatternNode,
  StatementNode,
  AssignmentNode,
  ReturnNode,
  ExpressionNode,
  MessageNode,
  UnaryMessageNode,
  BinaryMessageNode,
  KeywordMessageNode,
  PrimaryNode,
  BlockNode,
  SelectionBlockNode,
  ParenExpressionNode,
  CurlyArrayBuilderNode,
  ArrayLiteralNode,
  ArrayItemNode,
  ByteArrayLiteralNode,
  PragmaNode,
} from '../parser/ast';
import { FormatterSettings, DEFAULT_SETTINGS } from './formatterSettings';
import { checkPreserved, PreservationFailure } from './formatPreservation';

/**
 * Whether Format Document should do anything to this document.
 *
 * Gated on what the document's REGIONS are, not on `doc.format`. Topaz documents and
 * `gemstone://` METHOD editors both reduce to `smalltalk-method` regions the formatter
 * handles, so both format. Tonel is not supported at all.
 *
 * The case this exists for is the other `gemstone://` shape: a definition or comment
 * URI (4- or 5-segment) parses to a single `smalltalk-code` region, and formatting a
 * class COMMENT destroys it — the prose goes through the Smalltalk parser, so
 * sentence-ending periods read as statement separators, every sentence lands on its
 * own line and the paragraph breaks are gone. A class DEFINITION survives but gets
 * reflowed and gains a trailing `.`, which is a change to text the client parses back
 * with `classNameFromDefinition`; that round trip wants checking before definitions
 * are let in, so they are excluded too.
 */
export function isFormattableDocument(doc: ParsedDocument): boolean {
  if (doc.format === 'tonel') return false;
  if (doc.format !== 'smalltalk') return true;
  return (
    doc.topazRegions.length > 0 && doc.topazRegions.every((r) => r.kind === 'smalltalk-method')
  );
}

/** A method or `run` chunk that Format Document left as it was, and why. */
export interface UnformattedRegion {
  /** First line of the region in the document (0-based). */
  line: number;
  /** The method's selector, or undefined for a `run`/`doit` chunk. */
  selector?: string;
  reason: 'syntax' | PreservationFailure;
}

export interface FormatResult {
  edits: TextEdit[];
  unformatted: UnformattedRegion[];
}

/**
 * Formats every method and code chunk in the document. A region that doesn't parse, or whose
 * formatted text would not be the same code with the same comments (see {@link checkPreserved}),
 * is left exactly as it was and reported in `unformatted`, so the caller can tell the user.
 */
export function formatDocument(
  doc: ParsedDocument,
  settings: FormatterSettings = DEFAULT_SETTINGS,
): FormatResult {
  const lines = doc.text.split('\n');
  const resultLines: string[] = [];
  const unformatted: UnformattedRegion[] = [];
  let nextLine = 0;

  for (const region of doc.topazRegions) {
    while (nextLine < region.startLine) {
      resultLines.push(lines[nextLine]);
      nextLine++;
    }

    const original = lines.slice(region.startLine, region.endLine + 1);
    const parsed =
      region.kind === 'topaz' ? undefined : doc.parsedRegions.find((pr) => pr.region === region);
    if (parsed) {
      const outcome = formatRegion(parsed, settings);
      if (typeof outcome === 'string') {
        resultLines.push(...outcome.split('\n'));
      } else {
        unformatted.push({
          line: region.startLine,
          selector:
            parsed.region.kind === 'smalltalk-method' ? parsed.ast?.pattern.selector : undefined,
          reason: outcome.reason,
        });
        resultLines.push(...original);
      }
    } else {
      resultLines.push(...original);
    }
    nextLine = region.endLine + 1;
  }

  while (nextLine < lines.length) {
    resultLines.push(lines[nextLine]);
    nextLine++;
  }

  // Collapse consecutive blank lines to at most one
  const collapsed: string[] = [];
  let prevBlank = false;
  for (const line of resultLines) {
    const isBlank = line.trim() === '';
    if (isBlank && prevBlank) continue;
    collapsed.push(line);
    prevBlank = isBlank;
  }

  const newText = collapsed.join('\n');
  if (newText === doc.text) return { edits: [], unformatted };

  const lastLine = lines.length - 1;
  const lastChar = lines[lastLine].length;
  return {
    edits: [
      {
        range: {
          start: { line: 0, character: 0 },
          end: { line: lastLine, character: lastChar },
        },
        newText,
      },
    ],
    unformatted,
  };
}

const REASON: Record<UnformattedRegion['reason'], string> = {
  syntax: 'syntax error',
  comment: 'comment inside an expression',
  code: 'its code would change',
};

const MESSAGE_LIST_LIMIT = 3;

function regionName(u: UnformattedRegion): string {
  return u.selector ? `#${u.selector}` : 'a code chunk';
}

function regionEntry(u: UnformattedRegion): string {
  return `${regionName(u)} (line ${u.line + 1}, ${REASON[u.reason]})`;
}

/** "methods", "code chunks", or both, for what was left alone. */
function regionsNoun(unformatted: UnformattedRegion[]): string {
  const methods = unformatted.some((u) => u.selector);
  const chunks = unformatted.some((u) => !u.selector);
  if (methods && chunks) return 'methods and code chunks';
  return methods ? 'methods' : 'code chunks';
}

/**
 * What to tell the user about the methods Format Document left alone, or undefined if it
 * formatted everything. Without it, a method that doesn't change looks like a broken command.
 * Kept short: a notification toast shows about one line before it cuts the text off, so it names
 * at most three; {@link unformattedLog} has them all.
 */
export function unformattedMessage(unformatted: UnformattedRegion[]): string | undefined {
  if (unformatted.length === 0) return undefined;
  if (unformatted.length === 1) {
    const [u] = unformatted;
    return `Format Document left ${regionName(u)} unchanged (${REASON[u.reason]}).`;
  }
  const shown = unformatted.slice(0, MESSAGE_LIST_LIMIT).map(regionEntry).join(', ');
  const more = unformatted.length - MESSAGE_LIST_LIMIT;
  const tail =
    more > 0 ? `, and ${more} more (listed in the GemStone Smalltalk Language Server output)` : '';
  return `Format Document left ${unformatted.length} ${regionsNoun(unformatted)} unchanged: ${shown}${tail}.`;
}

/** Every region Format Document left alone, one per line, for the language server's output. */
export function unformattedLog(uri: string, unformatted: UnformattedRegion[]): string {
  return [`Format Document left these unchanged in ${uri}:`, ...unformatted.map(regionEntry)].join(
    '\n  ',
  );
}

function makeIndent(settings: FormatterSettings): string {
  if (!settings.insertSpaces) return '\t';
  return ' '.repeat(settings.tabSize);
}

/**
 * The region's formatted text, or why it must be left alone.
 *
 * A `run`/`doit` chunk is parsed behind a dummy `_doIt` pattern (see `DocumentManager`), so its
 * AST offsets point into that wrapped text, and so must the comments matched against them.
 */
function formatRegion(
  parsed: ParsedRegion,
  settings: FormatterSettings,
): string | { reason: UnformattedRegion['reason'] } {
  const isMethod = parsed.region.kind === 'smalltalk-method';
  if (!parsed.ast || parsed.errors.length > 0) return { reason: 'syntax' };

  const original = parsed.region.text;
  const source = isMethod ? original : DOIT_PREFIX + original;
  current = new FormatSource(source);
  let formatted: string;
  try {
    // The parser stops quietly at code it can't place, such as the statement after a missing
    // period, and drops the rest: that is the user's syntax error, not a formatter limitation.
    const lastToken = current.codeTokens.filter((t) => t.type !== TokenType.EOF).at(-1);
    if (lastToken && lastToken.range.start.offset >= parsed.ast.range.end.offset) {
      return { reason: 'syntax' };
    }
    formatted = isMethod
      ? formatMethod(parsed.ast, '', settings)
      : formatBody(parsed.ast.body, '', DOIT_PREFIX.length - 1, settings);
  } finally {
    current = undefined;
  }

  const failure = checkPreserved(original, formatted, isMethod);
  return failure ? { reason: failure } : formatted;
}

// ── Source and comments ─────────────────────────────────────

/**
 * The text the AST was parsed from, and its comments.
 *
 * The parser drops comments, so the formatter places them itself, by offset: before a statement,
 * at the end of a statement's line, or after the last statement of a method or block. A comment
 * anywhere else (inside an expression, say) is never taken, and {@link checkPreserved} then
 * leaves the method unformatted rather than losing it.
 *
 * Held in a module variable for the length of one synchronous `formatRegion` call, rather than
 * threaded through every formatting function.
 */
class FormatSource {
  private readonly comments: Token[];
  readonly codeTokens: Token[];
  private readonly taken = new Set<Token>();

  constructor(readonly text: string) {
    const tokens = new Lexer(text).tokenize();
    this.comments = tokens.filter((t) => t.type === TokenType.Comment);
    this.codeTokens = tokens.filter(
      (t) => t.type !== TokenType.Comment && t.type !== TokenType.Whitespace,
    );
  }

  slice(node: { range: SourceRange }): string {
    return this.text.slice(node.range.start.offset, node.range.end.offset);
  }

  /** Takes the comments that start in [from, to). */
  take(from: number, to: number): Token[] {
    const found = this.comments.filter(
      (c) => !this.taken.has(c) && c.range.start.offset >= from && c.range.start.offset < to,
    );
    for (const c of found) this.taken.add(c);
    return found;
  }

  /** Takes the comments in [from, to) that start on the same line as `from`. */
  takeSameLine(from: number, to: number): Token[] {
    const newline = this.text.indexOf('\n', from);
    return this.take(from, newline === -1 ? to : Math.min(newline, to));
  }

  hasUntaken(from: number, to: number): boolean {
    return this.comments.some(
      (c) => !this.taken.has(c) && c.range.start.offset >= from && c.range.start.offset < to,
    );
  }
}

let current: FormatSource | undefined;

function source(): FormatSource {
  if (!current) throw new Error('formatter used outside formatRegion');
  return current;
}

function commentLines(comments: Token[], indent: string): string[] {
  return comments.map((c) => indent + c.text);
}

// ── Method ──────────────────────────────────────────────────

function formatMethod(method: MethodNode, indent: string, settings: FormatterSettings): string {
  const INDENT = makeIndent(settings);
  const src = source();
  const parts: string[] = [];

  parts.push(indent + formatPattern(method.pattern));

  let after = method.pattern.range.end.offset;
  const headerEnd = method.primitive?.range.start.offset ?? method.body.range.start.offset;
  parts.push(...commentLines(src.take(after, headerEnd), indent + INDENT));

  if (method.primitive) {
    parts.push(indent + INDENT + src.slice(method.primitive));
    after = method.primitive.range.end.offset;
    parts.push(...commentLines(src.take(after, method.body.range.start.offset), indent + INDENT));
  }

  if (settings.blankLineAfterMethodPattern) {
    parts.push('');
  }

  parts.push(formatBody(method.body, indent + INDENT, method.body.range.start.offset, settings));
  return parts.join('\n');
}

function formatPattern(pattern: MessagePatternNode): string {
  switch (pattern.kind) {
    case 'UnaryPattern':
      return pattern.selector;
    case 'BinaryPattern':
      return `${pattern.selector} ${pattern.parameter.name}`;
    case 'KeywordPattern':
      return pattern.keywords.map((kw, i) => `${kw} ${pattern.parameters[i].name}`).join(' ');
  }
}

/**
 * A method body or `run` chunk: pragmas, temporaries, then statements, each preceded by the
 * comments before it. `start` is where comments before the first of them begin.
 */
function formatBody(
  body: MethodBodyNode,
  indent: string,
  start: number,
  settings: FormatterSettings,
): string {
  const src = source();
  const parts: string[] = [];
  let after = start;

  for (const pragma of body.pragmas) {
    parts.push(...commentLines(src.take(after, pragma.range.start.offset), indent));
    parts.push(indent + formatPragma(pragma, settings));
    after = pragma.range.end.offset;
  }

  const firstStatement = body.statements[0]?.range.start.offset ?? src.text.length;
  const temps = temporariesBars(src, after, firstStatement);
  if (temps) {
    parts.push(...commentLines(src.take(after, temps.open), indent));
    const names = body.temporaries.map((t) => t.name).join(' ');
    parts.push(names ? `${indent}| ${names} |` : `${indent}| |`);
    after = temps.close + 1;
  }

  const statements = formatStatements(body.statements, indent, settings, after, src.text.length);
  if (statements) parts.push(statements);

  return parts.join('\n');
}

/** The offsets of the `|` bars around a temporaries declaration in [from, to), if there is one. */
function temporariesBars(
  src: FormatSource,
  from: number,
  to: number,
): { open: number; close: number } | undefined {
  const bars = src.codeTokens.filter(
    (t) => t.type === TokenType.Pipe && t.range.start.offset >= from && t.range.start.offset < to,
  );
  if (bars.length < 2) return undefined;
  return { open: bars[0].range.start.offset, close: bars[1].range.start.offset };
}

// ── Statements ──────────────────────────────────────────────

/**
 * Statements one per line. A comment between two statements goes on the line of the first when
 * it started on that line, and on its own line before the second otherwise. Comments after the
 * last statement, up to `listEnd`, follow on their own lines.
 */
function formatStatements(
  stmts: StatementNode[],
  indent: string,
  settings: FormatterSettings,
  listStart: number,
  listEnd: number,
): string {
  const src = source();
  const lines: string[] = [];
  let after = listStart;
  stmts.forEach((stmt, i) => {
    lines.push(...commentLines(src.take(after, stmt.range.start.offset), indent));
    let text = indent + formatStatement(stmt, indent, settings);
    if (stmt.kind !== 'Return') text += '.';
    after = stmt.range.end.offset;
    const next = stmts[i + 1]?.range.start.offset ?? listEnd;
    const trailing = src.takeSameLine(after, next);
    if (trailing.length > 0) text += ' ' + trailing.map((c) => c.text).join(' ');
    lines.push(text);
  });
  lines.push(...commentLines(src.take(after, listEnd), indent));
  return lines.join('\n');
}

function formatStatement(stmt: StatementNode, indent: string, settings: FormatterSettings): string {
  switch (stmt.kind) {
    case 'Assignment':
      return formatAssignment(stmt, indent, settings);
    case 'Return':
      return formatReturn(stmt, indent, settings);
    case 'Expression':
      return formatExpression(stmt, indent, settings);
  }
}

function formatAssignment(
  node: AssignmentNode,
  indent: string,
  settings: FormatterSettings,
): string {
  const value = formatStatement(node.value, indent, settings);
  if (settings.spacesAroundAssignment) {
    return `${node.variable.name} := ${value}`;
  }
  return `${node.variable.name}:=${value}`;
}

function formatReturn(node: ReturnNode, indent: string, settings: FormatterSettings): string {
  const expr = formatStatement(node.expression, indent, settings);
  if (settings.spaceAfterCaret) {
    return `^ ${expr}`;
  }
  return `^${expr}`;
}

// ── Expression ──────────────────────────────────────────────

type ExpressionContext = 'standalone' | 'binary-arg' | 'keyword-arg';

function formatExpression(
  expr: ExpressionNode,
  indent: string,
  settings: FormatterSettings,
  context: ExpressionContext = 'standalone',
): string {
  const INDENT = makeIndent(settings);

  let receiver: string;
  if (
    settings.removeUnnecessaryParens &&
    expr.receiver.kind === 'ParenExpression' &&
    canRemoveParens(expr.receiver, expr.messages, context)
  ) {
    receiver = formatStatement(expr.receiver.expression, indent, settings);
  } else {
    receiver = formatPrimary(expr.receiver, indent, settings);
  }

  const result = formatWithMessages(receiver, expr.messages, indent, settings);

  if (expr.cascades.length > 0) {
    const parts = [result];
    for (const cascade of expr.cascades) {
      parts.push(';\n' + indent + INDENT + formatSingleMessage(cascade, indent + INDENT, settings));
    }
    return parts.join('');
  }

  return result;
}

function formatWithMessages(
  receiver: string,
  messages: MessageNode[],
  indent: string,
  settings: FormatterSettings,
): string {
  let result = receiver;
  for (const msg of messages) {
    switch (msg.kind) {
      case 'UnaryMessage':
        result += ' ' + formatUnaryMessage(msg);
        break;
      case 'BinaryMessage':
        result += ' ' + formatBinaryMessage(msg, indent, settings);
        break;
      case 'KeywordMessage':
        result = formatKeywordMessage(result, msg, indent, settings);
        break;
    }
  }
  return result;
}

function formatSingleMessage(
  msg: MessageNode,
  indent: string,
  settings: FormatterSettings,
): string {
  switch (msg.kind) {
    case 'UnaryMessage':
      return formatUnaryMessage(msg);
    case 'BinaryMessage':
      return formatBinaryMessage(msg, indent, settings);
    case 'KeywordMessage':
      return formatKeywordMessage('', msg, indent, settings).trimStart();
  }
}

function formatUnaryMessage(msg: UnaryMessageNode): string {
  const env = msg.envSpecifier ? msg.envSpecifier : '';
  return env + msg.selector;
}

function formatBinaryMessage(
  msg: BinaryMessageNode,
  indent: string,
  settings: FormatterSettings,
): string {
  const env = msg.envSpecifier ? msg.envSpecifier : '';
  const arg = formatExpression(msg.argument, indent, settings, 'binary-arg');
  if (settings.spacesAroundBinarySelectors) {
    return `${env}${msg.selector} ${arg}`;
  }
  return `${env}${msg.selector}${arg}`;
}

function formatKeywordMessage(
  receiver: string,
  msg: KeywordMessageNode,
  indent: string,
  settings: FormatterSettings,
): string {
  // `@env0:at: 1 put: 2` is one message: the environment is written once, before the first keyword.
  const envFor = (i: number): string => (i === 0 && msg.envSpecifier ? msg.envSpecifier : '');

  // Check if all arguments are blocks
  const blocks = msg.parts.map((part) => getBlockFromExpression(part.value));
  const allBlockArgs = blocks.every((b) => b !== null);

  if (allBlockArgs && msg.parts.length >= 2) {
    const blockList = blocks;

    // Tier 1: All blocks are trivial (empty or single variable/literal)
    // → keep everything on one line
    if (blockList.every(isTrivialBlock)) {
      const inlineParts = msg.parts.map((part, i) => {
        const blockStr = formatBlock(blockList[i], indent, settings);
        return `${envFor(i)}${part.keyword} ${blockStr}`;
      });
      return `${receiver} ${inlineParts.join(' ')}`;
    }

    // Tier 2: All blocks have a single statement (no params/temps)
    // → each keyword on its own line with inline block
    if (blockList.every(isSingleStatementBlock)) {
      const contIndent = indent + ' '.repeat(settings.continuationIndent);
      const inlineBlocks = blockList.map((b) => formatBlockInline(b, contIndent, settings));

      // Only use tier 2 if all blocks format to a single line
      if (inlineBlocks.every((s) => !s.includes('\n'))) {
        const lines = [receiver];
        for (let i = 0; i < msg.parts.length; i++) {
          lines.push(`${contIndent}${envFor(i)}${msg.parts[i].keyword} ${inlineBlocks[i]}`);
        }
        return lines.join('\n');
      }
    }

    // Tier 3: Bracket-flow style
    // → receiver ifTrue: [\n...\n] ifFalse: [\n...\n]
    return formatBracketFlowMessage(receiver, msg, blockList, indent, envFor(0), settings);
  }

  if (msg.parts.length < settings.multiKeywordThreshold) {
    const inlineParts = msg.parts.map((part, i) => {
      const arg = formatExpression(part.value, indent, settings, 'keyword-arg');
      return `${envFor(i)}${part.keyword} ${arg}`;
    });
    return `${receiver} ${inlineParts.join(' ')}`;
  }

  const contIndent = indent + ' '.repeat(settings.continuationIndent);
  const lines = [receiver];
  msg.parts.forEach((part, i) => {
    const arg = formatExpression(part.value, contIndent, settings, 'keyword-arg');
    lines.push(`${contIndent}${envFor(i)}${part.keyword} ${arg}`);
  });
  return lines.join('\n');
}

// ── Block-arg keyword message helpers ───────────────────────

function getBlockFromExpression(expr: ExpressionNode): BlockNode | null {
  if (expr.receiver.kind === 'Block' && expr.messages.length === 0 && expr.cascades.length === 0) {
    return expr.receiver;
  }
  return null;
}

/** A block holding a comment is always written out over several lines, where comments go. */
function hasComments(block: BlockNode): boolean {
  return source().hasUntaken(block.range.start.offset, block.range.end.offset);
}

function isTrivialBlock(block: BlockNode): boolean {
  if (block.parameters.length > 0 || block.temporaries.length > 0) return false;
  if (hasComments(block)) return false;
  if (block.statements.length === 0) return true;
  if (block.statements.length !== 1) return false;
  const stmt = block.statements[0];
  if (stmt.kind !== 'Expression') return false;
  if (stmt.messages.length > 0 || stmt.cascades.length > 0) return false;
  return isSimplePrimary(stmt.receiver);
}

function isSingleStatementBlock(block: BlockNode): boolean {
  if (block.parameters.length > 0 || block.temporaries.length > 0) return false;
  if (hasComments(block)) return false;
  return block.statements.length <= 1;
}

function formatBlockInline(block: BlockNode, indent: string, settings: FormatterSettings): string {
  if (block.statements.length === 0) return '[]';
  const stmt = formatStatement(block.statements[0], indent, settings);
  if (settings.spacesInsideBrackets) {
    return `[ ${stmt} ]`;
  }
  return `[${stmt}]`;
}

function formatBlockOpener(block: BlockNode): string {
  let opener = '[';
  if (block.parameters.length > 0) {
    const params = block.parameters.map((p) => ':' + p.name).join(' ');
    opener += params + ' |';
  }
  if (block.temporaries.length > 0) {
    const temps = block.temporaries.map((t) => t.name).join(' ');
    if (block.parameters.length > 0) {
      opener += ` | ${temps} |`;
    } else {
      opener += `| ${temps} |`;
    }
  }
  return opener;
}

function formatBracketFlowMessage(
  receiver: string,
  msg: KeywordMessageNode,
  blocks: BlockNode[],
  indent: string,
  env: string,
  settings: FormatterSettings,
): string {
  const INDENT = makeIndent(settings);
  const bodyIndent = indent + INDENT;
  const lines: string[] = [];

  for (let i = 0; i < msg.parts.length; i++) {
    const kw = msg.parts[i];
    const block = blocks[i];
    const opener = formatBlockOpener(block);

    if (i === 0) {
      lines.push(`${receiver} ${env}${kw.keyword} ${opener}`);
    } else {
      lines.push(`${indent}] ${kw.keyword} ${opener}`);
    }

    const body = formatBlockBody(block, bodyIndent, settings);
    if (body) lines.push(body);
  }

  lines.push(indent + ']');
  return lines.join('\n');
}

// ── Primary ─────────────────────────────────────────────────

function formatPrimary(node: PrimaryNode, indent: string, settings: FormatterSettings): string {
  switch (node.kind) {
    case 'Variable':
      return node.name;
    case 'Path':
      return node.segments.join('.');
    case 'NumberLiteral':
    case 'StringLiteral':
    case 'SymbolLiteral':
    case 'CharacterLiteral':
    case 'SpecialLiteral':
      return source().slice(node);
    case 'ArrayLiteral':
      return formatArrayLiteral(node);
    case 'ByteArrayLiteral':
      return formatByteArrayLiteral(node);
    case 'Block':
      return formatBlock(node, indent, settings);
    case 'SelectionBlock':
      return formatSelectionBlock(node, indent, settings);
    case 'ParenExpression':
      return formatParenExpression(node, indent, settings);
    case 'CurlyArrayBuilder':
      return formatCurlyArray(node, indent, settings);
  }
}

function formatArrayLiteral(node: ArrayLiteralNode): string {
  const items = node.items.map(formatArrayItem).join(' ');
  const hash = source().text[node.range.start.offset] === '#' ? '#' : '';
  return `${hash}(${items})`;
}

/**
 * Each item as written: inside `#( )` the parse tree keeps `foo` and `#foo` alike, and both
 * `#'a b'` and `'a b'` as the text `a b`, though one is a Symbol and the other a String.
 */
function formatArrayItem(item: ArrayItemNode): string {
  switch (item.kind) {
    case 'ArrayLiteral':
      return formatArrayLiteral(item);
    case 'ByteArrayLiteral':
      return formatByteArrayLiteral(item);
    default:
      return source().slice(item);
  }
}

function formatByteArrayLiteral(node: ByteArrayLiteralNode): string {
  const values = node.values.map((v) => source().slice(v)).join(' ');
  return `#[${values}]`;
}

// ── Block ───────────────────────────────────────────────────

function formatBlock(block: BlockNode, indent: string, settings: FormatterSettings): string {
  const INDENT = makeIndent(settings);

  if (
    block.parameters.length === 0 &&
    block.temporaries.length === 0 &&
    block.statements.length === 0 &&
    !hasComments(block)
  ) {
    return '[]';
  }

  // Single simple statement with no params/temps — keep inline
  if (
    !hasComments(block) &&
    block.parameters.length === 0 &&
    block.temporaries.length === 0 &&
    block.statements.length === 1 &&
    isSimpleStatement(block.statements[0], settings)
  ) {
    const stmt = formatStatement(block.statements[0], indent, settings);
    if (settings.spacesInsideBrackets) {
      return `[ ${stmt} ]`;
    }
    return `[${stmt}]`;
  }

  const parts: string[] = [];
  parts.push(formatBlockOpener(block));

  const body = formatBlockBody(block, indent + INDENT, settings);
  if (body) parts.push(body);

  parts.push(indent + ']');
  return parts.join('\n');
}

function formatBlockBody(block: BlockNode, indent: string, settings: FormatterSettings): string {
  return formatStatements(
    block.statements,
    indent,
    settings,
    block.range.start.offset + 1,
    block.range.end.offset - 1,
  );
}

function isSimpleStatement(stmt: StatementNode, settings: FormatterSettings): boolean {
  if (stmt.kind === 'Expression') {
    stmt = withoutRemovableParens(stmt, settings);
    if (stmt.messages.length === 0 && stmt.cascades.length === 0) {
      return isSimplePrimary(stmt.receiver);
    }
    if (stmt.cascades.length > 0) return false;
    if (stmt.messages.every((m) => m.kind === 'UnaryMessage') && isSimplePrimary(stmt.receiver)) {
      return true;
    }
    return false;
  }
  if (stmt.kind === 'Assignment') {
    return isSimpleStatement(stmt.value, settings);
  }
  return false;
}

/**
 * The expression as it will be written once removable parentheses around its receiver are gone:
 * `(a foo) bar` judged as `a foo bar`. Judging the written form keeps a second Format Document
 * from laying out the block differently from the first.
 */
function withoutRemovableParens(expr: ExpressionNode, settings: FormatterSettings): ExpressionNode {
  const paren = expr.receiver;
  if (
    !settings.removeUnnecessaryParens ||
    expr.cascades.length > 0 ||
    paren.kind !== 'ParenExpression' ||
    paren.expression.kind !== 'Expression' ||
    !canRemoveParens(paren, expr.messages, 'standalone')
  ) {
    return expr;
  }
  const inner = withoutRemovableParens(paren.expression, settings);
  if (inner.cascades.length > 0) return expr;
  return { ...expr, receiver: inner.receiver, messages: [...inner.messages, ...expr.messages] };
}

function isSimplePrimary(node: PrimaryNode): boolean {
  return (
    node.kind === 'Variable' ||
    node.kind === 'NumberLiteral' ||
    node.kind === 'StringLiteral' ||
    node.kind === 'SymbolLiteral' ||
    node.kind === 'CharacterLiteral' ||
    node.kind === 'SpecialLiteral' ||
    node.kind === 'Path'
  );
}

function formatSelectionBlock(
  node: SelectionBlockNode,
  indent: string,
  settings: FormatterSettings,
): string {
  const pred = formatExpression(node.predicate, indent, settings);
  if (settings.spacesInsideBraces) {
    return `{ :${node.parameter.name} | ${pred} }`;
  }
  return `{:${node.parameter.name} | ${pred}}`;
}

function formatParenExpression(
  node: ParenExpressionNode,
  indent: string,
  settings: FormatterSettings,
): string {
  const inner = formatStatement(node.expression, indent, settings);
  if (settings.spacesInsideParens) {
    return `( ${inner} )`;
  }
  return `(${inner})`;
}

// ── Paren removal helpers ───────────────────────────────────

function canRemoveParens(
  paren: ParenExpressionNode,
  outerMessages: MessageNode[],
  context: ExpressionContext,
): boolean {
  const inner = paren.expression;
  if (inner.kind !== 'Expression') return false;
  if (inner.cascades.length > 0) return false;

  const level = effectiveExpressionLevel(inner);

  if (outerMessages.length > 0) {
    const firstMsg = outerMessages[0];
    switch (firstMsg.kind) {
      case 'UnaryMessage':
        return level <= 1;
      case 'BinaryMessage':
        return level <= 2;
      case 'KeywordMessage':
        return level <= 2;
    }
  }

  switch (context) {
    case 'standalone':
      return true;
    case 'binary-arg':
      return level <= 1;
    case 'keyword-arg':
      return level <= 2;
  }
}

function effectiveExpressionLevel(expr: ExpressionNode): number {
  if (expr.messages.length > 0) return expressionLevel(expr);
  if (expr.cascades.length > 0) return 4;
  if (expr.receiver.kind === 'ParenExpression' && expr.receiver.expression.kind === 'Expression') {
    return effectiveExpressionLevel(expr.receiver.expression);
  }
  return 0;
}

function expressionLevel(expr: ExpressionNode): number {
  for (const msg of expr.messages) {
    if (msg.kind === 'KeywordMessage') return 3;
  }
  for (const msg of expr.messages) {
    if (msg.kind === 'BinaryMessage') return 2;
  }
  if (expr.messages.length > 0) return 1;
  return 0;
}

function formatCurlyArray(
  node: CurlyArrayBuilderNode,
  indent: string,
  settings: FormatterSettings,
): string {
  if (node.expressions.length === 0) return '{}';
  const items = node.expressions.map((e) => formatExpression(e, indent, settings));
  if (settings.spacesInsideBraces) {
    return `{ ${items.join('. ')} }`;
  }
  return `{${items.join('. ')}}`;
}

// ── Pragmas ─────────────────────────────────────────────────

function formatPragma(pragma: PragmaNode, settings: FormatterSettings): string {
  if (pragma.body.kind === 'UnaryPragma') {
    return `<${pragma.body.selector}>`;
  }
  const pairs = pragma.body.pairs
    .map((p) => `${p.keyword} ${formatPrimary(p.literal, '', settings)}`)
    .join(' ');
  return `<${pairs}>`;
}

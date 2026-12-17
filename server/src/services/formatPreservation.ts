import { Lexer } from '../lexer/lexer';
import { Token, TokenType } from '../lexer/tokens';
import { Parser } from '../parser/parser';
import { DOIT_PREFIX } from '../utils/documentManager';
import { ExpressionNode, MessageNode, MethodNode, PrimaryNode, StatementNode } from '../parser/ast';

/**
 * Why a formatted method would not be the same code as the original.
 *
 * - `comment`: a comment would be lost or moved past another comment.
 * - `code`: the code would change, e.g. a token lost or two operators run together.
 */
export type PreservationFailure = 'comment' | 'code';

/**
 * Whether `formatted` is the same code as `original` with only layout changed.
 *
 * The formatter rebuilds a method from its parse tree, so anything the tree doesn't carry is lost
 * silently. This compares the two texts directly instead of trusting the tree:
 *
 * 1. The comments, in order, must be identical.
 * 2. The code tokens must be identical, apart from what formatting legitimately changes:
 *    parentheses around expressions (not those inside a literal array), statement periods the
 *    formatter adds or drops, and `_` versus `:=`.
 * 3. Because parentheses are ignored in 2, both texts must also parse to the same sends, so a
 *    parenthesis removed where precedence needed it is caught.
 *
 * `asMethod` is false for a Topaz `run`/`doit` chunk, which has no method pattern.
 */
export function checkPreserved(
  original: string,
  formatted: string,
  asMethod: boolean,
): PreservationFailure | null {
  const before = splitTokens(original);
  const after = splitTokens(formatted);

  if (!sameSequence(before.comments, after.comments)) return 'comment';
  if (!sameSequence(normalizeCode(before.code), normalizeCode(after.code))) return 'code';

  const treeBefore = sendTree(original, asMethod);
  const treeAfter = sendTree(formatted, asMethod);
  if (treeBefore === null || treeAfter === null || treeBefore !== treeAfter) return 'code';
  return null;
}

function splitTokens(text: string): { comments: string[]; code: Token[] } {
  const comments: string[] = [];
  const code: Token[] = [];
  for (const t of new Lexer(text).tokenize()) {
    if (t.type === TokenType.Comment) comments.push(t.text);
    else if (t.type !== TokenType.Whitespace && t.type !== TokenType.EOF) code.push(t);
  }
  return { comments, code };
}

const OPERATOR_TYPES = new Set([
  TokenType.BinarySelector,
  TokenType.LessThan,
  TokenType.GreaterThan,
  TokenType.Minus,
  TokenType.Ampersand,
]);

const CLOSERS = new Set([')', ']', '}']);

function normalizeCode(tokens: Token[]): string[] {
  // The lexer splits `>>` into two `>` tokens, so `a >> b` and `a > > b` lex alike. Joining
  // operators that touch keeps the two apart.
  const joined: string[] = [];
  let prev: Token | undefined;
  for (const t of tokens) {
    // `[:x || t |` closes the parameters and opens the temporaries; written out it is `| |`.
    if (/^\|+$/.test(t.text)) {
      for (const bar of t.text) joined.push(bar);
      prev = t;
      continue;
    }
    const text = isUnderscoreAssign(t) ? ':=' : t.text;
    if (
      prev &&
      OPERATOR_TYPES.has(prev.type) &&
      OPERATOR_TYPES.has(t.type) &&
      prev.range.end.offset === t.range.start.offset
    ) {
      joined[joined.length - 1] += text;
    } else {
      joined.push(text);
    }
    prev = t;
  }

  // Parentheses group expressions, which the send-tree comparison checks; inside a literal array
  // they make a nested array, which it doesn't, so those are kept.
  const withoutParens: string[] = [];
  let literalDepth = 0;
  for (const t of joined) {
    if (t === '#(' || (t === '(' && literalDepth > 0)) literalDepth++;
    else if (t === ')' && literalDepth > 0) literalDepth--;
    else if (t === '(' || t === ')') continue;
    withoutParens.push(t);
  }

  // A period that ends the last statement of a block, brace array or method is optional, and so
  // is an empty statement.
  const out: string[] = [];
  for (let i = 0; i < withoutParens.length; i++) {
    const t = withoutParens[i];
    if (t === '.') {
      const next = withoutParens[i + 1];
      if (next === undefined || next === '.' || CLOSERS.has(next)) continue;
    }
    out.push(t);
  }
  return out;
}

/** `_` is the old spelling of `:=`, which the formatter writes; spaced out, it lexes as a name. */
function isUnderscoreAssign(t: Token): boolean {
  return t.text === '_' && (t.type === TokenType.Underscore || t.type === TokenType.Identifier);
}

function sameSequence(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((s, i) => s === b[i]);
}

/** The parsed sends as one string, or null if the text doesn't parse cleanly. */
function sendTree(text: string, asMethod: boolean): string | null {
  const source = asMethod ? text : DOIT_PREFIX + text;
  const { ast, errors } = new Parser(new Lexer(source).tokenize()).parse();
  if (!ast || errors.length > 0) return null;
  return methodTree(ast);
}

function methodTree(m: MethodNode): string {
  const temps = m.body.temporaries.map((t) => t.name).join(' ');
  return `${m.pattern.selector}|${temps}|${m.body.statements.map(statementTree).join(';')}`;
}

function statementTree(s: StatementNode): string {
  switch (s.kind) {
    case 'Return':
      return `^${statementTree(s.expression)}`;
    case 'Assignment':
      return `${s.variable.name}:=${statementTree(s.value)}`;
    case 'Expression':
      return expressionTree(s);
  }
}

/** Each send as `(receiver selector args…)`, so `(a + b) * c` and `a + b * c` agree. */
function expressionTree(e: ExpressionNode): string {
  let tree = primaryTree(e.receiver);
  let cascadeReceiver = tree;
  for (const msg of e.messages) {
    cascadeReceiver = tree;
    tree = sendText(tree, msg);
  }
  if (e.cascades.length === 0) return tree;
  const cascades = e.cascades.map((msg) => sendText(cascadeReceiver, msg));
  return `{${[tree, ...cascades].join(';')}}`;
}

function sendText(receiver: string, msg: MessageNode): string {
  const env = msg.envSpecifier ?? '';
  switch (msg.kind) {
    case 'UnaryMessage':
      return `(${receiver} ${env}${msg.selector})`;
    case 'BinaryMessage':
      return `(${receiver} ${env}${msg.selector} ${expressionTree(msg.argument)})`;
    case 'KeywordMessage':
      return `(${receiver} ${env}${msg.selector} ${msg.parts.map((p) => expressionTree(p.value)).join(' ')})`;
  }
}

function primaryTree(p: PrimaryNode): string {
  switch (p.kind) {
    case 'ParenExpression':
      return p.expression.kind === 'Expression' &&
        p.expression.messages.length === 0 &&
        p.expression.cascades.length === 0
        ? primaryTree(p.expression.receiver)
        : statementTree(p.expression);
    case 'Block':
      return `[${p.parameters.map((v) => v.name).join(' ')}|${p.temporaries
        .map((v) => v.name)
        .join(' ')}|${p.statements.map(statementTree).join(';')}]`;
    case 'SelectionBlock':
      return `{:${p.parameter.name}|${expressionTree(p.predicate)}}`;
    case 'CurlyArrayBuilder':
      return `{${p.expressions.map(expressionTree).join(';')}}`;
    case 'Variable':
      return p.name;
    case 'Path':
      return p.segments.join('.');
    case 'ArrayLiteral':
    case 'ByteArrayLiteral':
      // The literal's tokens are already compared one by one.
      return '#lit';
    default:
      return p.value;
  }
}

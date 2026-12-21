// What the Jasper Assistant may do to the user's session only with the user's approval:
// commit, abort, remove a dictionary, or run code that commits, aborts, compiles or deletes code.
// (The tools that compile or delete classes and methods are withheld from it, so it proposes
// such changes instead: see PROPOSED_INSTEAD in mcpTools.ts.) The model reads text it doesn't
// control (method source, class comments, printed objects), and a system-prompt rule alone can
// be talked past, so Jasper asks the user itself.

/** One action the user is asked to allow, in plain words, with the code when it runs some. */
export interface ApprovalItem {
  summary: string;
  code?: string;
}

/** Asks the user about every item at once; answers whether each was allowed. */
export type AskApproval = (items: readonly ApprovalItem[]) => Promise<boolean[]>;

/** The tool, on the Assistant's connection only, that asks about several actions at once. */
export const ASK_APPROVAL_TOOL = 'ask_user_approval';

// Selectors that commit, or throw away the user's uncommitted work: beginTransaction
// inside a transaction aborts it, and disabling commits does too. Compared without
// underscores and case, so a transpiled Python spelling (commit_transaction) matches.
const COMMITTING_SELECTORS = new Set(
  [
    'abort',
    'abortAll',
    'abortTransaction',
    'soloAbort',
    'beginTransaction',
    'commit',
    'commitAll',
    'commitAndReleaseLocks',
    'commitTransaction',
    'disableCommits',
    'disableCommitsWithReason',
    'disableCommitsUntilAbortWithReason',
  ].map((s) => s.toLowerCase()),
);

/** The Smalltalk or Python a tool runs, if it runs any. */
function codeRunBy(
  tool: string,
  args: Record<string, unknown>,
): { code: string; python: boolean } | undefined {
  if (typeof args.code === 'string') return { code: args.code, python: false };
  if (tool === 'eval_python' && typeof args.source === 'string') {
    return { code: args.source, python: true };
  }
  return undefined;
}

// Messages that only ask about the selector they are given. compiledMethodAt: is not one: the
// method it answers can be run.
const ASKS_ABOUT_SELECTOR =
  /\b(?:canUnderstand|respondsTo|includesSelector|whichClassIncludesSelector|sourceCodeAt|categoryOfSelector|sendersOf|implementorsOf):\s*#(?:'[^']*'|[A-Za-z_][A-Za-z0-9_:]*)/g;

// Smalltalk only. One left-to-right pass, so that a quote inside a string or a character literal
// ($" or $') never opens a comment or a string: a regex per kind lets one swallow code that
// follows. A quote never closed stays as text, so it can't blank out the rest.
const COMMENT_STRING_OR_CHARACTER = /"[^"]*"|'(?:[^']|'')*'|\$[^]?/g;

/** Smalltalk `code` with every comment and character literal blanked out, and strings too
 *  unless `keepStrings`. Python is read as it is: its `"` opens a string and `#` a comment, so
 *  Smalltalk's rules would hide code in it, and an extra card is the safe way to be wrong. */
function blanked(code: string, keepStrings: boolean, python: boolean): string {
  if (python) return code;
  return code.replace(COMMENT_STRING_OR_CHARACTER, (lexeme) =>
    keepStrings && lexeme.startsWith("'") ? lexeme : ' ',
  );
}

/** The first commit or abort selector `code` sends, ignoring Smalltalk comments and
 *  selectors only asked about (`canUnderstand: #commit`). Strings are read, so a selector
 *  written as one (`perform: 'commit' asSymbol`) is seen. A selector built at run time
 *  (`perform:` of a computed Symbol) is not: this catches a model that was told to commit,
 *  not one set on hiding it. */
export function commitSentBy(code: string, python = false): string | undefined {
  const uncommented = blanked(code, true, python).replace(ASKS_ABOUT_SELECTOR, ' ');
  for (const token of uncommented.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []) {
    const plain = token.replace(/_/g, '').toLowerCase();
    if (COMMITTING_SELECTORS.has(plain)) return token;
    // GemStone's private commit and abort primitives (_localCommit:, _primitiveAbort: ...).
    if (token.startsWith('_') && /commit|abort/i.test(token)) return token;
  }
  return undefined;
}

/** The first selector `code` sends that compiles or deletes code, ignoring Smalltalk comments,
 *  strings and selectors only asked about: compiling a method or defining a class, removing methods or a category, or
 *  removing a key from a symbol dictionary (a class, say). Like commitSentBy, it catches a model
 *  that was told to change code, not one set on hiding it. A Python spelling (remove_selector)
 *  matches too. */
export function codeChangeSentBy(code: string, python = false): string | undefined {
  // Strings too: a method's source is passed as one, and a printed message may name a selector.
  const uncommented = blanked(code, false, python).replace(ASKS_ABOUT_SELECTOR, ' ');
  const tokens = uncommented.match(/[A-Za-z_][A-Za-z0-9_]*:?/g) ?? [];
  for (const [i, token] of tokens.entries()) {
    const plain = token.replace(/[_:]/g, '').toLowerCase();
    if (/^compile(?!d)/.test(plain)) return token;
    if (/^(byte|indexable)?subclass$/.test(plain) && /[:_]$/.test(token)) return token;
    if (/^remove(selector|allmethods|category)$/.test(plain)) return token;
    if (plain === 'removekey' && /Globals$|^Published$/.test(tokens[i - 1] ?? '')) return token;
  }
  return undefined;
}

const text = (v: unknown) => (typeof v === 'string' ? v : String(v ?? ''));

/** What the user must allow before this tool call runs, or undefined when it needs nothing. */
export function approvalNeededFor(
  tool: string,
  args: Record<string, unknown>,
): ApprovalItem | undefined {
  switch (tool) {
    case 'commit':
      return { summary: 'Commit the transaction' };
    case 'abort':
      return { summary: 'Abort the transaction, discarding every uncommitted change' };
    case 'remove_dictionary':
      return { summary: `Remove dictionary ${text(args.dictionaryName)}` };
  }
  const run = codeRunBy(tool, args);
  if (run === undefined) return undefined;
  const { code, python } = run;
  const commits = commitSentBy(code, python);
  if (commits) return { summary: `Run code that commits or aborts (it sends ${commits})`, code };
  const changes = codeChangeSentBy(code, python);
  if (changes) {
    return { summary: `Run code that compiles or deletes code (it sends ${changes})`, code };
  }
  return undefined;
}

/** A tool call, as the key of an approval given ahead of it (keys sorted, so the order the
 *  model writes the arguments in doesn't matter). */
export function callKey(tool: string, args: Record<string, unknown>): string {
  const sorted = Object.keys(args)
    .filter((k) => args[k] !== undefined)
    .sort()
    .map((k) => [k, args[k]]);
  return JSON.stringify([tool, sorted]);
}

/** Approvals given through ask_user_approval, each used up by the one call it allowed. */
export class Approvals {
  private readonly granted = new Map<string, number>();

  grant(key: string): void {
    this.granted.set(key, (this.granted.get(key) ?? 0) + 1);
  }

  take(key: string): boolean {
    const count = this.granted.get(key) ?? 0;
    if (count === 0) return false;
    if (count === 1) this.granted.delete(key);
    else this.granted.set(key, count - 1);
    return true;
  }
}

/** The answer a refused tool call gives the model. */
export function deniedText(item: ApprovalItem): string {
  return `The user did not allow this: ${item.summary}. Don't try it another way; say what was not done.`;
}

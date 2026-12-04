// What the Jasper Assistant may do to the user's session only with the user's approval:
// commit, abort, delete, or run code that commits or aborts. The model reads text it
// doesn't control (method source, class comments, printed objects), and a system-prompt
// rule alone can be talked past, so Jasper asks the user itself.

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

/** Which argument of a tool holds Smalltalk (or Python) that the tool runs. */
function codeRunBy(tool: string, args: Record<string, unknown>): string | undefined {
  if (typeof args.code === 'string') return args.code;
  if (
    (tool === 'compile_class_definition' || tool === 'eval_python') &&
    typeof args.source === 'string'
  ) {
    return args.source;
  }
  return undefined;
}

/** The first commit or abort selector `code` sends, ignoring Smalltalk comments. A
 *  selector built at run time (`perform:` of a computed Symbol) is not seen: this catches a
 *  model that was told to commit, not one set on hiding it. */
export function commitSentBy(code: string): string | undefined {
  const uncommented = code.replace(/"[^"]*"/g, ' ');
  for (const token of uncommented.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []) {
    const plain = token.replace(/_/g, '').toLowerCase();
    if (COMMITTING_SELECTORS.has(plain)) return token;
    // GemStone's private commit and abort primitives (_localCommit:, _primitiveAbort: ...).
    if (token.startsWith('_') && /commit|abort/i.test(token)) return token;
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
    case 'delete_class':
      return {
        summary: `Delete class ${text(args.className)} from ${text(args.dictionaryName)}`,
      };
    case 'delete_method':
      return {
        summary: `Delete method ${text(args.className)}${args.isMeta ? ' class' : ''}>>${text(args.selector)}`,
      };
    case 'remove_dictionary':
      return { summary: `Remove dictionary ${text(args.dictionaryName)}` };
  }
  const code = codeRunBy(tool, args);
  const selector = code === undefined ? undefined : commitSentBy(code);
  return selector
    ? { summary: `Run code that commits or aborts (it sends ${selector})`, code }
    : undefined;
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

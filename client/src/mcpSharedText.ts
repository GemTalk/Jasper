import { VIEW_REFRESH_CODE } from './queries/transactionMode';

// Text the two MCP servers must say identically. Jasper ships the same tools
// twice — the in-window server in `mcpTools.ts` and the standalone one in
// `mcp-server/src/tools.ts` — and a tool that describes itself differently in the
// two is a tool Claude will use differently depending which it is talking to.
//
// Deliberately NOT here: the `status` tool's own description, which says "the
// user's active GemStone session" in-window and "the current GemStone session"
// standalone. The standalone server has no VS Code selection, so they differ.

/** The `refresh` tool's description, including both of VIEW_REFRESH_CODE's stand-downs. */
export const REFRESH_TOOL_DESCRIPTION =
  "Refresh this session's view of committed state by aborting, when the abort " +
  "would discard nothing. GemStone's GCI pins the session's read view " +
  'until it aborts or commits, so a commit landed by another process (e.g. install.sh) ' +
  'is invisible until refresh runs. This is a no-op — and reports back, so the caller ' +
  'can decide whether to abort or commit first — when the session has uncommitted work, ' +
  'or when it is inside a transaction begun by hand (under the manualBegin or ' +
  'transactionless mode), which the abort would end.';

/**
 * The `status` report's doit. Opens with VIEW_REFRESH_CODE so a single status
 * call also primes the session for follow-up reads, then reports who and where.
 */
export const SESSION_STATUS_CODE = `| ws viewState |
viewState := ${VIEW_REFRESH_CODE}.
ws := WriteStream on: String new.
ws nextPutAll: 'User: '; nextPutAll: System myUserProfile userId asString; lf.
ws nextPutAll: 'Stone: '; nextPutAll: System stoneName asString; lf.
ws nextPutAll: 'Session ID: '; nextPutAll: System session printString; lf.
ws nextPutAll: 'Transaction mode: '; nextPutAll: System transactionMode asString; lf.
ws nextPutAll: 'Transaction: '; nextPutAll: (System inTransaction ifTrue: ['active'] ifFalse: ['none']); lf.
ws nextPutAll: 'Uncommitted changes: '; nextPutAll: (System needsCommit ifTrue: ['yes'] ifFalse: ['no']); lf.
ws nextPutAll: 'View: '; nextPutAll: viewState; lf.
ws contents`;

/**
 * The refactoring tools. Each opens Jasper's own preview for the user to check and apply, so only
 * the in-window server can carry one out. The standalone server lists them too and refuses: a
 * model that saw no rename tool might rename by editing each method itself, and miss senders.
 */
export const REFACTORING_TOOLS: ReadonlyArray<{ name: string; does: string }> = [
  {
    name: 'add_instance_variable_in_jasper',
    does: 'Add an instance variable to a class, optionally with accessors.',
  },
  {
    name: 'change_method_signature_in_jasper',
    does: "Change a method's signature: rename keywords, reorder, add or remove arguments.",
  },
  {
    name: 'extract_superclass_in_jasper',
    does: 'Insert a new superclass above a class and chosen siblings, pulling shared members up.',
  },
  {
    name: 'move_instance_variable_in_jasper',
    does: 'Move an instance variable up to a superclass, or down into subclasses.',
  },
  {
    name: 'move_methods_in_jasper',
    does: 'Move methods to another class, or to the other side of their own class.',
  },
  {
    name: 'push_methods_in_jasper',
    does: "Push methods up to their class's superclass, or down into its subclasses.",
  },
  {
    name: 'remove_instance_variable_in_jasper',
    does: 'Remove an instance variable from the class that defines it.',
  },
  { name: 'rename_class_in_jasper', does: 'Rename a class and every reference to it.' },
  {
    name: 'rename_class_variable_in_jasper',
    does: 'Rename a class variable and every method that uses it.',
  },
  {
    name: 'rename_instance_variable_in_jasper',
    does: 'Rename an instance variable and every method that uses it.',
  },
  { name: 'rename_method_in_jasper', does: 'Rename a method: its implementors and every sender.' },
  {
    name: 'split_class_in_jasper',
    does: "Move some of a class's instance variables, and the methods using them, to a new class.",
  },
  {
    name: 'undo_last_change_in_jasper',
    does: "Undo the last edit or refactoring, with Jasper's own Undo.",
  },
];

export const REFACTORING_NEEDS_VS_CODE =
  'This refactoring works only with Jasper open in VS Code, where the user checks its preview ' +
  'and applies it. Tell the user to ask for it there, in the Jasper Assistant or a Claude Code ' +
  'connected to Jasper, and do not make the change by editing the methods yourself.';

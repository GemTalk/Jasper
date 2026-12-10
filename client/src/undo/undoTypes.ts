/**
 * The vocabulary of Jasper's undo stack — deliberately free of any refactoring
 * concept (issue #434).
 *
 * The stack is generic: an entry says WHAT was done and HOW to reverse it, and the
 * reversers are looked up by `kind`. Saving a method, adding one, and deleting one
 * are all the same shape — a set of METHOD SLOTS whose state before the action was
 * captured — so they share one kind and one reverser. Class bindings, a class's
 * comment, a class variable, a method category, a class category and a symbol-list
 * dictionary each have a shape of their own, and a refactoring is the last kind — the only one that reaches
 * into the refactoring engine.
 *
 * Nothing here imports vscode or a GCI session, so the planning rules in
 * `methodSlotPlan.ts` can be unit-tested as plain data.
 */

/**
 * One addressable method: a class (or its metaclass) and a selector.
 *
 * `dict` scopes the class lookup to a SymbolList index or dictionary name, exactly as
 * every other method-level query does, so the same class name in two dictionaries
 * still resolves to the one that was edited.
 */
export interface MethodSlot {
  dict?: number | string;
  className: string;
  isMeta: boolean;
  selector: string;
  /** Always 0 today: see `recordMethodEdit` for why a non-default environment records
   *  no undo rather than a reversal it cannot perform. */
  environmentId: number;
}

/** What a slot held at a point in time. A class that will not resolve, or a selector
 *  the class does not implement, reads as `exists: false` — which is exactly what the
 *  reversal planner needs to hear. */
export interface MethodSlotState {
  exists: boolean;
  source: string | null;
  category: string | null;
}

/** The three things reversing a method edit can ask for. `restore` puts back a method
 *  that is gone, `recompile` rewrites one that changed, `remove` takes away one that
 *  was created. */
export type MethodSlotOpKind = 'restore' | 'recompile' | 'remove';

export interface MethodSlotOp {
  kind: MethodSlotOpKind;
  slot: MethodSlot;
  /** The source and category to put back. Null for `remove`, which needs neither. */
  source: string | null;
  category: string | null;
}

/**
 * One addressable class binding: a name in a specific dictionary.
 *
 * `dict` is REQUIRED here, unlike a method slot's. Binding and unbinding a name has to
 * target one dictionary — the same name can be bound in two, and putting a class back in
 * the wrong one is not a reversal.
 */
export interface ClassSlot {
  dict: number | string;
  className: string;
}

/**
 * What a class binding held at a point in time.
 *
 * `oop` identifies the exact class VERSION that was bound, which is the whole game:
 * GemStone re-versions a class on any shape change, so "the class" before an edit and
 * after it are different objects, and reversing means binding the earlier one again.
 *
 * `selectors` is that version's own method list, so a reversal can name the methods that
 * returning to it would discard.
 */
export interface ClassSlotState {
  bound: boolean;
  /** Kept as text, not a number: a GemStone OOP can exceed what a JS number holds exactly,
   *  and this is only ever compared for equality. */
  oop: string | null;
  selectors: string[];
}

/** The two things reversing a class edit can ask for: bind the earlier version again, or
 *  take away a binding that was not there before. */
export type ClassSlotOpKind = 'rebind' | 'unbind';

export interface ClassSlotOp {
  kind: ClassSlotOpKind;
  slot: ClassSlot;
  /** For `rebind`: the SessionTemps key holding the class version to bind. */
  stashKey: string | null;
  /** Selectors the currently-bound version has that the one being restored does not —
   *  what a rebind would discard with the newer version. Empty for `unbind`. */
  discarded: string[];
  /** For `rebind`: the OOP of the version the edit made, which the rebind removes from the
   *  class history. Null leaves the history alone. */
  newerOop?: string | null;
}

interface UndoEntryBase {
  /** Monotonic within the process, for logging and for identifying an entry across a
   *  refresh without comparing contents. */
  id: number;
  /** The session this entry belongs to. An entry is only ever offered to the session
   *  that made it — another session's stone state has nothing to do with it. */
  sessionId: number;
  /** What to call it in the UI: "Save UndoDemo>>#total", "Delete UndoDemo>>#total". */
  label: string;
}

/** An edit to one or more method slots, reversed by putting the slots back the way
 *  they were. Created methods, saved methods and deleted methods are all this. */
export interface MethodEditUndoEntry extends UndoEntryBase {
  kind: 'methodEdit';
  slots: MethodSlot[];
  /** State captured immediately BEFORE the edit — the target of the reversal. */
  before: MethodSlotState[];
  /** State the edit left behind, as the recording site knew it. Compared against the
   *  live state at undo time to spot a slot someone has changed since. */
  after: MethodSlotState[];
  /**
   * How many slots the recording site reported as edited but had no capture for, and so left
   * out of `slots`. Absent in every path there is today.
   *
   * `commit` pairs the slots it is handed against the ones it captured by identity, so a
   * caller that rebuilds an equal slot instead of passing back the one it was given finds
   * nothing. That used to be dropped without a word, which would have had the reversal put
   * back three of four methods and announce it as a success. The count is carried so the plan
   * can say what it cannot reverse; closing the identity trap itself is a separate question.
   */
  uncaptured?: number;
}

/**
 * An edit to one or more class BINDINGS — creating a class, changing its definition,
 * removing it (and, from the Explorer, a whole subtree at once).
 *
 * Deliberately a REVERT rather than an undo, and named as such where it shows: GemStone has
 * no transaction savepoints and re-versions a class on any shape change, so what this does
 * is bind the earlier version again and remove the newer one from the class history. Anything
 * written on the newer version since goes with it, and the reversal says so first.
 *
 * The earlier version is held in the stone's SessionTemps for the entry's lifetime —
 * `stashKeys`, parallel to the slots — and let go of when the entry leaves the stack, so the
 * pin count follows the stack's depth rather than the session's whole history of class edits
 * (see `releaseStash.ts`). For a REMOVED class the stash is what keeps it reachable at all:
 * `deleteClass` unbinds the name, and an unbound, unreferenced class version is eligible
 * to go.
 */
export interface ClassEditUndoEntry extends UndoEntryBase {
  kind: 'classEdit';
  slots: ClassSlot[];
  before: ClassSlotState[];
  after: ClassSlotState[];
  /** SessionTemps key per slot holding the version bound before the edit, or null when
   *  nothing was bound (a class being created has no earlier version to keep). */
  stashKeys: (string | null)[];
}

/** An applied refactoring, reversed by the refactoring engine's own recorded undo.
 *  The client entry is a POINTER: the record itself lives in the stone's SessionTemps,
 *  which is also the only place that can execute it. */
export interface RefactoringUndoEntry extends UndoEntryBase {
  kind: 'refactoring';
  /** The stone-side entry's sequence number, so a client entry left over from a record
   *  the stone has since replaced can be recognised and dropped. */
  sequence: number;
}

/**
 * An edit to a class's COMMENT, reversed by writing the earlier text back.
 *
 * Its own kind rather than a class edit: `comment:` does not re-version the class, so there
 * is no earlier version to bind and nothing is left behind — putting the old text back is an
 * exact undo, and calling it a revert would overstate what happened.
 */
export interface ClassCommentUndoEntry extends UndoEntryBase {
  kind: 'classComment';
  slot: ClassSlot;
  /** The comment as it read before the save — the target of the reversal. */
  before: string;
  /** The comment the save left, so a comment someone has edited since can be spotted. */
  after: string;
}

/**
 * One addressable class variable: a name declared on a class.
 *
 * `dict` is OPTIONAL here, unlike a class slot's. Nothing is bound or unbound — the
 * dictionary only scopes the class lookup, exactly as it does for a method slot — so the
 * reversal resolves the class the same way the add did, undefined included.
 */
export interface ClassVarSlot {
  dict?: number | string;
  className: string;
  varName: string;
}

/** Whether the class DECLARES the variable itself. Inherited names do not count: a class
 *  variable is removed from the class that declares it, which is the only class an undo of
 *  "add class variable" would touch. */
export interface ClassVarState {
  defined: boolean;
}

/** The two things reversing a class-variable edit can ask for: declare the name again, or
 *  take away a declaration that was not there before. */
export type ClassVarOpKind = 'declare' | 'undeclare';

/**
 * Adding a class variable, together with the accessors the same command generated.
 *
 * Its own kind rather than a class edit, for the same reason as the comment:
 * `addClassVarName:` adds a shared binding without touching instance layout, so no new class
 * version appears and nothing has to be left behind — the reversal is an exact
 * `removeClassVarName:`.
 *
 * The ACCESSORS travel with it because the Explorer generates them as part of the same
 * action: the user did one thing, so one Undo puts all of it back. Removing the variable
 * while its accessors remained would leave two methods reading a binding the class no longer
 * declares — a reversal that is only half true.
 */
export interface ClassVarEditUndoEntry extends UndoEntryBase {
  kind: 'classVarEdit';
  slot: ClassVarSlot;
  before: ClassVarState;
  after: ClassVarState;
  /** The accessor slots the same command compiled into, empty when none were asked for.
   *  Reversed with the ordinary method-slot planner, so an accessor that already existed
   *  (and was therefore skipped) is left alone. */
  accessorSlots: MethodSlot[];
  accessorBefore: MethodSlotState[];
  accessorAfter: MethodSlotState[];
}

/** One addressable method CATEGORY owner: one side of one class. The category names
 *  themselves live on the entry, since a rename is only ever from one to another. */
export interface MethodCategorySlot {
  dict?: number | string;
  className: string;
  isMeta: boolean;
}

/**
 * A renamed method category, reversed by renaming it back.
 *
 * Its own kind rather than a set of method edits: `renameCategory:to:` moves every method in
 * the category in one message and recompiles none of them, so reversing it as N recompiles
 * would churn N compiled methods to achieve the same end. GemStone REFUSES a rename onto a
 * category that already exists, which is what makes the reversal exact — a rename is always
 * one name becoming another, never two categories merging.
 *
 * CREATING one is the same kind with `before: null` — the reversal takes it away rather than
 * renaming it. Only ever when it is still EMPTY: GemStone's `removeCategory:` takes the
 * methods in a category with it, so a create whose category has since been filled refuses and
 * says so.
 *
 * A STILL-EMPTY category is recorded too, even though Jasper has not put it on the stone yet
 * (the "+" button leaves the stone alone until something is filed there). The user did
 * something and it stayed done; which side of the wire that happened on is Jasper's business,
 * not theirs. The reverser works out which reversal to run from the LIVE state rather than
 * from a flag on the entry, because a category can become real between the two — filing a
 * method into it is all it takes.
 */
export interface MethodCategoryUndoEntry extends UndoEntryBase {
  kind: 'methodCategoryEdit';
  slot: MethodCategorySlot;
  /** The name the category had before — the target of the reversal. NULL when it did not
   *  exist at all, which is how creating one is recorded: the reversal takes it away. */
  before: string | null;
  /** The name the action left it under, so a category renamed again since can be spotted. */
  after: string;
}

/** Where a dictionary stood on the session's symbol list, and what it was called.
 *  `index` is its 1-based position, which is what putting a removed one BACK needs:
 *  appending it would silently reorder name resolution for every class it holds. */
export interface DictionaryState {
  present: boolean;
  name: string;
  index: number;
}

/**
 * A dictionary renamed on, or removed from, the session's symbol list.
 *
 * One kind for both, because the reversal reads the same question either way — put the
 * symbol list back the way it was — and the two differ only in which field changed.
 *
 * A REMOVAL is the case that needs `stashKey`. `symbolList remove:` drops the dictionary
 * from the list but does not destroy it, so the very same object goes back with everything
 * it holds; SessionTemps is what keeps it reachable in the meantime, exactly as it does for
 * a removed class — and, exactly as for a removed class, the key is released once the entry
 * leaves the stack rather than being held for the rest of the session.
 *
 * CREATING one is the mirror: `before` is absent and the reversal takes it off the list
 * again. It does not need a stash, because nothing is being kept for a later reversal — but
 * it does warn first when the dictionary has since been filled, since unlisting it puts
 * everything it holds out of reach.
 */
export interface DictionaryUndoEntry extends UndoEntryBase {
  kind: 'dictionaryEdit';
  before: DictionaryState;
  after: DictionaryState;
  /** SessionTemps key holding the dictionary itself. Null for a rename, where the
   *  dictionary never left the list and is found by its current name. */
  stashKey: string | null;
}

/** One class whose CATEGORY changed, and what it was called before. Categories are labels on
 *  classes, not bindings, so a category "rename" is really a reassignment of every class that
 *  carried the old label. */
export interface ClassCategoryChange {
  className: string;
  before: string;
  after: string;
}

/**
 * A change to what CATEGORY classes are filed under — renaming a class category, or moving one
 * class into another.
 *
 * Recorded per CLASS rather than as a pair of category names, and that is the whole point.
 * `renameClassCategory` reassigns every class carrying the old label, including the
 * dash-segmented subtree beneath it, and renaming onto a category that already exists MERGES
 * into it — categories are labels, so a merge is well defined and lossy to reverse. Putting
 * back a name would drag the classes that were already there along with it. Putting back each
 * class's own former label is exact, whether the rename merged, moved a subtree, or skipped a
 * class it could not write.
 */
export interface ClassCategoryUndoEntry extends UndoEntryBase {
  kind: 'classCategoryEdit';
  /** 1-based SymbolList index or name — the dictionary the classes were read from. */
  dict: number | string;
  changes: ClassCategoryChange[];
}

/**
 * Several entries recorded by one action, undone together: the Jasper Assistant's Apply,
 * which saves a class definition and methods one by one. Undo takes back all of it or, when
 * one part cannot be taken back, stops there and keeps the rest on offer.
 */
export interface GroupUndoEntry extends UndoEntryBase {
  kind: 'group';
  /** In the order they were recorded; undone last first. Never a refactoring or a group. */
  entries: UndoEntry[];
}

export type UndoEntry =
  | GroupUndoEntry
  | MethodEditUndoEntry
  | ClassEditUndoEntry
  | ClassCommentUndoEntry
  | ClassVarEditUndoEntry
  | MethodCategoryUndoEntry
  | ClassCategoryUndoEntry
  | DictionaryUndoEntry
  | RefactoringUndoEntry;

/** An entry as a recording site supplies it, before the stack assigns its id. Written as
 *  a union of Omits rather than `Omit<UndoEntry, 'id'>`, which would flatten the union
 *  into a single object type and lose every kind-specific field. */
export type NewUndoEntry =
  | Omit<GroupUndoEntry, 'id'>
  | Omit<MethodEditUndoEntry, 'id'>
  | Omit<ClassEditUndoEntry, 'id'>
  | Omit<ClassCommentUndoEntry, 'id'>
  | Omit<ClassVarEditUndoEntry, 'id'>
  | Omit<MethodCategoryUndoEntry, 'id'>
  | Omit<ClassCategoryUndoEntry, 'id'>
  | Omit<DictionaryUndoEntry, 'id'>
  | Omit<RefactoringUndoEntry, 'id'>;

/** How a slot reads in a message: `Account>>#balance`, `Account class>>#new`. */
export function slotLabel(slot: MethodSlot): string {
  return `${slot.className}${slot.isMeta ? ' class' : ''}>>#${slot.selector}`;
}

/** How a class slot reads in a message. Just the name: the dictionary is how it is found,
 *  not what the user calls it. */
export function classSlotLabel(slot: ClassSlot): string {
  return slot.className;
}

/** How a class-variable slot reads in a message: `Registry in Account`. The class is named
 *  because a class variable is visible to a whole subtree and the declaring class is the one
 *  the reversal touches. */
export function classVarSlotLabel(slot: ClassVarSlot): string {
  return `${slot.varName} in ${slot.className}`;
}

/** How a method-category slot reads in a message: `Account class`, `Account`. */
export function methodCategorySlotLabel(slot: MethodCategorySlot): string {
  return `${slot.className}${slot.isMeta ? ' class' : ''}`;
}

/**
 * What to call reversing this entry: `Revert` for a class edit, and for a group holding one,
 * `Undo` for everything else.
 *
 * A class edit binds an earlier class version rather than rolling anything back -- anything
 * written on the newer version since goes with it -- so calling it an undo would
 * overstate what happens. Every affordance that offers the action uses this: the Actions pane
 * button, the tooltip, the toast, and the heading and button of the panel that shows the plan.
 *
 * It lives here, with the types, rather than in `undoUi` -- which needs vscode -- so that the
 * PURE parts (the plan, and its tests) can reach it without pulling the editor in.
 */
export function undoVerb(entry: UndoEntry): 'Undo' | 'Revert' {
  if (entry.kind === 'group')
    return entry.entries.some((e) => undoVerb(e) === 'Revert') ? 'Revert' : 'Undo';
  return entry.kind === 'classEdit' ? 'Revert' : 'Undo';
}

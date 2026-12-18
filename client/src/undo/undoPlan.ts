/**
 * What an undo is about to do, worked out BEFORE it does it.
 *
 * Every undo now shows the user a list of what it will change and waits for them to accept it
 * (#396 review). Before that, a refactoring's undo opened a preview panel while every other kind
 * asked a yes/no naming only the change as a whole -- so "Undo" meant two different experiences
 * depending on machinery the user has no reason to know about. Adding an instance variable and
 * adding a class variable are sibling commands off the same menu; their undos looked nothing alike.
 *
 * A plan is a PURE function of the recorded entry, plus -- for the kinds that hold method slots,
 * a class variable or class bindings -- their live state, read by the caller (`LiveState`). A
 * class edit's live state is what lets its rows show the definition change and name the methods
 * written since; without it they show neither. It runs no queries
 * itself. A method slot is listed only when `slotNeedsReversal` says the reversal will act on it,
 * the same test the reversal makes, so a slot the change left alone (an accessor that already
 * existed, say) is not counted. The class variable's declaration follows `planClassVarReversal`
 * the same way. Both tests are made against the live state when the caller has it, because the
 * reversal decides on the live state: a skipped slot the user has edited since WILL be
 * recompiled, and has to be a row, and a variable put back by hand will NOT be touched, so it
 * must not be one. Without it the recorded `after` stands in, which agrees whenever nothing has
 * drifted.
 *
 * Rows are NOT individually selectable. The local reversers apply a plan whole: taking a class
 * variable away but leaving its accessors, or restoring half a method set, produces states none of
 * them are written to reach. The panel shows every row ticked and fixed, which is the same
 * all-or-nothing the refactoring engine already reports for most of its own reversals.
 */
import {
  UndoEntry,
  GroupUndoEntry,
  MethodEditUndoEntry,
  ClassEditUndoEntry,
  ClassCommentUndoEntry,
  ClassVarEditUndoEntry,
  MethodCategoryUndoEntry,
  ClassCategoryUndoEntry,
  DictionaryUndoEntry,
  MethodSlot,
  MethodSlotState,
  ClassVarState,
  ClassSlotState,
  undoVerb,
} from './undoTypes';
import { slotNeedsReversal } from './methodSlotPlan';
import { capturedMethodLabel } from './classSlotPlan';
import type { ClassDefinitionPair } from './queries/classSlotQueries';
import { planClassVarReversal } from './classVarPlan';
import { qualifiedClassName as qualify } from '../refactoring/qualifiedClassName';

/** One thing the reversal will do. */
export interface UndoPlanRow {
  /** Stable within a plan, for the DOM. */
  id: string;
  /** The verb, lower case: `restore`, `remove`, `rebind earlier version`. */
  action: string;
  /** What it acts on: `Shadowed class >> registry`, `Shadowed`, `DictionaryB`. */
  target: string;
  /** A second line when the row needs one -- what the value goes back to, or what it costs. */
  detail?: string;
  /** Text the row changes, shown as a diff: what is there now, and what the reversal leaves. */
  diff?: { now: string; after: string };
  /** The class it acts on, qualified, either side: what the panel lists a big plan under. */
  className?: string;
  /** Takes away a class the change created, and with it every method listed for that class. */
  removesClass?: true;
}

export interface UndoPlan {
  /** `Undo` or `Revert` -- from {@link undoVerb}, the one home for that distinction, so the
   *  panel's heading and button cannot drift from the tooltip and the Actions pane button. */
  verb: 'Undo' | 'Revert';
  /** The recorded label, already dictionary-qualified by whoever recorded it. */
  label: string;
  /** What this reversal discards or cannot put back. Shown above the rows. */
  note?: string;
  rows: UndoPlanRow[];
}

/**
 * How a dictionary reference is turned into a name for a row, supplied by the caller.
 *
 * The plan stays PURE -- it runs no queries -- but a slot records its dictionary as a SymbolList
 * index as often as a name, and an index means nothing to a reader. The dispatcher, which has the
 * session, passes the lookup in. Undefined answers leave the row unqualified rather than wrong.
 */
export type DictNameLookup = (dict: number | string | undefined) => string | undefined;

/** What the stone holds now, for the kinds whose plan follows it. */
export interface LiveState {
  /** Parallel to {@link liveMethodSlots} for the entry. */
  slots?: MethodSlotState[];
  /** A class-variable edit's declaration. */
  classVar?: ClassVarState;
  /** A class edit's bindings now, parallel to its slots. */
  classSlots?: ClassSlotState[];
  /** A class edit's definitions, now and as reverted, parallel to its slots. */
  classDefinitions?: ClassDefinitionPair[];
}

/** `Foo (Dict) >> #bar`, or `Foo (Dict) class >> #bar` for the meta side. */
function methodTarget(slot: MethodSlot, dictNameFor?: DictNameLookup): string {
  const cls = qualify(slot.className, dictNameFor?.(slot.dict));
  return `${cls}${slot.isMeta ? ' class' : ''} >> #${slot.selector}`;
}

/** The indices of the slots the reversal will act on. */
function slotsToReverse(before: MethodSlotState[], now: MethodSlotState[]): Set<number> {
  return new Set(before.flatMap((was, i) => (slotNeedsReversal(was, now[i]) ? [i] : [])));
}

function planMethodEdit(
  e: MethodEditUndoEntry,
  d?: DictNameLookup,
  now: MethodSlotState[] = e.after,
): UndoPlan {
  const acted = slotsToReverse(e.before, now);
  // The recording could not match every slot the change reported, so the rows below are not
  // the whole of what was edited. Say so above them rather than let the reversal read as a
  // complete one -- see MethodEditUndoEntry.uncaptured.
  const missing = e.uncaptured ?? 0;
  return {
    verb: undoVerb(e),
    label: e.label,
    note:
      missing > 0
        ? `${missing} method${missing === 1 ? '' : 's'} this change touched cannot be put back: ` +
          `nothing was captured for ${missing === 1 ? 'it' : 'them'}. The rows below are all ` +
          `this reversal restores.`
        : undefined,
    rows: e.slots.flatMap((slot, i) => {
      if (!acted.has(i)) return [];
      const had = e.before[i]?.exists === true;
      return {
        id: `m${i}`,
        action: had ? 'restore' : 'remove',
        target: methodTarget(slot, d),
        className: qualify(slot.className, d?.(slot.dict)),
        detail: had
          ? `back to its source as of before the change${
              e.before[i]?.category ? `, in ${e.before[i]?.category}` : ''
            }`
          : 'it did not exist before the change',
      };
    }),
  };
}

/**
 * What a class revert changes, as a diff: the definition when it differs, otherwise the full
 * instance-variable list -- a subclass's own definition reads the same when only its
 * superclass's shape changed, and what it inherits is the change.
 */
function classRevertDiff(defs: ClassDefinitionPair | undefined): {
  diff?: UndoPlanRow['diff'];
  note?: string;
} {
  if (!defs?.now || !defs.earlier) return {};
  if (defs.now !== defs.earlier) return { diff: { now: defs.now, after: defs.earlier } };
  if (defs.nowInstVars === defs.earlierInstVars) return {};
  return {
    diff: {
      now: `instance variables, inherited ones first: #( ${defs.nowInstVars} )`,
      after: `instance variables, inherited ones first: #( ${defs.earlierInstVars} )`,
    },
    note: 'its own definition is unchanged; what it inherits goes back',
  };
}

function planClassEdit(e: ClassEditUndoEntry, d?: DictNameLookup, live: LiveState = {}): UndoPlan {
  // A class edit is a REVERT and is named as such: GemStone re-versions a class rather than
  // rolling it back, and the newer version leaves the class history with anything written on it.
  const removesNewer = e.slots.some((_, i) => e.before[i]?.bound === true && e.after[i]?.bound);
  return {
    verb: undoVerb(e),
    label: e.label,
    note: removesNewer
      ? 'Binds the earlier version of the class again and removes the newer one from the ' +
        'class history, so anything written on the newer version since goes with it. ' +
        'Instances made on the newer version keep it as their class, outside the class history.'
      : undefined,
    rows: e.slots
      .map((slot, i) => {
        const had = e.before[i]?.bound === true;
        const { diff, note } = had ? classRevertDiff(live.classDefinitions?.[i]) : {};
        const defs = live.classDefinitions?.[i];
        const lost = !had
          ? []
          : (defs?.changed ??
            (live.classSlots?.[i]?.selectors ?? []).filter(
              (sel) => !(e.before[i]?.selectors ?? []).includes(sel),
            ));
        const className = qualify(slot.className, d?.(slot.dict));
        return {
          id: `c${i}`,
          action: had ? 'rebind earlier version' : 'remove',
          target: className,
          className,
          ...(had ? {} : { removesClass: true as const }),
          detail: had
            ? [
                note,
                lost.length > 0
                  ? `removes ${lost.length === 1 ? 'a method' : 'methods'} written or changed since: ${lost.map((s) => capturedMethodLabel(slot.className, s)).join(', ')}`
                  : undefined,
              ]
                .filter((s): s is string => s !== undefined)
                .join('; ') || undefined
            : 'it was not bound before the change',
          diff,
        };
      })
      // A slot the edit left bound to the same version has nothing to revert, and
      // planClassReversal makes no op for it, so it is not a row either.
      .filter(
        (_row, i) =>
          !(e.before[i]?.bound && e.after[i]?.bound && e.before[i].oop === e.after[i].oop),
      ),
  };
}

function planClassComment(e: ClassCommentUndoEntry, d?: DictNameLookup): UndoPlan {
  return {
    verb: undoVerb(e),
    label: e.label,
    rows: [
      {
        id: 'comment',
        action: 'restore comment',
        target: qualify(e.slot.className, d?.(e.slot.dict)),
        className: qualify(e.slot.className, d?.(e.slot.dict)),
        detail: e.before.length === 0 ? 'back to empty' : 'back to its earlier text',
      },
    ],
  };
}

function planClassVarEdit(
  e: ClassVarEditUndoEntry,
  d?: DictNameLookup,
  now: MethodSlotState[] = e.accessorAfter,
  nowVar: ClassVarState = e.after,
): UndoPlan {
  // Accessors first, then the declaration -- the order the reversal itself uses, so the class
  // never holds a method reading a class variable it no longer declares. The declaration row
  // stays even when every accessor is skipped, unless the variable is already as it was: the
  // variable is what the change was.
  const acted = slotsToReverse(e.accessorBefore, now);
  const className = qualify(e.slot.className, d?.(e.slot.dict));
  const rows: UndoPlanRow[] = e.accessorSlots.flatMap((slot, i) => {
    if (!acted.has(i)) return [];
    const had = e.accessorBefore[i]?.exists === true;
    return {
      id: `a${i}`,
      action: had ? 'restore' : 'remove',
      target: methodTarget(slot, d),
      className,
      detail: had ? 'it existed before the change and is put back' : undefined,
    };
  });
  if (planClassVarReversal(e.before, nowVar) !== null) {
    rows.push({
      id: 'var',
      action: e.before.defined ? 'restore class variable' : 'remove class variable',
      target: `${className}  ${e.slot.varName}`,
      className,
    });
  }
  return { verb: undoVerb(e), label: e.label, rows };
}

function planMethodCategory(e: MethodCategoryUndoEntry, d?: DictNameLookup): UndoPlan {
  const cls = qualify(e.slot.className, d?.(e.slot.dict));
  const side = e.slot.isMeta ? `${cls} class` : cls;
  return {
    verb: undoVerb(e),
    label: e.label,
    rows: [
      {
        id: 'cat',
        action: e.before === null ? 'remove category' : `rename category back to ${e.before}`,
        target: `${side}  ${e.after}`,
        className: cls,
      },
    ],
  };
}

function planClassCategory(e: ClassCategoryUndoEntry, d?: DictNameLookup): UndoPlan {
  return {
    verb: undoVerb(e),
    label: e.label,
    rows: e.changes.map((c, i) => ({
      id: `cc${i}`,
      action: c.before === null ? 'clear category' : `set category back to ${c.before}`,
      target: qualify(c.className, d?.(e.dict)),
      className: qualify(c.className, d?.(e.dict)),
    })),
  };
}

function planDictionary(e: DictionaryUndoEntry): UndoPlan {
  if (!e.before.present) {
    return {
      verb: undoVerb(e),
      label: e.label,
      note:
        'Takes the dictionary off the symbol list again. Anything it holds goes out of reach ' +
        'of an unqualified name.',
      rows: [{ id: 'd', action: 'remove from the symbol list', target: e.after.name }],
    };
  }
  const renamed = e.before.name !== e.after.name;
  return {
    verb: undoVerb(e),
    label: e.label,
    rows: [
      {
        id: 'd',
        action: renamed ? `rename back to ${e.before.name}` : 'put back on the symbol list',
        target: e.after.name,
        detail: renamed ? undefined : `at position ${e.before.index}, where it was`,
      },
    ],
  };
}

/**
 * The plan for an entry, or undefined for a kind that has a preview of its own.
 *
 * A REFACTORING is the one such kind: its reversal lives in the stone, can span dozens of methods
 * across a hierarchy, and is paged from the server rather than derived from anything the client
 * holds. It already opens a panel, so it already matches; this covers every other kind.
 *
 * `live` is what the stone holds now, read by the caller; each kind takes the part it plans from
 * and the rest ignore it.
 */
export function planUndo(
  entry: UndoEntry,
  dictNameFor?: DictNameLookup,
  live: LiveState = {},
): UndoPlan | undefined {
  switch (entry.kind) {
    case 'group':
      return planGroup(
        entry,
        entry.entries.map((part) => planUndo(part, dictNameFor)),
      );
    case 'methodEdit':
      return planMethodEdit(entry, dictNameFor, live.slots);
    case 'classEdit':
      return planClassEdit(entry, dictNameFor, live);
    case 'classComment':
      return planClassComment(entry, dictNameFor);
    case 'classVarEdit':
      return planClassVarEdit(entry, dictNameFor, live.slots, live.classVar);
    case 'methodCategoryEdit':
      return planMethodCategory(entry, dictNameFor);
    case 'classCategoryEdit':
      return planClassCategory(entry, dictNameFor);
    case 'dictionaryEdit':
      return planDictionary(entry);
    case 'refactoring':
      return undefined;
  }
}

/**
 * A group's plan: its parts' rows, last recorded first, as they are undone. `plans` is parallel
 * to `entry.entries`, each planned against the live state when the caller read it.
 */
export function planGroup(entry: GroupUndoEntry, plans: (UndoPlan | undefined)[]): UndoPlan {
  const parts = plans.map((plan, i) => ({ plan, i })).reverse();
  const notes = parts.flatMap(({ plan }) => (plan?.note ? [plan.note] : []));
  return {
    verb: undoVerb(entry),
    label: entry.label,
    ...(notes.length ? { note: notes.join(' ') } : {}),
    rows: parts.flatMap(({ plan, i }) =>
      (plan?.rows ?? []).map((row) => ({ ...row, id: `${i}-${row.id}` })),
    ),
  };
}

/**
 * The method slots whose live state {@link planUndo} wants for this entry, parallel to
 * `LiveState.slots` -- or undefined when the kind holds none.
 */
export function liveMethodSlots(entry: UndoEntry): MethodSlot[] | undefined {
  if (entry.kind === 'methodEdit') return entry.slots;
  if (entry.kind === 'classVarEdit') return entry.accessorSlots;
  return undefined;
}

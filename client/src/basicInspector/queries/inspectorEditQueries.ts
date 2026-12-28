/**
 * Every change the tabbed Inspector makes to an object: writing a slot,
 * putting its original back, adding to a collection, removing from one, and
 * undoing an add.
 *
 * Each one is a single doit, so it can run without blocking: the typed
 * expression is evaluated, with the object bound to `self`, in the same call
 * that makes the change. Splitting them (evaluate, then read the old value,
 * then write) would need a lease over the session that the non-blocking
 * executors don't have yet, so another call could land in between.
 *
 * What a revert needs is kept alive ON THE STONE, in one SessionTemps slot per
 * panel (`holdIn`): the value a slot held before its first edit, and anything
 * an add put in, so an object nothing else references cannot be collected and
 * its OOP reused before the revert. The object each column shows goes in the
 * same slot (`fetchObjectHeader`). Releasing a panel's holdings is dropping
 * that one slot.
 *
 * An edit can wait for a run before it is sent, and the user may have looked a while before
 * making it, so each one first checks that what it changes is still what the user saw: a key
 * still in its dictionary, a dynamic variable still on its object, a position still holding the
 * element seen. A removal checks every row before taking any. Otherwise the answer is `gone`, and
 * nothing changes. The object itself can't have gone: the panel holds it.
 *
 * Like the rest of the Inspector's queries these need no server-side support,
 * and the doits stay ASCII-only for 3.6.x (see `textExpression`).
 */
import { NbQueryExecutor } from '../../queries/types';
import { symbolExpression, textExpression } from '../../queries/util';
import {
  DUMP_PAYLOAD_TEMPS,
  dumpPayloadPrelude,
  unescapeDumpField,
} from '../../queries/dumpPayload';

/**
 * How a row's value is written back. Entries go by key, dynamic instance
 * variables by name, the rest by index.
 */
export type SlotKind = 'instvar' | 'indexed' | 'entry' | 'dynamic';

/** One writable slot of an object. */
export interface SlotRef {
  kind: SlotKind;
  /** 1-based `instVarAt:` / `at:` index; unused for an entry or a dynamic variable. */
  index: number;
  /** The key of an entry. */
  keyOop?: bigint;
  /** The name of a dynamic instance variable. */
  name?: string;
  /**
   * For a position: the OOP of the element the user saw there. The write is refused if the
   * position now holds another, as after a run added at the front.
   */
  expectOop?: bigint;
}

/**
 * A refusal; `removed` counts what a multi-row remove took out before it, and
 * `gone` says an undo found nothing left to undo.
 */
export type EditResult<T = object> =
  ({ ok: true } & T) | { ok: false; error: string; removed?: number; gone?: boolean };

export const ADDED_ELEMENT_GONE = 'The element you added is no longer in the collection.';

/** GemStone's error for a write the user's object security policy forbids. */
const NO_WRITE_AUTHORIZATION = 2116;
/** GemStone's error for a write to an invariant object (a Symbol, a literal). */
const INVARIANT_OBJECT = 2031;

/** The object whose OOP is `oop`: a number, or a Smalltalk variable holding one. */
const obj = (oop: bigint | string) => `(Object _objectForOop: ${oop})`;

const evaluated = (expression: string) =>
  `(${textExpression(expression)} evaluateInContext: obj symbolList: System myUserProfile symbolList)`;

/** Smalltalk keeping `what` alive in a panel's SessionTemps slot, or nothing when there is no slot. */
export const hold = (holdIn: string | null, what: string) =>
  holdIn === null
    ? ''
    : `(SessionTemps current at: #${holdIn} ifAbsent: [SessionTemps current at: #${holdIn} put: IdentitySet new]) add: ${what}.\n`;

/**
 * Wrap `body`, whose last statement answers the `ok` line, so that any Error
 * answers `err <number> <message>` instead of escaping as a GCI error. The
 * message is escaped, so a multi-line one stays one field.
 */
function doit(oop: bigint, temps: string, body: string): string {
  return `| obj ${DUMP_PAYLOAD_TEMPS} ${temps} |
obj := ${obj(oop)}.
${dumpPayloadPrelude()}[${body}]
  on: Error
  do: [:e | 'err', tab, e number printString, tab,
    (esc value: (e messageText ifNil: [e description]) asString)]`;
}

function slotRead(slot: SlotRef): string {
  if (slot.kind === 'instvar') return `obj instVarAt: ${slot.index}`;
  if (slot.kind === 'indexed') return `obj at: ${slot.index}`;
  if (slot.kind === 'dynamic') return `obj dynamicInstVarAt: ${symbolExpression(slot.name!)}`;
  return `obj at: ${obj(slot.keyOop!)}`;
}

/**
 * Smalltalk answering whether `slot` is still what the user saw, or null when it can't have
 * gone (a named instance variable). A run, or an edit waiting behind one, can take it away
 * between the user's look and the write; writing it anyway would put back a removed key or
 * variable, or change another element than the one meant.
 */
function slotStillThere(slot: SlotRef): string | null {
  if (slot.kind === 'indexed') return positionStillHolds(slot.index, slot.expectOop ?? 0n);
  if (slot.kind === 'entry') return keyStillThere(slot.keyOop!);
  if (slot.kind === 'dynamic') return dynamicStillThere(symbolExpression(slot.name!));
  return null;
}

// Each takes Smalltalk: a literal, or a variable of the loop that checks many rows at once.

/** Whether `index` is still a position holding the object of OOP `expectOop`; 0 checks no object. */
const positionStillHolds = (index: number | string, expectOop: bigint | string) =>
  `(${index} <= obj size and: [${expectOop} = 0 or: [(obj at: ${index}) asOop = ${expectOop}]])`;

// A key nothing else holds is freed once removed, and its OOP then answers nil.
const keyStillThere = (keyOop: bigint | string) =>
  `([obj includesKey: ${obj(keyOop)}] on: Error do: [:e | false])`;

const elementStillThere = (elementOop: string) =>
  `([obj includes: ${obj(elementOop)}] on: Error do: [:e | false])`;

const dynamicStillThere = (symbol: string) =>
  `(([obj dynamicInstanceVariables] on: Error do: [:e | #()]) includes: ${symbol})`;

/** Why a write found its slot gone; see {@link slotStillThere}. */
function slotGoneMessage(slot: SlotRef): string {
  const after = 'it changed after you looked. Nothing was changed.';
  if (slot.kind === 'entry') return `That key is no longer in the dictionary: ${after}`;
  if (slot.kind === 'dynamic') return `That variable is no longer on the object: ${after}`;
  return `The collection has changed since you looked at it: that position no longer holds the element you saw. Nothing was changed.`;
}

/** `body`, or a refusal answering `gone` when `stillThere` is false. */
function unlessGone(stillThere: string | null, body: string): string {
  return stillThere === null ? body : `${stillThere} ifFalse: [^'gone'].\n${body}`;
}

function slotWrite(slot: SlotRef, value: string): string {
  if (slot.kind === 'instvar') return `obj instVarAt: ${slot.index} put: ${value}`;
  if (slot.kind === 'indexed') return `obj at: ${slot.index} put: ${value}`;
  if (slot.kind === 'dynamic')
    return `obj dynamicInstVarAt: ${symbolExpression(slot.name!)} put: ${value}`;
  return `obj at: ${obj(slot.keyOop!)} put: ${value}`;
}

/** The message a refusal is reported with: plain words first for the refusals a user can't fix by retyping. */
function explainRefusal(errorNumber: number, message: string): string {
  if (errorNumber === NO_WRITE_AUTHORIZATION) {
    return `You don't have permission to change this object. ${message}`;
  }
  if (errorNumber === INVARIANT_OBJECT) {
    return `This object can't be changed: it is invariant. ${message}`;
  }
  return message;
}

/**
 * Run `code` and split its answer. `ok` answers its fields; `err`, `part` (a
 * multi-row remove stopped partway) and anything unreadable answer a failure,
 * and so does a call the session refused.
 */
async function runEdit(
  execute: NbQueryExecutor,
  code: string,
  goneMessage = 'What you meant to change is no longer there. Nothing was changed.',
): Promise<{ ok: true; fields: string[] } | { ok: false; error: string; removed?: number }> {
  let answer: string;
  try {
    answer = await execute(code);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  const fields = answer.split('\t');
  if (fields[0] === 'ok') return { ok: true, fields: fields.slice(1) };
  if (fields[0] === 'gone') return { ok: false, error: goneMessage };
  if (fields[0] === 'err' && fields.length >= 3) {
    const message = unescapeDumpField(fields.slice(2).join('\t'));
    return { ok: false, error: explainRefusal(parseInt(fields[1], 10), message) };
  }
  if (fields[0] === 'part' && fields.length >= 4) {
    const message = unescapeDumpField(fields.slice(3).join('\t'));
    return {
      ok: false,
      error: explainRefusal(parseInt(fields[2], 10), message),
      removed: parseInt(fields[1], 10),
    };
  }
  if (fields[0] === 'exists') {
    return { ok: false, error: 'The dictionary already has that key. Edit its value instead.' };
  }
  return { ok: false, error: `Unexpected answer from GemStone: ${answer.slice(0, 200)}` };
}

/** A decimal OOP field, or null when it isn't one. */
function oopField(s: string | undefined): bigint | null {
  return s !== undefined && /^\d+$/.test(s) ? BigInt(s) : null;
}

const unreadable = (): { ok: false; error: string } => ({
  ok: false,
  error: 'Unexpected answer from GemStone.',
});

/**
 * Evaluate `expression` with the object as `self` and store the result in
 * `slot`, answering the object the slot held before. That previous value is
 * kept in `holdIn` when one is given — on a slot's first edit, which is the
 * value a revert puts back.
 */
export async function writeSlot(
  execute: NbQueryExecutor,
  oop: bigint,
  slot: SlotRef,
  expression: string,
  holdIn: string | null,
): Promise<EditResult<{ previousOop: bigint }>> {
  const code = doit(
    oop,
    'val old',
    unlessGone(
      slotStillThere(slot),
      `val := ${evaluated(expression)}.
old := ${slotRead(slot)}.
${hold(holdIn, 'old')}${slotWrite(slot, 'val')}.
'ok', tab, old asOop printString`,
    ),
  );
  const r = await runEdit(execute, code, slotGoneMessage(slot));
  if (!r.ok) return r;
  const previousOop = oopField(r.fields[0]);
  return previousOop === null ? unreadable() : { ok: true, previousOop };
}

/** Put `originalOop` back into `slot`, as it is: nothing is evaluated. */
export async function restoreSlot(
  execute: NbQueryExecutor,
  oop: bigint,
  slot: SlotRef,
  originalOop: bigint,
): Promise<EditResult> {
  const code = doit(
    oop,
    '',
    unlessGone(slotStillThere(slot), `${slotWrite(slot, obj(originalOop))}.\n'ok'`),
  );
  const r = await runEdit(execute, code, slotGoneMessage(slot));
  return r.ok ? { ok: true } : r;
}

/**
 * Add what `expression` answers to a collection, answering the object added
 * and the position it landed at: 0 for a collection with no positions. The
 * position is found by identity, from the end, so a SortedCollection answers
 * where it sorted it, and adding an object the collection already holds (`1`,
 * `nil`, a Symbol) answers the copy just added, not the first one.
 */
export async function addElement(
  execute: NbQueryExecutor,
  oop: bigint,
  expression: string,
  holdIn: string | null,
): Promise<EditResult<{ addedOop: bigint; position: number }>> {
  const code = doit(
    oop,
    'val',
    `val := ${evaluated(expression)}.
obj add: val.
${hold(holdIn, 'val')}'ok', tab, val asOop printString, tab,
  ((obj isKindOf: SequenceableCollection)
    ifTrue: [(obj size to: 1 by: -1) detect: [:i | (obj at: i) == val] ifNone: [0]]
    ifFalse: [0]) printString`,
  );
  const r = await runEdit(execute, code);
  if (!r.ok) return r;
  const addedOop = oopField(r.fields[0]);
  const position = parseInt(r.fields[1], 10);
  return addedOop === null || Number.isNaN(position)
    ? unreadable()
    : { ok: true, addedOop, position };
}

/**
 * Add a key and its value to a dictionary, both evaluated with the dictionary
 * as `self`, answering the key. A key that is already present is refused
 * rather than overwritten: that would be an edit of its value, which has a
 * revert of its own.
 */
export async function addEntry(
  execute: NbQueryExecutor,
  oop: bigint,
  keyExpression: string,
  valueExpression: string,
  holdIn: string | null,
): Promise<EditResult<{ keyOop: bigint }>> {
  const code = doit(
    oop,
    'key val',
    `key := ${evaluated(keyExpression)}.
(obj includesKey: key)
  ifTrue: ['exists']
  ifFalse: [
    val := ${evaluated(valueExpression)}.
    obj at: key put: val.
    ${hold(holdIn, 'key')}'ok', tab, key asOop printString]`,
  );
  const r = await runEdit(execute, code);
  if (!r.ok) return r;
  const keyOop = oopField(r.fields[0]);
  return keyOop === null ? unreadable() : { ok: true, keyOop };
}

/**
 * Which rows to remove, and how: by position, the elements themselves, by key,
 * or a dynamic instance variable by name.
 */
export type Removal =
  /** `expectOops`, when given, are the elements the user saw at `indexes`, in the same order. */
  | { by: 'index'; indexes: number[]; expectOops?: (bigint | undefined)[] }
  | { by: 'element'; elementOops: bigint[] }
  | { by: 'key'; keyOops: bigint[] }
  | { by: 'dynamic'; names: string[] };

const REMOVAL_GONE =
  'Some of what you chose to remove is no longer there: the object has changed since you looked at it. Nothing was removed.';

/**
 * Smalltalk answering `gone` unless every row `removal` names is still there, checked before any
 * goes, so a row a run took away refuses the whole removal instead of part of it. A loop over
 * literal arrays, as the removal itself is: one expression per row nests too deep to compile
 * past about a thousand rows.
 */
function refuseUnlessRemovalStillThere(removal: Removal): string {
  const gone = `ifFalse: [^'gone']`;
  if (removal.by === 'index') {
    // 0 is no OOP of any object: that position's element isn't checked.
    const expected = removal.indexes.map((_, n) => removal.expectOops?.[n] ?? 0n);
    return `#(${removal.indexes.join(' ')}) with: #(${expected.join(' ')}) do: [:i :o |
  ${positionStillHolds('i', 'o')} ${gone}].`;
  }
  if (removal.by === 'dynamic') {
    return `{${removal.names.map(symbolExpression).join('. ')}} do: [:n |
  ${dynamicStillThere('n')} ${gone}].`;
  }
  const oops = removal.by === 'key' ? removal.keyOops : removal.elementOops;
  const stillThere = removal.by === 'key' ? keyStillThere('o') : elementStillThere('o');
  return `#(${oops.join(' ')}) do: [:o | ${stillThere} ${gone}].`;
}

/**
 * Remove rows in one call, answering how many went. Nothing goes if any row named is no longer
 * there. Positions go from the
 * last back, so removing one doesn't shift the ones still to go. If the stone
 * refuses partway, the refusal says how many went first, and `removed` counts
 * them, since the collection has changed all the same. Refused before any
 * went, it is an ordinary refusal.
 */
export async function removeRows(
  execute: NbQueryExecutor,
  oop: bigint,
  removal: Removal,
): Promise<EditResult<{ removed: number }>> {
  let each: string;
  let total: number;
  if (removal.by === 'index') {
    const indexes = [...removal.indexes].sort((a, b) => b - a);
    total = indexes.length;
    each = `#(${indexes.join(' ')}) do: [:i | obj removeIndex: i. done := done + 1]`;
  } else if (removal.by === 'dynamic') {
    total = removal.names.length;
    each = removal.names
      .map((n) => `obj removeDynamicInstVar: ${symbolExpression(n)}. done := done + 1`)
      .join('.\n');
  } else {
    const oops = removal.by === 'key' ? removal.keyOops : removal.elementOops;
    const send = removal.by === 'key' ? 'removeKey:' : 'remove:';
    total = oops.length;
    each = `#(${oops.join(' ')}) do: [:o | obj ${send} (Object _objectForOop: o). done := done + 1]`;
  }
  const code = doit(
    oop,
    'done',
    `${refuseUnlessRemovalStillThere(removal)}
done := 0.
[${each}]
  on: Error
  do: [:e |
    ^'part', tab, done printString, tab, e number printString, tab,
      (esc value: (e messageText ifNil: [e description]) asString)].
'ok', tab, done printString`,
  );
  const r = await runEdit(execute, code, REMOVAL_GONE);
  if (!r.ok) {
    return r.removed
      ? {
          ok: false,
          removed: r.removed,
          error: `${r.removed} of the ${total} were removed before GemStone refused the rest: ${r.error}`,
        }
      : r;
  }
  const removed = parseInt(r.fields[0], 10);
  return Number.isNaN(removed) ? unreadable() : { ok: true, removed };
}

/**
 * Undo an add by removing the very object it added: at `position`, where the
 * add put it, or anywhere in a collection with no positions (`position` 0).
 * Looking at the position rather than searching matters when the collection
 * holds the same object more than once, as it can a SmallInteger or `nil`:
 * a search would take out another copy. Answers `gone` when that object is no
 * longer there, which no retry will change.
 */
export async function revertAddedElement(
  execute: NbQueryExecutor,
  oop: bigint,
  addedOop: bigint,
  position: number,
): Promise<EditResult> {
  const code = doit(
    oop,
    'added',
    `added := ${obj(addedOop)}.
${position} > 0
  ifTrue: [
    (${position} <= obj size and: [(obj at: ${position}) == added])
      ifFalse: [^'ok', tab, 'gone'].
    obj removeIndex: ${position}]
  ifFalse: [
    (obj includesIdentical: added) ifFalse: [^'ok', tab, 'gone'].
    obj removeIdentical: added].
'ok', tab, 'done'`,
  );
  const r = await runEdit(execute, code);
  if (!r.ok) return r;
  if (r.fields[0] === 'gone') return { ok: false, error: ADDED_ELEMENT_GONE, gone: true };
  return r.fields[0] === 'done' ? { ok: true } : unreadable();
}

/** Undo a new key by removing it. */
export async function revertAddedEntry(
  execute: NbQueryExecutor,
  oop: bigint,
  keyOop: bigint,
): Promise<EditResult> {
  return await removeRows(execute, oop, { by: 'key', keyOops: [keyOop] });
}

/** Let go of everything a panel kept on the stone for its reverts. */
export async function releaseHeld(execute: NbQueryExecutor, holdIn: string): Promise<void> {
  await execute(`SessionTemps current removeKey: #${holdIn} ifAbsent: [nil]. 'ok'`);
}

/**
 * Which of `oops` are committed objects — the ones an abort puts back, so a
 * revert recorded on one no longer describes it. An immediate counts as
 * committed; none is ever passed, since reverts are recorded on objects with
 * slots.
 */
export async function committedAmong(execute: NbQueryExecutor, oops: bigint[]): Promise<bigint[]> {
  if (oops.length === 0) return [];
  const answer = await execute(`| out |
out := WriteStream on: String new.
#(${oops.join(' ')}) do: [:oop |
  (Object _objectForOop: oop) isCommitted ifTrue: [out print: oop; space]].
out contents`);
  return answer
    .split(' ')
    .filter((s) => /^\d+$/.test(s))
    .map(BigInt);
}

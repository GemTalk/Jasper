/**
 * Every query the basic tabbed Inspector makes.
 *
 * The constraint that shapes all of them: **no server-side support classes, and
 * GemStone 3.6.2 or later.** That is the whole point of this inspector — it is
 * what a session gets when the Enhanced Inspector's payload isn't installed, or
 * when the stone is below the payload's 3.7.5 floor. So:
 *
 *  - No `STONJSON`. It ships *with* the Enhanced Inspector payload
 *    (`resources/enhancedInspector/STON.gs`), so it is exactly as unavailable as
 *    the thing we're standing in for. Every query here streams the escaped
 *    tab/newline payload defined in `queries/dumpPayload.ts` instead.
 *  - No class named in a doit unless it is certainly present in a bare image.
 *    Where a class might be absent, look it up with `Globals at:otherwise:` and
 *    fall back, rather than naming it directly — an undefined variable is a
 *    *compile* error, which fails the whole doit rather than raising something
 *    catchable.
 *  - String literals in a GCI-compiled doit are `Unicode7` on 3.6.x, so
 *    `aSymbol = 'lit'` silently answers false. Compare symbols with
 *    `asString asSymbol == #Lit`. See `queries/util.ts`.
 *
 * Each function is written against `QueryExecutor` (a plain
 * `(code: string) => string`) so it can be unit-tested without a stone.
 */
import { compareNames } from '../../methodOrder';
import { NbQueryExecutor, QueryExecutor } from '../../queries/types';
import {
  escapeString,
  homeDictionaryNameExpr,
  isValidSelector,
  symbolExpression,
} from '../../queries/util';
import { hold } from './inspectorEditQueries';
import { cappedPrintExpr } from '../../queries/resultPrint';
import {
  DEFAULT_MAX_FIELD_CHARS,
  DUMP_PAYLOAD_TEMPS,
  dumpPayloadPrelude,
  splitDumpRows,
  unescapeDumpField,
} from '../../queries/dumpPayload';

/** Rows fetched per page of Items, Entries or Bytes. */
export const PAGE_SIZE = 100;

/**
 * Run a doit, answering null when the object raises an error, so one
 * unprintable object degrades its tab to "nothing to show" rather than costing
 * the user the whole column. A read the session refuses, typically because a run
 * holds it, throws instead: answered as empty, the webview would keep it as the
 * object's real contents.
 */
function inspectorExecute(execute: QueryExecutor, code: string): string | null {
  const result = execute(guarded(code));
  return result.startsWith('BIError:') ? null : result;
}

/** `code`, answering `BIError:` and the message rather than raising. */
function guarded(code: string): string {
  return `[${code}] on: AbstractException do: [:e | 'BIError:', e messageText asString]`;
}

// ── Object header: what tabs does this object get? ─────

/** The cheap facts that decide a column's tab set, fetched in one round trip. */
export interface ObjectHeader {
  className: string;
  superclassName: string;
  /** Number of named instance variables — drives the Slots tab, with {@link dynamicCount}. */
  namedSize: number;
  /**
   * Element count — drives the Items tab. Semantic where it can be: a
   * Collection's `size` (its real elements), otherwise the physical indexable
   * slot count.
   */
  itemCount: number;
  /** Entry count for a dictionary — drives the Entries tab. */
  entryCount: number;
  /** Byte-format object (String, Symbol, ByteArray, …) — drives the Bytes tab. */
  isBytes: boolean;
  /**
   * Physical byte count — the Bytes tab's total. Read with `_basicSize`, the
   * same send {@link fetchBytes} pages by, and NOT derivable from
   * {@link itemCount}: a wide CharacterCollection stores each character in two
   * or four bytes, so `DoubleByteString size` is half its `_basicSize` and
   * `QuadByteString size` a quarter of it. Zero when the object isn't bytes.
   */
  byteSize: number;
  /** Understands `keys` + `keysAndValuesDo:` — routed to Entries, not Items. */
  isDictionary: boolean;
  /** The whole printString: nothing caps it, on the stone or here (#955). */
  printString: string;
  /**
   * What {@link itemCount} counts, for the two classes where the count is the
   * headline fact about the object: `'characters'`, `'bytes'`, or `''`. Jadeite
   * puts exactly this in its inspector caption, and the tabbed Inspector's
   * editor-tab title follows it.
   */
  sizeUnit: string;
  /**
   * The user may change this object: it isn't invariant, and their object
   * security policy lets them write it. Necessary, not sufficient — an object
   * can keep its contents in sub-objects under another policy, so a write can
   * still be refused, and says why when it is.
   */
  writable: boolean;
  /** What Add puts in: an element, a key and its value, or nothing. */
  addKind: '' | 'element' | 'entry';
  /** How Remove picks what goes: by position, the element itself, by key, or not at all. */
  removeKind: '' | 'index' | 'element' | 'key';
  /**
   * The object has been committed, so an abort puts it back to its committed
   * state. One that never was keeps every change through an abort.
   */
  committed: boolean;
  /**
   * Instance variables added to this one object with `dynamicInstVarAt:put:`,
   * which `allInstVarNames` leaves out. They show on the Slots tab too.
   */
  dynamicCount: number;
}

/**
 * The dictionary test, as Smalltalk. `AbstractDictionary` is the precise answer
 * but is looked up through `Globals` rather than named, so a bare image that
 * lacks it falls back to duck-typing instead of failing to compile.
 */
const IS_DICTIONARY = `(dictCls isNil
    ifTrue: [(obj respondsTo: #keys) and: [obj respondsTo: #keysAndValuesDo:]]
    ifFalse: [obj isKindOf: dictCls])`;

/**
 * One round trip per column: class, superclass, slot counts, format flags, which
 * changes the user may make to it, and its printString.
 *
 * With a `holdIn` slot, the same round trip keeps the object alive in it, so a
 * column showing an object nothing else references cannot have it collected
 * and its OOP reused for another (see `inspectorEditQueries.ts`). The webview derives the tab set from this alone, so a tab
 * never appears for structure the object doesn't have — the tabbed equivalent of
 * the old tree's "expandable only when it has slots" rule.
 */
export function fetchObjectHeader(
  execute: QueryExecutor,
  oop: bigint,
  holdIn: string | null = null,
): ObjectHeader | null {
  const data = inspectorExecute(execute, objectHeaderCode(oop, holdIn));
  return data === null ? null : parseObjectHeader(data);
}

/** {@link fetchObjectHeader} without blocking, for re-reading a header after a change. */
export async function fetchObjectHeaderAsync(
  execute: NbQueryExecutor,
  oop: bigint,
): Promise<ObjectHeader | null> {
  let data: string;
  try {
    data = await execute(guarded(objectHeaderCode(oop)));
  } catch {
    return null;
  }
  return data.startsWith('BIError:') ? null : parseObjectHeader(data);
}

/**
 * Which edits a collection supports. An Interval is a Collection that refuses
 * every add and remove, and is looked up rather than named, like the
 * dictionary class above.
 */
const EDIT_KINDS = `intervalCls := Globals at: #Interval otherwise: nil.
coll := (obj isKindOf: Collection)
  and: [intervalCls isNil or: [(obj isKindOf: intervalCls) not]].
addKind := coll ifFalse: [''] ifTrue: [isDict ifTrue: ['entry'] ifFalse: ['element']].
removeKind := coll
  ifFalse: ['']
  ifTrue: [isDict
    ifTrue: ['key']
    ifFalse: [(obj isKindOf: SequenceableCollection) ifTrue: ['index'] ifFalse: ['element']]].
writable := [obj isInvariant not and: [System canWrite: obj]] on: Error do: [:e | false].
committed := [obj isCommitted] on: Error do: [:e | false].
`;

function objectHeaderCode(oop: bigint, holdIn: string | null = null): string {
  return `| obj cls dictCls out ${DUMP_PAYLOAD_TEMPS} isDict named items entries bytes bsize unit intervalCls coll addKind removeKind writable committed dynamic |
obj := Object _objectForOop: ${oop}.
${hold(holdIn, 'obj')}cls := obj class.
dictCls := Globals at: #AbstractDictionary otherwise: nil.
out := WriteStream on: String new.
${dumpPayloadPrelude()}isDict := [${IS_DICTIONARY}] on: Error do: [:e | false].
named := [cls allInstVarNames size] on: Error do: [:e | 0].
entries := isDict ifTrue: [[obj size] on: Error do: [:e | 0]] ifFalse: [0].
items := isDict
  ifTrue: [0]
  ifFalse: [[(obj isKindOf: Collection)
      ifTrue: [obj size]
      ifFalse: [obj _basicSize]] on: Error do: [:e | [obj _basicSize] on: Error do: [:e2 | 0]]].
bytes := [cls isBytes] on: Error do: [:e | false].
bsize := bytes ifTrue: [[obj _basicSize] on: Error do: [:e | 0]] ifFalse: [0].
unit := [(obj isKindOf: CharacterCollection)
  ifTrue: ['characters']
  ifFalse: [(obj isKindOf: ByteArray) ifTrue: ['bytes'] ifFalse: ['']]]
    on: Error do: [:e | ''].
dynamic := [obj dynamicInstanceVariables size] on: Error do: [:e | 0].
${EDIT_KINDS}out nextPutAll: (esc value: cls name asString); nextPutAll: tab;
    nextPutAll: (esc value: (cls superclass ifNil: [''] ifNotNil: [:s | s name asString])); nextPutAll: tab;
    nextPutAll: named printString; nextPutAll: tab;
    nextPutAll: items printString; nextPutAll: tab;
    nextPutAll: entries printString; nextPutAll: tab;
    nextPutAll: bytes printString; nextPutAll: tab;
    nextPutAll: bsize printString; nextPutAll: tab;
    nextPutAll: isDict printString; nextPutAll: tab;
    nextPutAll: (psOf value: obj); nextPutAll: tab;
    nextPutAll: unit; nextPutAll: tab;
    nextPutAll: writable printString; nextPutAll: tab;
    nextPutAll: addKind; nextPutAll: tab;
    nextPutAll: removeKind; nextPutAll: tab;
    nextPutAll: committed printString; nextPutAll: tab;
    nextPutAll: dynamic printString.
out contents`;
}

/** Exported for unit testing. */
export function parseObjectHeader(data: string): ObjectHeader | null {
  const [f] = splitDumpRows(data, 10);
  if (!f) return null;
  const addKind = f[11] === 'element' || f[11] === 'entry' ? f[11] : '';
  const removeKind = f[12] === 'index' || f[12] === 'element' || f[12] === 'key' ? f[12] : '';
  return {
    className: unescapeDumpField(f[0]),
    superclassName: unescapeDumpField(f[1]),
    namedSize: toCount(f[2]),
    itemCount: toCount(f[3]),
    entryCount: toCount(f[4]),
    isBytes: f[5] === 'true',
    byteSize: toCount(f[6]),
    isDictionary: f[7] === 'true',
    printString: unescapeDumpField(f[8]),
    sizeUnit: f[9] === 'characters' || f[9] === 'bytes' ? f[9] : '',
    writable: f[10] === 'true',
    addKind,
    removeKind,
    committed: f[13] === 'true',
    dynamicCount: toCount(f[14]),
  };
}

function toCount(s: string | undefined): number {
  const n = parseInt(s ?? '', 10);
  return Number.isNaN(n) || n < 0 ? 0 : n;
}

// ── Rows: Slots, Items, Entries ────────────────────────

/** One row of the Slots, Items or Entries table. */
export interface InspectorRow {
  /** Slot name, `[index]`, or a dictionary key's printString. */
  label: string;
  /** The value's whole printString; only the column's width cuts it short on screen. */
  value: string;
  /** The value's OOP, as a decimal string (how OOPs cross the webview wire). */
  oop: string;
  /** The value's class name — the table's third column. */
  className: string;
  /**
   * 1-based write index for the slot, or 0 when it can't be written. Named
   * instance variables use `instVarAt:put:`, indexed elements `at:put:`.
   */
  index: number;
  /** A dictionary key's OOP, for `at:put:` on an Entries row. Absent otherwise. */
  keyOop?: string;
  /**
   * For a Slots row, the class that declares this instance variable — which is
   * a superclass for most of them on any real class. Absent on other tabs.
   */
  definingClass?: string;
  /**
   * A Slots row for a dynamic instance variable: `label` is its name, and it is
   * read and written by that name, so `index` is 0.
   */
  dynamic?: true;
  /**
   * For a dynamic row, the Smalltalk that reads it with the object as `self`,
   * which the Evaluate tab lists since the variable isn't in scope by name.
   */
  readExpression?: string;
  /**
   * The user has edited this slot and its original value is still recorded, so
   * the row offers a revert. Stamped by the panel on the way out, not by the
   * query — the stone knows nothing about the edit history.
   */
  revertible?: boolean;
  /**
   * The user added this element or key from the Inspector, so the row offers to
   * take it back. Stamped by the panel, like {@link revertible}.
   */
  revertsAdd?: boolean;
}

/**
 * SessionTemps slots holding the last snapshot each paged-by-position tab took.
 * One slot per tab, so a dictionary's key order and an unordered collection's
 * element order can't be handed to each other.
 */
const ITEMS_SNAPSHOT_KEY = 'JasperInspectorItems';
const ENTRIES_SNAPSHOT_KEY = 'JasperInspectorKeys';

/**
 * Assigns `snapshot`, a four-argument block — slot key, object, whether this is
 * the FIRST page of a read, and a block that builds the Array — answering the
 * Array to page through and memoizing it in that session-temp slot. Needs
 * nothing from the payload prelude.
 *
 * Two tabs have no index to read a page by: a dictionary's Entries go in sorted
 * key order, and an unordered Collection (Set, Bag) has no `at:` at all. Both
 * had to rebuild that order for EVERY page — a full sort, or a full `do:` walk
 * from the start — and one "Load all" click asks for up to fifty pages in a row,
 * so a 10,000-element Set was walked 10,000 times over. Built once, the pages
 * after the first just index into it.
 *
 * A first page always rebuilds, so what the tab shows is never staler than the
 * moment the read began: the memo is there to hold ONE read's ordering still
 * while its later pages arrive, not to cache the object between reads. Even
 * then it is dropped unless it was built for this same object at this same
 * size, so a "Load more" cannot be cut from an ordering that predates a change
 * to the object.
 *
 * It holds one array per tab, which bounds what a session keeps alive; two
 * columns paging two different objects turn by turn miss it every time and pay
 * exactly what they used to.
 *
 * It is only ever an ORDERING. Every value a row shows — printString, OOP,
 * class — is read from the object at the moment the page is built.
 */
const PAGE_SNAPSHOT = `snapshot := [:key :obj2 :isFirstPage :build | | memo sz |
  sz := [obj2 size] on: Error do: [:e | -1].
  memo := SessionTemps current at: key ifAbsent: [nil].
  (isFirstPage not and: [memo notNil
      and: [(memo at: 1) == obj2 and: [(memo at: 2) = sz]]])
    ifTrue: [memo at: 3]
    ifFalse: [ | arr |
      arr := build value.
      SessionTemps current at: key put: (Array with: obj2 with: sz with: arr).
      arr]].
`;

/**
 * Every tab's row: `label \t value \t oop \t class`, then each string in `more`,
 * the tab's own fields. Read back by {@link parseRowsOf}. Needs `out`, `tab`,
 * `esc`, `psOf`.
 */
const ROW_BLOCK = `row := [:lbl :obj2 :more |
  out nextPutAll: (esc value: lbl); nextPutAll: tab;
      nextPutAll: (psOf value: obj2); nextPutAll: tab;
      nextPutAll: obj2 asOop printString; nextPutAll: tab;
      nextPutAll: (esc value: ([obj2 class name asString] on: Error do: [:e | '?'])).
  more do: [:f | out nextPutAll: tab; nextPutAll: (esc value: f)].
  out nextPut: Character lf].
`;

/**
 * Which class declares each instance variable, positionally.
 *
 * `allInstVarNames` is the root of the hierarchy first, then each subclass's
 * own in turn — exactly the order produced by walking the chain from `Object`
 * down and taking each class's `instVarNames`. So consuming the chain in that
 * order assigns every name its declaring class without asking the stone
 * anything further. The bounds check is there because a class reshaped while
 * this runs would otherwise walk off the end.
 */
const SLOT_OWNERS = `owners := Array new: names size.
1 to: names size do: [:j | owners at: j put: ''].
chain := OrderedCollection new.
k := [obj class] on: Error do: [:e | nil].
[k notNil] whileTrue: [chain addFirst: k. k := [k superclass] on: Error do: [:e | nil]].
i := 1.
chain do: [:c |
  ([c instVarNames] on: Error do: [:e | #()]) do: [:n |
    i <= names size ifTrue: [owners at: i put: ([c name asString] on: Error do: [:e | '']).
      i := i + 1]]].
`;

/**
 * Rows as {@link ROW_BLOCK} writes them. `own` turns a row's extra fields (at
 * least `minExtra` of them) into the tab's own part of the row.
 */
function parseRowsOf(
  data: string,
  minExtra: number,
  own: (
    more: string[],
    label: string,
  ) => Pick<InspectorRow, 'index'> &
    Omit<Partial<InspectorRow>, 'label' | 'value' | 'oop' | 'className'>,
): InspectorRow[] {
  return splitDumpRows(data, 4 + minExtra).map((f) => {
    const label = unescapeDumpField(f[0]);
    return {
      label,
      value: unescapeDumpField(f[1]),
      oop: f[2],
      className: unescapeDumpField(f[3]),
      ...own(f.slice(4).map(unescapeDumpField), label),
    };
  });
}

/** Exported for unit testing. The extra fields: write index, declaring class, `dynamic` or empty. */
export function parseSlotRows(data: string): InspectorRow[] {
  return parseRowsOf(data, 2, ([index, owner, kind], label) => ({
    index: parseInt(index, 10) || 0,
    definingClass: owner,
    ...(kind === 'dynamic'
      ? {
          dynamic: true as const,
          readExpression: `(self dynamicInstVarAt: ${symbolExpression(label)})`,
        }
      : {}),
  }));
}

/** Exported for unit testing. The extra field: the write index. */
export function parseRows(data: string): InspectorRow[] {
  return parseRowsOf(data, 1, ([index]) => ({ index: parseInt(index, 10) || 0 }));
}

/**
 * Named instance variables, then the object's dynamic ones, by name. Unpaged —
 * an object with more of them than fit in one payload doesn't exist in
 * practice.
 */
export function fetchSlots(execute: QueryExecutor, oop: bigint): InspectorRow[] {
  const code = `| obj out ${DUMP_PAYLOAD_TEMPS} row names owners chain k i |
obj := Object _objectForOop: ${oop}.
out := WriteStream on: String new.
${dumpPayloadPrelude()}${ROW_BLOCK}names := [obj class allInstVarNames] on: Error do: [:e | #()].
${SLOT_OWNERS}1 to: names size do: [:j |
  row value: (names at: j) asString
      value: ([obj instVarAt: j] on: Error do: [:e | nil])
      value: (Array with: j printString with: (owners at: j) with: '')].
([obj dynamicInstanceVariables] on: Error do: [:e | #()]) do: [:n |
  row value: n asString
      value: ([obj dynamicInstVarAt: n] on: Error do: [:e | nil])
      value: (Array with: '0' with: '' with: 'dynamic')].
out contents`;
  const data = inspectorExecute(execute, code);
  return data === null ? [] : parseSlotRows(data);
}

/**
 * One page of indexed elements, labelled `[i]`. `from` is 1-based.
 *
 * Access is semantic where it can be. A SequenceableCollection is read with
 * `at:`, so a String's page shows Characters rather than the byte values
 * `_basicAt:` would give. An unordered Collection (Set, Bag) has no index at
 * all, so it is paged through an Array snapshot of its `do:` order, memoized by
 * {@link PAGE_SNAPSHOT} — the rows are numbered by position in that order, and
 * carry no write index, since there is no positional write to make. Anything
 * else falls back to the physical indexable region, read with `_basicAt:`.
 */
export function fetchItems(
  execute: QueryExecutor,
  oop: bigint,
  from: number,
  count: number,
): InspectorRow[] {
  if (!Number.isInteger(from) || from < 1) return [];
  if (!Number.isInteger(count) || count < 1) return [];
  const code = `| obj out ${DUMP_PAYLOAD_TEMPS} row snapshot last elems |
obj := Object _objectForOop: ${oop}.
out := WriteStream on: String new.
${dumpPayloadPrelude()}${ROW_BLOCK}${PAGE_SNAPSHOT}last := ${from} + ${count} - 1.
(obj isKindOf: SequenceableCollection)
  ifTrue: [
    ${from} to: (last min: obj size) do: [:i |
      row value: '[', i printString, ']'
          value: ([obj at: i] on: Error do: [:e | nil])
          value: (Array with: i printString)]]
  ifFalse: [
    (obj isKindOf: Collection)
      ifTrue: [
        elems := snapshot
          value: #'${ITEMS_SNAPSHOT_KEY}'
          value: obj
          value: ${from === 1 ? 'true' : 'false'}
          value: [[obj asArray] on: Error do: [:e | Array new]].
        ${from} to: (last min: elems size) do: [:i |
          row value: '[', i printString, ']' value: (elems at: i) value: (Array with: '0')]]
      ifFalse: [
        ${from} to: (last min: obj _basicSize) do: [:i |
          row value: '[', i printString, ']'
              value: ([obj _basicAt: i] on: Error do: [:e | nil])
              value: (Array with: i printString)]]].
out contents`;
  const data = inspectorExecute(execute, code);
  return data === null ? [] : parseRows(data);
}

/**
 * One page of dictionary entries, labelled by key. `from` is 1-based.
 *
 * Keys are sorted when they can be, so paging is stable across calls and the
 * listing matches the old tree's sorted `SymbolDictionary` view — but unlike the
 * tree this works for *every* dictionary, not just `SymbolDictionary`. The
 * sorted key Array is memoized by {@link PAGE_SNAPSHOT}, so a walk through a big
 * dictionary sorts it once rather than once per page. Each row carries the key's
 * OOP as well as the value's, so an edit can `at:put:` it. The key's print is
 * capped as `psOf` caps a value's, but not escaped: the row block escapes its label.
 */
export function fetchEntries(
  execute: QueryExecutor,
  oop: bigint,
  from: number,
  count: number,
): InspectorRow[] {
  if (!Number.isInteger(from) || from < 1) return [];
  if (!Number.isInteger(count) || count < 1) return [];
  const code = `| obj out ${DUMP_PAYLOAD_TEMPS} row snapshot keys k |
obj := Object _objectForOop: ${oop}.
out := WriteStream on: String new.
${dumpPayloadPrelude()}${ROW_BLOCK}${PAGE_SNAPSHOT}keys := snapshot
  value: #'${ENTRIES_SNAPSHOT_KEY}'
  value: obj
  value: ${from === 1 ? 'true' : 'false'}
  value: [[obj keys asSortedCollection asArray]
    on: Error do: [:e | [obj keys asArray] on: Error do: [:e2 | Array new]]].
${from} to: (${from} + ${count} - 1 min: keys size) do: [:i |
  k := keys at: i.
  row value: ([${cappedPrintExpr('k', DEFAULT_MAX_FIELD_CHARS)}] on: Error do: [:e | '<unprintable>'])
      value: ([obj at: k] on: Error do: [:e | nil])
      value: (Array with: k asOop printString)].
out contents`;
  const data = inspectorExecute(execute, code);
  return data === null ? [] : parseEntries(data);
}

/** Exported for unit testing. The extra field: the key's OOP. */
export function parseEntries(data: string): InspectorRow[] {
  // An entry is written with `at:put:` on its key, not by slot number.
  return parseRowsOf(data, 1, ([keyOop]) => ({ index: 0, keyOop }));
}

// ── Bytes ──────────────────────────────────────────────

/**
 * One page of raw bytes, as unsigned values. `from` is 1-based. The webview
 * renders the hex + ASCII dump; the server just streams the numbers, so a byte
 * that isn't printable text can't corrupt the payload.
 */
export function fetchBytes(
  execute: QueryExecutor,
  oop: bigint,
  from: number,
  count: number,
): number[] {
  if (!Number.isInteger(from) || from < 1) return [];
  if (!Number.isInteger(count) || count < 1) return [];
  const code = `| obj out |
obj := Object _objectForOop: ${oop}.
out := WriteStream on: String new.
${from} to: (${from} + ${count} - 1 min: obj _basicSize) do: [:i |
  out nextPutAll: ([(obj _basicAt: i) asInteger] on: Error do: [:e | 0]) printString;
      nextPut: Character lf].
out contents`;
  const data = inspectorExecute(execute, code);
  if (data === null) return [];
  return data
    .split('\n')
    .filter((l) => l.length > 0)
    .map((l) => parseInt(l, 10))
    .filter((n) => !Number.isNaN(n));
}

// ── Meta ───────────────────────────────────────────────

/** The class-side facts behind the Meta tab. */
export interface ObjectMeta {
  className: string;
  superclassName: string;
  category: string;
  comment: string;
  definition: string;
  instanceSelectors: string[];
  classSelectors: string[];
}

/**
 * Class, superclass, category, comment, definition and both selector lists in
 * one round trip. Same content as the Enhanced Inspector's Meta tab, rebuilt on
 * the tab/newline payload because that one goes through STONJSON.
 *
 * Records are `kind \t value`, so a multi-line comment or definition (escaped)
 * stays one record and the sections can arrive in any order.
 */
export function fetchObjectMeta(execute: QueryExecutor, oop: bigint): ObjectMeta | null {
  const code = `| obj cls out ${DUMP_PAYLOAD_TEMPS} put sels |
obj := Object _objectForOop: ${oop}.
cls := obj class theNonMetaClass.
out := WriteStream on: String new.
${dumpPayloadPrelude()}put := [:kind :str |
  out nextPutAll: kind; nextPutAll: tab;
      nextPutAll: (esc value: str asString); nextPut: Character lf].
put value: 'cls' value: cls name.
put value: 'sup' value: (cls superclass ifNil: [''] ifNotNil: [:s | s name]).
put value: 'cat' value: ([cls category ifNil: ['']] on: Error do: [:e | '']).
put value: 'cmt' value: ([cls comment ifNil: ['']] on: Error do: [:e | '']).
put value: 'def' value: ([cls definition] on: Error do: [:e | '']).
sels := [cls selectors] on: Error do: [:e | #()].
sels do: [:s | put value: 'inst' value: s].
sels := [cls class selectors] on: Error do: [:e | #()].
sels do: [:s | put value: 'meta' value: s].
out contents`;
  const data = inspectorExecute(execute, code);
  if (data === null) return null;
  return parseObjectMeta(data);
}

/** Exported for unit testing. */
export function parseObjectMeta(data: string): ObjectMeta {
  const meta: ObjectMeta = {
    className: '',
    superclassName: '',
    category: '',
    comment: '',
    definition: '',
    instanceSelectors: [],
    classSelectors: [],
  };
  for (const [kind, raw] of splitDumpRows(data, 2)) {
    const value = unescapeDumpField(raw);
    switch (kind) {
      case 'cls':
        meta.className = value;
        break;
      case 'sup':
        meta.superclassName = value;
        break;
      case 'cat':
        meta.category = value;
        break;
      case 'cmt':
        meta.comment = value;
        break;
      case 'def':
        meta.definition = value;
        break;
      case 'inst':
        meta.instanceSelectors.push(value);
        break;
      case 'meta':
        meta.classSelectors.push(value);
        break;
    }
  }
  meta.instanceSelectors.sort(compareNames);
  meta.classSelectors.sort(compareNames);
  return meta;
}

/** Source of one method on the inspected object's class. */
export function fetchMethodSource(
  execute: QueryExecutor,
  oop: bigint,
  selector: string,
  isClassSide: boolean,
): string | null {
  if (!isValidSelector(selector)) return null;
  const cls = isClassSide
    ? `(Object _objectForOop: ${oop}) class theNonMetaClass class`
    : `(Object _objectForOop: ${oop}) class theNonMetaClass`;
  return inspectorExecute(execute, `${cls} sourceCodeAt: #'${escapeString(selector)}'`);
}

// ── Browse ─────────────────────────────────────────────

/** Where the GemStone Explorer should navigate to reach a value's class. */
export interface BrowseLocation {
  dictName: string;
  className: string;
}

/**
 * Resolve a value's class and the symbol dictionary holding it, for "Browse
 * Class" on a row — which navigates the Explorer, and is handed the dictionary
 * so a class name shadowed across two of them resolves to this one. The Meta
 * tab's "Browse Method" asks the same question and adds the selector it was
 * clicked on, so this answers where a browse lands either way.
 *
 * Like `fetchMethodBrowseLocation` in the Enhanced Inspector's queries, minus
 * STONJSON and minus the method category — this one resolves only the class, so
 * a caller browsing to a selector supplies the selector itself. The dictionary
 * comes from the shared {@link homeDictionaryNameExpr}, which both of those and
 * the debugger's Browse also ask, so there is one rule for which dictionary owns
 * a class.
 */
export function fetchBrowseLocation(execute: QueryExecutor, oop: bigint): BrowseLocation | null {
  const code = `| obj cls dictName out ${DUMP_PAYLOAD_TEMPS} |
obj := Object _objectForOop: ${oop}.
cls := obj class theNonMetaClass.
out := WriteStream on: String new.
${dumpPayloadPrelude()}dictName := [${homeDictionaryNameExpr('cls')}] on: Error do: [:e | ''].
out nextPutAll: (esc value: dictName);
    nextPutAll: tab;
    nextPutAll: (esc value: cls name asString).
out contents`;
  const data = inspectorExecute(execute, code);
  if (data === null) return null;
  const [f] = splitDumpRows(data, 2);
  if (!f) return null;
  const location = { dictName: unescapeDumpField(f[0]), className: unescapeDumpField(f[1]) };
  return location.className ? location : null;
}

/**
 * What points at an object: every class whose instances hold a reference to it, with how many,
 * from one repository-wide scan. Brought over from the Show Reference Graph experiment (PR #585),
 * whose stone tests proved it on 3.6.2.
 *
 * GemStone runs the scan only on a session with no uncommitted work: it aborts the session, so
 * it refuses rather than discard anything. The check comes first, and says so.
 */
import type { NbQueryExecutor } from '../../queries/types';
import { INSPECTED_HOLD } from './objectFromCode';

/** One class of referrer, and how many of its instances point at the object. */
export interface ReferrerGroup {
  /** The class's name; a class-side reference names the metaclass, `Foo class`. */
  referrerClass: string;
  /** Its OOP, as a decimal string: class versions share a name, so this tells them apart. */
  referrerClassOop: string;
  /** The dictionary that holds the (non-meta) class, where there is one, so it can be opened. */
  dictName: string;
  /** How many distinct objects of the class point at it, not how many references they hold:
   *  the kernel answers a set. A count of 1 is exactly one object. */
  count: number;
  /** For a count of 1, that object's OOP and printString, read in the same scan. The object is
   *  held for the session, as an inspected one is, so inspecting it later finds it. */
  soleOop?: string;
  solePrintString?: string;
}

export type ReferrersResult =
  | { kind: 'ok'; groups: ReferrerGroup[]; scanMillis: number }
  | { kind: 'needsCommit' }
  | { kind: 'unavailable'; reason: string };

/** The most characters of a sole referrer's printString read. */
const PRINT_STRING_CAP = 160;

/** The last line of a reply, with the number of rows the stone wrote: a reply cut short by the
 *  fetch's size limit would otherwise read as a complete, smaller answer. */
const REPLY_END = 'end';

/** Answers the `unavailable` reply with the stone's own message. The continuation line starts at
 *  column 0: it closes a string literal spanning the newline. */
const RESCUE_UNAVAILABLE = `on: Error do: [:ex | ^ 'unavailable
', (ex messageText ifNil: ['GemStone error ', ex number printString])]`;

/** The session's set of held objects (objectFromCode.ts), made if it is not there yet. */
const HELD = `SessionTemps current at: #${INSPECTED_HOLD} ifAbsent: [
  SessionTemps current at: #${INSPECTED_HOLD} put: IdentitySet new]`;

/** Smalltalk answering the referrers of the object at `oop`, as {@link parseReferrers} reads. */
export function referrersCode(oop: bigint): string {
  return `| ws obj pairs ms held |
System needsCommit ifTrue: [^ 'needsCommit'].
obj := [Object objectForOop: ${oop}]
  ${RESCUE_UNAVAILABLE}.
pairs := nil.
ms := System millisecondsToRun: [
  pairs := [SystemRepository allReferencesByParentClass: (Array with: obj)]
    ${RESCUE_UNAVAILABLE}].
ws := WriteStream on: String new.
held := ${HELD}.
ws nextPutAll: 'ok'; tab; nextPutAll: ms printString; lf.
pairs do: [:pair |
  | cls bm sole str home |
  cls := pair at: 1.
  bm := pair at: 2.
  home := [System myUserProfile symbolList dictionaryAndSymbolOf: cls theNonMetaClass]
    on: Error do: [:ex | nil].
  ws nextPutAll: cls name asString; tab;
     nextPutAll: cls asOop printString; tab;
     nextPutAll: (home isNil ifTrue: [''] ifFalse: [((home at: 1) name ifNil: ['']) asString]); tab;
     nextPutAll: bm size printString; tab.
  bm size = 1
    ifTrue: [
      sole := (bm enumerateWithLimit: 1 startingAfter: 0) at: 1.
      held add: sole.
      str := [sole printString] on: Error do: [:ex | ex return: '<printString failed>'].
      str size > ${PRINT_STRING_CAP} ifTrue: [str := str copyFrom: 1 to: ${PRINT_STRING_CAP}].
      ws nextPutAll: sole asOop printString; tab.
      1 to: str size do: [:i | | c |
        c := str at: i.
        ws nextPut: (c isSeparator ifTrue: [Character space] ifFalse: [c])]]
    ifFalse: [ws nextPutAll: '0'; tab].
  ws lf].
ws nextPutAll: '${REPLY_END}'; tab; nextPutAll: pairs size printString; lf.
ws contents`;
}

/** Read a {@link referrersCode} reply: the biggest group first. */
export function parseReferrers(raw: string): ReferrersResult {
  const newline = raw.indexOf('\n');
  const statusLine = newline === -1 ? raw : raw.slice(0, newline);
  const body = newline === -1 ? '' : raw.slice(newline + 1);
  const [status, millis] = statusLine.split('\t');
  if (status.trim() === 'needsCommit') return { kind: 'needsCommit' };
  if (status.trim() === 'unavailable') {
    return { kind: 'unavailable', reason: body.trim() || 'GemStone declined the reference scan' };
  }
  if (status.trim() !== 'ok') {
    return { kind: 'unavailable', reason: `Unrecognised reply from the stone: ${statusLine}` };
  }
  const lines = body.split('\n').filter((l) => l !== '');
  const end = lines.pop()?.split('\t');
  if (!end || end[0] !== REPLY_END || Number(end[1]) !== lines.length) {
    return {
      kind: 'unavailable',
      reason: "the stone's reply was cut short, so it would have been an incomplete answer.",
    };
  }
  const groups: ReferrerGroup[] = [];
  for (const line of lines) {
    // The printString comes last, flattened to one line, so a plain split cannot shift a column.
    const f = line.split('\t');
    if (f.length < 5 || !/^\d+$/.test(f[1])) continue;
    const count = Number(f[3]);
    if (!Number.isInteger(count)) continue;
    const sole = /^\d+$/.test(f[4]) && f[4] !== '0' ? f[4] : undefined;
    groups.push({
      referrerClass: f[0],
      referrerClassOop: f[1],
      dictName: f[2],
      count,
      ...(sole ? { soleOop: sole, solePrintString: f.slice(5).join(' ') } : {}),
    });
  }
  groups.sort((a, b) => b.count - a.count);
  return { kind: 'ok', groups, scanMillis: Number(millis) || 0 };
}

export async function referrers(execute: NbQueryExecutor, oop: bigint): Promise<ReferrersResult> {
  return parseReferrers(await execute(referrersCode(oop)));
}

/** What the assistant is told points at the object, so it can answer from the graph the user sees. */
export function referencesReply(groups: readonly ReferrerGroup[]): string {
  return [
    `${groups.length} ${groups.length === 1 ? 'class points' : 'classes point'} at it, the most objects first:`,
    ...groups.map((g) =>
      g.soleOop
        ? `- ${g.referrerClass}: one object, ${g.solePrintString ?? ''}`
        : `- ${g.referrerClass}: ${g.count} objects`,
    ),
  ].join('\n');
}

/** The most objects of one class gathered for inspecting; the count says how many there are. */
export const REFERRER_COLLECTION_LIMIT = 5000;

export type ReferrerCollectionResult =
  | { kind: 'ok'; oop: string; total: number }
  | { kind: 'needsCommit' }
  | { kind: 'unavailable'; reason: string };

/** Gather the objects of the class at `classOop` that point at the object at `targetOop` into an
 *  Array, held for the session, for an inspector to open. A fresh scan: the graph keeps only
 *  counts. The class is named by OOP, since versions of a class share its name. */
export async function referrerCollection(
  execute: NbQueryExecutor,
  targetOop: bigint,
  classOop: bigint,
): Promise<ReferrerCollectionResult> {
  const raw = await execute(`| obj cls pairs bm coll |
System needsCommit ifTrue: [^ 'needsCommit'].
obj := [Object objectForOop: ${targetOop}]
  ${RESCUE_UNAVAILABLE}.
cls := [Object objectForOop: ${classOop}]
  ${RESCUE_UNAVAILABLE}.
pairs := [SystemRepository allReferencesByParentClass: (Array with: obj)]
  ${RESCUE_UNAVAILABLE}.
bm := nil.
pairs do: [:pair | (pair at: 1) == cls ifTrue: [bm := pair at: 2]].
coll := bm isNil
  ifTrue: [Array new]
  ifFalse: [Array withAll: (bm enumerateWithLimit: ${REFERRER_COLLECTION_LIMIT} startingAfter: 0)].
(${HELD}) add: coll.
'ok', (String with: Character tab), coll asOop printString, (String with: Character tab),
  (bm isNil ifTrue: [0] ifFalse: [bm size]) printString`);
  const [status, oop, total] = raw.trim().split('\t');
  if (status === 'needsCommit') return { kind: 'needsCommit' };
  if (status.startsWith('unavailable')) {
    return { kind: 'unavailable', reason: raw.trim().slice('unavailable'.length).trim() };
  }
  if (status !== 'ok' || !/^\d+$/.test(oop ?? '')) {
    return { kind: 'unavailable', reason: `Unrecognised reply from the stone: ${raw.trim()}` };
  }
  return { kind: 'ok', oop, total: Number(total) || 0 };
}

/** Smalltalk for a block answering where object `o` holds `t`: an instance variable's name, an
 *  index such as `[3]`, or `(element)` for a member of an unordered collection, which has no
 *  addressable slot. Answers `?` when none of its own slots holds it. */
const VIA_BLOCK = `[:o :t | | names found |
  names := [o class allInstVarNames] on: Error do: [:ex | #()].
  found := nil.
  1 to: ([o class instSize] on: Error do: [:ex | 0]) do: [:i |
    (found isNil and: [([o instVarAt: i] on: Error do: [:ex | nil]) == t]) ifTrue: [
      found := i <= names size ifTrue: [(names at: i) asString] ifFalse: ['ivar', i printString]]].
  found isNil ifTrue: [
    ([o class isNsc] on: Error do: [:ex | false])
      ifTrue: [found := '(element)']
      ifFalse: [1 to: (([o _basicSize] on: Error do: [:ex | 0]) min: 20000) do: [:i |
        (found isNil and: [([o _basicAt: i] on: Error do: [:ex | nil]) == t]) ifTrue: [
          found := '[', i printString, ']']]]].
  found ifNil: ['?']]`;

/** Smalltalk writing `o` as one row: its OOP, its class, where it holds `t` (or `-`), and its
 *  printString cut to PRINT_STRING_CAP and flattened to one line. */
const ROW_BLOCK = `[:o :t | | str |
  str := [o printString] on: Error do: [:ex | ex return: '<printString failed>'].
  str size > ${PRINT_STRING_CAP} ifTrue: [str := str copyFrom: 1 to: ${PRINT_STRING_CAP}].
  ws nextPutAll: o asOop printString; tab;
     nextPutAll: o class name asString; tab;
     nextPutAll: (t isNil ifTrue: ['-'] ifFalse: [via value: o value: t]); tab.
  1 to: str size do: [:i | | c |
    c := str at: i.
    ws nextPut: (c isSeparator ifTrue: [Character space] ifFalse: [c])].
  ws lf]`;

/** One object in a list of referrers or a path, and where it holds the next one. */
export interface ReferenceRow {
  oop: string;
  className: string;
  /** Where it holds the object it leads to: `name`, `[3]` or `(element)`; empty for the last. */
  via: string;
  printString: string;
}

function parseRows(lines: readonly string[]): ReferenceRow[] {
  const rows: ReferenceRow[] = [];
  for (const line of lines) {
    const f = line.split('\t');
    if (f.length < 4 || !/^\d+$/.test(f[0])) continue;
    rows.push({
      oop: f[0],
      className: f[1],
      via: f[2] === '-' ? '' : f[2],
      printString: f.slice(3).join(' '),
    });
  }
  return rows;
}

/** Read a reply of rows after an `ok` line and before an `end` line that counts them. */
function parseRowsReply(raw: string):
  | { kind: 'ok'; first: string; rows: ReferenceRow[] }
  | { kind: 'needsCommit' }
  | {
      kind: 'unavailable';
      reason: string;
    } {
  const lines = raw.split('\n').filter((l) => l !== '');
  const [status, first] = (lines.shift() ?? '').split('\t');
  if (status === 'needsCommit') return { kind: 'needsCommit' };
  if (status === 'unavailable') {
    return { kind: 'unavailable', reason: lines.join(' ').trim() || 'GemStone declined the scan' };
  }
  const end = lines.pop()?.split('\t');
  if (status !== 'ok' || !end || end[0] !== REPLY_END || Number(end[1]) !== lines.length) {
    return {
      kind: 'unavailable',
      reason: "the stone's reply was cut short, so it would have been an incomplete answer.",
    };
  }
  return { kind: 'ok', first: first ?? '', rows: parseRows(lines) };
}

/** The most objects of one class listed at a time. */
export const REFERRER_PAGE_SIZE = 100;

export type ReferrerObjectsResult =
  | { kind: 'ok'; total: number; objects: ReferenceRow[] }
  | { kind: 'needsCommit' }
  | { kind: 'unavailable'; reason: string };

/** The objects of the class at `classOop` that point at the object at `targetOop`, the first
 *  `limit` of them, each with where it holds the target. Each is held for the session, so it can
 *  be inspected later. `total` counts them all. */
export async function referrerObjects(
  execute: NbQueryExecutor,
  targetOop: bigint,
  classOop: bigint,
  limit = REFERRER_PAGE_SIZE,
): Promise<ReferrerObjectsResult> {
  const raw = await execute(`| obj cls pairs bm out ws via row held total |
System needsCommit ifTrue: [^ 'needsCommit'].
obj := [Object objectForOop: ${targetOop}]
  ${RESCUE_UNAVAILABLE}.
cls := [Object objectForOop: ${classOop}]
  ${RESCUE_UNAVAILABLE}.
pairs := [SystemRepository allReferencesByParentClass: (Array with: obj)]
  ${RESCUE_UNAVAILABLE}.
bm := nil.
pairs do: [:pair | (pair at: 1) == cls ifTrue: [bm := pair at: 2]].
total := bm isNil ifTrue: [0] ifFalse: [bm size].
out := bm isNil ifTrue: [#()] ifFalse: [bm enumerateWithLimit: ${limit} startingAfter: 0].
held := ${HELD}.
ws := WriteStream on: String new.
via := ${VIA_BLOCK}.
row := ${ROW_BLOCK}.
ws nextPutAll: 'ok'; tab; nextPutAll: total printString; lf.
out do: [:o | held add: o. row value: o value: obj].
ws nextPutAll: '${REPLY_END}'; tab; nextPutAll: out size printString; lf.
ws contents`);
  const reply = parseRowsReply(raw);
  if (reply.kind !== 'ok') return reply;
  return { kind: 'ok', total: Number(reply.first) || 0, objects: reply.rows };
}

export type PathToRootResult =
  /** A root itself is a path of one step: nothing needs to hold it. */
  | { kind: 'ok'; steps: ReferenceRow[] }
  /** Nothing reaches it: it will be collected. */
  | { kind: 'unreachable' }
  | { kind: 'needsCommit' }
  | { kind: 'unavailable'; reason: string };

/**
 * Why the object at `oop` is alive: one chain of objects from one of the repository's roots to
 * it, each step with where it holds the next. GemStone's own GsSingleRefPathFinder finds it, in
 * one repository scan that, like the referrer scan, aborts the session. It finds one path, not
 * every path; it stops at the first class on the way, since classes are kept alive anyway. Each
 * step is held for the session, so it can be inspected later.
 */
export async function pathToRoot(execute: NbQueryExecutor, oop: bigint): Promise<PathToRootResult> {
  const raw = await execute(`| obj result isRoot steps ws via row held |
System needsCommit ifTrue: [^ 'needsCommit'].
obj := [Object objectForOop: ${oop}]
  ${RESCUE_UNAVAILABLE}.
isRoot := false.
result := [(GsSingleRefPathFinder newForSearchObjects: { obj }) runScan buildResultObjects first]
  on: Error do: [:ex |
    ((ex messageText ifNil: ['']) includesString: 'limit set')
      ifTrue: [isRoot := true. ex return: nil]
      ifFalse: [^ 'unavailable
', (ex messageText ifNil: ['GemStone error ', ex number printString])]].
isRoot
  ifTrue: [steps := { obj }]
  ifFalse: [
    result isDead ifTrue: [^ 'unreachable'].
    steps := Array withAll: result].
held := ${HELD}.
ws := WriteStream on: String new.
via := ${VIA_BLOCK}.
row := ${ROW_BLOCK}.
ws nextPutAll: 'ok'; tab; lf.
1 to: steps size do: [:i |
  held add: (steps at: i).
  row value: (steps at: i) value: (i < steps size ifTrue: [steps at: i + 1] ifFalse: [nil])].
ws nextPutAll: '${REPLY_END}'; tab; nextPutAll: steps size printString; lf.
ws contents`);
  const status = raw.trim();
  if (status === 'unreachable') return { kind: 'unreachable' };
  const reply = parseRowsReply(raw);
  if (reply.kind !== 'ok') return reply;
  return { kind: 'ok', steps: reply.rows };
}

/** Where a step of a path holds the next: "in value", "at [3]", "as an element". */
export function slotPhrase(via: string): string {
  if (via === '' || via === '?') return '';
  if (via === '(element)') return 'as an element';
  return via.startsWith('[') ? `at ${via}` : `in ${via}`;
}

/** What step `i` of a path holds, and where: "Association in value"; empty for the last step. */
export function holdsPhrase(steps: readonly ReferenceRow[], i: number): string {
  const next = steps[i + 1];
  if (!next) return '';
  const slot = slotPhrase(steps[i].via);
  return slot ? `${next.className} ${slot}` : next.className;
}

/** What the assistant is told of a path to a root: each step, root first, with what it holds. */
export function rootPathReply(steps: readonly ReferenceRow[]): string {
  return steps
    .map((s, i) => {
      const holds = holdsPhrase(steps, i);
      return `${i + 1}. ${s.className}: ${s.printString}${holds ? `, holding ${holds}` : ''}`;
    })
    .join('\n');
}

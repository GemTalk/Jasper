import { classOrganizerExpr } from '../../queries/classOrganizer';
import type { NbQueryExecutor } from '../../queries/types';
import { classLookupExpr, escapeString } from '../../queries/util';
import { methodNoteKey } from './startingPoints';

/** What a call graph or class diagram can be coloured by, besides nothing. */
export type ColourBy = 'changes' | 'unsent' | 'length';

export const COLOUR_BY: readonly ColourBy[] = ['changes', 'unsent', 'length'];

/** How a colouring is named in the tab and in words. */
export const COLOUR_BY_WORDS: Record<ColourBy, string> = {
  changes: 'Times changed',
  unsent: 'No senders',
  length: 'Length in lines',
};

export interface MeasuredMethod {
  className: string;
  /** Empty when no dictionary of the user's holds the class under its name. */
  dictName: string;
  isMeta: boolean;
  selector: string;
}

/** What Jasper read about one method in the stone. */
export interface MethodMeasure {
  /** Its versions in Jasper's method history, the one in use counted; absent where the
   *  history could not be read. */
  versions?: number;
  /** Methods that send its selector, those of the same selector left out: a recursive call or
   *  a send to super keeps no method alive. */
  senders: number;
  lines: number;
}

/** By method, as `methodNoteKey` names it. A method not in the stone has no entry. */
export type MethodMeasures = Record<string, MethodMeasure>;

/** What a call graph or class diagram is coloured by, and what was read from the stone for it. */
export interface Colouring {
  colourBy?: ColourBy;
  measures?: MethodMeasures;
}

export function measureKey(m: MeasuredMethod): string {
  return methodNoteKey(m.className, m.isMeta, m.selector);
}

const FIELD = '\u0001';
const RECORD = '\u0002';

/**
 * Smalltalk answering a record per method of `methods`, in order: its lines, senders and
 * versions, or an empty record for a method not in the stone. One walk of the image counts the
 * senders of every selector at once, as `sendersOfCode` in queries/methodSearch.ts finds them;
 * that one answers the senders and not which selector each sends, so it cannot be reused here.
 */
export function methodMeasuresCode(methods: readonly MeasuredMethod[]): string {
  const selectors = [...new Set(methods.map((m) => m.selector))];
  const symbols = selectors.map((s) => `#'${escapeString(s)}'`).join(' ');
  const each = methods.map(
    (m) =>
      `{ ${classLookupExpr(m.className, m.dictName || undefined)}. ${m.isMeta}. #'${escapeString(m.selector)}' }`,
  );
  return `| f r out h organizer optimized wanted counts |
f := Character withValue: 1. r := Character withValue: 2.
h := SessionTemps current at: #JasperMethodHistory otherwise: nil.
organizer := ${classOrganizerExpr(0)}.
optimized := IdentitySet withAll: GsNMethod optimizedSelectors.
counts := IdentityDictionary new.
wanted := IdentitySet new.
#(${symbols}) do: [:s |
  (optimized includes: s)
    ifTrue: [counts at: s put: (((organizer sendersOf: s) at: 1) select: [:m | m selector ~~ s]) size]
    ifFalse: [counts at: s put: 0. wanted add: s]].
wanted isEmpty ifFalse: [
  organizer classes do: [:cls |
    { cls. cls class } do: [:side |
      (side _fullMethodDictEnv: 0) valuesDo: [:m | | pool |
        pool := [m _selectorPool] on: MessageNotUnderstood do: [:e | e return: nil].
        (pool ifNil: [wanted]) do: [:s |
          ((wanted includes: s) and: [s ~~ m selector
              and: [(m _sourceOffsetOfFirstSendOf: s) notNil]])
            ifTrue: [counts at: s put: (counts at: s) + 1]]]]]].
out := WriteStream on: String new.
{ ${each.join('.\n  ')} } do: [:each | | c b m list |
  c := each at: 1.
  b := (c notNil and: [c isBehavior])
    ifTrue: [(each at: 2) ifTrue: [c class] ifFalse: [c]] ifFalse: [nil].
  m := b ifNotNil: [b compiledMethodAt: (each at: 3) environmentId: 0 otherwise: nil].
  m ifNotNil: [
    out print: (m sourceString occurrencesOf: Character lf) + 1; nextPut: f;
      print: (counts at: (each at: 3)); nextPut: f.
    h ifNotNil: [
      list := h store at: (h keyFor: b selector: (each at: 3)) ifAbsent: [#()].
      out print: list size + ((list anySatisfy: [:v | h source: (v at: 4) matches: m sourceString])
        ifTrue: [0] ifFalse: [1])]].
  out nextPut: r].
out contents`;
}

/** The records `methodMeasuresCode` answers, by method. */
export function parseMethodMeasures(
  raw: string,
  methods: readonly MeasuredMethod[],
): MethodMeasures {
  const records = raw.split(RECORD);
  const out: MethodMeasures = {};
  methods.forEach((m, i) => {
    const record = records[i];
    if (!record) return;
    const [lines, senders, versions] = record.split(FIELD);
    out[measureKey(m)] = {
      lines: Number(lines),
      senders: Number(senders),
      ...(versions ? { versions: Number(versions) } : {}),
    };
  });
  return out;
}

/** The measures of `methods`, read in one round trip; none for no methods. */
export async function readMethodMeasures(
  execute: NbQueryExecutor,
  methods: readonly MeasuredMethod[],
): Promise<MethodMeasures> {
  if (methods.length === 0) return {};
  return parseMethodMeasures(await execute(methodMeasuresCode(methods)), methods);
}

/** The measure `by` colours with, for one method: undefined where it was not read. For no
 *  senders, 1 for a method with none and 0 for one with some. */
export function measureValue(m: MethodMeasure | undefined, by: ColourBy): number | undefined {
  if (!m) return undefined;
  if (by === 'changes') return m.versions;
  if (by === 'length') return m.lines;
  return m.senders === 0 ? 1 : 0;
}

/** One method's measure in words. */
export function measureWords(m: MethodMeasure, by: ColourBy): string {
  if (by === 'changes') {
    if (m.versions === undefined) return 'its method history could not be read';
    return m.versions === 1 ? 'not changed since it was first recorded' : `${m.versions} versions`;
  }
  if (by === 'length') return `${m.lines} ${m.lines === 1 ? 'line' : 'lines'}`;
  return m.senders === 0
    ? 'no senders found'
    : `${m.senders} ${m.senders === 1 ? 'sender' : 'senders'}`;
}

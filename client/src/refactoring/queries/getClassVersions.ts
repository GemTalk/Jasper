import { QueryExecutor } from '../../queries/types';
import { splitLines, dictLookupExpr } from '../../queries/util';

/** A class's position in its class history: the 1-based index of the currently
 *  bound version and the total number of versions. Rendered as a `[vcurrent/total]`
 *  tag on the row, with the numbers spelled out in its tooltip. */
export interface ClassVersionInfo {
  current: number;
  total: number;
}

// className → {current,total}, for every class in a dictionary whose class has
// MORE THAN ONE version in its class history, in a single round trip. Classes
// with a single version are omitted, so the Explorer renders them with no version
// tag; a returned entry means "show `Foo[vcurrent/total]`", where current is the
// 1-based position of the dictionary's class within its class history (base = 1)
// and total is the history size. The GemStone Explorer uses this to make
// recompiled/reshaped class versions visible at a glance. Accepts a dictionary by
// 1-based index (canonical for Jasper) or by name.
export function getClassVersions(
  execute: QueryExecutor,
  dict: number | string,
): Map<string, ClassVersionInfo> {
  return parseClassVersions(execute(classVersionsCode(dict)));
}

// For the class in Smalltalk variable `cls`, an Array of its 1-based position in its class
// history and the history's size, both Integers; nil when it has only one version or its
// history can't be read. Guarded as classCategoryExpr is.
export function classVersionExpr(cls: string): string {
  return `([| hist n i | hist := ${cls} classHistory.
    n := hist isNil ifTrue: [0] ifFalse: [hist size].
    ((n isKindOf: Integer) and: [n > 1]) ifTrue: [i := hist indexOf: ${cls}].
    ((i isKindOf: Integer) and: [i > 0]) ifTrue: [Array with: i with: n] ifFalse: [nil]]
        on: Error, Halt, AlmostOutOfStack do: [:e | nil])`;
}

function classVersionsCode(dict: number | string): string {
  const dictExpr = dictLookupExpr(dict);
  return `| ws dict |
dict := ${dictExpr}.
dict ifNil: [^ ''].
ws := WriteStream on: String new.
dict keysAndValuesDo: [:k :v |
  v isBehavior ifTrue: [
    | version |
    version := ${classVersionExpr('v')}.
    version ifNotNil: [
      ws nextPutAll: k; tab; print: (version at: 1); tab; print: (version at: 2); lf]]].
ws contents`;
}

function parseClassVersions(raw: string): Map<string, ClassVersionInfo> {
  const map = new Map<string, ClassVersionInfo>();
  for (const line of splitLines(raw)) {
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const current = parseInt(parts[1], 10);
    const total = parseInt(parts[2], 10);
    if (current > 0 && total > 0) map.set(parts[0], { current, total });
  }
  return map;
}

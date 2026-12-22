import { NbQueryExecutor, QueryExecutor } from './types';
import { symbolExpression } from './util';

export interface ClassNameEntry {
  dictIndex: number;
  dictName: string;
  className: string;
}

// List EVERY (dictionary, key) pair whose value is a class. A class object can
// be registered under more than one key/dictionary (e.g. Globals>Object and
// Python>object, or OrderedCollection aliased as Python>list); each such alias
// is a distinct, legitimate lookup, so it gets its own entry. Don't
// de-duplicate by object identity: that hides every alias but the first.
const ALL_CLASS_NAMES_CODE = `| ws sl |
ws := WriteStream on: Unicode7 new.
sl := System myUserProfile symbolList.
1 to: sl size do: [:idx |
  | dict dictName |
  dict := sl at: idx.
  dictName := dict name.
  dict keysAndValuesDo: [:k :v |
    v isBehavior ifTrue: [
      ws nextPutAll: idx printString; tab; nextPutAll: dictName; tab; nextPutAll: k; lf]]].
ws contents`;

export function getAllClassNames(execute: QueryExecutor): ClassNameEntry[] {
  return parseClassNameEntries(execute(ALL_CLASS_NAMES_CODE));
}

export async function getAllClassNamesAsync(execute: NbQueryExecutor): Promise<ClassNameEntry[]> {
  return parseClassNameEntries(await execute(ALL_CLASS_NAMES_CODE));
}

/**
 * The `ClassNameEntry` rows for a SINGLE class name — every dictionary that registers that name
 * under a class value, without enumerating the whole image (`getAllClassNames`): for folding a
 * freshly compiled class into the GemStone Search cache, or finding one class by name. Looks the
 * name up as an interned Symbol key (`dict at: #'Name'`), which is O(dictionaries) and sidesteps
 * the 3.6.x Unicode7 literal-compare gotcha (see `util.ts`) — never a `= 'name'` against an image
 * value. The Symbol is built by `symbolExpression`, so a non-ASCII name never reaches the 3.6.x
 * compiler as a literal.
 */
export function getClassNameEntriesFor(
  execute: QueryExecutor,
  className: string,
): ClassNameEntry[] {
  return parseClassNameEntries(execute(classNameEntriesForCode(className)));
}

export async function getClassNameEntriesForAsync(
  execute: NbQueryExecutor,
  className: string,
): Promise<ClassNameEntry[]> {
  return parseClassNameEntries(await execute(classNameEntriesForCode(className)));
}

function classNameEntriesForCode(className: string): string {
  return `| ws sl target |
ws := WriteStream on: Unicode7 new.
sl := System myUserProfile symbolList.
target := ${symbolExpression(className)}.
1 to: sl size do: [:idx |
  | dict v |
  dict := sl at: idx.
  v := dict at: target otherwise: nil.
  (v ~~ nil and: [v isBehavior]) ifTrue: [
    ws nextPutAll: idx printString; tab; nextPutAll: dict name; tab; nextPutAll: target; lf]].
ws contents`;
}

function parseClassNameEntries(raw: string): ClassNameEntry[] {
  const results: ClassNameEntry[] = [];
  for (const line of raw.split('\n')) {
    if (line.length === 0) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    results.push({
      dictIndex: parseInt(parts[0], 10),
      dictName: parts[1],
      className: parts[2],
    });
  }
  return results;
}

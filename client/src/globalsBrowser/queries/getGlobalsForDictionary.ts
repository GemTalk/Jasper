import { NbQueryExecutor } from '../../queries/types';
import { escapeString } from '../../queries/util';

export interface GlobalEntry {
  name: string;
  className: string;
  /** Decimal: a special object's OOP (a SmallDouble's, say) can exceed 2^53. */
  oop: string;
  value: string;
}

/**
 * Smalltalk that answers the dictionary at `dictIndex` in the symbol list, but only
 * while it is still the one named `dictName`. If the list has shifted (a dictionary
 * added, removed or moved), it finds the dictionary by name instead, and signals an
 * error when none has that name. A stale index must never quietly read or inspect a
 * different dictionary.
 */
export function dictionaryLookup(dictName: string, dictIndex: number): string {
  const name = `#'${escapeString(dictName)}'`;
  return `([:list |
  (${dictIndex} <= list size and: [(list at: ${dictIndex}) name = ${name}])
    ifTrue: [list at: ${dictIndex}]
    ifFalse: [list detect: [:each | each name = ${name}]
      ifNone: [Error signal: 'Dictionary ${escapeString(dictName)} is no longer in the symbol list']]]
  value: System myUserProfile symbolList)`;
}

/** Smalltalk that answers the global `globalName` held in that one dictionary. */
export function globalLookup(dictName: string, dictIndex: number, globalName: string): string {
  return `${dictionaryLookup(dictName, dictIndex)} at: #'${escapeString(globalName)}'`;
}

/** The non-class globals of one dictionary, found as `dictionaryLookup` finds it. */
export async function getGlobalsForDictionary(
  execute: NbQueryExecutor,
  dictIndex: number,
  dictName: string,
): Promise<GlobalEntry[]> {
  const code = `| ws dict |
dict := ${dictionaryLookup(dictName, dictIndex)}.
ws := WriteStream on: Unicode7 new.
dict keysAndValuesDo: [:k :v |
  v isBehavior ifFalse: [
    | capped ps |
    capped := PrintStream printingOn: String new maxSize: 121.
    ps := [v printOn: capped. capped _collection] on: Error do: [:e | '<error: ' , e messageText , '>'].
    ps size > 120 ifTrue: [ps := (ps copyFrom: 1 to: 120) , '...'].
    ps := ps collect: [:c | c isSeparator ifTrue: [$ ] ifFalse: [c]].
    ws nextPutAll: k asString; tab;
       nextPutAll: v class name; tab;
       nextPutAll: v asOop printString; tab;
       nextPutAll: ps; lf]].
ws contents`;

  const raw = await execute(code);

  // The value comes last, and its separators are flattened above, so a multi-line or
  // tabbed printString can neither cut its row short nor forge another.
  const results: GlobalEntry[] = [];
  for (const line of raw.split('\n')) {
    if (!line) continue;
    const firstTab = line.indexOf('\t');
    if (firstTab < 0) continue;
    const secondTab = line.indexOf('\t', firstTab + 1);
    if (secondTab < 0) continue;
    const thirdTab = line.indexOf('\t', secondTab + 1);
    if (thirdTab < 0) continue;
    results.push({
      name: line.substring(0, firstTab),
      className: line.substring(firstTab + 1, secondTab),
      oop: line.substring(secondTab + 1, thirdTab),
      value: line.substring(thirdTab + 1),
    });
  }
  return results;
}

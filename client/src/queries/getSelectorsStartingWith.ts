import { compareNames } from '../methodOrder';
import { QueryExecutor } from './types';
import { escapeString, splitLines } from './util';

export interface SelectorsStartingWith {
  /** At most `limit` selectors, sorted; a cut-off list is the alphabetical head. */
  selectors: string[];
  /** How many distinct selectors start with the prefix; more than `selectors.length` when cut off. */
  total: number;
}

/**
 * Every selector implemented in the symbol list, either side, that starts with `prefix`, matched
 * case-sensitively. Asked by prefix rather than fetched whole because the whole image's selectors
 * make a large result, and reading one back blocks the extension host.
 *
 * The prefix test compares Characters one by one with `==`. A string `=` against the literal raises
 * 2718 (see `util.ts`), and `includesString:`, which `searchSelectorsAsync` uses, ignores case.
 */
export function getSelectorsStartingWith(
  execute: QueryExecutor,
  prefix: string,
  limit: number,
): SelectorsStartingWith {
  const code = `| found needle n sl ws count |
found := IdentitySet new.
needle := '${escapeString(prefix)}'.
n := needle size.
sl := System myUserProfile symbolList.
1 to: sl size do: [:idx |
  (sl at: idx) keysAndValuesDo: [:k :v |
    v isBehavior ifTrue: [
      { v. v class } do: [:cls |
        cls selectors do: [:sel | | i |
          i := 0.
          sel size >= n ifTrue: [
            [i < n and: [(sel at: i + 1) == (needle at: i + 1)]] whileTrue: [i := i + 1]].
          i = n ifTrue: [found add: sel]]]]]].
ws := WriteStream on: String new.
ws nextPutAll: found size printString; lf.
count := 0.
found asSortedCollection do: [:sel |
  count < ${Math.max(1, Math.trunc(limit))} ifTrue: [ws nextPutAll: sel; lf].
  count := count + 1].
ws contents`;
  const [total, ...selectors] = splitLines(execute(code));
  return { selectors: selectors.sort(compareNames), total: parseInt(total, 10) || 0 };
}

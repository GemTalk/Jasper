import { NbQueryExecutor } from '../../queries/types';
import { escapeString, homeDictionaryNameExpr } from '../../queries/util';
import { SelectorSearchResult, parseSelectorSearchResults } from '../../queries/searchSelectors';

const CLASS_NAME = /^[A-Za-z_]\w*$/;

export function buildClassSelectorsCode(className: string, isMeta: boolean): string {
  // An existing symbol only, as in lookupMethodAsync: a half-typed class name must not be interned.
  return `| ws name seen |
name := Symbol _existingWithAll: '${escapeString(className)}'.
name == nil ifTrue: [^ ''].
ws := WriteStream on: String new.
seen := IdentitySet new.
System myUserProfile symbolList do: [:dict | | v cls homeName |
  v := dict at: name ifAbsent: [nil].
  (v ~~ nil and: [v isBehavior and: [(seen includes: v) not]]) ifTrue: [
    seen add: v.
    cls := ${isMeta ? 'v class' : 'v'}.
    homeName := ${homeDictionaryNameExpr('v')}.
    homeName isEmpty ifFalse: [
      cls categoryNames do: [:cat |
        (cls selectorsIn: cat) do: [:sel |
          ws nextPutAll: homeName; tab;
             nextPutAll: v name; tab;
             nextPutAll: '${isMeta ? '1' : '0'}'; tab;
             nextPutAll: sel; tab;
             nextPutAll: cat; lf]]]]].
ws contents`;
}

/**
 * Every method one class defines itself, on one side: the rows the Explorer's Methods pane lists
 * for it. The backend for a class-scoped GemStone Search (`Object>>add`, issue #377), which matches
 * the selectors client-side. Rows from every dictionary binding a class of that name, exact case.
 */
export async function classSelectorsAsync(
  execute: NbQueryExecutor,
  className: string,
  isMeta: boolean,
): Promise<SelectorSearchResult[]> {
  if (!CLASS_NAME.test(className)) return [];
  return parseSelectorSearchResults(await execute(buildClassSelectorsCode(className, isMeta)));
}

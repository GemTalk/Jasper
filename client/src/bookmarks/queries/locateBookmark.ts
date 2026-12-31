import { NbQueryExecutor } from '../../queries/types';
import {
  classLookupExpr,
  homeDictionaryNameExpr,
  symbolExpression,
  symbolListIndexOfClassExpr,
} from '../../queries/util';
import type { CodeBookmark } from '../bookmarkStore';

export type BookmarkLocation =
  | { found: true; dictIndex: number; dictName: string; category: string }
  | { found: false; missing: 'class' | 'method' };

/**
 * Where a bookmarked class or method is on the session's stone. The saved dictionary is tried
 * first and the whole symbol list after it, since a bookmark outlives any one stone's layout.
 * `category` is '' for a class.
 */
export async function locateBookmark(
  execute: NbQueryExecutor,
  bookmark: CodeBookmark,
): Promise<BookmarkLocation> {
  const selector = bookmark.kind === 'method' ? symbolExpression(bookmark.selector) : '';
  const methodCheck =
    bookmark.kind === 'method'
      ? `side := ${bookmark.isMeta ? 'cls class' : 'cls'}.
(side includesSelector: ${selector}) ifFalse: [^'missing-method'].
category := (side categoryOfSelector: ${selector}) ifNil: [''].`
      : '';
  // `index`, not `slot`: homeDictionaryNameExpr declares a block temp `slot`, and GemStone
  // refuses a name redefined in an enclosing scope.
  const answer = await execute(`| cls side category index |
cls := ${classLookupExpr(bookmark.className, bookmark.dictionary)}.
(cls isNil or: [cls isBehavior not]) ifTrue: [cls := ${classLookupExpr(bookmark.className)}].
(cls isNil or: [cls isBehavior not]) ifTrue: [^'missing-class'].
category := ''.
${methodCheck}
index := ${symbolListIndexOfClassExpr('cls')}.
^ 'found', (String with: Character tab), index printString, (String with: Character tab),
  ${homeDictionaryNameExpr('cls')},
  (String with: Character tab), category asString`);

  if (answer === 'missing-class') return { found: false, missing: 'class' };
  if (answer === 'missing-method') return { found: false, missing: 'method' };
  const [tag, index, dictName, ...category] = answer.split('\t');
  if (tag !== 'found' || category.length === 0) {
    throw new Error(`Unexpected answer finding a bookmark: ${answer}`);
  }
  // Only the category is free text that could hold a tab, and it comes last.
  return { found: true, dictIndex: Number(index), dictName, category: category.join('\t') };
}

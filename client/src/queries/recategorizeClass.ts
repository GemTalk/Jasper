import { QueryExecutor } from './types';
import { classLookupExpr, escapeString } from './util';

// Move a class to a different class category (Class>>category:). Not committed
// automatically. `dict` is optional; when given, disambiguates shadowed names.
export function recategorizeClass(
  execute: QueryExecutor,
  className: string,
  newCategory: string,
  dict?: number | string,
): string {
  const esc = escapeString(className);
  // Callers read the start of the success reply to tell it worked; don't reword it without them
  // (__tests__/successReplies.test.ts fails and names each one).
  const code = `| cls |
cls := ${classLookupExpr(className, dict)}.
cls ifNil: [^ 'Class not found: ${esc}'].
cls isBehavior ifFalse: [^ 'Not a class: ${esc}'].
cls category: '${escapeString(newCategory)}'.
'Recategorized: ' , cls name`;
  return execute(code);
}

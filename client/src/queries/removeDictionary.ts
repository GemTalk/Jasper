import { QueryExecutor } from './types';
import { dictLookupExpr } from './util';
import { clearClassOrganizerStatement } from './classOrganizer';

// Destructive. Not committed automatically. Accepts a dict by 1-based index
// or by name.
export function removeDictionary(execute: QueryExecutor, dict: number | string): string {
  const dictExpr = dictLookupExpr(dict);
  // Callers read the start of the success reply to tell it worked; don't reword it without them
  // (__tests__/successReplies.test.ts fails and names each one).
  const code = `| sl d |
sl := System myUserProfile symbolList.
d := ${dictExpr}.
d ifNil: [^ 'Dictionary not found'].
sl remove: d.
${clearClassOrganizerStatement()}
'Removed dictionary: ' , d name`;
  return execute(code);
}

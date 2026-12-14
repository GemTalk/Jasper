import type { NbQueryExecutor, QueryExecutor } from '../../queries/types';
import {
  fetchEntries,
  fetchItems,
  fetchObjectHeader,
  fetchSlots,
  type InspectorRow,
} from '../../basicInspector/queries/basicInspectorQueries';

/**
 * The SessionTemps slot holding every object the assistant has inspected this session. Each is
 * held for the life of the session, not just until its inspector opens: Show Answer As can open
 * it again by its OOP at any time, and an object nothing held could have been collected by then
 * and its OOP given to another.
 */
export const INSPECTED_HOLD = 'JasperAssistantInspected';

/** The most items or entries the assistant is told of; the inspector shows them all. */
export const INSPECTED_ITEMS_LIMIT = 20;

/** The most characters of the object's printString the assistant is told. */
export const INSPECTED_PRINT_LIMIT = 500;

/** An object the assistant's code answered, as the assistant and Text in Chat see it. */
export interface InspectedObject {
  /** Its OOP, as a decimal string. */
  oop: string;
  className: string;
  /** Its printString, cut at INSPECTED_PRINT_LIMIT. */
  printString: string;
  /** Its named and dynamic instance variables. */
  slots: InspectorRow[];
  /** Its first elements, or a dictionary's first entries. */
  items: InspectorRow[];
  itemKind: 'items' | 'entries' | 'none';
  /** How many elements or entries it has in all. */
  itemCount: number;
}

function holdCode(code: string): string {
  return `| answer held |
answer := [
${code}
] value.
held := SessionTemps current at: #${INSPECTED_HOLD} ifAbsent: [
  SessionTemps current at: #${INSPECTED_HOLD} put: IdentitySet new].
answer isNil ifFalse: [held add: answer].
answer asOop printString`;
}

function heldOop(raw: string): bigint {
  const oop = raw.trim();
  if (!/^\d+$/.test(oop)) throw new Error(`The code answered no object to inspect: ${oop}`);
  return BigInt(oop);
}

/** Run `code`, the body of a block, and hold what it answers in INSPECTED_HOLD; answer its OOP.
 *  It does not block: the model's code can run as long as it likes. */
export async function objectFromCode(execute: NbQueryExecutor, code: string): Promise<bigint> {
  return heldOop(await execute(holdCode(code)));
}

/** What the inspector will show of the object at `oop`, read the way the basic Inspector reads it. */
export function inspectObject(execute: QueryExecutor, oop: bigint): InspectedObject {
  const header = fetchObjectHeader(execute, oop);
  if (!header) throw new Error('The object could not be read.');
  const itemKind = header.isDictionary ? 'entries' : header.itemCount > 0 ? 'items' : 'none';
  const items =
    itemKind === 'entries'
      ? fetchEntries(execute, oop, 1, INSPECTED_ITEMS_LIMIT)
      : itemKind === 'items'
        ? fetchItems(execute, oop, 1, INSPECTED_ITEMS_LIMIT)
        : [];
  const print = header.printString;
  return {
    oop: oop.toString(),
    className: header.className,
    printString:
      print.length > INSPECTED_PRINT_LIMIT ? `${print.slice(0, INSPECTED_PRINT_LIMIT)}...` : print,
    slots: header.namedSize + header.dynamicCount > 0 ? fetchSlots(execute, oop) : [],
    items,
    itemKind,
    itemCount: header.isDictionary ? header.entryCount : header.itemCount,
  };
}

/** "A Set" or "An Order". */
export function aClass(className: string): string {
  return `${/^[AEIOU]/i.test(className) ? 'An' : 'A'} ${className}`;
}

/** What the assistant is told of the object it opened, so it can answer from what the user sees. */
export function inspectedReply(o: InspectedObject): string {
  const row = (r: InspectorRow) => `- ${r.label}: ${r.value} (${r.className})`;
  const lines = [`${aClass(o.className)}, which prints as: ${o.printString}`];
  if (o.slots.length > 0) lines.push('Instance variables:', ...o.slots.map(row));
  if (o.items.length > 0) {
    const shown = o.items.length < o.itemCount ? `the first ${o.items.length} of ` : '';
    lines.push(`${o.itemKind === 'entries' ? 'Entries' : 'Elements'}, ${shown}${o.itemCount}:`);
    lines.push(...o.items.map(row));
  }
  return lines.join('\n');
}

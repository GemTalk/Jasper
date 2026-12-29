import type { GciError } from './gciLibrary';
import { OOP_NIL, isObjectOop, toBigInt } from './gciConstants';

/**
 * The objects a failed call's error put in the export set: the process it
 * stopped in, its exception and its args. GemStone exports them, and unexporting
 * them is the client's job. Leaves out `keep` and anything that isn't an object.
 */
export function objectsErrorExported(err: GciError, keep: readonly bigint[] = []): bigint[] {
  const candidates = [
    toBigInt(err.context ?? OOP_NIL),
    toBigInt(err.exceptionObj ?? OOP_NIL),
    ...(Array.isArray(err.args) ? err.args : [])
      .slice(0, err.argCount ?? 0)
      .map((arg) => toBigInt(arg)),
  ];
  return [...new Set(candidates)].filter((oop) => isObjectOop(oop) && !keep.includes(oop));
}

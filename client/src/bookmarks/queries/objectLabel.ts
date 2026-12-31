import { NbQueryExecutor } from '../../queries/types';
import { cappedPrintExpr } from '../../queries/resultPrint';

/** The most characters of a printString an object bookmark shows. */
export const OBJECT_LABEL_MAX_CHARS = 80;

/** The object's printString, on one line and cut at {@link OBJECT_LABEL_MAX_CHARS}. */
export async function objectLabel(execute: NbQueryExecutor, oop: bigint): Promise<string> {
  const print = await execute(
    cappedPrintExpr(`(Object _objectForOop: ${oop})`, OBJECT_LABEL_MAX_CHARS),
  );
  const line = print.replace(/\s*\r?\n\s*/g, ' ');
  return line.length > OBJECT_LABEL_MAX_CHARS ? `${line.slice(0, OBJECT_LABEL_MAX_CHARS)}…` : line;
}

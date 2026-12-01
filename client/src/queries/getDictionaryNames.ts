import { NbQueryExecutor, QueryExecutor } from './types';
import { splitLines } from './util';

export function getDictionaryNames(execute: QueryExecutor): string[] {
  return splitLines(execute(DICTIONARY_NAMES_CODE));
}

export async function getDictionaryNamesAsync(execute: NbQueryExecutor): Promise<string[]> {
  return splitLines(await execute(DICTIONARY_NAMES_CODE));
}

const DICTIONARY_NAMES_CODE = `| ws |
ws := WriteStream on: String new.
System myUserProfile symbolList names do: [:each |
  ws nextPutAll: each; lf].
ws contents`;

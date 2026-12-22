import { QueryExecutor } from '../../queries/types';
import {
  MethodSearchResult,
  methodSerialization,
  parseMethodSearchResults,
} from '../../queries/methodSearch';
import { dictionaryNamesExpr, symbolListIndexOfClassExpr } from '../../queries/util';
import type { TableRow } from '../answerFormats';

/** The most rows one table shows. */
export const TABLE_ROW_LIMIT = 2000;

/** The most characters of a cell shown: a cell is one line, and the row's tooltip shows it whole. */
export const TABLE_CELL_LIMIT = 200;

/**
 * Run Smalltalk that answers a collection of rows, and answer each row's cells as text, with the
 * class or method it opens: its first cell that is a method, or else a class.
 *
 * `code` runs as the body of a block, as in methodsFromCode. A row is a sequenceable collection of
 * cells, or an Association (key and value), or any other object, which is a row of one cell. A
 * string is its own text, a class its name, a method `Class>>selector`, nil an empty cell, and
 * anything else its printString. `total` counts every row the code answered, past the limit too.
 */
export function tableFromCode(
  execute: QueryExecutor,
  code: string,
  limit = TABLE_ROW_LIMIT,
): { rows: TableRow[]; total: number } {
  const isMethod = '((c respondsTo: #inClass) and: [c selector notNil])';
  // The method rows are written in a block of their own: methodSerialization's `sl` would clash with
  // the block argument symbolListIndexOfClassExpr names `sl`. `home`, not `idx`: see classesFromCode.
  const raw = execute(`| tableRows ws total openers dictNames |
tableRows := [
${code}
] value.
ws := WriteStream on: Unicode7 new.
dictNames := ${dictionaryNamesExpr('System myUserProfile symbolList')}.
openers := OrderedCollection new.
total := 0.
tableRows do: [:row | | cells cls home method |
  total := total + 1.
  total <= ${limit} ifTrue: [
    cells := (row isKindOf: Association)
      ifTrue: [{row key. row value}]
      ifFalse: [(row isString not and: [row isKindOf: SequenceableCollection])
        ifTrue: [row]
        ifFalse: [{row}]].
    method := cells detect: [:c | ${isMethod}] ifNone: [nil].
    method notNil ifTrue: [openers add: method].
    cls := cells detect: [:c | c isBehavior] ifNone: [nil].
    cls notNil ifTrue: [cls := cls theNonMetaClass].
    home := cls isNil ifTrue: [0] ifFalse: [${symbolListIndexOfClassExpr('cls')}].
    ws nextPutAll: home printString; tab;
      nextPutAll: (home > 0
        ifTrue: [((dictNames at: home) ifNil: ['']) asString]
        ifFalse: ['']); tab;
      nextPutAll: (home > 0 ifTrue: [cls name] ifFalse: ['']); tab;
      nextPutAll: (method isNil ifTrue: [0] ifFalse: [openers size]) printString.
    cells do: [:c | | text |
      text := [c isNil
        ifTrue: ['']
        ifFalse: [c isString
          ifTrue: [c asString]
          ifFalse: [c isBehavior
            ifTrue: [c name asString]
            ifFalse: [${isMethod}
              ifTrue: [c inClass name asString, '>>', c selector]
              ifFalse: [c printString]]]]] on: Error do: [:e | '?'].
      text size > ${TABLE_CELL_LIMIT}
        ifTrue: [text := (text copyFrom: 1 to: ${TABLE_CELL_LIMIT - 3}), '...'].
      ws tab; nextPutAll: (text collect: [:ch |
        (ch == Character tab or: [ch == Character lf or: [ch == Character cr]])
          ifTrue: [$ ]
          ifFalse: [ch]])].
    ws lf]].
ws nextPutAll: 'METHODS'; lf;
  nextPutAll: ([:methods | | sl classDict stream limit |
${methodSerialization(0, limit)}] value: openers asArray);
  nextPutAll: 'TOTAL'; tab; nextPutAll: total printString; lf.
ws contents`);
  return parseTable(raw);
}

export function parseTable(raw: string): { rows: TableRow[]; total: number } {
  const lines = raw.split('\n');
  const methodsAt = lines.indexOf('METHODS');
  const totalLine = lines.find((l) => l.startsWith('TOTAL\t'));
  const methods: MethodSearchResult[] =
    methodsAt < 0 ? [] : parseMethodSearchResults(lines.slice(methodsAt + 1).join('\n'));
  const rows = lines
    .slice(0, methodsAt < 0 ? lines.length : methodsAt)
    .filter((line) => line.length > 0)
    .map((line): TableRow => {
      const [home, dictName, className, methodIndex, ...cells] = line.split('\t');
      const method = methods[parseInt(methodIndex, 10) - 1];
      const dictIndex = parseInt(home, 10);
      if (method && method.dictName !== '') return { cells, opens: { kind: 'method', method } };
      if (dictIndex > 0)
        return { cells, opens: { kind: 'class', entry: { dictIndex, dictName, className } } };
      return { cells };
    });
  return { rows, total: totalLine ? parseInt(totalLine.split('\t')[1], 10) : rows.length };
}

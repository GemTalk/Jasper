import type { QueryExecutor } from '../../queries/types';
import {
  classLookupExpr,
  escapeString,
  homeDictionaryNameExpr,
  symbolListIndexOfClassExpr,
} from '../../queries/util';

/** A class a refactoring names, found in the stone, with the dictionary that defines it. */
export interface FoundClass {
  className: string;
  /** Its 1-based SymbolList index: unambiguous where two dictionaries share a name. */
  dictIndex: number;
  dictName: string;
}

/** What a refactoring's class has to hold before Jasper opens its preview. */
export type TargetNeeds =
  | { kind: 'class' }
  | { kind: 'methods'; isMeta: boolean; selectors: string[] }
  | { kind: 'instVar'; name: string }
  | { kind: 'classVar'; name: string }
  /** An instance variable about to be added: the class must not have one by that name. */
  | { kind: 'newInstVar'; name: string };

/**
 * Find `className` (in `dictName` when given) and check it holds what the refactoring works on:
 * the methods, on the named side, or a variable it defines itself. Answers the class,
 * or a sentence saying what is missing, for the assistant to act on.
 */
export function findRefactoringTarget(
  execute: QueryExecutor,
  className: string,
  needs: TargetNeeds,
  dictName?: string,
): FoundClass | { error: string } {
  const where = dictName ? ` in ${dictName}` : '';
  const answer = execute(`| cls problem slot |
cls := ${classLookupExpr(className, dictName)}.
(cls isNil or: [cls isBehavior not]) ifTrue: [^ 'error' , (String with: Character tab) , 'missing'].
problem := ${problemCheck(needs)}.
problem isEmpty ifFalse: [^ 'error' , (String with: Character tab) , problem].
slot := ${symbolListIndexOfClassExpr('cls')}.
'found' , (String with: Character tab) , slot printString , (String with: Character tab) , ${homeDictionaryNameExpr('cls')}`);
  const [status, first, second] = answer.split('\t');
  if (status === 'found') {
    const dictIndex = Number(first);
    if (dictIndex > 0) return { className, dictIndex, dictName: second ?? '' };
    return { error: `${className} is not in any dictionary of the user's symbol list.` };
  }
  if (first === 'missing') return { error: `There is no class named ${className}${where}.` };
  return { error: first ?? answer };
}

/** A Smalltalk expression answering '' when `cls` holds what `needs` asks for, or why not. */
function problemCheck(needs: TargetNeeds): string {
  switch (needs.kind) {
    case 'class':
      return `''`;
    case 'methods': {
      const side = needs.isMeta ? 'cls class' : 'cls';
      const label = needs.isMeta ? `cls name , ' class'` : 'cls name';
      const selectors = needs.selectors.map((s) => `#'${escapeString(s)}'`).join(' ');
      return `[:beh | | missing |
  missing := #(${selectors}) reject: [:sel | beh includesSelector: sel].
  missing isEmpty
    ifTrue: ['']
    ifFalse: [${label} , ' does not define ' , (missing inject: '' into: [:all :sel |
      all , (all isEmpty ifTrue: [''] ifFalse: [', ']) , '#' , sel]) , '.']] value: ${side}`;
    }
    case 'instVar':
      return ownVariableCheck('instVarNames', 'instance variable', needs.name);
    case 'classVar':
      return ownVariableCheck('classVarNames', 'class variable', needs.name);
    case 'newInstVar': {
      const name = escapeString(needs.name);
      return `(cls instVarNames anySatisfy: [:e | e asSymbol == #'${name}'])
  ifTrue: [cls name , ' already has an instance variable ${name}.']
  ifFalse: [(cls allSuperclasses detect: [:c | c instVarNames anySatisfy: [:e | e asSymbol == #'${name}']] ifNone: [nil])
    ifNil: ['']
    ifNotNil: [:owner | cls name , ' already has an instance variable ${name}, from ' , owner name , '.']]`;
    }
  }
}

/** '' when `cls` defines the variable itself; otherwise which superclass does, or that none does.
 *  A refactoring of a variable works in the class that defines it. */
function ownVariableCheck(
  names: 'instVarNames' | 'classVarNames',
  what: string,
  raw: string,
): string {
  const name = escapeString(raw);
  const has = (c: string) => `(${c} ${names} anySatisfy: [:e | e asSymbol == #'${name}'])`;
  return `${has('cls')}
  ifTrue: ['']
  ifFalse: [(cls allSuperclasses detect: [:c | ${has('c')}] ifNone: [nil])
    ifNil: [cls name , ' has no ${what} ${name}.']
    ifNotNil: [:owner | '${name} is defined by ' , owner name , ', not ' , cls name , '.']]`;
}

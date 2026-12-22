import { NbQueryExecutor, QueryExecutor } from './types';
import { classOrganizerExpr, subclassesOfBlock, superclassesOfBlock } from './classOrganizer';
import { classLookupExpr, dictionaryNameAtExpr } from './util';
import { classHomeIndexStatement } from './classHomeIndex';

export interface ClassHierarchyEntry {
  className: string;
  dictName: string;
  /** 1-based SymbolList position of the dictionary that binds this class object; undefined when
   *  none on the list does. Two dictionaries can share a name, so `dictName` alone cannot say which
   *  one this is. */
  dictIndex?: number;
  kind: 'superclass' | 'self' | 'subclass';
  /**
   * Whether the symbol list still binds this class OBJECT under its own name.
   *
   * - `bound` — the ordinary case: a dictionary holds it under its own name.
   * - `superseded` — the name now binds a DIFFERENT class. This row is an older version of it,
   *   still real and still this subclass's actual superclass, but nothing names it any more.
   *   Redefining a class makes a new version and does not re-parent its subclasses, so any
   *   redefinition outside the refactoring engine leaves one — and so does a refactoring that
   *   failed part-way, since it stops at the first failure with the classes before it already
   *   re-versioned.
   * - `aliased` — a dictionary holds it, but only under some other key. Nothing that looks a
   *   class up by (dictionary, name) can reach it, so it gets no dictionary position.
   * - `unbound` — no class of that name is bound at all; it was removed.
   *
   * Decided by IDENTITY, not by whether a dictionary was found: "no dictionary" is a symptom
   * with several causes, and only comparing the bound class against this one says which.
   */
  binding: 'bound' | 'aliased' | 'superseded' | 'unbound';
}

export function getClassHierarchy(
  execute: QueryExecutor,
  className: string,
  dict?: number | string,
): ClassHierarchyEntry[] {
  return parseClassHierarchy(execute(classHierarchyCode(className, dict)));
}

export async function getClassHierarchyAsync(
  execute: NbQueryExecutor,
  className: string,
  dict?: number | string,
): Promise<ClassHierarchyEntry[]> {
  return parseClassHierarchy(await execute(classHierarchyCode(className, dict)));
}

function classHierarchyCode(className: string, dict?: number | string): string {
  /**
   * In the Smalltalk code below, the superclasses block (superclassesOfBlock) returns root-first ([Object, Collection, ...]),
   *  which is the order we want to render — Object at indent 0, the
   *  immediate parent right above the selected class. The earlier
   *  reverseDo: flipped it leaf-first and put Object at the deepest indent.
   *
   * `dict` scopes the class lookup (a 1-based SymbolList index, canonical for Jasper, or a
   * name); omit it for the unscoped global first-match. Scoping matters when a class name is
   * shadowed across dictionaries — an unscoped lookup could offer the wrong class's lineage.
   */
  return `| organizer class supers subs stream classDict sl dictNameAt row |
organizer := ${classOrganizerExpr()}.
class := ${classLookupExpr(className, dict)}.
supers := ${superclassesOfBlock('organizer')} value: class.
subs := ${subclassesOfBlock('organizer')} value: class.
sl := System myUserProfile symbolList.
dictNameAt := ${dictionaryNameAtExpr('sl')}.
${classHomeIndexStatement('classDict', 'sl')}
row := [:each :kind | | idx binding cur |
  idx := classDict at: each ifAbsent: [0].
  binding := idx > 0
    ifTrue: ['bound']
    ifFalse: [
      (sl anySatisfy: [:d | (d keyAtValue: each ifAbsent: [nil]) notNil])
        ifTrue: ['aliased']
        ifFalse: [
          cur := sl objectNamed: each name asSymbol.
          (cur notNil and: [cur ~~ each and: [cur isBehavior]])
            ifTrue: ['superseded']
            ifFalse: ['unbound']]].
  stream nextPutAll: (idx = 0 ifTrue: [''] ifFalse: [dictNameAt value: idx]); tab;
    nextPutAll: each name; tab; nextPutAll: kind; tab; nextPutAll: idx printString; tab;
    nextPutAll: binding; lf].
stream := WriteStream on: Unicode7 new.
supers do: [:each | row value: each value: 'superclass'].
row value: class value: 'self'.
(subs asSortedCollection: [:a :b | a name <= b name]) do: [:each | row value: each value: 'subclass'].
stream contents`;
}

function parseClassHierarchy(raw: string): ClassHierarchyEntry[] {
  const results: ClassHierarchyEntry[] = [];
  for (const line of raw.split('\n')) {
    if (line.length === 0) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const dictIndex = parts[3] ? parseInt(parts[3], 10) : NaN;
    // An older payload (a stone whose plugin predates this column) sends four fields; treat a
    // placed class as bound and an unplaced one as unbound rather than inventing a diagnosis.
    const binding =
      parts[4] === 'aliased' || parts[4] === 'superseded' || parts[4] === 'unbound'
        ? parts[4]
        : dictIndex > 0
          ? 'bound'
          : 'unbound';
    results.push({
      dictName: parts[0],
      className: parts[1],
      kind: parts[2] as 'superclass' | 'self' | 'subclass',
      dictIndex: dictIndex > 0 ? dictIndex : undefined,
      binding,
    });
  }
  return results;
}

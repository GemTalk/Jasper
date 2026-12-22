import { NbQueryExecutor } from './types';
import { splitLines, dictLookupExpr } from './util';
import { hasRealCommentExpr } from './classCommentPresence';
import { classCategoryExpr, type ClassCategoryEntry } from './getClassesWithCategory';
import { definedInstVarCountExpr } from './getDefinedInstVarCounts';
import { classVersionExpr, type ClassVersionInfo } from '../refactoring/queries/getClassVersions';
import { definedClassVarCountExpr } from '../refactoring/queries/getDefinedClassVarCounts';

/** A dictionary's classes and the details shown on their rows in the Explorer. */
export interface DictionaryListing {
  entries: ClassCategoryEntry[];
  definedIvarCounts: Map<string, number>;
  definedClassVarCounts: Map<string, number>;
  classVersions: Map<string, ClassVersionInfo>;
}

// The answers of getClassesWithCategory, getDefinedInstVarCounts,
// getDefinedClassVarCounts and getClassVersions, from one walk of the dictionary in
// one round trip. Each field is those queries' own guarded expression, so a class
// whose field can't be read still lists, with only that field blank.
export async function getDictionaryListingAsync(
  execute: NbQueryExecutor,
  dict: number | string,
): Promise<DictionaryListing> {
  return parseDictionaryListing(await execute(dictionaryListingCode(dict)));
}

function dictionaryListingCode(dict: number | string): string {
  const dictExpr = dictLookupExpr(dict);
  return `| ws dict |
dict := ${dictExpr}.
dict ifNil: [^ ''].
ws := WriteStream on: String new.
dict keysAndValuesDo: [:k :v |
  v isBehavior ifTrue: [
    | version |
    version := ${classVersionExpr('v')} ifNil: [#(0 0)].
    ws nextPutAll: k; tab;
       nextPutAll: ((${hasRealCommentExpr('v')}) ifTrue: ['1'] ifFalse: ['0']); tab;
       print: ${definedInstVarCountExpr('v')}; tab;
       print: ${definedClassVarCountExpr('v')}; tab;
       print: (version at: 1); tab;
       print: (version at: 2); tab;
       nextPutAll: ${classCategoryExpr('v')}; lf]].
ws contents`;
}

const FIELDS_BEFORE_CATEGORY = 6;

function parseDictionaryListing(raw: string): DictionaryListing {
  const listing: DictionaryListing = {
    entries: [],
    definedIvarCounts: new Map(),
    definedClassVarCounts: new Map(),
    classVersions: new Map(),
  };
  for (const line of splitLines(raw)) {
    // The category goes last because it is free text and may itself hold a tab.
    const fields = line.split('\t');
    if (fields.length <= FIELDS_BEFORE_CATEGORY) continue;
    const [className, comment, ivars, cvars, current, total] = fields;
    const category = fields.slice(FIELDS_BEFORE_CATEGORY).join('\t');
    listing.entries.push({ className, category, hasComment: comment === '1' });
    listing.definedIvarCounts.set(className, parseInt(ivars, 10) || 0);
    listing.definedClassVarCounts.set(className, parseInt(cvars, 10) || 0);
    const version = { current: parseInt(current, 10), total: parseInt(total, 10) };
    if (version.current > 0 && version.total > 0) listing.classVersions.set(className, version);
  }
  return listing;
}

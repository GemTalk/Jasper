import { QueryExecutor } from './types';
import { clearClassOrganizerStatement } from './classOrganizer';
import { classLookupExpr, escapeString, splitLines, symbolListIndexOfClassExpr } from './util';
import { ClassSlot, ClassSlotState } from '../undo/undoTypes';
import { parseClassCapture, capturedClassStateExpr } from '../undo/queries/classSlotQueries';
import {
  decodeEscaped,
  SMALLTALK_ESCAPER,
  SMALLTALK_ESCAPER_TEMPS,
} from '../undo/queries/methodSlotCodec';

/** A method that would not compile on the class's new version, so it stays only on the old one. */
export interface MethodNotCopied {
  className: string;
  isMeta: boolean;
  selector: string;
  /** The compiler's error, e.g. `undefined symbol: count`. */
  reason: string;
  /** Where in `source` the compiler stopped, 1-based; 0 when it did not say. */
  offset: number;
  /** The method's source on the earlier version, where it still is. */
  source: string;
}

/** A subclass given a new version, with what Revert needs to bind its earlier one back. */
export interface ReversionedSubclass {
  slot: ClassSlot;
  /** The earlier version's state, as a capture before the save would have read it. */
  before: ClassSlotState;
  /** Where the earlier version is held, or null when the caller asked for no stash. */
  stashKey: string | null;
}

/** A subclass left on the earlier superclass version because its own new version failed. */
export interface SubclassNotReversioned {
  className: string;
  reason: string;
}

export interface ClassRedefinition {
  className: string;
  /** Whether the save made a new class version (a shape change), rather than reusing the class. */
  newVersion: boolean;
  /** GemStone's definition of the earlier and the new version; empty without a new version. */
  oldDefinition: string;
  newDefinition: string;
  /** Subclasses given a new version under the new one, parents before children. */
  reversionedSubclasses: ReversionedSubclass[];
  notCopied: MethodNotCopied[];
  notReversioned: SubclassNotReversioned[];
}

/**
 * Smalltalk that walks a class's subclasses top-down, visiting only the ones that are the
 * class currently bound under their own name. An old version of a subclass still hangs off the
 * old superclass's subclass list; giving it a new version would rebind it over the current one.
 * `visit` runs with `c` (the subclass) and `slot` (its SymbolList index) bound, and must add
 * the next level to `queue` itself (through `subs`), so a caller can stop the walk below a class
 * it skipped. `unbound` runs for a subclass that is its class's current version but is not bound
 * under its own name in the symbol list, so it cannot be given a new version in place.
 *
 * One organizer for the whole walk: `Class>>subclasses` builds a fresh one over the entire image
 * per call, and running out of memory partway would leave the class redefined with no Revert.
 * Read through `hierarchy`, never `subclassesOf:`, which can drop classes (see `readableExpr` in
 * classOrganizer.ts). Built here, not taken from the cache, which this doit has just cleared.
 */
function boundSubclassWalk(rootVar: string, visit: string, unbound: string): string {
  return `org := ClassOrganizer new.
subs := [:x | (org hierarchy at: x otherwise: nil) ifNil: [#()]].
queue := OrderedCollection withAll: (subs value: ${rootVar}).
[queue isEmpty] whileFalse: [ | c slot |
  c := queue removeFirst.
  slot := ${symbolListIndexOfClassExpr('c')}.
  slot > 0
    ifTrue: [${visit}]
    ifFalse: [c classHistory last == c ifTrue: [${unbound}]]]`;
}

/**
 * Save a class definition the way the refactoring engine's Add/Remove Instance Variable does,
 * using only base GemStone so it works on a stone without the engine installed.
 *
 * GemStone answers a NEW class version for a shape change, and the new version starts with no
 * methods; existing subclasses stay under the old version. So, when the definition made a new
 * version of the class bound as `className` in `dict`:
 *   1. every method on both sides is recompiled onto it, in its category;
 *   2. each bound subclass gets a new version under its parent's new version (same shape,
 *      class variables, options, comment and category), and its methods are copied too.
 *      Only subclasses in the user's symbol list are found: GemStone keeps no list of a class's
 *      subclasses, and the organizer that stands in for one reads only that symbol list.
 * A compile warning (an unused temp, a block argument that now shadows a new instance variable)
 * is resumed: the method is already installed when it is signalled.
 * A method that no longer compiles (it names a removed instance variable, say) is reported, not
 * dropped, and so is any other error copying a method or making a subclass's version: once the
 * class is redefined, nothing may abort the doit, or the save would fail with the class half done
 * and no Revert recorded. Class-variable and class-instance-variable values carry over: GemStone copies them
 * into any new version made in the same class history.
 *
 * `_extraDictAt: #comment`, not `comment`, which synthesises a placeholder for an uncommented
 * class that would then be stored as a real comment (see `getStoredClassComment.ts`).
 * Environment 0 only, like the engine.
 *
 * With `stashPrefix`, each subclass's earlier version is held in SessionTemps under a key made
 * from it, and reported with its state, so the caller's Revert can bind it back. Recording the
 * subclasses here, rather than walking them before the save, costs nothing when the shape does
 * not change and cannot disagree with what the save actually re-versioned.
 */
export function redefineClass(
  execute: QueryExecutor,
  source: string,
  className: string,
  dict: number | string | undefined,
  stashPrefix?: string,
): ClassRedefinition {
  const stashKeyExpr = stashPrefix ? `'${escapeString(stashPrefix)}_s', n printString` : 'nil';
  const code = `| syms old cls out queue oldToNew copy n org subs ${SMALLTALK_ESCAPER_TEMPS} |
${SMALLTALK_ESCAPER}
syms := System myUserProfile symbolList.
old := ${classLookupExpr(className, dict)}.
cls := (${source}).
${clearClassOrganizerStatement()}
out := WriteStream on: String new.
out nextPutAll: cls name; lf.
(old isBehavior and: [old ~~ cls and: [cls classHistory includesIdentical: old]]) ifFalse: [^ out contents].
out nextPutAll: 'newVersion'; lf.
out nextPutAll: 'definitions'; tab.
esc value: old definition asString value: out.
out tab.
esc value: cls definition asString value: out.
out lf.
copy := [:src :dst | src selectors do: [:sel | | text r err |
  text := ''.
  r := [text := (src sourceCodeAt: sel) asString.
      [dst compileMethod: text dictionaries: syms
        category: ((src categoryOfSelector: sel) ifNil: ['as yet unclassified'])]
        on: CompileWarning do: [:w | w resume: nil]]
    on: Error
    do: [:e | Array with: (Array with: 0 with: 0 with: (e messageText ifNil: [e description]) asString)].
  ((r isKindOf: Array) and: [r isEmpty not]) ifTrue: [
    err := r first.
    out nextPutAll: 'notCopied'; tab; nextPutAll: dst thisClass name; tab;
      nextPutAll: (dst isMeta ifTrue: ['1'] ifFalse: ['0']); tab; nextPutAll: sel; tab;
      print: (((err isKindOf: Array) and: [err size >= 2 and: [((err at: 2) isKindOf: Integer)]])
        ifTrue: [err at: 2] ifFalse: [0]); tab.
    esc value: ((err isKindOf: Array)
        ifTrue: [(err at: 3) asString, ((err size >= 5 and: [(err at: 5) notNil])
          ifTrue: [': ', (err at: 5) asString] ifFalse: [''])]
        ifFalse: [err printString])
      value: out.
    out tab.
    esc value: text asString value: out.
    out lf]]].
copy value: old value: cls.
copy value: old class value: cls class.
oldToNew := IdentityDictionary new.
oldToNew at: old put: cls.
n := 0.
${boundSubclassWalk(
  'old',
  `| sup nv |
    sup := oldToNew at: c superclass otherwise: nil.
    sup ifNotNil: [
      nv := [sup
          _subclass: c name asString
          instVarNames: c instVarNames
          format: c format
          classVars: c classVarNames
          classInstVars: c class instVarNames
          poolDictionaries: c sharedPools
          inDictionary: (syms at: slot)
          inClassHistory: c classHistory
          description: ([c _extraDictAt: #comment] on: Error do: [:e | nil])
          options: (c _optionsArray ifNil: [#()])]
        on: Error do: [:e |
          out nextPutAll: 'notReversioned'; tab; nextPutAll: c name; tab.
          esc value: (e messageText ifNil: [e description]) asString value: out.
          out lf.
          nil].
      nv ifNotNil: [ | key |
        [nv category: c category] on: Error do: [:e | nil].
        n := n + 1.
        key := ${stashKeyExpr}.
        key ifNotNil: [SessionTemps current at: key asSymbol put: c].
        out nextPutAll: 'reversioned'; tab; nextPutAll: c name; tab; print: slot; tab;
          nextPutAll: (key ifNil: ['']); tab.
        ${capturedClassStateExpr('c', 'out')}
        out lf.
        copy value: c value: nv.
        copy value: c class value: nv class.
        oldToNew at: c put: nv.
        queue addAll: (subs value: c)]]`,
  `out nextPutAll: 'notReversioned'; tab; nextPutAll: c name; tab.
      esc value: 'not bound under its own name in your symbol list' value: out.
      out lf`,
)}.
out contents`;
  return parseRedefinition(execute(code));
}

export function parseRedefinition(raw: string): ClassRedefinition {
  const [className = '', ...rest] = splitLines(raw);
  const result: ClassRedefinition = {
    className,
    newVersion: false,
    oldDefinition: '',
    newDefinition: '',
    reversionedSubclasses: [],
    notCopied: [],
    notReversioned: [],
  };
  for (const line of rest) {
    const [kind, ...fields] = line.split('\t');
    if (kind === 'newVersion') result.newVersion = true;
    else if (kind === 'definitions') {
      result.oldDefinition = decodeEscaped(fields[0] ?? '');
      result.newDefinition = decodeEscaped(fields[1] ?? '');
    } else if (kind === 'reversioned') {
      const [name, slot, key, ...state] = fields;
      result.reversionedSubclasses.push({
        slot: { dict: Number(slot), className: name },
        before: parseClassCapture(state.join('\t'), 1)[0],
        stashKey: key || null,
      });
    } else if (kind === 'notReversioned')
      result.notReversioned.push({ className: fields[0], reason: decodeEscaped(fields[1] ?? '') });
    else if (kind === 'notCopied')
      result.notCopied.push({
        className: fields[0],
        isMeta: fields[1] === '1',
        selector: fields[2],
        offset: Number(fields[3]) || 0,
        reason: decodeEscaped(fields[4] ?? ''),
        source: decodeEscaped(fields[5] ?? ''),
      });
  }
  return result;
}

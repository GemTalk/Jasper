/**
 * Reading the symbol list, and putting a removed dictionary back on it (issue #434).
 *
 * Plain Smalltalk against the kernel, like every other doit in this layer:
 * `symbolList`, `insertDictionary:at:`, and a `SessionTemps` stash.
 *
 * The stash is what makes a removal reversible at all. `symbolList remove:` takes the
 * dictionary off the list but does not destroy it, so the very same object — with every
 * class it holds, under the same keys — goes back; SessionTemps is what keeps it reachable
 * in the meantime, exactly as it does for a removed class. And as there, the key is released
 * when the entry leaves the stack (see `releaseStash.ts`): a dictionary and everything in it
 * is the most expensive thing this feature pins, and holding it for the rest of the session
 * behind an entry nothing can reach is what that release is for.
 *
 * POSITION is captured, not just presence. `insertDictionary:at:` puts it back where it was,
 * because a symbol list is ordered and name resolution walks it in order: appending a
 * dictionary that used to sit first would silently change which class a bare name resolves
 * to. Two things the stone taught us and both are guarded here — an index past the end of the
 * list raises rather than clamping, and inserting a dictionary that is ALREADY on the list is
 * allowed, leaving it there twice.
 */
import { QueryExecutor } from '../../queries/types';
import { escapeString } from '../../queries/util';
import { droppingClassOrganizer } from '../../queries/classOrganizer';
import { DictionaryState } from '../undoTypes';

/**
 * Where the dictionary called `name` sits on the session's symbol list right now.
 *
 * `stashKey`, when given, holds the dictionary itself in SessionTemps — pass one when
 * capturing BEFORE a removal, and nothing when reading the live state at undo time, which
 * must not pin anything further.
 *
 * `index`, when given, captures the dictionary at that position, and only while it still has
 * that name: two dictionaries can share a name, and without it this finds the first.
 *
 * Compared as SYMBOLS. `aDictionary name asString = 'Foo'` raises "Unicode argument
 * disallowed in String comparison" on a stone in legacy string mode.
 */
export function captureDictionary(
  execute: QueryExecutor,
  name: string,
  stashKey?: string,
  index?: number,
): DictionaryState {
  const sym = escapeString(name);
  const stash = stashKey ? `SessionTemps current at: #'${escapeString(stashKey)}' put: d.` : '';
  const find =
    index === undefined
      ? `d := sl detect: [:each | each name == #'${sym}'] ifNone: [nil].`
      : `d := sl at: ${Math.trunc(index)} ifAbsent: [nil].
(d notNil and: [d name ~~ #'${sym}']) ifTrue: [d := nil].`;
  const code = `| sl d |
sl := System myUserProfile symbolList.
${find}
d isNil ifTrue: [^ '0'].
${stash}
'1', (Character tab asString), (sl indexOf: d) printString`;
  return parseDictionaryCapture(execute(code), name);
}

/** Decode one capture. Exported for tests. */
export function parseDictionaryCapture(raw: string, name: string): DictionaryState {
  const line = raw.trim();
  if (line.length === 0 || line[0] === '0') return { present: false, name, index: 0 };
  const index = Number(line.split('\t')[1] ?? '0');
  return { present: true, name, index: Number.isFinite(index) ? index : 0 };
}

/**
 * Put the stashed dictionary back at `index`. Answers null on success and the reason
 * otherwise — never throws past the caller, so a refused reversal is reported.
 *
 * Refuses rather than duplicating when the dictionary is already on the list, and clamps the
 * position into range: the list is shorter now than it was, and `insertDictionary:at:` raises
 * on an index past the end rather than appending.
 *
 * Drops the cached class list in the same doit, as the removal did: the removal rebuilt it
 * without this dictionary's classes, so they would stay missing from the Class Hierarchy and
 * GemStone Search until a commit, an abort or ⟳. Dropped before the insert and outside its error
 * handler, so a failure there cannot report a dictionary that went back as one that did not.
 */
export function reinsertDictionary(
  execute: QueryExecutor,
  stashKey: string,
  index: number,
): string | null {
  const code = droppingClassOrganizer(`| sl d pos |
sl := System myUserProfile symbolList.
d := SessionTemps current at: #'${escapeString(stashKey)}' ifAbsent: [nil].
d isNil ifTrue: [^ 'this session no longer holds the removed dictionary'].
(sl anySatisfy: [:each | each == d])
  ifTrue: [^ 'that dictionary is already on the symbol list'].
(sl anySatisfy: [:each | each name == d name])
  ifTrue: [^ 'the name ', d name asString, ' is already in use on the symbol list'].
pos := ${Math.max(1, Math.trunc(index) || 1)} min: sl size + 1.
[System myUserProfile insertDictionary: d at: pos. 'ok']
  on: Error
  do: [:ex | ex messageText ifNil: ['failed']]`);
  const answer = execute(code).trim();
  return answer === 'ok' ? null : answer;
}

/**
 * How many entries the dictionary holds, NOT counting the self-referential one.
 *
 * A SymbolDictionary has no name slot: its name is an entry it holds by identity
 * (`#Name -> theDict`), so a freshly created, genuinely empty dictionary reports a size of
 * ONE. Counting that as content would tell the user their new dictionary holds something.
 *
 * Answers 0 for a dictionary that is not on the symbol list — there is nothing to warn about
 * in either case.
 */
export function dictionaryEntryCount(execute: QueryExecutor, name: string): number {
  // `selfEntry`, not `self`: `self` is a reserved word and cannot be a temporary.
  const code = `| sl d selfEntry |
sl := System myUserProfile symbolList.
d := sl detect: [:each | each name == #'${escapeString(name)}'] ifNone: [nil].
d isNil ifTrue: [^ '0'].
selfEntry := (d keyAtValue: d ifAbsent: [nil]) isNil ifTrue: [0] ifFalse: [1].
(d size - selfEntry) printString`;
  const answer = Number(execute(code).trim());
  return Number.isFinite(answer) && answer > 0 ? answer : 0;
}

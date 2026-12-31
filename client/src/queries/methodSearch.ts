import { NbQueryExecutor, QueryExecutor } from './types';
import { classOrganizerExpr } from './classOrganizer';
import { classLookupExpr, escapeString, textExpression } from './util';

export interface MethodSearchResult {
  dictName: string;
  className: string;
  isMeta: boolean;
  selector: string;
  category: string;
  /** The method environment the row was FOUND in. A selector can be implemented in more
   *  than one environment on the same class, and those are different methods — so this is
   *  part of a row's identity (callers dedupe on it) and is what opens the right document.
   *  Without it a row found in environment 1 opens the environment-0 method, or nothing. */
  environmentId: number;
}

// Shared Smalltalk snippet: build classDict mapping classes to their first
// dictionary name, then serialize an array of GsNMethods (bound as `methods`
// before this snippet runs) as tab-separated lines. Exported because the
// safe-delete reference scans (refactoring/queries/) build the same rows from
// their own scan, and must agree with these searches on what a method row is.
/** The most rows any one query returns — for a query carrying several selectors, across the
 *  whole list, not per selector. The cap is server-side, so a caller that gets exactly this
 *  many cannot tell "there were exactly this many" from "there were thousands" — which is why
 *  anything reporting a COUNT to the user has to hedge at the cap rather than state it as
 *  fact. */
export const METHOD_SEARCH_RESULT_LIMIT = 500;

/** Drop the rows two scans both found. A method row is identified by class, side, selector
 *  AND environment: the same selector implemented on the same class in two environments is
 *  two different methods, so folding them together would under-report the results and leave
 *  one of them unreachable from the list.
 *
 *  Lives here, with the row type, because every caller that sweeps environments needs it —
 *  Senders, Implementors, hierarchy implementors, References, the method-source search and
 *  the safe-delete scans all build one list out of one query per environment, and each of
 *  them used to hand-roll the same fold on class/side/selector alone. */
export function dedupeMethodResults<T extends MethodSearchResult>(results: T[]): T[] {
  const seen = new Set<string>();
  return results.filter((r) => {
    const key = `${r.className}|${r.isMeta}|${r.selector}|${r.environmentId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Smalltalk that writes the first `rowLimit` of `methods` as rows for `parseMethodSearchResults`.
 *  `moreColumns` runs at the end of row `i` (method `each`) to write columns after the row's own. */
export function methodSerialization(
  envId: number,
  rowLimit = METHOD_SEARCH_RESULT_LIMIT,
  moreColumns = '',
): string {
  return `sl := System myUserProfile symbolList.
classDict := IdentityDictionary new.
sl do: [:dict | | dictName |
  dictName := dict name.
  dict keysAndValuesDo: [:k :v |
    "Only treat a dict as a class's home when it is stored under its own
     name. Otherwise an alias entry (e.g. Python's #object -> Object, which
     sorts before Globals) would mask the real home dictionary and break
     browser navigation, since the browser keys classes by their name."
    (v isBehavior and: [(classDict includesKey: v) not and: [k = v name asSymbol]])
      ifTrue: [classDict at: v put: dictName]]].
stream := WriteStream on: Unicode7 new.
limit := methods size min: ${rowLimit}.
1 to: limit do: [:i |
  | each cls baseClass |
  each := methods at: i.
  cls := each inClass.
  baseClass := cls theNonMetaClass.
  stream
    nextPutAll: (classDict at: baseClass ifAbsent: ['']); tab;
    nextPutAll: baseClass name; tab;
    nextPutAll: (cls isMeta ifTrue: ['1'] ifFalse: ['0']); tab;
    nextPutAll: each selector; tab;
    nextPutAll: ((cls categoryOfSelector: each selector environmentId: ${envId}) ifNil: ['']); tab;
    nextPutAll: '${envId}'.
  ${moreColumns}
  stream lf.
].
stream contents`;
}

/** Read the tab-separated rows `methodSerialization` writes. Exported alongside it,
 *  for the same reason. */
export function parseMethodSearchResults(raw: string): MethodSearchResult[] {
  const results: MethodSearchResult[] = [];
  for (const line of raw.split('\n')) {
    if (line.length === 0) continue;
    const parts = line.split('\t');
    if (parts.length < 5) continue;
    // The environment column is last and was added after the first four; tolerate its
    // absence rather than dropping a row, since a row with no environment is still a
    // usable result and environment 0 is what every pre-existing caller meant.
    const environmentId = Number(parts[5]);
    results.push({
      dictName: parts[0],
      className: parts[1],
      isMeta: parts[2] === '1',
      selector: parts[3],
      category: parts[4],
      environmentId: Number.isFinite(environmentId) ? environmentId : 0,
    });
  }
  return results;
}

/**
 * Smalltalk that narrows an already-found set of methods to those whose source
 * contains `term` starting at a WORD BOUNDARY — the character before the match is
 * neither alphanumeric nor `_`, or the match is at the very start.
 *
 * `ClassOrganizer>>substringSearch:ignoreCase:` is the only full-text scan the
 * engine offers and it matches anywhere, so the boundary test is a second pass
 * over what it found. It runs HERE rather than on the client because the rows
 * shipped back carry no source text to test — only class, selector, category and
 * environment — and because the `METHOD_SEARCH_RESULT_LIMIT` cut is server-side:
 * filtering first means the cap applies to boundary hits rather than truncating
 * the substring hits before the narrower ones are reached.
 *
 * Deliberately NOT the `isWordStart` rule that `omniMatch` uses for names, which
 * counts a camelCase hump as a word start. That would keep `doFooling` as a hit
 * for `foo`, which is precisely the mid-word noise this exists to remove. A name
 * is read as words; a method body is read as tokens.
 *
 * The needle is folded HERE, by GemStone, not by JavaScript. Folding the term with
 * `String.prototype.toLowerCase` and comparing it against a source folded with
 * `asLowercase` puts two different Unicode case-folding implementations on the two
 * sides of the same comparison; where they disagree (dotted/dotless I, ß) the
 * filter would silently drop methods `substringSearch:` had legitimately matched.
 * Both sides now fold the same way, so the only case rule in play is the stone's.
 *
 * `indexOfSubCollection:startingAt:` rather than `includesSubstring:`, which 3.6.2
 * does not implement. Generated source stays ASCII apart from the user's own term,
 * which `substringSearch:` already embeds (the ComStrmSetCursor note).
 */
/**
 * How a Source scan decides what counts as a hit. Named for what the SCAN does,
 * not for the chip that chooses it — GemStone Search owns the mapping from its
 * Fuzzy/Substring/Prefix chip onto these, and this module stays stone-facing.
 */
export type SourceScanMode = 'substring' | 'wordStart' | 'fuzzyToken';

/**
 * Smalltalk for a per-IDENTIFIER subsequence scan: a hit is a method with some
 * token whose characters contain the needle's in order (`ordcol` finds a mention
 * of `OrderedCollection`).
 *
 * Per token, not per method body, and that is the whole design. A subsequence
 * across a 370-character method matches very nearly anything, which is why the
 * naive reading of "fuzzy over source" is useless. Constraining it to a single
 * identifier makes it mean what the chip means everywhere else — fuzzy over a
 * NAME — applied to the names the body mentions.
 *
 * This one cannot ride on `substringSearch:` the way the other two modes do: a
 * subsequence is not a substring, so the engine scan would never surface the
 * methods this is meant to find (`oc` matches `OrderedCollection`, which contains
 * no literal "oc"). It therefore walks the symbol list itself. Measured at ~315ms
 * over a 16.5k-method image versus ~50ms for the engine scan — affordable only
 * because Source is `explicitOnly`, debounced, and gated behind
 * `methodMinQueryLength`, never part of the default fan-out.
 *
 * Both sides fold through `asLowercase` when case is ignored, so the only case
 * rule in play is the stone's. ASCII-only apart from the user's term.
 */
function fuzzyTokenScan(term: string, ignoreCase: boolean): string {
  // The NEEDLE is folded once — it is a handful of characters. The SOURCE is folded
  // one character at a time at the point of comparison, rather than `m sourceString
  // asLowercase`, which allocated a fresh lowercased copy of every method body in the
  // image inside a single doit. `classOrganizer.ts` documents that allocation shape
  // producing AlmostOutOfMemoryError (6022), after which every other operation in the
  // session reports a broken connection instead of its own error — a failure that
  // surfaces far from its cause. Per-character folding costs nothing and allocates
  // nothing.
  const foldNeedle = ignoreCase ? ' asLowercase' : '';
  const foldChar = ignoreCase ? 'ch asLowercase' : 'ch';
  return `needle := '${escapeString(term)}'${foldNeedle}.
methods := Array new.
needle isEmpty ifFalse: [
  | seen |
  seen := IdentitySet new.
  System myUserProfile symbolList do: [:d |
    d keysAndValuesDo: [:k :v |
      v isBehavior ifTrue: [seen add: v; add: v class]]].
  seen do: [:cls |
    [cls selectors do: [:sel |
      | m src ni matched |
      m := cls compiledMethodAt: sel otherwise: nil.
      m ifNotNil: [
        src := [m sourceString] on: Error do: [:e | ''].
        ni := 1.
        matched := false.
        1 to: src size do: [:i |
          matched ifFalse: [
            | ch |
            ch := src at: i.
            (ch isAlphaNumeric or: [ch = $_])
              ifTrue: [
                ${foldChar} = (needle at: ni) ifTrue: [
                  ni := ni + 1.
                  ni > needle size ifTrue: [matched := true]]]
              ifFalse: [ni := 1]]].
        matched ifTrue: [methods add: m]]]]
      on: Error do: [:e | nil]]].`;
}

function wordBoundaryFilter(term: string, ignoreCase: boolean): string {
  const fold = ignoreCase ? ' asLowercase' : '';
  return `needle := '${escapeString(term)}'${fold}.
methods := methods select: [:m |
  | src idx ok prev |
  src := [m sourceString${fold}] on: Error do: [:e | ''].
  ok := false.
  idx := src indexOfSubCollection: needle startingAt: 1.
  [ok not and: [idx > 0]] whileTrue: [
    prev := idx = 1 ifTrue: [nil] ifFalse: [src at: idx - 1].
    (prev isNil or: [(prev isAlphaNumeric or: [prev = $_]) not])
      ifTrue: [ok := true]
      ifFalse: [idx := src indexOfSubCollection: needle startingAt: idx + 1]].
  ok].`;
}

/**
 * Methods whose SOURCE matches `term`, under one of three scan modes.
 *
 * `substring` is the engine's own `ClassOrganizer>>substringSearch:ignoreCase:` —
 * the term anywhere in the body. `wordStart` runs that scan and then keeps only
 * the methods where the match begins a token. `fuzzyToken` cannot use the engine
 * scan at all (a subsequence is not a substring) and walks the symbol list itself.
 *
 * The modes exist because GemStone Search's match chip is a single global control,
 * and a scope that ignores it states something untrue. Its name-oriented meanings
 * do not transfer literally to a method body — "the target starts with the query"
 * is meaningless for 370 characters of source — so each is given the reading that
 * is useful there. GemStone Search owns that mapping; see `sourceProvider`.
 */
/**
 * A term fuzzy-token matching can actually answer: one identifier's worth of characters.
 *
 * The fuzzy scan advances its needle only while walking identifier characters and resets
 * at anything else, so a term carrying a `:`, a space or punctuation can never match ANY
 * method — `printOn:`, `at:put:` or a phrase like `no such element` come back silently
 * empty, where substring finds them. Silent is the worst shape: the reader concludes the
 * text is not in the image.
 *
 * Stripping the offending characters does not rescue it, because the SOURCE token is
 * broken at the colon too — `atput` cannot span `at:put:` any more than `at:put:` can.
 * The per-identifier reading simply does not apply to a term that is not an identifier,
 * so such a term runs as a substring instead. Fuzzy still means fuzzy everywhere it can.
 */
const IDENTIFIER_ONLY = /^[A-Za-z0-9_]+$/;

/** The scan a term will really run under, after the fallback above. Exported so the UI can
 *  say which mode answered rather than leaving a silently-downgraded search unexplained. */
export function effectiveScanMode(term: string, mode: SourceScanMode): SourceScanMode {
  return mode === 'fuzzyToken' && !IDENTIFIER_ONLY.test(term) ? 'substring' : mode;
}

/** searchMethodSourceAsync for a blocking executor: the standalone MCP server's (`mcp-server`). */
export function searchMethodSource(
  execute: QueryExecutor,
  term: string,
  ignoreCase: boolean,
  requestedMode: SourceScanMode = 'substring',
): MethodSearchResult[] {
  return parseMethodSearchResults(execute(methodSourceSearchCode(term, ignoreCase, requestedMode)));
}

export async function searchMethodSourceAsync(
  execute: NbQueryExecutor,
  term: string,
  ignoreCase: boolean,
  requestedMode: SourceScanMode = 'substring',
): Promise<MethodSearchResult[]> {
  return parseMethodSearchResults(
    await execute(methodSourceSearchCode(term, ignoreCase, requestedMode)),
  );
}

function methodSourceSearchCode(
  term: string,
  ignoreCase: boolean,
  requestedMode: SourceScanMode,
): string {
  const mode = effectiveScanMode(term, requestedMode);
  const needsNeedle = mode !== 'substring';
  const engineScan = `results := ${classOrganizerExpr(0)}
  substringSearch: '${escapeString(term)}' ignoreCase: ${ignoreCase}.
methods := results at: 1.`;
  const scan =
    mode === 'fuzzyToken'
      ? fuzzyTokenScan(term, ignoreCase)
      : mode === 'wordStart'
        ? `${engineScan}\n${wordBoundaryFilter(term, ignoreCase)}`
        : engineScan;

  return `| results methods stream limit classDict sl${needsNeedle ? ' needle' : ''} |
${scan}
${methodSerialization(0)}`;
}

// A list of selectors is answered in one round trip and one image walk (plus one for each
// optimized selector, see `sendersOfCode`), each method once however many of them it sends -- so
// removing several methods costs about what removing one does.
// `ClassOrganizer>>sendersOf:` walks every method on every call: on a 3.7.5 base image ten
// selectors took ~450ms that way, against ~65ms walked once (see `sendersOfCode`).
export function sendersOf(
  execute: QueryExecutor,
  selector: string | readonly string[],
  environmentId: number = 0,
): MethodSearchResult[] {
  return parseMethodSearchResults(execute(sendersOfCode(selector, environmentId)));
}

export async function sendersOfAsync(
  execute: NbQueryExecutor,
  selector: string | readonly string[],
  environmentId: number = 0,
): Promise<MethodSearchResult[]> {
  return parseMethodSearchResults(await execute(sendersOfCode(selector, environmentId)));
}

// The list walk mirrors `ClassOrganizer>>_sendersOf:in:includeOptimized:` so it answers the same
// methods. An optimized selector has no send to find, and `sendersOf:` answers it from literal
// references, so those still go to `sendersOf:` one by one. The selector pool is only a cheap
// pre-check: it can list a selector `sendersOf:` does not report (`not`, on 3.7.5), so a hit is
// confirmed with the same `_sourceOffsetOfFirstSendOf:` test `sendersOf:` uses. A method that
// needs recompiling has no pool (its debug info reads as nil, and `_selectorPool` then fails), so
// it gets that test for every wanted selector, which answers "not a sender" as `sendersOf:` does.
function sendersOfCode(selector: string | readonly string[], environmentId: number): string {
  const selectors = typeof selector === 'string' ? [selector] : selector;
  const symbols = selectors.map((s) => `#'${escapeString(s)}'`);
  const collect =
    symbols.length === 1
      ? `methods := (${classOrganizerExpr(environmentId)}
  sendersOf: ${symbols[0]}) at: 1.`
      : `organizer := ${classOrganizerExpr(environmentId)}.
optimized := IdentitySet withAll: GsNMethod optimizedSelectors.
wanted := IdentitySet new.
methods := IdentitySet new.
#(${symbols.join(' ')}) do: [:each |
  (optimized includes: each)
    ifTrue: [methods addAll: ((organizer sendersOf: each) at: 1)]
    ifFalse: [wanted add: each]].
wanted isEmpty ifFalse: [
  ${everyMethod(
    'organizer',
    environmentId,
    `| pool |
    pool := [m _selectorPool] on: MessageNotUnderstood do: [:e | e return: nil].
    ((pool ifNil: [wanted]) anySatisfy: [:s |
        (wanted includes: s) and: [(m _sourceOffsetOfFirstSendOf: s) notNil]])
      ifTrue: [methods add: m]`,
  )}].
methods := methods asArray.`;
  return `| organizer optimized wanted methods stream limit classDict sl |
${collect}
${methodSerialization(environmentId)}`;
}

/** Smalltalk running `body` once for each method `m` of every class the organizer holds, both
 *  sides, in one environment. `body` may open with its own temporaries. */
function everyMethod(organizer: string, environmentId: number, body: string): string {
  return `${organizer} classes do: [:eachClass |
  { eachClass. eachClass class } do: [:side |
    (side _fullMethodDictEnv: ${environmentId}) valuesDo: [:m | ${body}]]]`;
}

/** A sender, and where in its source it first sends the selector, as the editor counts: 0-based
 *  line and character. */
export interface SendSite extends MethodSearchResult {
  line: number;
  character: number;
}

/**
 * The senders of `selector`, each with where its first send sits. `sendersOf:` answers that
 * itself, as a 1-based offset into the source, which is turned into a line and character here
 * on the stone so no method's source has to come back. Columns are counted as the editor counts
 * them, in UTF-16 units, and a CR LF pair and a lone CR each end a line. For a selector the
 * compiler inlines (`ifTrue:`, `==`, `to:do:` …) `sendersOf:` gives no offsets at all, so the
 * source's first mention of the selector's first keyword stands in, which can be in a comment.
 * A method with neither is placed at its first line.
 */
export async function sendSitesOfAsync(
  execute: NbQueryExecutor,
  selector: string,
  environmentId: number,
): Promise<SendSite[]> {
  const keyword = selector.includes(':') ? selector.slice(0, selector.indexOf(':') + 1) : selector;
  const position = `src := each sourceString.
  at := i <= offsets size ifTrue: [offsets at: i].
  at ifNil: [at := src findString: '${escapeString(keyword)}' startingAt: 1].
  line := 0. col := 0. k := 1.
  [k < at] whileTrue: [
    ch := src at: k.
    (ch = Character lf or: [ch = Character cr])
      ifTrue: [
        (ch = Character cr and: [k + 1 < at and: [(src at: k + 1) = Character lf]])
          ifTrue: [k := k + 1].
        line := line + 1. col := 0]
      ifFalse: [col := col + (ch codePoint > 16rFFFF ifTrue: [2] ifFalse: [1])].
    k := k + 1].
  stream tab; nextPutAll: line printString; tab; nextPutAll: col printString.`;
  const raw =
    await execute(`| found methods offsets stream limit classDict sl src at line col k ch |
found := ${classOrganizerExpr(environmentId)} sendersOf: #'${escapeString(selector)}'.
methods := found at: 1.
offsets := found at: 2.
${methodSerialization(environmentId, METHOD_SEARCH_RESULT_LIMIT, position)}`);
  const count = (column: string | undefined) => {
    const n = Number(column);
    return Number.isFinite(n) ? n : 0;
  };
  const sites: SendSite[] = [];
  for (const row of raw.split('\n')) {
    const [result] = parseMethodSearchResults(row);
    const columns = row.split('\t');
    if (result) sites.push({ ...result, line: count(columns[6]), character: count(columns[7]) });
  }
  return sites;
}

export function implementorsOf(
  execute: QueryExecutor,
  selector: string,
  environmentId: number = 0,
): MethodSearchResult[] {
  const code = `| methods stream limit classDict sl |
methods := (${classOrganizerExpr(environmentId)}
  implementorsOf: #'${escapeString(selector)}') asArray.
${methodSerialization(environmentId)}`;

  return parseMethodSearchResults(execute(code));
}

// Implementations of `selector` in a class's hierarchy: the full superclass
// chain (direction 'up') or all subclasses (direction 'down'), on the
// instance or class side. One round trip; reuses the standard result format.
//
// The walk collects with `compiledMethodAt:environmentId:otherwise:`, not with
// `includesSelector:` plus a bare `compiledMethodAt:`: both of those answer for
// environment 0 whatever the caller asked for, so an implementor compiled only
// into a higher environment was invisible in either direction — while the caller
// still paid for one full walk per environment to re-collect the same
// environment-0 answer each time. Verified on a live 3.7.5 stone: for a method
// compiled only into environment 1, `includesSelector:` answers false and a bare
// `compiledMethodAt:` answers nil, while `environmentId: 1` answers the method —
// and this query returns it with the environment column set to 1. A unit test can
// only pin the spelling of that send, so the engine's half of it is guarded on a live
// stone by `methodSearch.integration.test.ts`, which implements one selector across
// three environments in a four-deep chain and walks it in both directions.
export function hierarchyImplementorsOf(
  execute: QueryExecutor,
  dictIndex: number,
  className: string,
  selector: string,
  isMeta: boolean,
  direction: 'up' | 'down',
  environmentId: number = 0,
): MethodSearchResult[] {
  const sel = escapeString(selector);
  const target = isMeta ? 'class class' : 'class';
  const collect =
    direction === 'up'
      ? `cur := (${target}) superclass.
[cur notNil] whileTrue: [
  m := cur compiledMethodAt: #'${sel}' environmentId: ${environmentId} otherwise: nil.
  m ifNotNil: [methods add: m].
  cur := cur superclass].`
      : `class allSubclasses do: [:sub | | tgt |
  tgt := ${isMeta ? 'sub class' : 'sub'}.
  m := tgt compiledMethodAt: #'${sel}' environmentId: ${environmentId} otherwise: nil.
  m ifNotNil: [methods add: m]].`;
  const code = `| class methods stream limit classDict sl cur m |
class := (System myUserProfile symbolList at: ${dictIndex}) at: #'${escapeString(className)}'.
methods := OrderedCollection new.
${collect}
methods := methods asArray.
${methodSerialization(environmentId)}`;

  return parseMethodSearchResults(execute(code));
}

// Every method that references the class bound to `className` in `dict` — resolved by
// OBJECT IDENTITY through the dictionary rather than by a bare name lookup, so a name
// shadowed in another dictionary still answers the references to the class the caller
// means. Compare referencesToObject, which takes the first binding of the name anywhere
// in the symbol list. A dictionary that does not bind the name answers nothing.
//
// The environment goes on the ORGANIZER, not just on the serialization: an
// organizer collects its classes under one environment, so a class
// referenced only from a method in another environment would come back unreferenced —
// and a safe delete would then report that nothing referenced it. Verified on a live
// stone: with the same method compiled into environments 0 and 1, the bare organizer
// answers only the environment-0 one and `environmentId: 1` answers only the other.
//
// The walk is the kernel's `referencesToObject:in:` with two costs taken out, which halves the
// scan: it sorts every class by name first, and its literal test
// (`GsNMethod>>_literalsIncludesValue:`, copied here) begins by searching the method's selector
// pool, which holds only Symbols and so never a class. Measured warm on a 3.7.5 base image, 55ms
// against 28ms with the same methods found; on 3.6.2, 39ms against 19ms. Leaving the pool out
// also spares a method that needs recompiling, whose `_selectorPool` fails (see `sendersOfCode`).
export async function referencesToClassInDictAsync(
  execute: NbQueryExecutor,
  className: string,
  dict?: number | string,
  environmentId: number = 0,
): Promise<MethodSearchResult[]> {
  const code = `| cls holds methods stream limit classDict sl |
cls := ${classLookupExpr(className, dict)}.
cls isNil ifTrue: [^ ''].
holds := nil.
holds := [:m | | first last blocksEnd k hit |
  hit := false.
  (first := m literalsOffset) ~~ 0 ifTrue: [
    blocksEnd := m _lastBlockLiteralOffset.
    last := blocksEnd - m _numBlockLiterals.
    k := first.
    [hit not and: [k <= last]] whileTrue: [| lit |
      lit := m at: k.
      hit := lit == cls
        or: [((lit isKindOf: SymbolAssociation) and: [lit _value == cls])
          or: [lit _isArray and: [lit includesIdentical: cls]]].
      k := k + 1].
    k := last + 1.
    [hit not and: [k <= blocksEnd]] whileTrue: [
      hit := holds value: (m at: k) method.
      k := k + 1]].
  hit].
methods := OrderedCollection new.
${everyMethod(classOrganizerExpr(environmentId), environmentId, '(holds value: m) ifTrue: [methods add: m]')}.
methods := methods asArray.
${methodSerialization(environmentId)}`;

  return parseMethodSearchResults(await execute(code));
}

// The environment goes on the ORGANIZER, not just on the serialization: an
// organizer gathers its classes under one environment, so a hardwired 0 here
// answered environment-0 references however high an environment the caller
// asked about.
//
// What that cost the callers sweeping 0..maxEnvironment was NOT repeated scanning —
// classOrganizerExpr caches per environment key, so every iteration of such a sweep asked
// for JasperClassOrganizer_0 and hit the cache after the first. It was the same
// environment-0 answer N times, each pass stamping it with a different environment, and
// dedupeMethodResults keys on the environment — so the rows did not fold together and the
// same method appeared once per environment, every copy above 0 opening nothing.
//
// Scoping the organizer is the only way to the right answer, but it is a cost, not a
// saving: a sweep now builds and RETAINS maxEnvironment + 1 organizers in SessionTemps,
// which is the allocation shape classOrganizer.ts documents as able to reach
// AlmostOutOfMemoryError and take the gem with it.
//
// Compare referencesToClassInDictAsync, which resolves the class by identity through
// a named dictionary rather than taking the first binding of the name anywhere
// in the symbol list — and which guards its lookup, as this one now does. An unbound
// name answers nil, and `referencesToObject: nil` is a real question with a useless
// answer; the MCP find_references_to tool takes its name from a model, where an
// invented global is entirely likely.
export function referencesToObject(
  execute: QueryExecutor,
  objectName: string,
  environmentId: number = 0,
): MethodSearchResult[] {
  const code = `| obj methods stream limit classDict sl |
obj := System myUserProfile symbolList objectNamed: #'${escapeString(objectName)}'.
obj isNil ifTrue: [^ ''].
methods := (${classOrganizerExpr(environmentId)} referencesToObject: obj) asArray.
${methodSerialization(environmentId)}`;

  return parseMethodSearchResults(execute(code));
}

// Methods that use a symbol as a DATA literal, NOT as a message send. `referencesToLiteral:` finds
// both — a selector send puts the symbol in the literal frame too — so it can't be used alone. The
// obvious "subtract the senders" (`reject: [:m | (sendersOf: symLit) includes: m]`) is unsound:
// `sendersOf:` under-reports for some selectors (notably `#not`, where it returns 0 while
// referencesToLiteral returns hundreds), so on those stones NOTHING is subtracted and every method
// that merely SENDS the selector leaks in as a bogus hit whose source never contains the symbol
// (GemStone Search triage #9). Instead we mirror the string-literal branch: a fast source-substring
// pre-filter (`substringSearch:` for the literal's textual form `#...`) intersected with the
// literal-frame membership. A send like `x not` has source `not`, not `#not`, so it fails the
// substring filter; a real literal `#not` passes both. `symbolExpr` is a raw, compilable `#...`
// expression (evaluated on the server); `needle` is that same text matched literally in source.
//
// What that costs — the gate is textual, so a genuine literal use whose SOURCE doesn't spell `#not`
// is missed even though the symbol really is in the literal frame:
//   - inside a literal array — `#(not size)`, `#(at:put: foo)`: real symbols, but no `#` per element
//   - an equivalent different spelling — a search for `#not` won't find a method that wrote `#'not'`
// Accepted deliberately (reviewed on PR #443): both are rare next to the bogus every-sender flood the
// old query produced. If you are chasing a "missing" literal hit, this filter is the reason.
//
// Both organizers take `environmentId`, like referencesToObject: an organizer collects its classes
// under one environment, so a hardwired 0 would have answered for environment 0 while
// methodSerialization stamped every row with the environment that was asked for. Verified on a live
// 3.7.5 stone: a method compiled into environment 1 whose source holds `#sym` and `'text'` is found
// by both queries at `environmentId: 1` and by neither at 0.
export async function literalSymbolReferencesAsync(
  execute: NbQueryExecutor,
  symbolExpr: string,
  environmentId: number = 0,
): Promise<MethodSearchResult[]> {
  return parseMethodSearchResults(await execute(literalSymbolCode(symbolExpr, environmentId)));
}

function literalSymbolCode(symbolExpr: string, environmentId: number): string {
  const needle = escapeString(symbolExpr);
  return `| symLit lit candidates methods stream limit classDict sl |
symLit := ${symbolExpr}.
lit := (${classOrganizerExpr(environmentId)} referencesToLiteral: symLit) at: 1.
candidates := (${classOrganizerExpr(environmentId)} substringSearch: '${needle}' ignoreCase: false) at: 1.
methods := candidates select: [:m | lit includes: m].
${methodSerialization(environmentId)}`;
}

// Methods that contain the text as an actual STRING LITERAL (not merely somewhere in source — a
// comment, a selector, a #symbol). We take the source-substring candidates (fast, indexed) and keep
// only those whose literal frame holds a matching String (excluding Symbols). `text` is the raw
// content (already unquoted by the caller).
//
// The organizer takes `environmentId` for the reason given on literalSymbolReferencesAsync.
export async function stringLiteralReferencesAsync(
  execute: NbQueryExecutor,
  text: string,
  ignoreCase: boolean,
  environmentId: number = 0,
): Promise<MethodSearchResult[]> {
  return parseMethodSearchResults(
    await execute(stringLiteralCode(text, ignoreCase, environmentId)),
  );
}

function stringLiteralCode(text: string, ignoreCase: boolean, environmentId: number): string {
  // Built by textExpression, so non-ASCII text never reaches the source: GemStone 3.6.x can't
  // compile it. Source spells an apostrophe inside a string literal as two, so the pre-filter
  // looks for that.
  const searched = textExpression(text);
  const asWrittenInSource = textExpression(escapeString(text));
  // substringSearch is only a fast candidate pre-filter (methods whose source text contains the
  // characters); the literal-frame test is EXACT so `'name'` finds methods that use the literal
  // 'name' itself — not every string that merely CONTAINS "name" (className, filename, rename…),
  // which flooded the results and left nothing for the preview highlight to match.
  // An ASCII literal in a doit is Unicode7 on some stones; `asString` on both sides of the compare
  // keeps a plain String from meeting a Unicode one (error 2718).
  return `| ic needle candidates methods stream limit classDict sl |
ic := ${ignoreCase}.
needle := (ic ifTrue: [${searched} asLowercase] ifFalse: [${searched}]) asString.
candidates := (${classOrganizerExpr(environmentId)} substringSearch: ${asWrittenInSource} ignoreCase: ic) at: 1.
methods := candidates select: [:m |
  (m literals detect: [:l |
    (l isKindOf: String) and: [l isSymbol not and: [
      (ic ifTrue: [l asString asLowercase] ifFalse: [l asString]) = needle]]]
    ifNone: [nil]) notNil].
${methodSerialization(environmentId)}`;
}

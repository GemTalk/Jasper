export function escapeString(s: string): string {
  return s.replace(/'/g, "''");
}

export function isAscii(text: string): boolean {
  return /^\p{ASCII}*$/u.test(text);
}

/**
 * `text` as a Smalltalk expression answering a string, for source that has to
 * stay ASCII.
 *
 * Non-ASCII text is spelled out as code points: as a literal, `name = 'café'`
 * broke the 3.6.x compiler on the WHOLE doit ("ComStrmSetCursor: new cursor
 * out of range"). That builds a String, DoubleByteString or QuadByteString,
 * whichever the widest character needs, never Unicode: source compiled from a
 * Unicode string makes every literal in it Unicode, and comparing one with a
 * String raises error 2718: "Unicode argument disallowed in String comparison",
 * or "String argument disallowed in Unicode comparison" when the receiver is
 * the Unicode one. ASCII text stays a literal, the class a workspace gives it:
 * Unicode7 on 3.6.x and 3.7.2 (see the Unicode7 gotcha below).
 */
export function textExpression(text: string): string {
  if (isAscii(text)) return `'${escapeString(text)}'`;
  const codePoints = [...text].map((c) => c.codePointAt(0) as number);
  return `(String withAll: (#(${codePoints.join(' ')}) collect: [:c | Character codePoint: c]))`;
}

/**
 * Smalltalk answering the Symbol `name`: `#name` for an identifier, `#'any text'`
 * for other ASCII, and for anything else one built by {@link textExpression},
 * since the 3.6.x compiler refuses non-ASCII source.
 */
export function symbolExpression(name: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return `#${name}`;
  const text = textExpression(name);
  return text.startsWith("'") ? `#${text}` : `(${text} asSymbol)`;
}

// The GemStone binary-selector characters, the same set as the server lexer's
// `SELECTOR_CHARS` (`server/src/lexer/lexer.ts`). The client can't import it, as
// the two are separate workspaces; isValidSelector.test.ts checks they agree.
const BINARY_SELECTOR_RE = /^[-+*/\\~<>=&|@%,?!]+$/;

/** True if the selector is a binary selector (one or more binary characters). */
export function isBinarySelector(selector: string): boolean {
  return BINARY_SELECTOR_RE.test(selector);
}

// A selector that is safe to interpolate into a doit as `#'...'`: a unary or
// keyword selector, or a binary one. None of these can hold a quote, the only
// character that ends the literal. `escapeString` doubles the quotes in a
// literal but cannot make an arbitrary string a selector, so every caller that
// builds a `#'...'` from a name it did not itself choose tests it here first and
// refuses rather than compiling it. Shared by both inspectors' queries: it is
// one guard against selector injection, so it gets one definition — patched in
// two places is patched in neither.
const UNARY_OR_KEYWORD_SELECTOR = /^[a-zA-Z_][a-zA-Z0-9_]*:?$|^([a-zA-Z_][a-zA-Z0-9_]*:)+$/;

export function isValidSelector(selector: string): boolean {
  return UNARY_OR_KEYWORD_SELECTOR.test(selector) || isBinarySelector(selector);
}

// Unicode7 gotcha for generated Smalltalk (GemStone 3.6.x). Every string literal inside a
// GCI-executed doit compiles to Unicode7, and comparing an image-derived value against one
// misbehaves: `Symbol = 'lit'` silently answers false, and `String = 'lit'` raises ArgumentError
// 2718 — so class/method/dictionary sync and export failed outright on 3.6.x clients (issues #399,
// #400). The safe idiom is to compare interned Symbols: `someName asSymbol == #Lit`. When the
// image value may be nil (e.g. an unnamed SymbolDictionary — `SymbolDictionary new name` is nil),
// go through asString first: `name asString asSymbol == #Lit`, so nil answers #nil instead of a
// `nil asSymbol` doesNotUnderstand. Never write a plain `= 'literal'` against an image-derived
// value in a doit. It isn't only 3.6.x: a 3.7.2 doit compiles its literals to Unicode7 too and
// raises the same 2718, so don't count on a 3.7.x stone to tolerate a reverted idiom.

// A Smalltalk expression for the class (or its metaclass) that receives a
// method-level operation. `dict` (a 1-based SymbolList index, or a name) scopes
// the resolution to a specific dictionary so the same key in two dictionaries
// resolves to the intended class; without it, the bare class name is resolved as
// a global (first match in the symbol list).
export function receiver(className: string, isMeta: boolean, dict?: number | string): string {
  const base = dict === undefined ? className : `(${classLookupExpr(className, dict)})`;
  return isMeta ? `${base} class` : base;
}

export function splitLines(result: string): string[] {
  return result.split('\n').filter((s) => s.length > 0);
}

export function compiledMethodExpr(
  className: string,
  isMeta: boolean,
  selector: string,
  environmentId: number,
  dict?: number | string,
): string {
  return `(${receiver(className, isMeta, dict)} compiledMethodAt: #'${escapeString(selector)}' environmentId: ${environmentId})`;
}

// A Smalltalk expression resolving the SymbolDictionary identified by `dict` — a
// 1-based SymbolList index (unambiguous) or a name (first match). Evaluates to the
// dictionary, or **nil** when there is no such dictionary (an out-of-range index or
// an unbound name) — both branches are uniformly nil-on-absent, so callers just
// `ifNil:` to handle the missing case with a clean refusal string.
//
// Why the numeric branch answers nil rather than letting the raw `at:` raise: a
// numeric index does come from Jasper's own tree (a live SymbolList position), so
// out-of-range only happens when that tree has gone stale — a dictionary earlier in
// the list was removed and this node hasn't refreshed yet. Letting `at:` raise there
// doesn't produce a tidy "programming error" — it unwinds the doit before the caller's
// `ifNil:` guard, and executeFetchString rethrows the raw GemStone index-out-of-range
// as a walkback notification. Answering nil instead lets the caller show its clean
// refusal (and a refresh recovers). The one cost: a stale index resolves as an *empty*
// dictionary in the read queries (getClassNames et al. answer '' on nil), which looks
// like a dictionary that legitimately has no classes — also self-correcting on refresh.
// classLookupExpr (below) shares this preference for a clean answer over a walkback but
// deliberately lands the opposite way on its numeric branch — see its NB for why.
//
// This is the ONE place that knows how to resolve a dictionary within the symbol
// list — do not hand-roll `System myUserProfile symbolList at:/objectNamed:` for a
// caller-supplied dict elsewhere (see the duplication guard test). To resolve a CLASS
// within a dictionary, use classLookupExpr instead.
export function dictLookupExpr(dict: number | string): string {
  return typeof dict === 'number'
    ? `System myUserProfile symbolList at: ${dict} ifAbsent: [nil]`
    : `System myUserProfile symbolList objectNamed: #'${escapeString(dict)}'`;
}

// Compose a Smalltalk expression that resolves a class by name, optionally
// scoped to a specific dictionary (by 1-based index or by name). Evaluates to
// the class OOP, or nil if not found. Callers should `ifNil:` to handle the
// missing case.
//
// Why "optionally scoped": a user's symbolList is an ordered list of
// SymbolDictionaries; `objectNamed:` returns the first match and shadows
// later entries with the same name. When a caller knows which dictionary it
// wants (e.g. Jasper's class browser walking a tree), dict-scoped lookup
// hits the specific class even when shadowed.
export function classLookupExpr(className: string, dict?: number | string): string {
  const esc = escapeString(className);
  if (dict === undefined) {
    return `System myUserProfile symbolList objectNamed: #'${esc}'`;
  }
  // Prefer a 1-based SymbolList index (unambiguous — two dictionaries can share a
  // name). A number scopes to exactly that dictionary; a name is a best-effort
  // fallback for callers that only have a name (e.g. some MCP tools).
  //
  // NB: unlike dictLookupExpr (above), the index branch here does NOT `ifAbsent:` the
  // outer `at:` — an out-of-range dictionary index raises rather than answering nil.
  // Both helpers prefer a clean answer over a raw walkback; they diverge only because
  // guarding is cheap for one and awkward for the other. dictLookupExpr returns the
  // dictionary directly, so `at: N ifAbsent: [nil]` is a trivial nil-on-absent. Here the
  // outer `at:` is the RECEIVER of a further `at: #'class' ifAbsent:`, so nil-guarding it
  // would mean wrapping the whole thing in `ifNotNil:` (else `nil at:ifAbsent:` DNUs) —
  // structure the string branch below already has to carry, but the index branch would
  // otherwise not. We accept the raise on the index branch because out-of-range there is
  // the same rare stale-tree race dictLookupExpr describes (a live SymbolList position
  // whose tree hasn't refreshed), recoverable by a refresh — not worth the extra wrap on
  // the common path. The name branch DOES guard, because a name genuinely may not resolve.
  // The inner `at: #'class' ifAbsent: [nil]` still returns nil when the dictionary exists
  // but the class isn't in it.
  if (typeof dict === 'number') {
    return `(System myUserProfile symbolList at: ${dict}) at: #'${esc}' ifAbsent: [nil]`;
  }
  return `(System myUserProfile symbolList objectNamed: #'${escapeString(dict)}') ifNotNil: [:d | d at: #'${esc}' ifAbsent: [nil]]`;
}

// Smalltalk statements that bind `cls` to the dictionary-scoped class and raise
// a clear "not found" error if it's absent — the resolve-or-raise preamble
// shared by the SUnit run/discover queries. The caller must declare `cls` in
// its temps and use it afterward; the `^Error signal:` short-circuits the doit
// when the class can't be resolved (so the tool surfaces a clean error rather
// than sending messages to nil).
export function classLookupOrRaiseExpr(className: string, dictName?: string): string {
  const esc = escapeString(className);
  const where = dictName ? ` in dictionary ${escapeString(dictName)}` : '';
  return `cls := ${classLookupExpr(className, dictName)}.
cls isNil ifTrue: [^Error signal: 'Test class ${esc}${where} not found'].`;
}

/** A Smalltalk EXPRESSION evaluating to the 1-based SymbolList index that binds the
 *  class object held in temp `classVar` BY IDENTITY, or 0 when no dictionary binds it
 *  under its own name. `classVar` names a Smalltalk temp the caller has already set to
 *  the class. This is the single home for "which SymbolList slot holds THIS class
 *  object" — resolveClassReference, getDefiningClassOf{Inst,Class}Var, and
 *  classDefiningDictionaryName all resolve it, and a change to the identity idiom (the
 *  `at:ifAbsent:` / `==` shape, or the Unicode-safe `name asSymbol` comparison) should
 *  land here once rather than in each. Compared by identity (`==`) so a name shadowed
 *  across dictionaries resolves to the slot holding THIS class, not a same-named one. */
export function symbolListIndexOfClassExpr(classVar: string): string {
  return `([:sl | | idx |
    idx := 0.
    1 to: sl size do: [:i |
      (idx = 0 and: [((sl at: i) at: ${classVar} name asSymbol ifAbsent: [nil]) == ${classVar}])
        ifTrue: [idx := i]].
    idx] value: System myUserProfile symbolList)`;
}

/** A Smalltalk EXPRESSION evaluating to the NAME of the dictionary that is the home of
 *  the class object held in temp `classVar` — the SymbolList slot binding it under its
 *  own name — or '' when no dictionary does (the class isn't in the user's symbol list)
 *  or when that dictionary is unnamed. `classVar` must already be the non-meta class.
 *
 *  The single home for "which dictionary owns THIS class, by name": a class rename's
 *  scope, the debugger's Browse and its frame source URIs, the new-method URI behind a
 *  doesNotUnderstand:, and both inspectors' Browse Class all ask it, and each needs the
 *  same answer — a `gemstone://` URI or a browser navigation built on a dictionary that
 *  merely references the class lands somewhere the user didn't ask for.
 *  Resolves through {@link symbolListIndexOfClassExpr}, so the identity idiom itself
 *  stays in one place too.
 *
 *  NOT `dictionariesAndSymbolsOf:`, which answers EVERY binding — alias entries
 *  included (Python's `#object -> Object` sorts before Globals), so its first pair can
 *  name a dictionary that only references the class — and whose `first first` raises
 *  when nothing binds it at all. */
export function homeDictionaryNameExpr(classVar: string): string {
  // `slot`, not `idx`: the nested expression declares an `idx` block temp of its
  // own, and GemStone refuses a name redefined in an enclosing scope.
  return `([:symList | | slot |
    slot := ${symbolListIndexOfClassExpr(classVar)}.
    slot = 0 ifTrue: [''] ifFalse: [((symList at: slot) name ifNil: ['']) asString]]
      value: System myUserProfile symbolList)`;
}

/** A Smalltalk EXPRESSION evaluating to a one-argument block that answers the name of the
 *  dictionary at a 1-based index of the symbol list `symbolListExpr` evaluates to (taken once),
 *  or '' for an unnamed one. Each dictionary is named on first use and remembered.
 *
 *  For a query that names a dictionary per class or per row: `aSymbolDictionary name` searches
 *  the whole dictionary for itself, so asking it once per class takes time growing with the
 *  square of the dictionary's size. Ask once per dictionary, through this or a temp set outside
 *  the dictionary's own `keysAndValuesDo:`. Naming only on first use matters too: naming every
 *  dictionary up front reads ones no row needs, and one the user may not read fails the query. */
export function dictionaryNameAtExpr(symbolListExpr: string): string {
  return `([:nameList | | nameCache |
    nameCache := Array new: nameList size.
    [:nameSlot | (nameCache at: nameSlot) ifNil: [
      nameCache at: nameSlot put: (((nameList at: nameSlot) name ifNil: ['']) asString)]]]
      value: ${symbolListExpr})`;
}

/**
 * The `inDictionary:` / `classDictName:` argument for a dictionary-scoped engine call.
 *
 * A 1-based SymbolList index goes in bare, a name goes in quoted and escaped, and `undefined`
 * becomes `nil`. The index is canonical for Jasper: two dictionaries can share a NAME, so a name
 * cannot be relied on to pick one.
 *
 * Sending `nil` is not the same as omitting the scope — it asks the engine to take whichever
 * class of that name the symbol list reaches first, which for a shadowed name is a class the
 * user did not choose (#396). Only a caller that genuinely has no dictionary should reach it.
 *
 * One function, not one per query file: each copy was a separate chance for a mutation to drop
 * the scope or the escaping unnoticed.
 */
export function dictionaryArgExpr(dict: number | string | undefined): string {
  if (dict === undefined) return 'nil';
  if (typeof dict !== 'number') return `'${escapeString(dict)}'`;
  // `String(NaN)` is 'NaN' and `String(Infinity)` is 'Infinity' -- neither is a Smalltalk
  // literal, so the whole doit fails to compile and the caller sees a compile error instead of
  // its refactoring. 1.5 compiles and then indexes nothing. A scope that cannot be expressed is
  // a scope the engine must decline over, not fall back from, so it goes as an out-of-range
  // index rather than as nil.
  return Number.isInteger(dict) ? String(dict) : '-1';
}

import { describe, it, expect, vi } from 'vitest';
import { NbQueryExecutor, QueryExecutor } from '../types';
import {
  searchMethodSourceAsync,
  sendersOf,
  sendersOfAsync,
  sendSitesOfAsync,
  implementorsOf,
  referencesToObject,
  referencesToClassInDictAsync,
  literalSymbolReferencesAsync,
  stringLiteralReferencesAsync,
  hierarchyImplementorsOf,
  dedupeMethodResults,
  effectiveScanMode,
  searchMethodSource,
  type MethodSearchResult,
} from '../methodSearch';
import { getClassHierarchy } from '../getClassHierarchy';
import { getSiblingClassNames } from '../../refactoring/queries/getSiblingClassNames';
import { getClassDescendantNames } from '../../refactoring/queries/getClassDescendantNames';

const row = 'Globals\tArray\t0\tsize\taccessing\n';

/**
 * GemStone Search's Prefix chip, over method source. "The target starts with the
 * query" has no useful meaning for a whole method body, so Prefix narrows to
 * matches that START A TOKEN — the fix for `foo` returning `barfoo` and
 * `doFooling`. The narrowing is Smalltalk because the rows carry no source text
 * to test on the client, and because the result cap is server-side.
 */
/**
 * Fuzzy over Source is per-identifier, so a term that cannot BE an identifier has no
 * reading there — and the scan does not degrade gracefully, it matches nothing at all,
 * silently. These pin the fallback that keeps such a term answerable.
 */
describe('fuzzy Source falls back for terms that cannot be identifiers', () => {
  const codeFor = (term: string, mode: Parameters<typeof searchMethodSourceAsync>[3]): string => {
    const execute = vi.fn<NbQueryExecutor>(async () => '');
    // The query is sent before the search's first await, so its code is already recorded.
    void searchMethodSourceAsync(execute, term, true, mode);
    return execute.mock.calls[0][0];
  };

  it('keeps fuzzy for a plain identifier', () => {
    expect(effectiveScanMode('ordcol', 'fuzzyToken')).toBe('fuzzyToken');
    expect(effectiveScanMode('order_col9', 'fuzzyToken')).toBe('fuzzyToken');
    expect(codeFor('ordcol', 'fuzzyToken')).toContain('isAlphaNumeric');
  });

  it.each([
    ['a keyword selector', 'at:put:'],
    ['a unary selector with a colon', 'printOn:'],
    ['a phrase', 'no such element'],
    ['punctuation', 'foo-bar'],
  ])('runs %s as substring instead of matching nothing', (_label, term) => {
    expect(effectiveScanMode(term, 'fuzzyToken')).toBe('substring');
    const code = codeFor(term, 'fuzzyToken');
    // The engine's substring scan, not the per-identifier walk.
    expect(code).toContain('substringSearch:');
    expect(code).not.toContain('isAlphaNumeric');
  });

  it('leaves the other two chip positions alone', () => {
    expect(effectiveScanMode('at:put:', 'substring')).toBe('substring');
    expect(effectiveScanMode('at:put:', 'wordStart')).toBe('wordStart');
  });
});

/**
 * A lowercased copy of every method body in the image, built inside one doit, is the
 * allocation shape classOrganizer.ts records as producing AlmostOutOfMemoryError (6022).
 * The needle is folded once; the source is folded one character at a time.
 */
describe('fuzzy Source folds case without copying method bodies', () => {
  const codeFor = (ignoreCase: boolean): string => {
    const execute = vi.fn<NbQueryExecutor>(async () => '');
    // The query is sent before the search's first await, so its code is already recorded.
    void searchMethodSourceAsync(execute, 'ordcol', ignoreCase, 'fuzzyToken');
    return execute.mock.calls[0][0];
  };

  it('never lowercases the whole source', () => {
    const code = codeFor(true);
    expect(code).toContain('m sourceString]');
    expect(code).not.toContain('m sourceString asLowercase');
  });

  it('folds the needle once and each source character at comparison', () => {
    const code = codeFor(true);
    expect(code).toContain("needle := 'ordcol' asLowercase");
    expect(code).toContain('ch asLowercase = (needle at: ni)');
  });

  it('folds nothing when the search is case-sensitive', () => {
    const code = codeFor(false);
    expect(code).not.toContain('asLowercase');
    expect(code).toContain('ch = (needle at: ni)');
  });
});

describe('Source search word-boundary narrowing', () => {
  const codeFor = (term: string, ignoreCase: boolean, narrowed: boolean): string => {
    const execute = vi.fn<NbQueryExecutor>(async () => '');
    // The query is sent before the search's first await, so its code is already recorded.
    void searchMethodSourceAsync(execute, term, ignoreCase, narrowed ? 'wordStart' : 'substring');
    return execute.mock.calls[0][0];
  };

  it('adds no filter by default, so Substring and Fuzzy scan as before', () => {
    const code = codeFor('foo', true, false);
    expect(code).toContain("substringSearch: 'foo'");
    expect(code).not.toContain('indexOfSubCollection');
    expect(code).not.toContain('select:');
  });

  it('filters on the character before the match when asked', () => {
    const code = codeFor('foo', true, true);
    expect(code).toContain("substringSearch: 'foo'");
    expect(code).toContain('methods := methods select:');
    // A word character before the match disqualifies it; anything else starts a token.
    expect(code).toContain('prev isAlphaNumeric');
    expect(code).toContain('prev = $_');
  });

  // The camelCase hump that `omniMatch.isWordStart` counts as a word start is
  // deliberately NOT honoured here: it would keep `doFooling` as a hit for `foo`.
  it('tests only the preceding character, not a camelCase hump', () => {
    expect(codeFor('foo', true, true)).not.toContain('isUppercase');
  });

  /**
   * Both sides of the comparison are folded by the STONE. Folding the needle with
   * JavaScript's `toLowerCase` and the source with `asLowercase` would put two
   * different Unicode case-folding implementations either side of the same test,
   * and where they disagree the filter drops methods the scan legitimately matched.
   */
  it('folds the needle in Smalltalk, not in JavaScript, when case is ignored', () => {
    const code = codeFor('Foo', true, true);

    // The term reaches the stone as typed, and is folded there.
    expect(code).toContain("needle := 'Foo' asLowercase");
    expect(code).toContain('m sourceString asLowercase');
    // A JS-folded needle would have been embedded already lowercased.
    expect(code).not.toContain("needle := 'foo'");
  });

  it('compares as typed when case is significant', () => {
    const code = codeFor('Foo', false, true);
    expect(code).toContain("needle := 'Foo'");
    expect(code).not.toContain('asLowercase');
  });

  // Bound once rather than inlined at both search sites, so the two can never drift.
  it('binds the needle once and reuses it', () => {
    const code = codeFor('Foo', true, true);
    expect(code.match(/indexOfSubCollection: needle/g)).toHaveLength(2);
    expect(code.match(/needle :=/g)).toHaveLength(1);
    expect(code).toContain('classDict sl needle |');
  });

  // The temp is only declared when the filter is actually emitted.
  it('does not declare the needle when not narrowing', () => {
    expect(codeFor('Foo', true, false)).not.toContain('needle');
  });

  // The filter runs before methodSerialization, so METHOD_SEARCH_RESULT_LIMIT caps
  // boundary hits rather than truncating substring hits before they are reached.
  it('narrows before the result cap is applied', () => {
    const code = codeFor('foo', true, true);
    expect(code.indexOf('methods := methods select:')).toBeLessThan(code.indexOf('limit :='));
  });

  it('escapes a term carrying a quote', () => {
    expect(codeFor("it's", true, true)).toContain("needle := 'it''s'");
  });

  // 3.6.2 does not implement includesSubstring:, and non-ASCII in generated source
  // trips ComStrmSetCursor.
  it('stays on 3.6.2-safe, ASCII-only primitives', () => {
    const code = codeFor('foo', true, true);
    expect(code).not.toContain('includesSubstring:');
    expect([...code].every((ch) => ch.charCodeAt(0) < 128)).toBe(true);
  });
});

describe('environment on a result row', () => {
  it('reads the environment column when the scan reports one', async () => {
    const results = await searchMethodSourceAsync(
      vi.fn<NbQueryExecutor>(async () => 'Globals\tArray\t0\tsize\taccessing\t3\n'),
      'size',
      true,
    );

    expect(results[0].environmentId).toBe(3);
  });

  it('falls back to environment 0 rather than dropping a row that has no column', async () => {
    const results = await searchMethodSourceAsync(
      vi.fn<NbQueryExecutor>(async () => 'Globals\tArray\t0\tsize\taccessing\n'),
      'size',
      true,
    );

    expect(results).toHaveLength(1);
    expect(results[0].environmentId).toBe(0);
  });

  it('serializes the environment it was asked for', () => {
    const execute = vi.fn<QueryExecutor>(() => '');

    sendersOf(execute, 'size', 2);

    expect(execute.mock.calls[0][0]).toContain("nextPutAll: '2'");
  });
});

describe('methodSearch shared parser', () => {
  it('parses tab-separated rows into MethodSearchResult', async () => {
    const results = await searchMethodSourceAsync(
      vi.fn<NbQueryExecutor>(async () => row),
      'size',
      true,
    );
    expect(results).toEqual([
      {
        dictName: 'Globals',
        className: 'Array',
        isMeta: false,
        selector: 'size',
        category: 'accessing',
        environmentId: 0,
      },
    ]);
  });

  it('returns [] for empty output', () => {
    expect(
      sendersOf(
        vi.fn<QueryExecutor>(() => ''),
        'nope',
      ),
    ).toEqual([]);
  });

  it('maps isMeta=true when the third column is "1"', () => {
    const raw = 'Globals\tArray\t1\tnew\tinstance creation\n';
    const results = implementorsOf(
      vi.fn<QueryExecutor>(() => raw),
      'new',
    );
    expect(results[0].isMeta).toBe(true);
  });
});

describe('searching method source', () => {
  it('passes ignoreCase flag and escaped term to Smalltalk', async () => {
    const execute = vi.fn<NbQueryExecutor>(async () => '');
    await searchMethodSourceAsync(execute, "foo's", false);
    const code = execute.mock.calls[0][0];
    expect(code).toContain("substringSearch: 'foo''s' ignoreCase: false");
  });
});

describe('sendersOf', () => {
  it('uses sendersOf: and "at: 1" to unwrap the result array', () => {
    const execute = vi.fn<QueryExecutor>(() => '');
    sendersOf(execute, 'size');
    const code = execute.mock.calls[0][0];
    expect(code).toContain("sendersOf: #'size'");
    expect(code).toMatch(/sendersOf: #'size'\) at: 1/s);
  });

  it('answers a list of selectors in one query, each method once', () => {
    const execute = vi.fn<QueryExecutor>(() => '');
    sendersOf(execute, ['at:', "it's"]);
    expect(execute).toHaveBeenCalledTimes(1);
    const code = execute.mock.calls[0][0];
    expect(code).toContain("#(#'at:' #'it''s') do:");
    expect(code).toContain('methods := IdentitySet new');
  });

  it('walks the method dictionaries once for a list of selectors, not once per selector', () => {
    const execute = vi.fn<QueryExecutor>(() => '');
    sendersOf(execute, ['at:', 'size', 'printOn:']);
    const code = execute.mock.calls[0][0];
    expect(code.match(/_fullMethodDictEnv:/g)).toHaveLength(1);
    // Only an optimized selector, which has no send to find, still goes to `sendersOf:`.
    expect(code).toMatch(
      /\(optimized includes: each\)\s*ifTrue: \[methods addAll: \(\(organizer sendersOf: each\) at: 1\)\]/,
    );
  });

  // A method that needs recompiling answers no selector pool (`_debugInfoAccess:` gives nil), so
  // the pre-check cannot be used on it. `sendersOf:` counts such a method as not a sender; the
  // list walk must do the same rather than fail the whole scan.
  it('tests a method whose sent selectors cannot be read the way sendersOf: does, not by failing', () => {
    const execute = vi.fn<QueryExecutor>(() => '');
    sendersOf(execute, ['at:', 'size']);
    const code = execute.mock.calls[0][0];
    expect(code).toMatch(
      /\[m _selectorPool\] on: MessageNotUnderstood do: \[:e \| e return: nil\]/,
    );
    expect(code).toMatch(/\(pool ifNil: \[wanted\]\) anySatisfy:/);
  });

  it('propagates environmentId to both the query and the serialization', () => {
    const execute = vi.fn<QueryExecutor>(() => '');
    sendersOf(execute, 'x', 3);
    const code = execute.mock.calls[0][0];
    expect(code).toContain('environmentId: 3');
    expect(code).toContain('categoryOfSelector: each selector environmentId: 3');
  });
});

describe('sendersOfAsync', () => {
  it('sends the same query as sendersOf, without blocking, and parses the same rows', async () => {
    const blocking = vi.fn<QueryExecutor>(() => row);
    const nonBlocking = vi.fn<NbQueryExecutor>(async () => row);

    const rows = await sendersOfAsync(nonBlocking, ['at:', 'size'], 2);

    expect(rows).toEqual(sendersOf(blocking, ['at:', 'size'], 2));
    expect(nonBlocking.mock.calls[0][0]).toBe(blocking.mock.calls[0][0]);
  });
});

describe('where each sender first sends a selector', () => {
  it('places a sender whose position the stone did not give at its first line', async () => {
    const execute = vi.fn<NbQueryExecutor>(async () => 'Globals\tArray\t0\tfoo\taccessing\t0\n');

    const [site] = await sendSitesOfAsync(execute, 'size', 0);

    expect(site).toMatchObject({ selector: 'foo', line: 0, character: 0 });
  });

  it('places a sender of an inlined selector where its source first names the selector', async () => {
    const execute = vi.fn<NbQueryExecutor>(async () => '');

    await sendSitesOfAsync(execute, 'ifFalse:ifTrue:', 0);

    const code = execute.mock.calls[0][0];
    expect(code).toContain('i <= offsets size');
    expect(code).toContain("findString: 'ifFalse:' startingAt: 1");
  });

  it('counts a character outside the Basic Multilingual Plane as two columns, as the editor does', async () => {
    const execute = vi.fn<NbQueryExecutor>(async () => '');

    await sendSitesOfAsync(execute, 'size', 0);

    expect(execute.mock.calls[0][0]).toContain('codePoint > 16rFFFF');
  });

  it('reads where each method sends the selector first, after its row', async () => {
    const execute = vi.fn<NbQueryExecutor>(
      async () => 'Globals\tArray\t0\tfoo\taccessing\t2\t3\t5\n',
    );

    const sites = await sendSitesOfAsync(execute, 'at:put:', 2);

    expect(sites).toEqual([
      {
        dictName: 'Globals',
        className: 'Array',
        isMeta: false,
        selector: 'foo',
        category: 'accessing',
        environmentId: 2,
        line: 3,
        character: 5,
      },
    ]);
    const code = execute.mock.calls[0][0];
    expect(code).toContain("sendersOf: #'at:put:'");
    expect(code).toContain('environmentId: 2');
  });
});

describe('implementorsOf', () => {
  it('uses implementorsOf: and asArray to normalize the collection', () => {
    const execute = vi.fn<QueryExecutor>(() => '');
    implementorsOf(execute, 'size');
    const code = execute.mock.calls[0][0];
    expect(code).toContain("implementorsOf: #'size'");
    expect(code).toContain('asArray');
  });
});

describe('referencesToObject', () => {
  it('uses ClassOrganizer referencesToObject: with objectNamed: lookup', () => {
    const execute = vi.fn<QueryExecutor>(() => '');
    referencesToObject(execute, 'MyGlobal');
    const code = execute.mock.calls[0][0];
    expect(code).toContain('referencesToObject:');
    expect(code).toContain("objectNamed: #'MyGlobal'");
  });

  it('answers nothing for a name the symbol list does not bind', () => {
    // objectNamed: answers nil for an unbound name, and `referencesToObject: nil` is a
    // real question with a useless answer — references to nil, reported as though they
    // were references to the global. The MCP find_references_to tool takes its name from
    // a model, so an invented global is an ordinary input, not an edge case.
    const execute = vi.fn<QueryExecutor>(() => '');

    referencesToObject(execute, 'NoSuchGlobal');

    expect(execute.mock.calls[0][0]).toContain("obj isNil ifTrue: [^ '']");
  });

  it('scopes the organizer to the environment, not just the serialization', () => {
    // The organizer gathers its classes under one environment, so a hardwired 0 here
    // answered environment-0 references however high an environment the caller asked
    // about. A sweep did not pay for a scan per environment — the organizer is cached
    // per environment key, so every pass hit the same cached one — it collected the
    // same environment-0 answer N times under N different environment stamps, which
    // dedupeMethodResults keys on and so could not fold together.
    const execute = vi.fn<QueryExecutor>(() => '');

    referencesToObject(execute, 'MyGlobal', 2);

    const code = execute.mock.calls[0][0];
    expect(code).toContain('ClassOrganizer newForEnvironment: 2');
    expect(code).toContain('JasperClassOrganizer_2');
    expect(code).not.toContain('JasperClassOrganizer_0');
  });

  it('normalizes the organizer result to an Array before indexing it', () => {
    // methodSerialization indexes `methods` with `at: i`, so the collection
    // referencesToObject: answers has to be an Array first.
    const execute = vi.fn<QueryExecutor>(() => '');

    referencesToObject(execute, 'MyGlobal');

    // Anchored to the send under test, so an `asArray` elsewhere in the doit cannot
    // satisfy it.
    expect(execute.mock.calls[0][0]).toMatch(/referencesToObject: obj\) asArray/);
  });
});

describe('the class-reference scan behind a class delete', () => {
  it('scopes the organizer to the environment, not just the serialization', async () => {
    // A bare `ClassOrganizer new` scans environment 0 whatever the caller asked for, so a
    // class referenced only from another environment came back unreferenced — and safe
    // delete would then report that nothing referenced it and delete without asking.
    // The environment is now set where the organizer gathers its classes rather than
    // afterwards, and the cache is keyed by it so environments cannot share one.
    const execute = vi.fn<NbQueryExecutor>(() => Promise.resolve(''));

    await referencesToClassInDictAsync(execute, 'Account', 3, 2);

    const code = execute.mock.calls[0][0];
    expect(code).toContain('ClassOrganizer newForEnvironment: 2');
    expect(code).toContain('JasperClassOrganizer_2');
    expect(code).toContain('_fullMethodDictEnv: 2');
    expect(code).not.toMatch(/ClassOrganizer new /);
  });

  it('walks the methods unsorted and never reads a selector pool', async () => {
    // The kernel's referencesToObject: sorts every class by name and searches each method's
    // selector pool, which holds only Symbols; together that doubled the scan.
    const execute = vi.fn<NbQueryExecutor>(() => Promise.resolve(''));

    await referencesToClassInDictAsync(execute, 'Account', 3);

    const code = execute.mock.calls[0][0];
    expect(code).not.toContain('referencesToObject:');
    expect(code).not.toContain('_literalsIncludesValue:');
    expect(code).not.toContain('_selectorPool');
    expect(code).not.toContain('sortClasses:');
  });

  it('reuses one organizer per session rather than building one per query', async () => {
    // `ClassOrganizer new` indexes the whole image, so its cost follows the image
    // rather than the question. One per query filled the gem's temporary object
    // memory on a large image, which killed the session — and everything else in
    // it then reported a broken connection instead of its own result.
    const execute = vi.fn<NbQueryExecutor>(async () => '');

    await searchMethodSourceAsync(execute, 'printOn', false);

    const code = execute.mock.calls[0][0];
    expect(code).toContain('SessionTemps current');
    expect(code).toContain('JasperClassOrganizer_0');
    expect(code).not.toMatch(/ClassOrganizer new /);
  });

  it('shares the organizer with the hierarchy queries', () => {
    // They ask `subclassesOf:` and `allSuperclassesOf:`, which read the same
    // snapshot the searches do, and paid the same per-image build for it. Every
    // refactoring that creates the class they would then ask about compiles it
    // through `compileClassDefinition`, which drops the cache in the doit that
    // creates it — so the snapshot they read is never one short.
    const execute = vi.fn<QueryExecutor>(() => '');

    getClassHierarchy(execute, 'Account');
    getSiblingClassNames(execute, 'Account');
    getClassDescendantNames(execute, 'Account');

    for (const [code] of execute.mock.calls) {
      expect(code).toContain('JasperClassOrganizer_0');
      expect(code).not.toMatch(/ClassOrganizer new\b/);
    }
  });

  it('reports the environment each row was found in', async () => {
    const execute = vi.fn<NbQueryExecutor>(() =>
      Promise.resolve('Globals\tArray\t0\tsize\taccessing\t2\n'),
    );

    expect((await referencesToClassInDictAsync(execute, 'Array', 1, 2))[0].environmentId).toBe(2);
  });

  it('resolves the class through its dictionary rather than by bare name', async () => {
    const execute = vi.fn<NbQueryExecutor>(() => Promise.resolve(''));

    await referencesToClassInDictAsync(execute, 'Account', 3);

    const code = execute.mock.calls[0][0];
    expect(code).toContain('symbolList at: 3');
    // A bare objectNamed: would answer the first binding of the name anywhere in the
    // symbol list — the wrong class when the name is shadowed.
    expect(code).not.toContain('objectNamed:');
  });

  it('reports nothing when the dictionary does not bind the class', async () => {
    const execute = vi.fn<NbQueryExecutor>(() => Promise.resolve(''));

    expect(await referencesToClassInDictAsync(execute, 'Missing', 3)).toEqual([]);
  });
});

describe('finding methods that use a symbol literal', () => {
  it('intersects a source-substring pre-filter with literal-frame membership (data-literal uses only)', async () => {
    const execute = vi.fn<NbQueryExecutor>(async () => '');
    await literalSymbolReferencesAsync(execute, '#size');
    const code = execute.mock.calls[0][0];
    expect(code).toContain('symLit := #size.');
    expect(code).toContain('referencesToLiteral: symLit');
    // The textual form of the symbol is the substring pre-filter (a send like `x size` has source
    // "size", not "#size", so it's excluded); frame membership then confirms it's a real literal.
    expect(code).toContain("substringSearch: '#size' ignoreCase: false");
    expect(code).toContain('lit includes: m');
    // The old "subtract senders" heuristic is gone — sendersOf: under-reports for some selectors.
    expect(code).not.toContain('sendersOf:');
  });

  it('scopes both organizers to the environment, not just the serialization', async () => {
    // Two organizers in one doit, and a hardwired 0 in either would have collected
    // environment-0 methods while methodSerialization stamped every row with the
    // environment the caller asked for — rows labelled with an environment they did
    // not come from.
    const execute = vi.fn<NbQueryExecutor>(async () => '');

    await literalSymbolReferencesAsync(execute, '#size', 2);

    const code = execute.mock.calls[0][0];
    expect(code).toContain('ClassOrganizer newForEnvironment: 2');
    expect(code).toContain('JasperClassOrganizer_2');
    expect(code).not.toContain('JasperClassOrganizer_0');
  });
});

describe('finding methods that use a string literal', () => {
  it('filters source candidates to those holding the EXACT String literal (excludes symbols)', async () => {
    const execute = vi.fn<NbQueryExecutor>(async () => '');
    await stringLiteralReferencesAsync(execute, 'no such element', true);
    const code = execute.mock.calls[0][0];
    expect(code).toContain('substringSearch:');
    expect(code).toContain('m literals detect:');
    expect(code).toContain('isSymbol not');
    expect(code).toContain("'no such element'");
    // Exact equality (not includesString), so 'name' matches only the literal 'name' — not
    // 'className' / 'rename' / etc.
    expect(code).toContain('= needle');
    expect(code).not.toContain('includesString: needle');
  });

  it('scopes the organizer to the environment, not just the serialization', async () => {
    const execute = vi.fn<NbQueryExecutor>(async () => '');

    await stringLiteralReferencesAsync(execute, 'no such element', true, 2);

    const code = execute.mock.calls[0][0];
    expect(code).toContain('ClassOrganizer newForEnvironment: 2');
    expect(code).toContain('JasperClassOrganizer_2');
    expect(code).not.toContain('JasperClassOrganizer_0');
  });

  // GemStone 3.6.x fails to compile a doit holding any non-ASCII character (ComStrmSetCursor).
  it('sends only ASCII source when the string has accented letters or emoji', async () => {
    const execute = vi.fn<NbQueryExecutor>(async () => '');

    await stringLiteralReferencesAsync(execute, "café can't 🎉", true);

    const code = execute.mock.calls[0][0];
    expect([...code].every((ch) => ch.charCodeAt(0) < 128)).toBe(true);
  });
});

// Guards the Python-alias navigation fix: a class's home dictionary must be the
// one that stores it under its own name, not merely any dict that references it.
describe('methodSerialization home-dictionary resolution', () => {
  it('only treats a dict as a class home when keyed by the class name', () => {
    const execute = vi.fn<QueryExecutor>(() => '');
    implementorsOf(execute, 'size');
    const code = execute.mock.calls[0][0];
    expect(code).toContain('k = v name asSymbol');
  });
});

describe('hierarchyImplementorsOf', () => {
  it('walks the full superclass chain for direction up', () => {
    const execute = vi.fn<QueryExecutor>(() => '');
    hierarchyImplementorsOf(execute, 1, 'Array', 'at:', false, 'up');
    const code = execute.mock.calls[0][0];
    expect(code).toContain('superclass');
    expect(code).toContain('[cur notNil] whileTrue:');
    expect(code).toContain("compiledMethodAt: #'at:' environmentId: 0 otherwise: nil");
    expect(code).not.toContain('allSubclasses');
  });

  it('walks all subclasses for direction down', () => {
    const execute = vi.fn<QueryExecutor>(() => '');
    hierarchyImplementorsOf(execute, 1, 'Array', 'at:', false, 'down');
    const code = execute.mock.calls[0][0];
    expect(code).toContain('allSubclasses do:');
    expect(code).toContain("compiledMethodAt: #'at:' environmentId: 0 otherwise: nil");
    expect(code).not.toContain('whileTrue:');
  });

  it('targets the metaclass side when isMeta is true (up)', () => {
    const execute = vi.fn<QueryExecutor>(() => '');
    hierarchyImplementorsOf(execute, 1, 'Array', 'new', true, 'up');
    const code = execute.mock.calls[0][0];
    expect(code).toContain('(class class) superclass');
  });

  it('targets each subclass metaclass when isMeta is true (down)', () => {
    const execute = vi.fn<QueryExecutor>(() => '');
    hierarchyImplementorsOf(execute, 1, 'Array', 'new', true, 'down');
    const code = execute.mock.calls[0][0];
    expect(code).toContain('tgt := sub class');
  });

  it('uses the instance side (class / sub) when isMeta is false', () => {
    const execute = vi.fn<QueryExecutor>(() => '');
    hierarchyImplementorsOf(execute, 1, 'Array', 'at:', false, 'down');
    const code = execute.mock.calls[0][0];
    expect(code).toContain('tgt := sub.');
    expect(code).not.toContain('sub class');
  });

  it('embeds the dictIndex and escapes class name and selector', () => {
    const execute = vi.fn<QueryExecutor>(() => '');
    hierarchyImplementorsOf(execute, 7, "Foo'Bar", "o'clock", false, 'up');
    const code = execute.mock.calls[0][0];
    expect(code).toContain('symbolList at: 7');
    expect(code).toContain("#'Foo''Bar'");
    expect(code).toContain("#'o''clock'");
  });

  it('collects in the environment it was given, in both directions', () => {
    // `includesSelector:` and a bare `compiledMethodAt:` both answer for environment 0
    // whatever the caller asked, so an implementor compiled only into a higher
    // environment was invisible — and the caller's sweep over 0..maxEnvironment did N
    // full walks to re-collect the same environment-0 answer each time.
    const execute = vi.fn<QueryExecutor>(() => '');

    hierarchyImplementorsOf(execute, 1, 'Array', 'at:', false, 'up', 2);
    hierarchyImplementorsOf(execute, 1, 'Array', 'at:', false, 'down', 2);

    for (const [code] of execute.mock.calls) {
      expect(code).toContain("compiledMethodAt: #'at:' environmentId: 2 otherwise: nil");
      expect(code).not.toContain('includesSelector:');
      expect(code).toContain('categoryOfSelector: each selector environmentId: 2');
    }
  });

  it('parses returned rows into MethodSearchResult', () => {
    const raw = 'Globals\tObject\t0\tat:\taccessing\n';
    const results = hierarchyImplementorsOf(
      vi.fn<QueryExecutor>(() => raw),
      1,
      'Array',
      'at:',
      false,
      'up',
    );
    expect(results).toEqual([
      {
        dictName: 'Globals',
        className: 'Object',
        isMeta: false,
        selector: 'at:',
        category: 'accessing',
        environmentId: 0,
      },
    ]);
  });
});

// Every caller that sweeps environments runs one query per environment and folds the rounds
// into one list, so the same method can come back more than once. What must NOT fold together
// is two methods that merely look alike: a selector on both sides of a class, on two classes,
// or in two environments is more than one method, and merging them under-reports the results
// and leaves one of them unreachable from the list that is shown.
describe('folding repeated scan results together', () => {
  const found = (
    className: string,
    isMeta: boolean,
    selector: string,
    environmentId = 0,
  ): MethodSearchResult => ({
    dictName: 'UserGlobals',
    className,
    isMeta,
    selector,
    category: 'accessing',
    environmentId,
  });

  it('keeps one entry for a method found more than once', () => {
    const hit = found('Account', false, 'balance');

    expect(dedupeMethodResults([hit, { ...hit }])).toEqual([hit]);
  });

  it('keeps the same selector on both sides of a class, which are different methods', () => {
    const instance = found('Account', false, 'reset');
    const classSide = found('Account', true, 'reset');

    expect(dedupeMethodResults([instance, classSide])).toEqual([instance, classSide]);
  });

  it('keeps the same selector implemented by different classes', () => {
    const account = found('Account', false, 'balance');
    const savings = found('Savings', false, 'balance');

    expect(dedupeMethodResults([account, savings])).toEqual([account, savings]);
  });

  it('lists a selector found in two environments once per environment', () => {
    const env0 = found('Account', false, 'balance', 0);
    const env1 = found('Account', false, 'balance', 1);

    expect(dedupeMethodResults([env0, env1])).toEqual([env0, env1]);
  });

  it('keeps the first sighting, so the earliest environment wins', () => {
    const first = found('Account', false, 'balance');
    const later = { ...first, category: 'a different category' };

    expect(dedupeMethodResults([first, later])).toEqual([first]);
  });

  it('answers nothing for nothing', () => {
    expect(dedupeMethodResults([])).toEqual([]);
  });
});

describe('searching method source with a blocking executor, as the standalone MCP server does', () => {
  it('sends the same scan, and reads the same rows, as the non-blocking search', async () => {
    const row = 'Globals\tObject\t0\tprintOn:\tprinting\t0\n';
    const sent: string[] = [];

    const blocking = searchMethodSource((code) => (sent.push(code), row), 'printOn:', true);
    const nonBlocking = await searchMethodSourceAsync(
      async (code) => (sent.push(code), row),
      'printOn:',
      true,
    );

    expect(sent[0]).toBe(sent[1]);
    expect(blocking).toEqual(nonBlocking);
    expect(blocking).toHaveLength(1);
  });
});

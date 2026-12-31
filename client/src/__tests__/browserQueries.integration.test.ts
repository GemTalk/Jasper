import { describe, it, expect, onTestFinished, vi } from 'vitest';
vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import * as vscode from 'vscode';
import { GciLibrary } from '../gciLibrary';
import { GCI_ERR_OP_IN_PROGRESS, OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL } from '../gciConstants';
import {
  cancelRunOn,
  isRunning,
  NbCancelledError,
  pollNbResultReady,
  runNbCall,
  setRunInProgressHandler,
  setStillRunningHandler,
  stoppedRunHolds,
} from '../nbRunner';
import * as queries from '../browserQueries';
import { searchMethodSourceAsync } from '../queries/methodSearch';
import type { ActiveSession } from '../sessionManager';
import { useIntegrationTest } from './useIntegrationTest';
import { testActiveSession } from './testActiveSession';
import { countPureExportSetMembersSatisfying } from './support/gemstone';
import { READ_BUSY_MESSAGE, SESSION_BUSY_MESSAGE } from '../gciLibraryError';
import { expectEventLoopToRemainResponsiveDuring } from './support/timers';

/**
 * The System Browser's queries against a real stone. browserQueries.test.ts
 * asserts the Smalltalk each one builds; these assert what the stone actually
 * answers, which is what catches a selector that no longer exists or a
 * result shape the parser mis-reads.
 *
 * Ungated: every query here needs only a running stone.
 */
describe('browser queries (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;

  useIntegrationTest(
    (testContext) => {
      gci = testContext.gciLibrary;
      handle = testContext.session;
    },
    { sessions: 3 },
  );

  /**
   * The live session the queries run against, assembled from the same test
   * environment the harness logs in with (`testActiveSession` reads it via
   * `resolveTestConnection`), so it carries a real `login`. Every query here
   * is ungated and needs only a running stone, but building the full session
   * keeps `login`-dependent queries (e.g. `forkGemRunning`) reachable from
   * this file.
   */
  const session = (): ActiveSession => testActiveSession(gci, handle);

  /** The one-based index `getClassNames` wants for the named dictionary. */
  const dictionaryIndexOf = (name: string): number => {
    const index = queries.getDictionaryNames(session()).indexOf(name) + 1;
    // A missing name would answer 0, which reads as a valid argument and fails
    // downstream instead of here.
    expect(index).toBeGreaterThan(0);

    return index;
  };

  function transientSession(): ActiveSession {
    const from = session();
    const { session: transient, err } = from.transientLogin(from.login);
    if (!transient) throw new Error(`Transient login failed: ${err.message}`);
    return transient;
  }

  function loggedInSession(): ActiveSession {
    const transient = transientSession();
    onTestFinished(() => {
      transient.logout();
    });
    return transient;
  }

  function leftBehindIn(transient: ActiveSession): number {
    return countPureExportSetMembersSatisfying(
      (code) => queries.executeFetchString(transient, code),
      '[:each | (each isKindOf: GsProcess) or: [each isKindOf: Break]]',
    );
  }

  async function sessionLetGo(transient: ActiveSession): Promise<void> {
    await vi.waitFor(() => expect(stoppedRunHolds(transient)).toBe(false), { timeout: 15_000 });
  }

  function runFor(on: ActiveSession, seconds: number): Promise<unknown> {
    const run = runNbCall(
      on,
      () =>
        on.GciTsNbExecute(
          `(Delay forSeconds: ${seconds}) wait`,
          OOP_CLASS_UTF8,
          OOP_ILLEGAL,
          OOP_NIL,
          0,
          0,
        ),
      () => on.GciTsNbResult(),
      { suppressNotification: true },
    );
    // A logout is refused while the call is still on the session.
    onTestFinished(async () => {
      await run.catch(() => {});
      on.logout();
    });
    return run;
  }

  /**
   * Start `code` on the session directly, outside the runner, so only the
   * session itself knows a call is on it.
   */
  function startUntracked(on: ActiveSession, code: string): void {
    const { success, err } = on.GciTsNbExecute(code, OOP_CLASS_UTF8, OOP_ILLEGAL, OOP_NIL, 0, 0);
    if (!success) throw new Error(`Non-blocking start failed: ${err.message}`);
    // A logout is refused while the call is still on the session.
    onTestFinished(async () => {
      while (pollNbResultReady(on).result === 0) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      on.GciTsNbResult();
      on.logout();
    });
  }

  describe('getDictionaryNames', () => {
    it('lists the symbol dictionaries the user can see', () => {
      const names = queries.getDictionaryNames(session());

      expect(names).toContain('UserGlobals');
      expect(names).toContain('Globals');
    });
  });

  describe('searching method source', () => {
    it('finds the same methods when searched without blocking', async () => {
      const blockingRead = queries.defaultQueryExecutorUsing(session());
      const blocking = await searchMethodSourceAsync(
        async (code) => blockingRead(code),
        'subclassResponsibility',
        true,
      );

      const found = queries.searchMethodSourceAsync(session(), 'subclassResponsibility', true);

      expect(blocking).not.toEqual([]);
      await expect(found).resolves.toEqual(blocking);
    });
  });

  describe('sendersOfAsync', () => {
    it('finds the same senders as the blocking query', async () => {
      const blocking = queries.sendersOf(session(), 'subclassResponsibility', 0);

      const found = queries.sendersOfAsync(session(), 'subclassResponsibility', 0);

      expect(blocking).not.toEqual([]);
      await expect(found).resolves.toEqual(blocking);
    });

    it('hands the thread back while the stone searches', async () => {
      const found = queries.sendersOfAsync(session(), 'subclassResponsibility', 0);

      expect(isRunning(session())).toBe(true);
      await found;
    });
  });

  describe('getClassNames', () => {
    it('lists the classes a dictionary holds', () => {
      const names = queries.getClassNames(session(), dictionaryIndexOf('Globals'));

      expect(names).toContain('Array');
      expect(names).toContain('String');
    });

    it('lists them in alphabetical order', () => {
      const names = queries.getClassNames(session(), dictionaryIndexOf('Globals'));

      expect(names).toEqual([...names].sort());
    });
  });

  describe('getMethodCategories', () => {
    it('lists the instance-side categories of a class', () => {
      const categories = queries.getMethodCategories(session(), 'Array', false);

      expect(categories.length).toBeGreaterThan(0);
    });

    it('answers the class side without error', () => {
      // A class side legitimately has no categories of its own, so completing
      // the round-trip is the whole guarantee here.
      expect(() => queries.getMethodCategories(session(), 'Array', true)).not.toThrow();
    });
  });

  describe('getMethodSource', () => {
    it('returns the source of a method the class implements itself', () => {
      // getAllSelectors includes inherited selectors, which getMethodSource
      // can't look up; getMethodList is scoped to local implementations.
      const [firstMethod] = queries.getMethodList(session(), 'Array').filter((m) => !m.isMeta);
      expect(firstMethod).toBeDefined();

      const source = queries.getMethodSource(session(), 'Array', false, firstMethod.selector);

      expect(source.length).toBeGreaterThan(0);
    });

    it('answers the same source as the blocking read', async () => {
      const [firstMethod] = queries.getMethodList(session(), 'Array').filter((m) => !m.isMeta);

      const source = await queries.methodSource(session(), 'Array', false, firstMethod.selector);

      expect(source).toBe(queries.getMethodSource(session(), 'Array', false, firstMethod.selector));
    });

    it('answers both sides of a session-override diff read at the same time', async () => {
      const [first, second] = queries.getMethodList(session(), 'Array').filter((m) => !m.isMeta);
      const expected = [
        queries.getMethodSource(session(), 'Array', false, first.selector),
        queries.getMethodSource(session(), 'Array', false, second.selector),
      ];

      const reads = Promise.all([
        queries.methodSource(session(), 'Array', false, first.selector),
        queries.baseMethodSource(session(), 'Array', false, second.selector),
      ]);

      await expect(reads).resolves.toEqual(expected);
    });

    /**
     * What the doit does when there is no method to read.
     *
     * Unguarded, it sent `compiledMethodAt:` to whatever the lookup answered and
     * raised `a UndefinedObject does not understand #compiledMethodAt:` into the
     * GCI log, with nothing in the UI to say what had happened — the error a
     * session abort produced on VS Code's next `stat` of a discarded method. The
     * unit tests assert the Smalltalk the guard builds; these assert that a real
     * stone answers `''` rather than raising.
     *
     * The class here is defined and removed inside the harness's own transaction,
     * so nothing is committed and the repository never sees it.
     */
    const GONE_CLASS = 'VsCodeMethodSourceGuardTest';
    const GONE_SELECTOR = 'vsCodeGuardMethod42';

    const defineGuardClass = (): void => {
      const defined = queries.compileClassDefinition(
        session(),
        `Object subclass: '${GONE_CLASS}'
  instVarNames: #()
  classVars: #()
  classInstVars: #()
  poolDictionaries: #()
  inDictionary: UserGlobals
  options: #()`,
      );
      expect(defined).toBe(GONE_CLASS);
    };

    it('answers nothing for a class the symbol list does not bind', () => {
      let source: string | undefined;

      expect(() => {
        source = queries.getMethodSource(session(), 'VsCodeNoSuchClassAtAll', false, 'balance');
      }).not.toThrow();
      expect(source).toBe('');
    });

    it('answers nothing for a class that does not implement the selector', () => {
      defineGuardClass();

      let source: string | undefined;

      expect(() => {
        source = queries.getMethodSource(session(), GONE_CLASS, false, 'neverImplemented');
      }).not.toThrow();
      expect(source).toBe('');
    });

    /**
     * The abort case in miniature: the method reads fine, then the class it lived
     * on goes, and the same read must answer nothing rather than raising. Removing
     * the class in-session is what an abort does to an uncommitted one.
     */
    it('answers nothing once the class the method lived on is gone', () => {
      defineGuardClass();
      queries.compileMethod(
        session(),
        GONE_CLASS,
        false,
        'test-vscode-extension',
        `${GONE_SELECTOR}\n  ^ 42`,
      );
      // The positive control: without it, "answers ''" below would pass just as
      // well if the method had never compiled.
      expect(queries.getMethodSource(session(), GONE_CLASS, false, GONE_SELECTOR)).toContain(
        GONE_SELECTOR,
      );

      expect(queries.deleteClass(session(), 'UserGlobals', GONE_CLASS)).toContain('Deleted class:');

      let source: string | undefined;
      expect(() => {
        source = queries.getMethodSource(session(), GONE_CLASS, false, GONE_SELECTOR);
      }).not.toThrow();
      expect(source).toBe('');
    });

    it('answers nothing for the class side of a class that is gone', () => {
      let source: string | undefined;

      expect(() => {
        source = queries.getMethodSource(session(), 'VsCodeNoSuchClassAtAll', true, 'new');
      }).not.toThrow();
      // `nil class` is UndefinedObject rather than nil, so the receiver guard
      // cannot catch this one — the `otherwise: nil` on the lookup does.
      expect(source).toBe('');
    });

    it('answers nothing when the dictionary it is scoped to does not hold the class', () => {
      defineGuardClass();
      const globals = dictionaryIndexOf('Globals');

      let source: string | undefined;
      expect(() => {
        source = queries.getMethodSource(session(), GONE_CLASS, false, GONE_SELECTOR, 0, globals);
      }).not.toThrow();
      expect(source).toBe('');
    });
  });

  describe('baseMethodSource', () => {
    it('answers the merged source for a method no session overrides', async () => {
      const [firstMethod] = queries.getMethodList(session(), 'Array').filter((m) => !m.isMeta);

      const source = await queries.baseMethodSource(
        session(),
        'Array',
        false,
        firstMethod.selector,
      );

      expect(source).toBe(queries.getMethodSource(session(), 'Array', false, firstMethod.selector));
    });
  });

  /**
   * GemStone Search's match chip over the Source scope, against a real stone.
   *
   * Every mode is Smalltalk sent to the engine, so the unit tests can only assert
   * the code that gets built. What the engine makes of it — that `substringSearch:`
   * finds all five fixtures, that the boundary filter keeps exactly the two that
   * start a token, and that the fuzzy scan reaches methods the substring scan
   * cannot — is the part only a stone can answer.
   *
   * The term is deliberately distinctive: `foo` returns thousands of image-wide
   * hits and the fixtures drown under the server-side result cap.
   *
   * The class is defined inside the harness's transaction; nothing is committed.
   */
  describe('method source scan modes (live)', () => {
    const SRC_CLASS = 'VsCodeSourceScopeProbe';
    const TERM = 'qqzfoo';

    // Each body puts the term in a different lexical position. The selector names
    // deliberately do NOT contain the term — a selector match would make these pass
    // through the selector scan rather than the source scan.
    const BODIES: Record<string, string> = {
      afterLetter: `afterLetter\n  ^ 'bar${TERM}'`,
      afterHump: `afterHump\n  ^ 'doQqzfooling'`,
      afterUnderscore: `afterUnderscore\n  ^ 'x_${TERM}'`,
      atSpace: `atSpace\n  ^ '${TERM} bar'`,
      afterPunctuation: `afterPunctuation\n  ^ '(${TERM})'`,
    };

    const defineProbe = (): void => {
      expect(
        queries.compileClassDefinition(
          session(),
          `Object subclass: '${SRC_CLASS}'
  instVarNames: #()
  classVars: #()
  classInstVars: #()
  poolDictionaries: #()
  inDictionary: UserGlobals
  options: #()`,
        ),
      ).toBe(SRC_CLASS);
      for (const body of Object.values(BODIES)) {
        queries.compileMethod(session(), SRC_CLASS, false, 'test-vscode-extension', body);
      }
      // No explicit organizer reset needed: the cached organizer's class list is a
      // snapshot, and compileClassDefinition already drops it (clearClassOrganizerStatement).
    };

    const selectorsFound = async (
      mode: 'substring' | 'wordStart' | 'fuzzyToken',
    ): Promise<string[]> =>
      (await searchMethodSourceAsync(queries.nbQueryExecutorUsing(session()), TERM, true, mode))
        .filter((r) => r.className === SRC_CLASS)
        .map((r) => r.selector)
        .sort();

    it('finds the term wherever it appears when not narrowed', async () => {
      defineProbe();

      // The positive control: without it, the narrowed assertion below would pass
      // just as well if the fixtures had never compiled.
      expect(await selectorsFound('substring')).toEqual(Object.keys(BODIES).sort());
    });

    it('keeps only the matches that start a token when narrowed', async () => {
      defineProbe();

      expect(await selectorsFound('wordStart')).toEqual(['afterPunctuation', 'atSpace']);
    });

    /**
     * The camelCase case on its own, because it is the one that separates this rule
     * from `omniMatch.isWordStart`: that helper counts a hump as a word start, which
     * would keep `doQqzfooling` — the mid-word noise the setting exists to remove.
     */
    it('does not count a camelCase hump as the start of a token', async () => {
      defineProbe();

      expect(await selectorsFound('substring')).toContain('afterHump');
      expect(await selectorsFound('wordStart')).not.toContain('afterHump');
    });

    /**
     * Fuzzy is a SUBSEQUENCE, so it cannot ride on the engine's substring scan —
     * the methods it must find contain no contiguous run of the query. It is also
     * per-identifier rather than per-body: letters-in-order across 370 characters
     * of source matches nearly anything, which is what makes the naive reading
     * useless. These assert both halves against a real stone.
     */
    it('finds a token whose characters contain the query in order', async () => {
      defineProbe();
      // 'qfo' is a subsequence of 'qqzfoo' (q…f-o) but appears in no body as a
      // contiguous run, so the engine's substring scan finds nothing. That control is
      // what proves fuzzy is a different scan and not the substring one renamed.
      expect(
        (
          await searchMethodSourceAsync(
            queries.nbQueryExecutorUsing(session()),
            'qfo',
            true,
            'substring',
          )
        ).map((r) => r.className),
      ).not.toContain(SRC_CLASS);

      const fuzzy = (
        await searchMethodSourceAsync(
          queries.nbQueryExecutorUsing(session()),
          'qfo',
          true,
          'fuzzyToken',
        )
      )
        .filter((r) => r.className === SRC_CLASS)
        .map((r) => r.selector);

      expect(fuzzy).toContain('atSpace');
    });

    it('does not let a subsequence straddle two identifiers', async () => {
      defineProbe();

      // 'qb' is in 'qqzfoo bar' letter-by-letter, but only by crossing the space —
      // per-identifier matching is the whole reason fuzzy over source is usable.
      const fuzzy = (
        await searchMethodSourceAsync(
          queries.nbQueryExecutorUsing(session()),
          'qzb',
          true,
          'fuzzyToken',
        )
      ).filter((r) => r.className === SRC_CLASS);

      expect(fuzzy).toEqual([]);
    });
  });

  describe('getClassDefinition', () => {
    it('returns a definition naming the class it describes', () => {
      const definition = queries.getClassDefinition(session(), 'Array');

      expect(definition).toContain('Array');
    });

    it('answers the same definition as the blocking read', async () => {
      const definition = await queries.classDefinition(session(), 'Array', 'Globals');

      expect(definition).toBe(queries.getClassDefinition(session(), 'Array', 'Globals'));
    });
  });

  describe('getClassComment', () => {
    it('answers the comment of a class without error', () => {
      // A class is allowed to have an empty comment, and what a kernel class
      // says about itself is the release's business — so completing the
      // round-trip is the whole guarantee here.
      expect(() => queries.getClassComment(session(), 'Array')).not.toThrow();
    });
  });

  /**
   * What a comment EDITOR opens on, as opposed to what the hover shows.
   *
   * `Class>>comment` synthesises a placeholder ("No class-specific documentation
   * for X…", plus a rendered hierarchy) for a class with no `#comment` key, so it
   * cannot answer "is there a comment?" and must not reach an editable document:
   * Ctrl+Z would land on the boilerplate and saving would write it in as a real
   * comment. The divergence between the two accessors is the whole basis of that
   * fix, and only a live stone can show that the placeholder is really there.
   *
   * The class is defined inside the harness's transaction; nothing is committed.
   */
  describe('getStoredClassComment', () => {
    const COMMENT_CLASS = 'VsCodeStoredCommentTest';

    const defineCommentClass = (): void => {
      expect(
        queries.compileClassDefinition(
          session(),
          `Object subclass: '${COMMENT_CLASS}'
  instVarNames: #()
  classVars: #()
  classInstVars: #()
  poolDictionaries: #()
  inDictionary: UserGlobals
  options: #()`,
        ),
      ).toBe(COMMENT_CLASS);
    };

    it('answers empty for a class with no comment, where getClassComment does not', () => {
      defineCommentClass();

      expect(queries.getStoredClassComment(session(), COMMENT_CLASS)).toBe('');
      // The other half of the contract: the accessor the hover uses really does
      // invent text here, so "both answer the same thing" cannot be why this passes.
      const synthesised = queries.getClassComment(session(), COMMENT_CLASS);
      expect(synthesised.length).toBeGreaterThan(0);
      expect(synthesised).toContain(COMMENT_CLASS);
    });

    it('answers the text a save actually stored', () => {
      defineCommentClass();
      queries.setClassComment(session(), COMMENT_CLASS, 'A stored comment.');

      expect(queries.getStoredClassComment(session(), COMMENT_CLASS)).toBe('A stored comment.');
    });

    it('answers the same stored text as the blocking read', async () => {
      defineCommentClass();
      queries.setClassComment(session(), COMMENT_CLASS, 'A stored comment.');

      const comment = await queries.storedClassComment(session(), COMMENT_CLASS);

      expect(comment).toBe(queries.getStoredClassComment(session(), COMMENT_CLASS));
    });

    /** The undo round trip: a comment added and then emptied leaves no comment. */
    it('goes back to empty once the comment is emptied', () => {
      defineCommentClass();
      queries.setClassComment(session(), COMMENT_CLASS, 'A stored comment.');
      expect(queries.getStoredClassComment(session(), COMMENT_CLASS)).not.toBe('');

      queries.setClassComment(session(), COMMENT_CLASS, '');

      expect(queries.getStoredClassComment(session(), COMMENT_CLASS)).toBe('');
      // Not an empty comment but NO comment — so the placeholder is back.
      expect(queries.getClassComment(session(), COMMENT_CLASS)).toContain(COMMENT_CLASS);
    });

    it('answers empty for a class that does not exist at all', () => {
      let stored: string | undefined;

      expect(() => {
        stored = queries.getStoredClassComment(session(), 'VsCodeNoSuchClassAtAll');
      }).not.toThrow();
      expect(stored).toBe('');
    });
  });

  describe('compileMethod and deleteMethod', () => {
    // System classes belong to SystemObjectSecurityPolicy and the test user
    // can't modify them, so compile against a class we define here. The
    // harness aborts afterward, so it never reaches the repository.
    const TEST_CLASS = 'VsCodeBrowserTest';
    const TEST_SELECTOR = 'vsCodeTestMethod42';

    const defineTestClass = (): void => {
      const defined = queries.compileClassDefinition(
        session(),
        `Object subclass: '${TEST_CLASS}'
  instVarNames: #()
  classVars: #()
  classInstVars: #()
  poolDictionaries: #()
  inDictionary: UserGlobals
  options: #()`,
      );

      // The query answers the new class's name; anything else means the
      // fixture never got defined and every assertion below is meaningless.
      expect(defined).toBe(TEST_CLASS);
    };

    it('adds a method the class then reports as its own', () => {
      defineTestClass();

      const compiled = queries.compileMethod(
        session(),
        TEST_CLASS,
        false,
        'test-vscode-extension',
        `${TEST_SELECTOR}\n  "test method"\n  ^ 42`,
      );

      expect(compiled).toBe(`Compiled: ${TEST_CLASS} >> ${TEST_SELECTOR}`);
      expect(queries.getMethodSource(session(), TEST_CLASS, false, TEST_SELECTOR)).toContain(
        TEST_SELECTOR,
      );
      expect(queries.getAllSelectors(session(), TEST_CLASS)).toContain(TEST_SELECTOR);
    });

    it('removes a method the class no longer reports', () => {
      defineTestClass();
      queries.compileMethod(
        session(),
        TEST_CLASS,
        false,
        'test-vscode-extension',
        `${TEST_SELECTOR}\n  ^ 42`,
      );

      queries.deleteMethod(session(), TEST_CLASS, false, TEST_SELECTOR);

      expect(queries.getAllSelectors(session(), TEST_CLASS)).not.toContain(TEST_SELECTOR);
    });
  });

  describe('a query while another call runs on the session', () => {
    it('is refused as busy rather than reaching GemStone', () => {
      const transient = transientSession();
      void runFor(transient, 1);

      const query = () => queries.getDictionaryNames(transient);

      expect(query).toThrow(SESSION_BUSY_MESSAGE);
    });

    it('is answered again once the call finishes', async () => {
      const transient = transientSession();
      await runFor(transient, 0);

      const names = queries.getDictionaryNames(transient);

      expect(names).toContain('Globals');
    });
  });

  describe('a query that does not block the extension host', () => {
    it('answers its result as a string', async () => {
      const transient = loggedInSession();

      const answer = queries.executeFetchStringAsync(
        transient,
        `'caf' , (String with: (Character codePoint: 233))`,
      );

      await expect(answer).resolves.toBe('caf\u00e9');
    });

    it('rejects as cancelled when the user cancels it', async () => {
      const transient = loggedInSession();
      const query = queries.executeFetchStringAsync(
        transient,
        `(Delay forSeconds: 5) wait. 'late'`,
      );

      await vi.waitFor(() => expect(cancelRunOn(transient)).toBe(true));

      await expect(query).rejects.toBeInstanceOf(NbCancelledError);
    });

    it('leaves nothing of a cancelled query behind in the session', async () => {
      const transient = loggedInSession();
      const query = queries.executeFetchStringAsync(
        transient,
        `(Delay forSeconds: 5) wait. 'late'`,
      );

      await vi.waitFor(() => expect(cancelRunOn(transient)).toBe(true));
      await expect(query).rejects.toBeInstanceOf(NbCancelledError);
      await sessionLetGo(transient);

      expect(leftBehindIn(transient)).toBe(0);
    }, 30_000);

    it('leaves nothing behind when the user stops waiting for a cancelled query', async () => {
      const transient = loggedInSession();
      const query = queries.executeFetchStringAsync(
        transient,
        `(Delay forSeconds: 5) wait. 'late'`,
      );

      await vi.waitFor(() => expect(cancelRunOn(transient)).toBe(true));
      cancelRunOn(transient);
      await expect(query).rejects.toBeInstanceOf(NbCancelledError);
      await sessionLetGo(transient);

      expect(leftBehindIn(transient)).toBe(0);
    }, 30_000);

    it('answers a refactoring or Testing view result of any size whole', async () => {
      const transient = loggedInSession();

      const answer = await queries.executeFetchStringNb(
        transient,
        'Large result',
        `(String new: 300000) atAllPut: $a; yourself`,
        undefined,
        true,
      );

      expect(answer).toHaveLength(300_000);
    });

    it('answers a refactoring or Testing view result outside ASCII intact', async () => {
      const transient = loggedInSession();

      const answer = await queries.executeFetchStringNb(
        transient,
        'Non-ASCII result',
        `'caf' , (String with: (Character codePoint: 233))`,
        undefined,
        true,
      );

      expect(answer).toBe('caf\u00e9');
    });

    it('leaves no result of a refactoring or Testing view query behind', async () => {
      const transient = loggedInSession();

      await queries.executeFetchStringNb(
        transient,
        'Small result',
        `'a released result'`,
        undefined,
        true,
      );

      expect(
        countPureExportSetMembersSatisfying(
          (code) => queries.executeFetchString(transient, code),
          `[:each | each = 'a released result']`,
        ),
      ).toBe(0);
    });

    it('leaves nothing of a cancelled refactoring or Testing view query behind', async () => {
      const transient = loggedInSession();
      const query = queries.executeFetchStringNb(
        transient,
        'Slow query',
        `(Delay forSeconds: 5) wait. 'late'`,
        undefined,
        true,
      );
      query.catch(() => {});

      await vi.waitFor(() => expect(cancelRunOn(transient)).toBe(true));
      // Either the gem's Break or the runner giving up on it; see pollNbToCompletion.
      await expect(query).rejects.toThrow();
      await sessionLetGo(transient);

      expect(leftBehindIn(transient)).toBe(0);
    }, 30_000);

    it('is refused as busy while another query runs', async () => {
      const transient = loggedInSession();
      const first = queries.executeFetchStringAsync(
        transient,
        `(Delay forMilliseconds: 200) wait. 'first'`,
      );

      const second = queries.executeFetchStringAsync(transient, `'second'`);

      await expect(second).rejects.toMatchObject({
        constructor: queries.BrowserQueryError,
        gciErrorNumber: GCI_ERR_OP_IN_PROGRESS,
      });
      await expect(first).resolves.toBe('first');
    });

    it('is refused as busy while a call the runner does not know about runs', async () => {
      const transient = transientSession();
      startUntracked(transient, `(Delay forMilliseconds: 200) wait`);

      const query = queries.executeFetchStringAsync(transient, `'refused'`);

      await expect(query).rejects.toMatchObject({
        constructor: queries.BrowserQueryError,
        gciErrorNumber: GCI_ERR_OP_IN_PROGRESS,
      });
    });
  });

  describe('an Explorer click made while a run holds the session', () => {
    /** A run through the executor Search Method Source uses. */
    const startSearch = (on: ActiveSession, ms = 1000) =>
      queries.nbQueryExecutorUsing(
        on,
        'GemStone: Searching…',
      )(`(Delay forMilliseconds: ${ms}) wait. 'searched'`);
    const globalsIndex = (on: ActiveSession) =>
      queries.getDictionaryNames(on).indexOf('Globals') + 1;
    function notices() {
      const runInProgress = vi.fn();
      const stillRunning = vi.fn();
      setRunInProgressHandler(runInProgress);
      setStillRunningHandler(stillRunning);
      onTestFinished(() => {
        setRunInProgressHandler(undefined);
        setStillRunningHandler(undefined);
      });
      return { runInProgress, stillRunning };
    }
    function clickWait(withdraw = new vscode.CancellationTokenSource().token) {
      return { withdraw, onWaitForRun: vi.fn() };
    }

    it('loads once the run ends, with no notice, without freezing VS Code', async () => {
      const on = loggedInSession();
      const dict = globalsIndex(on);
      const idle = await queries.getDictionaryListingAsync(on, dict);
      const said = notices();
      const wait = clickWait();
      const order: string[] = [];
      const search = startSearch(on).then(() => order.push('search'));

      await expectEventLoopToRemainResponsiveDuring(100, 800, async () => {
        const listing = await queries.getDictionaryListingAsync(on, dict, wait);
        order.push('click');
        expect(listing.entries).toEqual(idle.entries);
      });
      await search;

      expect(order).toEqual(['search', 'click']);
      expect(wait.onWaitForRun).toHaveBeenCalledTimes(1);
      expect(said.runInProgress).not.toHaveBeenCalled();
      expect(said.stillRunning).not.toHaveBeenCalled();
    });

    // The Methods Side by Side lists read a method's source this way, class side included.
    it("reads a class-side method's source once the run ends", async () => {
      const on = loggedInSession();
      const dict = globalsIndex(on);
      const [classMethod] = queries.getMethodList(on, 'Array').filter((m) => m.isMeta);
      expect(classMethod).toBeDefined();
      const expected = queries.getMethodSource(on, 'Array', true, classMethod.selector);
      notices();
      const search = startSearch(on, 500);

      const source = queries.methodSource(
        on,
        'Array',
        true,
        classMethod.selector,
        0,
        dict,
        clickWait(),
      );

      await expect(search).resolves.toBe('searched');
      expect(await source).toBe(expected);
      expect(expected.length).toBeGreaterThan(0);
    });

    it('loads a class and its hierarchy once the run ends', async () => {
      const on = loggedInSession();
      const dict = globalsIndex(on);
      notices();
      const search = startSearch(on, 500);

      const envs = queries.getClassEnvironmentsAsync(on, dict, 'Object', 0, clickWait());
      const hierarchy = queries.getClassHierarchyAsync(on, 'Object', dict, clickWait());
      const row = queries.classRowContents(on, 'Object', dict, clickWait());

      await expect(search).resolves.toBe('searched');
      expect((await envs).length).toBeGreaterThan(0);
      expect((await hierarchy).length).toBeGreaterThan(0);
      expect(await row).toMatchObject({ instVarNames: [], classVarNames: [] });
    });

    it('waits for a stopped run to clean up, says Force Stop while it does, then loads', async () => {
      const on = loggedInSession();
      const dict = globalsIndex(on);
      const said = notices();
      const wait = clickWait();
      // The ensure: block keeps the gem busy after the stop, as a slow clean-up would.
      const search = queries
        .nbQueryExecutorUsing(on)(
          `[(Delay forSeconds: 5) wait] ensure: [(Delay forMilliseconds: 700) wait]. 'searched'`,
        )
        .catch((e: unknown) => e);
      await vi.waitFor(() => expect(isRunning(on)).toBe(true));
      await new Promise((resolve) => setTimeout(resolve, 100));
      cancelRunOn(on);

      const listing = await queries.getDictionaryListingAsync(on, dict, wait);

      expect(listing.entries.length).toBeGreaterThan(0);
      expect(wait.onWaitForRun).toHaveBeenCalledTimes(1);
      expect(said.stillRunning).toHaveBeenCalledWith(on);
      expect(said.runInProgress).not.toHaveBeenCalled();
      expect(await search).toBeInstanceOf(Error);
    });

    it('is never sent once withdrawn while it waits, and the run goes on', async () => {
      const on = loggedInSession();
      const dict = globalsIndex(on);
      notices();
      const withdraw = new vscode.CancellationTokenSource();
      const search = startSearch(on, 600);

      const click = queries.getDictionaryListingAsync(on, dict, clickWait(withdraw.token));
      await new Promise((resolve) => setTimeout(resolve, 100));
      withdraw.cancel();

      await expect(click).rejects.toBeInstanceOf(NbCancelledError);
      await expect(search).resolves.toBe('searched');
    });

    it('still answers when withdrawn after it was sent, instead of stopping a short read', async () => {
      const on = loggedInSession();
      const dict = globalsIndex(on);
      const withdraw = new vscode.CancellationTokenSource();
      const wait = clickWait(withdraw.token);

      const click = queries.getDictionaryListingAsync(on, dict, wait);
      withdraw.cancel();

      await expect(click).resolves.toMatchObject({ entries: expect.any(Array) });
      expect(wait.onWaitForRun).not.toHaveBeenCalled();
    });

    it('lets a method tab wait for the run to end before it opens, sending nothing meanwhile', async () => {
      const on = loggedInSession();
      const said = notices();
      const wait = clickWait();
      const order: string[] = [];
      const search = startSearch(on, 600).then(() => order.push('search'));
      const sent = vi.spyOn(on, 'GciTsNbExecute');

      await queries.waitForRunToEnd(on, wait);
      order.push('open');
      await search;

      expect(order).toEqual(['search', 'open']);
      expect(sent).not.toHaveBeenCalled();
      expect(wait.onWaitForRun).toHaveBeenCalledTimes(1);
      expect(said.runInProgress).not.toHaveBeenCalled();
    });

    it("queues a click behind Jasper's own short read without a progress bar, as any read", async () => {
      const on = loggedInSession();
      const said = notices();
      const wait = clickWait();
      const read = queries.queuedNbQueryExecutorUsing(on)(
        `(Delay forMilliseconds: 200) wait. 'read'`,
      );

      const click = queries.clickNbQueryExecutorUsing(
        on,
        'GemStone: Loading classes…',
        wait,
      )(`'click'`);

      await expect(Promise.all([read, click])).resolves.toEqual(['read', 'click']);
      expect(wait.onWaitForRun).not.toHaveBeenCalled();
      expect(said.runInProgress).not.toHaveBeenCalled();
    });

    it("waits for Jasper's own short reads too when asked to wait until the session is free", async () => {
      const on = loggedInSession();
      const read = queries.queuedNbQueryExecutorUsing(on)(
        `(Delay forMilliseconds: 300) wait. 'read'`,
      );
      const order: string[] = [];
      void read.then(() => order.push('read'));

      await queries.waitForRunToEnd(on, clickWait(), { untilFree: true });
      order.push('waited');

      expect(order).toEqual(['read', 'waited']);
    });

    it('stops waiting for a method tab once withdrawn, and the run goes on', async () => {
      const on = loggedInSession();
      notices();
      const withdraw = new vscode.CancellationTokenSource();
      const search = startSearch(on, 600);

      const open = queries.waitForRunToEnd(on, clickWait(withdraw.token));
      await new Promise((resolve) => setTimeout(resolve, 100));
      withdraw.cancel();

      await expect(open).rejects.toBeInstanceOf(NbCancelledError);
      await expect(search).resolves.toBe('searched');
    });

    it('says Force Stop when a method tab waits for a stopped run to clean up', async () => {
      const on = loggedInSession();
      const said = notices();
      const search = queries
        .nbQueryExecutorUsing(on)(
          `[(Delay forSeconds: 5) wait] ensure: [(Delay forMilliseconds: 700) wait]. 'searched'`,
        )
        .catch((e: unknown) => e);
      await vi.waitFor(() => expect(isRunning(on)).toBe(true));
      await new Promise((resolve) => setTimeout(resolve, 100));
      cancelRunOn(on);

      await queries.waitForRunToEnd(on, clickWait());

      expect(said.stillRunning).toHaveBeenCalledWith(on);
      expect(await search).toBeInstanceOf(Error);
    });

    it("lets a read made while a click's read runs wait its turn, however long the click's read takes", async () => {
      const on = loggedInSession();
      notices();

      const click = queries.clickNbQueryExecutorUsing(
        on,
        'GemStone: Loading classes…',
        clickWait(),
      )(`(Delay forMilliseconds: 800) wait. 'click'`);
      const next = queries.queuedNbQueryExecutorUsing(on)(`'next'`);

      await expect(Promise.all([click, next])).resolves.toEqual(['click', 'next']);
    });

    it('still waits when a run takes the session while it waits its turn behind a short read', async () => {
      const on = loggedInSession();
      const said = notices();
      const wait = clickWait();
      const order: string[] = [];
      const read = queries.queuedNbQueryExecutorUsing(on)(
        `(Delay forMilliseconds: 300) wait. 'read'`,
      );
      // Started the moment the short read ends, before the click's turn comes.
      const search = read.then(() => startSearch(on, 300).then(() => order.push('search')));

      const click = queries
        .clickNbQueryExecutorUsing(
          on,
          'GemStone: Loading classes…',
          wait,
        )(`'click'`)
        .then((answer) => {
          order.push('click');
          return answer;
        });

      await expect(click).resolves.toBe('click');
      await search;
      expect(order).toEqual(['search', 'click']);
      expect(wait.onWaitForRun).toHaveBeenCalledTimes(1);
      expect(said.runInProgress).not.toHaveBeenCalled();
    });

    it("leaves other queued reads to today's refusal instead of making them wait behind it", async () => {
      const on = loggedInSession();
      const dict = globalsIndex(on);
      notices();
      const search = startSearch(on, 600);
      const click = queries.getDictionaryListingAsync(on, dict, clickWait());
      await new Promise((resolve) => setTimeout(resolve, 50));

      await expect(queries.getDictionaryListingAsync(on, dict)).rejects.toMatchObject({
        gciErrorNumber: GCI_ERR_OP_IN_PROGRESS,
      });
      await search;
      await expect(click).resolves.toMatchObject({ entries: expect.any(Array) });
    });
  });

  describe('queries that wait their turn', () => {
    it('lets a query started behind a short read wait for it, without saying a run is going', async () => {
      const on = loggedInSession();
      const runInProgressNotice = vi.fn();
      setRunInProgressHandler(runInProgressNotice);
      onTestFinished(() => setRunInProgressHandler(undefined));
      const read = queries.queuedNbQueryExecutorUsing(on)(
        `(Delay forMilliseconds: 100) wait. 'read'`,
      );

      const next = queries.executeFetchStringAsync(on, `'next'`);

      await expect(Promise.all([read, next])).resolves.toEqual(['read', 'next']);
      expect(runInProgressNotice).not.toHaveBeenCalled();
    });

    it('refuses a blocking query behind a short read by saying Jasper was reading, with no Stop', async () => {
      const on = loggedInSession();
      const runInProgressNotice = vi.fn();
      setRunInProgressHandler(runInProgressNotice);
      onTestFinished(() => setRunInProgressHandler(undefined));
      const read = queries.queuedNbQueryExecutorUsing(on)(
        `(Delay forMilliseconds: 100) wait. 'read'`,
      );

      expect(() => queries.executeFetchString(on, `'now'`)).toThrow(READ_BUSY_MESSAGE);

      await expect(read).resolves.toBe('read');
      expect(runInProgressNotice).not.toHaveBeenCalled();
    });

    it('answers queries that overlap on one session', async () => {
      const execute = queries.queuedNbQueryExecutorUsing(loggedInSession());

      const first = execute(`(Delay forMilliseconds: 200) wait. 'first'`);
      const second = execute(`'second'`);

      await expect(Promise.all([first, second])).resolves.toEqual(['first', 'second']);
    });

    it('starts a query at once when nothing is queued before it', async () => {
      const transient = loggedInSession();

      const query = queries.queuedNbQueryExecutorUsing(transient)(`'now'`);

      expect(isRunning(transient)).toBe(true);
      await expect(query).resolves.toBe('now');
    });

    it('settles queries in the order they were made', async () => {
      const execute = queries.queuedNbQueryExecutorUsing(loggedInSession());
      const settled: string[] = [];

      await Promise.all([
        execute(`(Delay forMilliseconds: 200) wait. 'slow'`).then((r) => settled.push(r)),
        execute(`'fast'`).then((r) => settled.push(r)),
      ]);

      expect(settled).toEqual(['slow', 'fast']);
    });

    it('answers a later query when an earlier one fails', async () => {
      const execute = queries.queuedNbQueryExecutorUsing(loggedInSession());

      const failing = execute(`(Delay forMilliseconds: 200) wait. nil foo`);
      const later = execute(`'later'`);

      await Promise.all([
        expect(failing).rejects.toBeInstanceOf(queries.BrowserQueryError),
        expect(later).resolves.toBe('later'),
      ]);
    });

    it('is refused as busy while a query outside the queue runs', async () => {
      const transient = loggedInSession();
      const outside = queries.executeFetchStringAsync(
        transient,
        `(Delay forMilliseconds: 200) wait. 'outside'`,
      );

      const queued = queries.queuedNbQueryExecutorUsing(transient)(`'queued'`);

      await Promise.all([
        expect(queued).rejects.toMatchObject({
          constructor: queries.BrowserQueryError,
          gciErrorNumber: GCI_ERR_OP_IN_PROGRESS,
        }),
        expect(outside).resolves.toBe('outside'),
      ]);
    });
  });

  // The gem may answer the soft break, or ignore it (see resendSoftBreak) and leave the runner to
  // give up on the call. A SLOW query rejects as cancelled either way; it would answer 'late' only
  // if the cancel did nothing.
  describe('a query VS Code cancels', () => {
    const SLOW = `(Delay forSeconds: 5) wait. 'late'`;

    // Shorter than the wait a query queued behind a cancelled one gets, so a gem that ignores the
    // break still lets the next query in: the break mostly lands, exercising the clean-up hand-over.
    const BRIEF = `(Delay forMilliseconds: 1500) wait. 'late'`;

    it('rejects as cancelled instead of answering', async () => {
      const transient = loggedInSession();
      const source = new vscode.CancellationTokenSource();
      const query = queries.queuedNbQueryExecutorUsing(transient, undefined, source.token)(SLOW);
      expect(isRunning(transient)).toBe(true);

      source.cancel();

      await expect(query).rejects.toBeInstanceOf(NbCancelledError);
      await sessionLetGo(transient);
    }, 30_000);

    it('leaves the session answering queries, with nothing left behind', async () => {
      const transient = loggedInSession();
      const source = new vscode.CancellationTokenSource();
      const query = queries.queuedNbQueryExecutorUsing(transient, undefined, source.token)(SLOW);
      source.cancel();
      await expect(query).rejects.toBeInstanceOf(NbCancelledError);
      await sessionLetGo(transient);

      const next = queries.queuedNbQueryExecutorUsing(transient)(`'next'`);

      await expect(next).resolves.toBe('next');
      expect(leftBehindIn(transient)).toBe(0);
    }, 30_000);

    it('never sends a query still waiting its turn', async () => {
      const transient = loggedInSession();
      const first = queries.queuedNbQueryExecutorUsing(transient)(
        `(Delay forMilliseconds: 300) wait. 'first'`,
      );
      const source = new vscode.CancellationTokenSource();
      const waiting = queries.queuedNbQueryExecutorUsing(
        transient,
        undefined,
        source.token,
      )(`UserGlobals at: #JasperIssue992 put: true. 'sent'`);
      onTestFinished(() => {
        queries.executeFetchString(
          transient,
          `UserGlobals removeKey: #JasperIssue992 ifAbsent: []. ''`,
        );
      });

      source.cancel();

      await expect(waiting).rejects.toBeInstanceOf(NbCancelledError);
      await expect(first).resolves.toBe('first');
      expect(
        queries.executeFetchString(
          transient,
          `(UserGlobals includesKey: #JasperIssue992) printString`,
        ),
      ).toBe('false');
    });

    it('does not stop the next query when cancelled after its own query answered', async () => {
      const transient = loggedInSession();
      const source = new vscode.CancellationTokenSource();
      await expect(
        queries.queuedNbQueryExecutorUsing(transient, undefined, source.token)(`'done'`),
      ).resolves.toBe('done');
      const next = queries.queuedNbQueryExecutorUsing(transient)(
        `(Delay forMilliseconds: 300) wait. 'next'`,
      );

      source.cancel();

      await expect(next).resolves.toBe('next');
    });

    it('answers a search started straight after a cancel the runner gave up waiting on', async () => {
      const transient = loggedInSession();
      const source = new vscode.CancellationTokenSource();
      const cancelled = queries.queuedNbQueryExecutorUsing(
        transient,
        undefined,
        source.token,
      )(BRIEF);
      source.cancel();
      cancelRunOn(transient); // a second press stops waiting at once, as a slow gem would

      const again = queries.queuedNbQueryExecutorUsing(transient)(`'again'`);

      await expect(cancelled).rejects.toBeInstanceOf(NbCancelledError);
      await expect(again).resolves.toBe('again');
      await sessionLetGo(transient);
    }, 30_000);

    it('answers a search started straight after the cancel', async () => {
      const transient = loggedInSession();
      const source = new vscode.CancellationTokenSource();
      const cancelled = queries.queuedNbQueryExecutorUsing(
        transient,
        undefined,
        source.token,
      )(BRIEF);
      source.cancel();

      const again = queries.queuedNbQueryExecutorUsing(transient)(`'again'`);

      const outcome = await cancelled.catch((e: unknown) => e);
      expect(outcome).toSatisfy((o) => o instanceof NbCancelledError || o === 'late');
      await expect(again).resolves.toBe('again');
      await sessionLetGo(transient);
    }, 30_000);
  });
});

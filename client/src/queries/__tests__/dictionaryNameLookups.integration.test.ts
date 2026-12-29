// Searches must ask a dictionary its name once, not once per class in it, against a live stone.
//
// GemStone answers `aSymbolDictionary name` by searching the dictionary for itself, so a query that
// asks once per class takes time growing with the square of the dictionary's size (issue #1148).
// Each test puts a dictionary on the symbol list that counts how often it is asked its name, fills
// it with classes, and runs one query over it. Queries that name only the dictionaries their rows
// need are also run with a dictionary after it that fails when named, as one the user may not
// read does.
//
// Fully transient: the harness aborts after each test, and the breakpoints test clears its own.

import { describe, it, expect } from 'vitest';
import { useIntegrationTest } from '../../__tests__/useIntegrationTest';
import { GciLibrary } from '../../gciLibrary';
import { implementorsOf, sendersOf } from '../methodSearch';
import { getAllClassNames } from '../getAllClassNames';
import { searchSelectorsAsync } from '../searchSelectors';
import { getAllGlobalNames } from '../getAllGlobalNames';
import { getAllClassCategoriesAsync } from '../getAllClassCategories';
import { discoverTestClasses } from '../discoverTestClasses';
import { getClassHierarchy } from '../getClassHierarchy';
import { getClassDescendantNames } from '../../refactoring/queries/getClassDescendantNames';
import { superclassChains } from '../../assistant/queries/hierarchy';
import { classesFromCode } from '../../assistant/queries/classesFromCode';
import { tableFromCode } from '../../assistant/queries/tableFromCode';
import { profileFromCode } from '../../assistant/queries/profileFromCode';
import { getAllBreakpoints } from '../../debugger/queries/getAllBreakpoints';

const DICT = 'JasperNameCountDict';
const DICT_CLASS = 'JasperNameCountingDictionary';
const ROOT = 'JasperNameCountRoot';
const PREFIX = 'JasperNameCount';
const TEST_PREFIX = 'JasperNameCountTest';
const PROBE = 'jasperNameCountProbe';
const TARGET = 'jasperNameCountTarget';
const COUNTER = 'JasperNameCountSends';
const UNREADABLE = 'JasperNameCountUnreadable';
const CLASS_COUNT = 30;

describe('a query asks a dictionary its name once, however many classes it holds', () => {
  let gci: GciLibrary;
  let session: unknown;
  const exec = (code: string): string => gci.executeAndFetchString(session, code);
  const execNb = (code: string): Promise<string> => Promise.resolve(exec(code));

  useIntegrationTest((c) => {
    gci = c.gciLibrary;
    session = c.session;
  });

  const classNames = Array.from({ length: CLASS_COUNT }, (_, i) => `${PREFIX}${i + 1}`);

  /**
   * DICT, last on the symbol list, holds ROOT, CLASS_COUNT subclasses of it (each defining PROBE,
   * which sends TARGET, in a category of its own), as many TestCase subclasses, and as many
   * globals that are not classes. Its class counts each `name` it is sent in SessionTemps.
   */
  function install(): void {
    exec(`| sl counting dict root |
sl := System myUserProfile symbolList.
counting := SymbolDictionary subclass: '${DICT_CLASS}' instVarNames: #() classVars: #()
  classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals options: #().
counting compileMethod: 'name
  SessionTemps current at: #${COUNTER} put: (SessionTemps current at: #${COUNTER} otherwise: 0) + 1.
  ^ super name' dictionaries: sl category: 'counting' environmentId: 0.
dict := counting new.
dict name: #${DICT}.
sl addLast: dict.
root := Object subclass: '${ROOT}' instVarNames: #() classVars: #() classInstVars: #()
  poolDictionaries: #() inDictionary: dict options: #().
1 to: ${CLASS_COUNT} do: [:i | | cls test |
  cls := root subclass: '${PREFIX}', i printString instVarNames: #() classVars: #()
    classInstVars: #() poolDictionaries: #() inDictionary: dict options: #().
  cls category: '${PREFIX}Category', i printString.
  cls compileMethod: '${PROBE} ^ self ${TARGET}' dictionaries: sl
    category: 'probes' environmentId: 0.
  test := TestCase subclass: '${TEST_PREFIX}', i printString instVarNames: #() classVars: #()
    classInstVars: #() poolDictionaries: #() inDictionary: dict options: #().
  test compileMethod: 'testOne self assert: true' dictionaries: sl category: 'tests'
    environmentId: 0.
  dict at: ('${PREFIX}Global', i printString) asSymbol put: i].
'installed'`);
  }

  const dictIndex = (): number =>
    Number(
      exec(
        `| sl | sl := System myUserProfile symbolList. (sl indexOf: (sl objectNamed: #${DICT})) printString`,
      ),
    );

  /** Puts a dictionary last on the symbol list that raises an error when asked its name. A test
   *  can't commit the security policy a really unreadable dictionary needs, so this stands in. */
  function addUnreadableDictionary(): void {
    exec(`| sl cls d |
sl := System myUserProfile symbolList.
cls := SymbolDictionary subclass: '${UNREADABLE}Dictionary' instVarNames: #() classVars: #()
  classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals options: #().
cls compileMethod: 'name ^ self error: ''not readable''' dictionaries: sl category: 'reading'
  environmentId: 0.
d := cls new.
d at: #${UNREADABLE} put: d.
sl addLast: d.
'added'`);
  }

  /** How often DICT has been asked its name since the last call. */
  const nameSends = (): number =>
    Number(
      exec(`| n | n := SessionTemps current at: #${COUNTER} otherwise: 0.
SessionTemps current removeKey: #${COUNTER} ifAbsent: [nil].
n printString`),
    );

  /** Installs DICT, runs `query` with DICT's symbol-list index, and answers what it returned and
   *  how often DICT was named. */
  async function measure<T>(
    query: (index: number) => T | Promise<T>,
  ): Promise<{ result: T; sends: number }> {
    install();
    const index = dictIndex();
    expect(index).toBeGreaterThan(0);
    nameSends();
    const result = await query(index);
    return { result, sends: nameSends() };
  }

  it('counts every name it is asked, so the other tests can tell once from many', async () => {
    const { sends } = await measure(() =>
      exec(`(System myUserProfile symbolList objectNamed: #${DICT}) name; name. 'ok'`),
    );

    expect(sends).toBe(2);
  });

  it('lists senders of a selector with each method in its dictionary', async () => {
    const { result, sends } = await measure(() => sendersOf(exec, TARGET));

    const mine = result.filter((r) => r.className.startsWith(PREFIX));
    expect(mine).toHaveLength(CLASS_COUNT);
    expect(mine.every((r) => r.dictName === DICT)).toBe(true);
    expect(sends).toBe(1);
  });

  it('lists implementors of a selector with each method in its dictionary', async () => {
    const { result, sends } = await measure(() => implementorsOf(exec, PROBE));

    expect(result).toHaveLength(CLASS_COUNT);
    expect(result.every((r) => r.dictName === DICT)).toBe(true);
    expect(sends).toBe(1);
  });

  it('lists every class name with its dictionary', async () => {
    const { result, sends } = await measure(() => getAllClassNames(exec));

    const mine = result.filter((r) => r.dictName === DICT);
    expect(mine.map((r) => r.className)).toEqual(expect.arrayContaining([ROOT, ...classNames]));
    expect(sends).toBe(1);
  });

  it('finds selectors by name with each class in its dictionary', async () => {
    const { result, sends } = await measure(() =>
      searchSelectorsAsync(execNb, PROBE, { limit: 100, ignoreCase: false }),
    );

    expect(result).toHaveLength(CLASS_COUNT);
    expect(result.every((r) => r.dictName === DICT)).toBe(true);
    expect(sends).toBe(1);
  });

  it('lists every global that is not a class with its dictionary', async () => {
    const { result, sends } = await measure(() => getAllGlobalNames(exec));

    const mine = result.filter((r) => r.name.startsWith(`${PREFIX}Global`));
    expect(mine).toHaveLength(CLASS_COUNT);
    expect(mine.every((r) => r.dictName === DICT)).toBe(true);
    expect(sends).toBe(1);
  });

  it('lists every class category with its dictionary', async () => {
    const { result, sends } = await measure(() => getAllClassCategoriesAsync(execNb));

    const mine = result.filter((r) => r.category.startsWith(`${PREFIX}Category`));
    expect(mine).toHaveLength(CLASS_COUNT);
    expect(mine.every((r) => r.dictName === DICT)).toBe(true);
    expect(sends).toBe(1);
  });

  it('finds every test class with its dictionary', async () => {
    const { result, sends } = await measure(() => discoverTestClasses(exec));

    const mine = result.filter((r) => r.className.startsWith(TEST_PREFIX));
    expect(mine).toHaveLength(CLASS_COUNT);
    expect(mine.every((r) => r.dictName === DICT)).toBe(true);
    expect(sends).toBe(1);
  });

  it("shows a class's subclasses in the hierarchy with their dictionary", async () => {
    const { result, sends } = await measure((index) => getClassHierarchy(exec, ROOT, index));

    const subs = result.filter((r) => r.kind === 'subclass');
    expect(subs).toHaveLength(CLASS_COUNT);
    expect(subs.every((r) => r.dictName === DICT)).toBe(true);
    expect(sends).toBe(1);
  });

  it("lists a class's descendants with their dictionary", async () => {
    const { result, sends } = await measure((index) => getClassDescendantNames(exec, ROOT, index));

    expect(result).toHaveLength(CLASS_COUNT);
    expect(result.every((r) => r.dictName === DICT)).toBe(true);
    expect(sends).toBe(1);
  });

  it("draws each class's superclasses with their dictionary", async () => {
    const { result, sends } = await measure((index) =>
      superclassChains(
        execNb,
        classNames.map((className) => ({ dictIndex: index, dictName: DICT, className })),
      ),
    );

    expect(result).toHaveLength(CLASS_COUNT);
    expect(result.every((chain) => chain.at(-1)?.dictName === DICT)).toBe(true);
    expect(sends).toBe(1);
  });

  it('lists the classes some code answers with their dictionary', async () => {
    const { result, sends } = await measure(() => classesFromCode(exec, `${ROOT} subclasses`));

    expect(result).toHaveLength(CLASS_COUNT);
    expect(result.every((r) => r.dictName === DICT)).toBe(true);
    expect(sends).toBe(1);
  });

  it('tabulates the classes some code answers, each opening in its dictionary', async () => {
    const { result, sends } = await measure(() =>
      tableFromCode(exec, `${ROOT} subclasses asArray`),
    );

    expect(result.rows).toHaveLength(CLASS_COUNT);
    expect(
      result.rows.every((r) => r.opens?.kind === 'class' && r.opens.entry.dictName === DICT),
    ).toBe(true);
    // Once for the class rows and once more for the method rows, which the method searches write.
    expect(sends).toBe(2);
  });

  it('profiles code without asking each class for its dictionary name', async () => {
    const { result, sends } = await measure(() =>
      profileFromCode(exec, `(1 to: 200000) inject: 0 into: [:a :b | a + b]`),
    );

    expect(result.error).toBeUndefined();
    expect(sends).toBe(1);
  });

  it('lists breakpoints with the dictionary of each method', async () => {
    const breakAll = (verb: 'setBreakAtStepPoint: 1' | 'clearAllBreaks'): void => {
      exec(`(System myUserProfile symbolList objectNamed: #${ROOT}) ifNotNil: [:root |
  root subclasses do: [:c | (c compiledMethodAt: #${PROBE}) ${verb}]]. 'ok'`);
    };
    try {
      const { result, sends } = await measure(async () => {
        breakAll('setBreakAtStepPoint: 1');
        nameSends();
        return await getAllBreakpoints(execNb);
      });

      const mine = result.filter((b) => b.className.startsWith(PREFIX));
      expect(mine).toHaveLength(CLASS_COUNT);
      expect(mine.every((b) => b.dictName === DICT)).toBe(true);
      expect(sends).toBe(1);
    } finally {
      breakAll('clearAllBreaks');
    }
  });

  describe('a dictionary that cannot be read, which no row needs', () => {
    it('leaves the drawn superclasses working', async () => {
      const { result } = await measure((index) => {
        addUnreadableDictionary();
        return superclassChains(
          execNb,
          classNames.map((className) => ({ dictIndex: index, dictName: DICT, className })),
        );
      });

      expect(result).toHaveLength(CLASS_COUNT);
      expect(result.every((chain) => chain.at(-1)?.dictName === DICT)).toBe(true);
    });

    it('leaves the classes some code answers working', async () => {
      const { result } = await measure(() => {
        addUnreadableDictionary();
        return classesFromCode(exec, `${ROOT} subclasses`);
      });

      expect(result).toHaveLength(CLASS_COUNT);
      expect(result.every((r) => r.dictName === DICT)).toBe(true);
    });

    it('leaves the breakpoint list working', async () => {
      const { result } = await measure(() => {
        addUnreadableDictionary();
        return getAllBreakpoints(execNb);
      });

      expect(result.filter((b) => b.className.startsWith(PREFIX))).toEqual([]);
    });
  });
});

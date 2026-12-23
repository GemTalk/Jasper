import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

// Mock browserQueries
vi.mock('../browserQueries', () => ({
  BrowserQueryError: class BrowserQueryError extends Error {
    gciErrorNumber: number;
    constructor(message: string, gciErrorNumber = 0) {
      super(message);
      this.gciErrorNumber = gciErrorNumber;
    }
  },
  methodSource: vi.fn(async () => 'at: index\n  ^self basicAt: index'),
  baseMethodSource: vi.fn(async () => 'isVowel\n  ^ base impl'),
  getClassDefinition: vi.fn(() => "Object subclass: 'Array'\n  instVarNames: #()"),
  classDefinition: vi.fn(async () => "Object subclass: 'Array'\n  instVarNames: #()"),
  classCategory: vi.fn(async () => ''),
  classExistsInDictionary: vi.fn(() => false),
  recategorizeClass: vi.fn(),
  // The class-category recorder's read, taken either side of a definition save so a
  // category-only change is still undoable (#434).
  getClassesWithCategory: vi.fn(() => [] as unknown[]),
  getClassComment: vi.fn(() => 'An ordered collection.'),
  getStoredClassComment: vi.fn(() => 'An ordered collection.'),
  storedClassComment: vi.fn(async () => 'An ordered collection.'),
  compileMethod: vi.fn(() => 'Compiled: Array >> at:'),
  compileClassDefinition: vi.fn(),
  redefineClass: vi.fn(),
  // Answers what the real query answers on success — the provider now checks it, because
  // setClassComment reports an unresolvable class by RETURNING a status string.
  setClassComment: vi.fn(() => 'Comment set: Array'),
  canClassBeWritten: vi.fn(() => true),
  defaultQueryExecutorUsing: vi.fn(() => () => ''),
  // Listing queries used by readDirectory (the breadcrumb drill-down).
  getDictionaryNames: vi.fn(() => ['UserGlobals', 'Globals']),
  getClassNames: vi.fn(() => ['Array', 'OrderedCollection']),
  getMethodCategories: vi.fn(() => ['accessing', 'testing']),
  getMethodList: vi.fn(() => [
    { isMeta: false, category: 'accessing', selector: 'at:' },
    { isMeta: false, category: 'accessing', selector: 'at:put:' },
    { isMeta: false, category: 'testing', selector: 'isEmpty' },
    { isMeta: true, category: 'instance creation', selector: 'new' },
  ]),
}));

// The undo recorder's one round trip. Stubbed so a save's snapshot is data the test
// controls, rather than a live doit (#434).
vi.mock('../undo/queries/methodSlotQueries', () => ({
  captureMethodSlots: vi.fn(),
  applyMethodSlotOps: vi.fn(),
}));
vi.mock('../undo/queries/classSlotQueries', () => ({
  captureClassSlots: vi.fn(() => []),
  applyClassSlotOps: vi.fn(),
  forgetStashKeys: vi.fn(),
  newStashKey: vi.fn(() => 'JasperUndoStash_1'),
  adoptStashKeys: vi.fn(),
  releaseStashKeys: vi.fn(),
}));

// Keep the real gciLog but spy logInfo so the recategorize soft-failure log is observable.
vi.mock('../gciLog', async (orig) => ({
  ...(await orig()),
  logInfo: vi.fn(),
}));

import {
  Uri,
  FileChangeType,
  FilePermission,
  window,
  languages,
  TabInputText,
  TabInputTextDiff,
  workspace,
} from '../__mocks__/vscode';
import type { FileSystemProvider } from 'vscode';
import { logInfo } from '../gciLog';
import {
  GemStoneFileSystemProvider,
  registerGemStoneFileSystem,
  buildMethodUri,
  buildNewClassUri,
  buildNewMethodUri,
  buildClassDefinitionUri,
  buildClassCommentUri,
  isClassCommentUri,
  closeGemstoneTabsForSession,
  installStaleGemstoneTabReaper,
  escapeSelectorSlashes,
  unescapeSelectorSlashes,
  tabInputUri,
  parseUri,
  parseDirUri,
  parseMethodUri,
  isMethodEditorUri,
  listOpenGemstoneTabs,
  classCompiledTarget,
} from '../gemstoneFileSystemProvider';
import { SessionManager } from '../sessionManager';
import {
  _resetAutoCommitStateForTests,
  registerSessionAutoCommit,
} from '../autoCommit/autoCommitState';
import { autoCommitAfterWrite, setAutoCommitFailureHandler } from '../autoCommit/autoCommitRunner';
import * as queries from '../browserQueries';
import { BrowserQueryError } from '../browserQueries';
import type { ClassRedefinition } from '../browserQueries';
import type { ExportManager } from '../exportManager';
import { captureMethodSlots } from '../undo/queries/methodSlotQueries';
import { captureClassSlots, releaseStashKeys } from '../undo/queries/classSlotQueries';
import {
  claimSave,
  peekUndoEntry,
  popUndoEntry,
  resetUndoStacks,
  UndoCollector,
} from '../undo/undoStack';
import { fakeActiveSession } from './fakeActiveSession';
import { onDidChangeMethods } from '../methodsChanged';

// `clearAllMocks` clears recorded CALLS without removing an implementation, so a
// `mockReturnValue` set anywhere in this file stays in force for every test that runs after
// it — and the file's order is SHUFFLED, so which tests those are changes per seed. Every
// mock a suite below sets persistently is put back to its factory default here, per test.
//
// Not hypothetical, twice over: a leaked capture turned a plain writeFile toast into one
// carrying an Undo button, and a leaked `compileMethod` made "shows success message after
// compiling a method" assert `Array>>#at:` against a toast naming `Array>>#total`. Both
// appear only under some seeds, which is the worst way to find out.
beforeEach(() => {
  vi.mocked(captureMethodSlots).mockReset();
  vi.mocked(captureClassSlots).mockReset();
  vi.mocked(queries.compileMethod).mockReturnValue('Compiled: Array >> at:');
  vi.mocked(queries.compileClassDefinition).mockReset();
  vi.mocked(queries.redefineClass).mockReset();
  _resetAutoCommitStateForTests();
  setAutoCommitFailureHandler(undefined);
  commit = vi.fn(() => COMMIT_OK);
  // The auto-commit block gives these a write-through implementation; `clearAllMocks` clears
  // calls but not implementations, and the suite shuffles.
  vi.mocked(queries.recategorizeClass).mockReset();
  vi.mocked(queries.compileMethod).mockReset();
  vi.mocked(queries.compileMethod).mockReturnValue('Compiled: Array >> at:');
  // A new-class test whose save never reaches the overwrite check leaves its "already exists"
  // answer queued for the next test's check.
  vi.mocked(queries.classExistsInDictionary).mockReset().mockReturnValue(false);
});

const COMMIT_OK = { success: true, err: { number: 0, message: '' } };

/** The definition save's answer; with no `changes`, a save that made no new version. */
function redefined(className: string, changes: Partial<ClassRedefinition> = {}): ClassRedefinition {
  return {
    className,
    newVersion: false,
    oldDefinition: '',
    newDefinition: '',
    reversionedSubclasses: [],
    notCopied: [],
    notReversioned: [],
    ...changes,
  };
}
// Reassigned per test so the auto-commit block below can count commits on a fresh spy.
let commit = vi.fn(() => COMMIT_OK);

function makeSession(id = 1, gs_user = 'DataCurator') {
  return fakeActiveSession({
    id,
    gci: {
      get GciTsCommit() {
        return commit;
      },
    },
    handle: {},
    login: { label: 'Test', gs_user },
    stoneVersion: '3.7.2',
  });
}

function makeSessionManager(gs_user = 'DataCurator') {
  const session = makeSession(1, gs_user);
  return {
    getSessions: vi.fn(() => [session]),
    getSession: vi.fn((id: number) => (id === 1 ? session : undefined)),
    getSelectedSession: vi.fn(() => session),
  } as unknown as SessionManager;
}

describe('GemStoneFileSystemProvider', () => {
  let provider: GemStoneFileSystemProvider;

  beforeEach(() => {
    vi.clearAllMocks();
    provider = new GemStoneFileSystemProvider(makeSessionManager());
  });

  describe('notifyChanged', () => {
    it('announces a document the stone changed, so an open editor re-reads it', () => {
      const uri = Uri.parse('gemstone://1/UserGlobals/Widget/definition/Widget');
      const seen: unknown[] = [];
      provider.onDidChangeFile((events) => seen.push(...events));

      provider.notifyChanged(uri);

      expect(seen).toEqual([{ type: FileChangeType.Changed, uri }]);
    });
  });

  describe('stat', () => {
    it('returns a file stat', () => {
      const stat = provider.stat(Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A'));
      expect(stat.type).toBe(1); // FileType.File
      expect(stat.ctime).toBe(0);
      expect(stat.mtime).toBeGreaterThan(0);
    });

    it('does not permission-check method URIs — the save path is the source of truth', () => {
      provider.stat(Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A'));
      expect(queries.canClassBeWritten).not.toHaveBeenCalled();
    });

    it('leaves method-source editors writable', () => {
      const stat = provider.stat(Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A'));
      expect(stat.permissions).toBeUndefined();
    });

    it('leaves class-definition editors writable', () => {
      const stat = provider.stat(Uri.parse('gemstone://1/Globals/Array/definition'));
      expect(stat.permissions).toBeUndefined();
    });

    it('leaves class-comment editors writable', () => {
      const stat = provider.stat(Uri.parse('gemstone://1/Globals/Array/comment'));
      expect(stat.permissions).toBeUndefined();
    });

    it('returns read-only for an override-diff view URI', () => {
      const stat = provider.stat(
        Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A%20(base)?base=1'),
      );
      expect(stat.permissions).toBe(FilePermission.Readonly);
    });

    it('always returns writable for new-class URIs without calling canClassBeWritten', () => {
      const stat = provider.stat(Uri.parse('gemstone://1/UserGlobals/new-class'));
      expect(stat.permissions).toBeUndefined();
      expect(queries.canClassBeWritten).not.toHaveBeenCalled();
    });

    it('always returns writable for new-method URIs without calling canClassBeWritten', () => {
      const stat = provider.stat(
        Uri.parse('gemstone://1/Globals/Array/instance/accessing/new-method'),
      );
      expect(stat.permissions).toBeUndefined();
      expect(queries.canClassBeWritten).not.toHaveBeenCalled();
    });

    it('returns writable when session is not found', () => {
      const mgr = {
        getSessions: vi.fn(() => []),
        getSession: vi.fn(() => undefined),
      } as unknown as SessionManager;
      const p = new GemStoneFileSystemProvider(mgr);
      const stat = p.stat(Uri.parse('gemstone://99/Globals/Array/instance/accessing/at%3A'));
      expect(stat.permissions).toBeUndefined();
    });
  });

  describe('parseDirUri (breadcrumb drill-down classification)', () => {
    it('classifies the session root as the dictionary list', () => {
      expect(parseDirUri(Uri.parse('gemstone://1/'))?.kind).toBe('root');
      expect(parseDirUri(Uri.parse('gemstone://1'))?.kind).toBe('root');
    });

    it('classifies a dictionary, a class, a side, and a category', () => {
      expect(parseDirUri(Uri.parse('gemstone://1/Globals'))).toMatchObject({
        kind: 'dict',
        dictName: 'Globals',
      });
      expect(parseDirUri(Uri.parse('gemstone://1/Globals/Array'))).toMatchObject({
        kind: 'class',
        className: 'Array',
      });
      expect(parseDirUri(Uri.parse('gemstone://1/Globals/Array/instance'))).toMatchObject({
        kind: 'side',
        isMeta: false,
      });
      expect(parseDirUri(Uri.parse('gemstone://1/Globals/Array/class'))).toMatchObject({
        kind: 'side',
        isMeta: true,
      });
      expect(parseDirUri(Uri.parse('gemstone://1/Globals/Array/instance/accessing'))).toMatchObject(
        {
          kind: 'category',
          category: 'accessing',
          isMeta: false,
        },
      );
    });

    it('reverses the slash sentinel so a category crumb matches the real category name', () => {
      // The path segment carries `File I⁄O`; a MethodItem's category says `File I/O`.
      // Without the reversal the two never compare equal and the crumb lists nothing.
      const uri = Uri.parse(
        `gemstone://1/Globals/SmallInteger/instance/${escapeSelectorSlashes('File I/O')}`,
      );

      expect(parseDirUri(uri)).toMatchObject({ kind: 'category', category: 'File I/O' });
    });

    it('carries the ?dict index into deeper levels for scoped lookups', () => {
      expect(parseDirUri(Uri.parse('gemstone://1/Globals/Array?dict=7'))).toMatchObject({
        kind: 'class',
        className: 'Array',
        dictIndex: 7,
      });
    });

    it('does NOT classify real files as directories', () => {
      // method, definition, comment, new-class, new-method are files parseUri owns
      expect(
        parseDirUri(Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A')),
      ).toBeNull();
      expect(parseDirUri(Uri.parse('gemstone://1/Globals/Array/definition'))).toBeNull();
      expect(parseDirUri(Uri.parse('gemstone://1/Globals/Array/comment'))).toBeNull();
      expect(parseDirUri(Uri.parse('gemstone://1/UserGlobals/new-class'))).toBeNull();
      expect(
        parseDirUri(Uri.parse('gemstone://1/Globals/Array/instance/accessing/new-method')),
      ).toBeNull();
      // The 5-segment definition/comment display variants stay files too.
      expect(parseDirUri(Uri.parse('gemstone://1/Globals/Array/definition/Array'))).toBeNull();
    });

    it('ignores non-gemstone schemes', () => {
      expect(parseDirUri(Uri.parse('file:///Globals/Array'))).toBeNull();
    });
  });

  describe('stat (directory levels)', () => {
    it('reports a read-only Directory for an intermediate breadcrumb URI', () => {
      const stat = provider.stat(Uri.parse('gemstone://1/Globals/Array/instance'));
      expect(stat.type).toBe(2); // FileType.Directory
      expect(stat.permissions).toBe(FilePermission.Readonly);
    });

    it('still reports a File for a method URI', () => {
      const stat = provider.stat(Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A'));
      expect(stat.type).toBe(1); // FileType.File
    });
  });

  describe('readDirectory (breadcrumb drill-down listing)', () => {
    it('lists dictionaries at the root', () => {
      const entries = provider.readDirectory(Uri.parse('gemstone://1/'));
      expect(entries).toEqual([
        ['UserGlobals', 2],
        ['Globals', 2],
      ]);
    });

    it('lists classes in a dictionary', () => {
      const entries = provider.readDirectory(Uri.parse('gemstone://1/Globals'));
      expect(entries).toEqual([
        ['Array', 2],
        ['OrderedCollection', 2],
      ]);
    });

    it('lists the two sides plus the class definition under a class', () => {
      const entries = provider.readDirectory(Uri.parse('gemstone://1/Globals/Array'));
      expect(entries).toEqual([
        ['instance', 2],
        ['class', 2],
        ['definition', 1],
      ]);
    });

    it('lists method categories under a side', () => {
      const entries = provider.readDirectory(Uri.parse('gemstone://1/Globals/Array/instance'));
      expect(entries).toEqual([
        ['accessing', 2],
        ['testing', 2],
      ]);
    });

    it('lists only the selectors of the matching side and category', () => {
      const entries = provider.readDirectory(
        Uri.parse('gemstone://1/Globals/Array/instance/accessing'),
      );
      expect(entries).toEqual([
        ['at:', 1],
        ['at:put:', 1],
      ]);
    });

    it('escapes slashes in binary selectors so they survive the URI path', () => {
      vi.mocked(queries.getMethodList).mockReturnValueOnce([
        { isMeta: false, category: 'arithmetic', selector: '/' },
      ]);
      const entries = provider.readDirectory(
        Uri.parse('gemstone://1/Globals/Number/instance/arithmetic'),
      );
      expect(entries).toEqual([[escapeSelectorSlashes('/'), 1]]);
      expect(entries[0][0]).not.toContain('/');
    });

    it('escapes slashes in method categories so they stay one path segment', () => {
      vi.mocked(queries.getMethodCategories).mockReturnValueOnce(['File I/O', 'accessing']);
      const entries = provider.readDirectory(
        Uri.parse('gemstone://1/Globals/SmallInteger/instance'),
      );

      expect(entries).toEqual([
        [escapeSelectorSlashes('File I/O'), 2],
        ['accessing', 2],
      ]);
      expect(entries[0][0]).not.toContain('/');
    });

    it('lists the methods of a category containing a slash, picked from the side crumb', () => {
      // The full breadcrumb round trip: the name readDirectory hands VS Code for the
      // side level is appended to the path, and must drill back into that category.
      vi.mocked(queries.getMethodCategories).mockReturnValueOnce(['File I/O']);
      vi.mocked(queries.getMethodList).mockReturnValueOnce([
        { isMeta: false, category: 'File I/O', selector: 'toServerTextFile:' },
        { isMeta: false, category: 'accessing', selector: 'at:' },
      ]);
      const side = Uri.parse('gemstone://1/Globals/SmallInteger/instance');
      const [[categoryName]] = provider.readDirectory(side);

      const entries = provider.readDirectory(side.with({ path: `${side.path}/${categoryName}` }));

      expect(entries).toEqual([['toServerTextFile:', 1]]);
    });

    it('returns an empty listing when a query throws (no broken breadcrumb)', () => {
      vi.mocked(queries.getClassNames).mockImplementationOnce(() => {
        throw new BrowserQueryError('session busy');
      });
      expect(provider.readDirectory(Uri.parse('gemstone://1/Globals'))).toEqual([]);
    });

    it('returns an empty listing for a dead session without reaping tabs', () => {
      const mgr = {
        getSessions: vi.fn(() => []),
        getSession: vi.fn(() => undefined),
      } as unknown as SessionManager;
      const p = new GemStoneFileSystemProvider(mgr);
      expect(p.readDirectory(Uri.parse('gemstone://99/Globals'))).toEqual([]);
    });
  });

  describe('readFile', () => {
    it('reads a method source', async () => {
      const uri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A');
      const content = new TextDecoder().decode(await provider.readFile(uri));
      expect(content).toBe('at: index\n  ^self basicAt: index');
      expect(queries.methodSource).toHaveBeenCalledWith(
        expect.objectContaining({ id: 1 }),
        'Array',
        false,
        'at:',
        0,
        'Globals',
      );
    });

    it('reads a class-side method source', async () => {
      const uri = Uri.parse('gemstone://1/Globals/Array/class/creation/new%3A');
      await provider.readFile(uri);
      expect(queries.methodSource).toHaveBeenCalledWith(
        expect.anything(),
        'Array',
        true,
        'new:',
        0,
        'Globals',
      );
    });

    it('reads a method source with environment from query param', async () => {
      const uri = Uri.parse('gemstone://1/Globals/Array/instance/python/__len__?env=2');
      await provider.readFile(uri);
      expect(queries.methodSource).toHaveBeenCalledWith(
        expect.anything(),
        'Array',
        false,
        '__len__',
        2,
        'Globals',
      );
    });

    it('reads the persistent base source for a ?base=1 method URI', async () => {
      const uri = Uri.parse('gemstone://1/Globals/Character/instance/converting/isVowel?base=1');
      const content = new TextDecoder().decode(await provider.readFile(uri));
      expect(queries.baseMethodSource).toHaveBeenCalledWith(
        expect.anything(),
        'Character',
        false,
        'isVowel',
        0,
        'Globals',
      );
      expect(queries.methodSource).not.toHaveBeenCalled();
      expect(content).toContain('base impl');
    });

    it('reads the session/merged source (not base) for a plain method URI', async () => {
      const uri = Uri.parse('gemstone://1/Globals/Character/instance/converting/isVowel');
      await provider.readFile(uri);
      expect(queries.methodSource).toHaveBeenCalled();
      expect(queries.baseMethodSource).not.toHaveBeenCalled();
    });

    it('strips the " (base)" diff label to recover the real selector', async () => {
      const uri = Uri.parse(
        'gemstone://1/Globals/Character/instance/converting/isVowel%20(base)?base=1',
      );
      await provider.readFile(uri);
      expect(queries.baseMethodSource).toHaveBeenCalledWith(
        expect.anything(),
        'Character',
        false,
        'isVowel',
        0,
        'Globals',
      );
    });

    it('strips the " (session override)" diff label to recover the real selector', async () => {
      const uri = Uri.parse(
        'gemstone://1/Globals/Character/instance/converting/isVowel%20(session%20override)',
      );
      await provider.readFile(uri);
      expect(queries.methodSource).toHaveBeenCalledWith(
        expect.anything(),
        'Character',
        false,
        'isVowel',
        0,
        'Globals',
      );
    });

    it('recovers a binary selector containing a slash', async () => {
      const uri = Uri.parse(
        `gemstone://1/Globals/FileReference/instance/accessing/${encodeURIComponent('/')}`,
      );
      await provider.readFile(uri);
      expect(queries.methodSource).toHaveBeenCalledWith(
        expect.anything(),
        'FileReference',
        false,
        '/',
        0,
        'Globals',
      );
    });

    it('recovers a binary selector made only of slashes', async () => {
      const uri = Uri.parse(
        `gemstone://1/Globals/Number/instance/arithmetic/${encodeURIComponent('//')}`,
      );
      await provider.readFile(uri);
      expect(queries.methodSource).toHaveBeenCalledWith(
        expect.anything(),
        'Number',
        false,
        '//',
        0,
        'Globals',
      );
    });

    it('recovers a slash selector escaped with the sentinel (the real open path)', async () => {
      const seg = encodeURIComponent(escapeSelectorSlashes('/'));
      const uri = Uri.parse(`gemstone://1/Globals/FileReference/class/cross%20platform/${seg}`);
      await provider.readFile(uri);
      expect(queries.methodSource).toHaveBeenCalledWith(
        expect.anything(),
        'FileReference',
        true,
        '/',
        0,
        'Globals',
      );
    });

    it('reads a class definition, scoped to the dictionary (name fallback when no ?dict)', async () => {
      const uri = Uri.parse('gemstone://1/Globals/Array/definition');
      const content = new TextDecoder().decode(await provider.readFile(uri));
      expect(content).toContain("Object subclass: 'Array'");
      expect(queries.classDefinition).toHaveBeenCalledWith(expect.anything(), 'Array', 'Globals');
    });

    it('scopes a class definition to the SymbolList index given by ?dict', async () => {
      await provider.readFile(Uri.parse('gemstone://1/Globals/Array/definition?dict=9'));
      expect(queries.classDefinition).toHaveBeenCalledWith(expect.anything(), 'Array', 9);
    });

    /**
     * The STORED comment, not `cls comment`. For a class with none, `cls comment`
     * answers GemStone's synthesised "No class-specific documentation for X…"
     * placeholder — and handing that to an editor makes it editable text, so
     * Ctrl+Z lands on the boilerplate and saving writes it in as a real comment.
     */
    it('reads the comment a class actually stores, scoped to the dictionary', async () => {
      const uri = Uri.parse('gemstone://1/Globals/Array/comment');
      const content = new TextDecoder().decode(await provider.readFile(uri));
      expect(content).toBe('An ordered collection.');
      expect(queries.storedClassComment).toHaveBeenCalledWith(
        expect.anything(),
        'Array',
        'Globals',
      );
      expect(queries.getClassComment).not.toHaveBeenCalled();
    });

    it('opens empty for a class with no comment of its own', async () => {
      vi.mocked(queries.storedClassComment).mockResolvedValueOnce('');

      const content = new TextDecoder().decode(
        await provider.readFile(Uri.parse('gemstone://1/Globals/Array/comment')),
      );

      // Empty means undo can mean "no comment": there is nothing to return to but
      // nothing.
      expect(content).toBe('');
    });

    it('returns new-class template with dictionary name', async () => {
      const uri = Uri.parse('gemstone://1/UserGlobals/new-class');
      const content = new TextDecoder().decode(await provider.readFile(uri));
      expect(content).toContain("Object subclass: 'NameOfClass'");
      expect(content).toContain('inDictionary: UserGlobals');
    });

    it('new-class template always includes an editable category line, defaulting to User Classes when none was selected', async () => {
      const uri = Uri.parse('gemstone://1/UserGlobals/new-class');
      const content = new TextDecoder().decode(await provider.readFile(uri));
      expect(content).toContain("category: 'User Classes'\n  options: #()");
    });

    it('new-class template pre-fills the selected category when one was passed', async () => {
      const uri = Uri.parse('gemstone://1/UserGlobals/new-class?category=Kernel-Numbers');
      const content = new TextDecoder().decode(await provider.readFile(uri));
      expect(content).toContain("category: 'Kernel-Numbers'\n  options: #()");
    });

    it('new-class template pre-fills a selected category containing "%"', async () => {
      const uri = Uri.parse('gemstone://1/UserGlobals/new-class?category=50%25%20off');
      const content = new TextDecoder().decode(await provider.readFile(uri));
      expect(content).toContain("category: '50% off'\n  options: #()");
    });

    it('new-class template pre-fills a selected category containing "&"', async () => {
      const uri = buildNewClassUri(1, 'UserGlobals', 'Logical & Bits');
      const content = new TextDecoder().decode(await provider.readFile(uri));
      expect(content).toContain("category: 'Logical & Bits'\n  options: #()");
    });

    it('returns new-method template', async () => {
      const uri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/new-method');
      const content = new TextDecoder().decode(await provider.readFile(uri));
      expect(content).toContain('messageSelector');
      expect(content).toContain('"comment"');
    });

    it('fails a method read with the error that refused it', async () => {
      const refusal = new Error('Session is busy');
      vi.mocked(queries.methodSource).mockRejectedValueOnce(refusal);

      const read = provider.readFile(
        Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A'),
      );

      await expect(read).rejects.toBe(refusal);
    });

    it('throws FileNotFound for invalid URI', async () => {
      const uri = Uri.parse('gemstone://1/too/few');
      await expect(provider.readFile(uri)).rejects.toThrow();
    });
  });

  describe('writeFile', () => {
    const encode = (s: string) => new TextEncoder().encode(s);

    /**
     * One SAVE is one change as far as auto-commit is concerned (issue #254).
     *
     * `browserQueries` is mocked here, so the real `writing` wrapper never runs — these make
     * the mocked queries do what the real ones do, call `autoCommitAfterWrite`, which is
     * what the provider's deferred region has to coalesce. That the wrapper itself commits
     * is pinned separately, in browserQueriesAutoCommit.test.ts.
     */
    describe('and auto-commit', () => {
      const writeThrough = () => {
        const session = makeSession();
        vi.mocked(queries.compileMethod).mockImplementation(() => {
          autoCommitAfterWrite(session, 'test write');
          return 'Compiled: Array >> at:';
        });
        vi.mocked(queries.redefineClass).mockImplementation(() => {
          autoCommitAfterWrite(session, 'test write');
          return redefined('Array');
        });
        vi.mocked(queries.recategorizeClass).mockImplementation(() => {
          autoCommitAfterWrite(session, 'test write');
          return 'Recategorized: Array';
        });
      };

      it('commits a method save once', () => {
        registerSessionAutoCommit(1, true);
        writeThrough();

        provider.writeFile(
          Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A'),
          encode('at: index\n  ^self basicAt: index'),
          { create: false, overwrite: true },
        );

        expect(commit).toHaveBeenCalledTimes(1);
      });

      it('commits a class-definition save ONCE, not once per write', () => {
        // A definition save writes the definition and then its category. A commit between
        // them would put a class in the repository filed under the category it is being
        // moved out of.
        registerSessionAutoCommit(1, true);
        writeThrough();

        provider.writeFile(
          Uri.parse('gemstone://1/Globals/Array/definition'),
          encode("category: 'Kernel'\nObject subclass: 'Array'\n  instVarNames: #()"),
          { create: false, overwrite: true },
        );

        expect(queries.redefineClass).toHaveBeenCalled();
        expect(commit).toHaveBeenCalledTimes(1);
      });

      it('commits nothing when the compile fails', () => {
        // Nothing wrote, so there is nothing owed and nothing to commit.
        registerSessionAutoCommit(1, true);
        vi.mocked(queries.compileMethod).mockImplementation(() => {
          throw new queries.BrowserQueryError('does not compile (line 2)');
        });

        expect(() =>
          provider.writeFile(
            Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A'),
            encode('at: index\n  ^'),
            { create: false, overwrite: true },
          ),
        ).toThrow('does not compile');

        expect(commit).not.toHaveBeenCalled();
      });

      it('commits nothing on a session that never armed it', () => {
        writeThrough();

        provider.writeFile(
          Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A'),
          encode('at: index\n  ^self basicAt: index'),
          { create: false, overwrite: true },
        );

        expect(commit).not.toHaveBeenCalled();
      });
    });

    it('compiles a method on save', () => {
      const uri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A');
      provider.writeFile(uri, encode('at: index\n  ^self basicAt: index'), {
        create: false,
        overwrite: true,
      });
      expect(queries.compileMethod).toHaveBeenCalledWith(
        expect.anything(),
        'Array',
        false,
        'accessing',
        'at: index\n  ^self basicAt: index',
        0,
        'Globals',
      );
    });

    it('compiles a method with environment on save', () => {
      const uri = Uri.parse('gemstone://1/Globals/Array/instance/python/__len__?env=1');
      provider.writeFile(uri, encode('__len__\n  ^self size'), { create: false, overwrite: true });
      expect(queries.compileMethod).toHaveBeenCalledWith(
        expect.anything(),
        'Array',
        false,
        'python',
        '__len__\n  ^self size',
        1,
        'Globals',
      );
    });

    it('confirms a method compile when the class is writable', () => {
      const uri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A');

      provider.writeFile(uri, encode('at: index\n  ^self basicAt: index'), {
        create: false,
        overwrite: true,
      });

      expect(window.showInformationMessage).toHaveBeenCalledWith(
        expect.stringContaining('Compiled method'),
      );
    });

    it('warns that the save did not persist when a method compiles into a non-writable class', () => {
      vi.mocked(queries.canClassBeWritten).mockReturnValueOnce(false);
      const uri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A');

      provider.writeFile(uri, encode('at: index\n  ^self basicAt: index'), {
        create: false,
        overwrite: true,
      });

      expect(window.showWarningMessage).toHaveBeenCalledWith(
        expect.stringContaining('NOT persisted'),
      );
      expect(window.showInformationMessage).not.toHaveBeenCalled();
    });

    it('compiles a class definition on save', () => {
      const uri = Uri.parse('gemstone://1/Globals/Array/definition');
      const source = "Object subclass: 'Array'\n  instVarNames: #()";
      vi.mocked(queries.redefineClass).mockReturnValueOnce(redefined('Array'));
      provider.writeFile(uri, encode(source), { create: false, overwrite: true });
      expect(vi.mocked(queries.redefineClass).mock.calls[0][1]).toBe(source);
    });

    it('warns that the save did not persist when an existing class definition recompiles transiently', () => {
      vi.mocked(queries.canClassBeWritten).mockReturnValueOnce(false);
      vi.mocked(queries.redefineClass).mockReturnValueOnce(redefined('Array'));
      const uri = Uri.parse('gemstone://1/Globals/Array/definition');

      provider.writeFile(uri, encode("Object subclass: 'Array'\n  instVarNames: #()"), {
        create: false,
        overwrite: true,
      });

      expect(window.showWarningMessage).toHaveBeenCalledWith(
        expect.stringContaining('NOT persisted'),
      );
    });

    it('sets class comment on save, scoped to the dictionary', () => {
      const uri = Uri.parse('gemstone://1/Globals/Array/comment?dict=9');
      provider.writeFile(uri, encode('Updated comment'), { create: false, overwrite: true });
      expect(queries.setClassComment).toHaveBeenCalledWith(
        expect.anything(),
        'Array',
        'Updated comment',
        9,
      );
    });

    it('reports a comment save the stone refused, instead of confirming it', () => {
      vi.mocked(queries.setClassComment).mockReturnValueOnce('Class not found: Array');
      const uri = Uri.parse('gemstone://1/Globals/Array/comment?dict=9');

      provider.writeFile(uri, encode('Updated comment'), { create: false, overwrite: true });

      expect(window.showWarningMessage).toHaveBeenCalledWith(
        expect.stringContaining('was not saved: Class not found: Array'),
      );
      expect(window.showInformationMessage).not.toHaveBeenCalled();
    });

    /**
     * The Explorer's 📖 button is gated on the class carrying a comment, and a
     * comment save fires no compile event — so without this the button appeared
     * only after Refresh GemStone Explorer, and never went away again.
     */
    describe('announcing a comment save', () => {
      const saved = (text: string) => {
        const seen: unknown[] = [];
        const sub = provider.onClassCommentSaved((e) => seen.push(e));
        provider.writeFile(Uri.parse('gemstone://1/Globals/Array/comment?dict=9'), encode(text), {
          create: false,
          overwrite: true,
        });
        sub.dispose();
        return seen;
      };

      it('says the class now has a comment', () => {
        expect(saved('Updated comment')).toEqual([
          { sessionId: 1, dictName: 'Globals', className: 'Array', hasComment: true },
        ]);
      });

      it('says it no longer does when the editor was emptied', () => {
        expect(saved('')).toMatchObject([{ className: 'Array', hasComment: false }]);
      });

      // insert-final-newline can leave one behind after the text is deleted.
      it('counts a whitespace-only comment as none', () => {
        expect(saved('\n')).toMatchObject([{ hasComment: false }]);
      });

      it('says nothing when the stone refused the save', () => {
        vi.mocked(queries.setClassComment).mockReturnValueOnce('Class not found: Array');

        expect(saved('Updated comment')).toEqual([]);
      });
    });

    it('compiles new-class on save', () => {
      const uri = Uri.parse('gemstone://1/UserGlobals/new-class');
      const source = "Object subclass: 'MyClass'\n  inDictionary: UserGlobals";
      vi.mocked(queries.redefineClass).mockReturnValueOnce(redefined('MyClass'));
      provider.writeFile(uri, encode(source), { create: true, overwrite: true });
      expect(vi.mocked(queries.redefineClass).mock.calls[0][1]).toBe(source);
    });

    it('shows a success message with the class name when new-class compiles', () => {
      const uri = Uri.parse('gemstone://1/UserGlobals/new-class');
      vi.mocked(queries.redefineClass).mockReturnValueOnce(redefined('MyClass'));

      provider.writeFile(uri, encode("Object subclass: 'MyClass'"), {
        create: true,
        overwrite: true,
      });

      expect(window.showInformationMessage).toHaveBeenCalledWith('Class created: MyClass');
    });

    it('emits onClassDefinitionCompiled when new-class compiles successfully', async () => {
      const newClassUri = Uri.parse('gemstone://1/UserGlobals/new-class');
      const source = "Object subclass: 'MyClass'\n  inDictionary: UserGlobals";
      vi.mocked(queries.redefineClass).mockReturnValueOnce(redefined('MyClass'));
      const listener = vi.fn();
      provider.onClassDefinitionCompiled(listener);

      provider.writeFile(newClassUri, encode(source), { create: true, overwrite: true });
      await new Promise((resolve) => setImmediate(resolve));

      expect(listener).toHaveBeenCalledTimes(1);
      const event = listener.mock.calls[0][0];
      expect(event.previousUri.toString()).toBe(newClassUri.toString());
      expect(event.uri.toString()).toBe('gemstone://1/UserGlobals/MyClass/definition/MyClass');
      expect(event.previousUriIsTemplate).toBe(true);
    });

    it('fires onDidChangeFile with the new-class uri on successful compile', () => {
      const newClassUri = Uri.parse('gemstone://1/UserGlobals/new-class');
      vi.mocked(queries.redefineClass).mockReturnValueOnce(redefined('MyClass'));
      const listener = vi.fn();
      provider.onDidChangeFile(listener);

      provider.writeFile(newClassUri, encode("Object subclass: 'MyClass'"), {
        create: true,
        overwrite: true,
      });

      expect(listener).toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ type: 1, uri: newClassUri })]),
      );
    });

    it('does not fire onClassDefinitionCompiled and sets a diagnostic when new-class compilation throws', async () => {
      const newClassUri = Uri.parse('gemstone://1/UserGlobals/new-class');
      const source = "Object subclass: 'MyClass'\n  inDictionary: UserGlobals";
      vi.mocked(queries.redefineClass).mockImplementationOnce(() => {
        throw new BrowserQueryError('Class not found', 0);
      });
      const listener = vi.fn();
      provider.onClassDefinitionCompiled(listener);

      expect(() =>
        provider.writeFile(newClassUri, encode(source), { create: true, overwrite: true }),
      ).toThrow();
      await new Promise((resolve) => setImmediate(resolve));

      expect(listener).not.toHaveBeenCalled();
      const collection = vi.mocked(languages.createDiagnosticCollection).mock.results[0].value;
      expect(collection.set).toHaveBeenCalledWith(
        newClassUri,
        expect.arrayContaining([expect.objectContaining({ message: 'Class not found' })]),
      );
    });

    it('shows the class category on its own line (Class>>definition omits it)', async () => {
      vi.mocked(queries.classDefinition).mockResolvedValueOnce(
        "Object subclass: 'Array'\n  inDictionary: Globals\n  options: #()",
      );
      vi.mocked(queries.classCategory).mockResolvedValueOnce('Collections-Ordered');

      const content = new TextDecoder().decode(
        await provider.readFile(Uri.parse('gemstone://1/Globals/Array/definition')),
      );

      expect(content).toContain("category: 'Collections-Ordered'\n  options: #()");
      expect(queries.classCategory).toHaveBeenCalledWith(expect.anything(), 'Array', 'Globals');
    });

    it('strips the category line before compiling and applies it via recategorizeClass', () => {
      const uri = Uri.parse('gemstone://1/UserGlobals/new-class');
      const source =
        "Object subclass: 'MyClass'\n  inDictionary: UserGlobals\n  category: 'User Classes'\n  options: #()";
      vi.mocked(queries.redefineClass).mockReturnValueOnce(redefined('MyClass'));

      provider.writeFile(uri, encode(source), { create: true, overwrite: true });

      // The compiled source must NOT carry a category: keyword — no base image has
      // the 8-keyword subclass:…category:options: selector.
      const compiledSource = vi.mocked(queries.redefineClass).mock.calls[0][1];
      expect(compiledSource).not.toContain('category:');
      expect(queries.recategorizeClass).toHaveBeenCalledWith(
        expect.anything(),
        'MyClass',
        'User Classes',
        'UserGlobals',
      );
    });

    it('clears the category (recategorize with empty) when the category line is removed', () => {
      // The editor always shows a category: line; deleting it is how the user clears
      // the category. An absent line must still recategorize (to ''), not be skipped.
      const uri = Uri.parse('gemstone://1/UserGlobals/new-class');
      const source = "Object subclass: 'MyClass'\n  inDictionary: UserGlobals\n  options: #()";
      vi.mocked(queries.redefineClass).mockReturnValueOnce(redefined('MyClass'));
      vi.mocked(queries.recategorizeClass).mockReturnValueOnce('Recategorized: MyClass');

      provider.writeFile(uri, encode(source), { create: true, overwrite: true });

      expect(queries.recategorizeClass).toHaveBeenCalledWith(
        expect.anything(),
        'MyClass',
        '',
        expect.anything(),
      );
    });

    it('logs a recategorize soft-failure (returned status) and still reports the save succeeded', () => {
      const uri = Uri.parse('gemstone://1/UserGlobals/new-class');
      const source =
        "Object subclass: 'MyClass'\n  inDictionary: UserGlobals\n  category: 'Widgets'\n  options: #()";
      vi.mocked(queries.redefineClass).mockReturnValueOnce(redefined('MyClass'));
      // recategorizeClass reports a soft failure by RETURNING (not throwing).
      vi.mocked(queries.recategorizeClass).mockReturnValueOnce('Class not found: MyClass');

      provider.writeFile(uri, encode(source), { create: true, overwrite: true });

      expect(logInfo).toHaveBeenCalledWith(expect.stringContaining('did not apply'));
      // The soft failure must not block the class creation.
      expect(window.showInformationMessage).toHaveBeenCalledWith(
        expect.stringContaining('Class created'),
      );
    });

    it('targets the dictionary named by inDictionary:, not the selected one, for a new class', async () => {
      // URI dictionary is Globals (the selected one), but the definition names
      // UserGlobals — the class is created there, so the existence check,
      // recategorize, and reopened definition tab must all target UserGlobals.
      const uri = Uri.parse('gemstone://1/Globals/new-class');
      const source =
        "Object subclass: 'Fnoodle'\n  inDictionary: UserGlobals\n  category: 'Collections-Internals'\n  options: #()";
      vi.mocked(queries.redefineClass).mockReturnValueOnce(redefined('Fnoodle'));
      const listener = vi.fn();
      provider.onClassDefinitionCompiled(listener);

      provider.writeFile(uri, encode(source), { create: true, overwrite: true });
      await new Promise((resolve) => setImmediate(resolve));

      expect(queries.classExistsInDictionary).toHaveBeenCalledWith(
        expect.anything(),
        'Fnoodle',
        'UserGlobals',
      );
      expect(queries.recategorizeClass).toHaveBeenCalledWith(
        expect.anything(),
        'Fnoodle',
        'Collections-Internals',
        'UserGlobals',
      );
      const firedUri: Uri = listener.mock.calls[0][0].uri;
      expect(firedUri.path).toBe('/UserGlobals/Fnoodle/definition/Fnoodle');
    });

    it('follows inDictionary: when a definition save moves the class to another dictionary', async () => {
      // An existing class's definition can move the class: the compile just executes the
      // source, `inDictionary:` and all. Looking the result up in the URI's dictionary finds
      // nothing, and `canBeWritten` reads a class it cannot find as NOT writable — so a save
      // that persisted perfectly well used to warn that it had not.
      const uri = Uri.parse('gemstone://1/UserGlobals/Account/definition?dict=2');
      const source = "Object subclass: 'Account2'\n  inDictionary: OtherDict\n  category: 'demo'";
      vi.mocked(queries.redefineClass).mockReturnValueOnce(redefined('Account2'));
      const listener = vi.fn();
      provider.onClassDefinitionCompiled(listener);

      provider.writeFile(uri, encode(source), { create: false, overwrite: true });
      await new Promise((resolve) => setImmediate(resolve));

      expect(queries.canClassBeWritten).toHaveBeenCalledWith(
        expect.anything(),
        'Account2',
        'OtherDict',
      );
      expect(window.showWarningMessage).not.toHaveBeenCalled();
      expect(queries.recategorizeClass).toHaveBeenCalledWith(
        expect.anything(),
        'Account2',
        'demo',
        'OtherDict',
      );
      // The URI's SymbolList index still points at the dictionary the tab came from, so
      // carrying it onto the new dictionary's name would reopen the tab looking in the old one.
      const firedUri: Uri = listener.mock.calls[0][0].uri;
      expect(firedUri.path).toBe('/OtherDict/Account2/definition/Account2');
      expect(firedUri.query).toBe('');
    });

    it('keeps using the URI dictionary index when the definition leaves the class where it was', async () => {
      // An index is unambiguous where a name is not — two dictionaries can share a name — so
      // it stays in charge for every save that does not move the class.
      const uri = Uri.parse('gemstone://1/UserGlobals/Account/definition?dict=2');
      const source = "Object subclass: 'Account'\n  inDictionary: UserGlobals\n  category: 'demo'";
      vi.mocked(queries.redefineClass).mockReturnValueOnce(redefined('Account'));
      const listener = vi.fn();
      provider.onClassDefinitionCompiled(listener);

      provider.writeFile(uri, encode(source), { create: false, overwrite: true });
      await new Promise((resolve) => setImmediate(resolve));

      expect(queries.canClassBeWritten).toHaveBeenCalledWith(expect.anything(), 'Account', 2);
      expect(queries.recategorizeClass).toHaveBeenCalledWith(
        expect.anything(),
        'Account',
        'demo',
        2,
      );
      const firedUri: Uri = listener.mock.calls[0][0].uri;
      expect(firedUri.query).toBe('dict=2');
    });

    it('refuses a new-class save that would overwrite an existing class in the dictionary', async () => {
      const uri = Uri.parse('gemstone://1/UserGlobals/new-class');
      vi.mocked(queries.classExistsInDictionary).mockReturnValueOnce(true);
      const listener = vi.fn();
      provider.onClassDefinitionCompiled(listener);

      expect(() =>
        provider.writeFile(
          uri,
          encode("Object subclass: 'Existing'\n  inDictionary: UserGlobals"),
          {
            create: true,
            overwrite: true,
          },
        ),
      ).toThrow('already exists');
      await new Promise((resolve) => setImmediate(resolve));

      expect(queries.redefineClass).not.toHaveBeenCalled();
      expect(listener).not.toHaveBeenCalled();
      const collection = vi.mocked(languages.createDiagnosticCollection).mock.results[0].value;
      expect(collection.set).toHaveBeenCalledWith(
        uri,
        expect.arrayContaining([
          expect.objectContaining({ message: expect.stringContaining('already exists') }),
        ]),
      );
    });

    it('refuses the overwrite when the new class is named with a symbol', async () => {
      const uri = Uri.parse('gemstone://1/UserGlobals/new-class');
      vi.mocked(queries.classExistsInDictionary).mockReturnValueOnce(true);

      expect(() =>
        provider.writeFile(uri, encode('Object subclass: #Existing\n  inDictionary: UserGlobals'), {
          create: true,
          overwrite: true,
        }),
      ).toThrow('already exists');
      await new Promise((resolve) => setImmediate(resolve));

      expect(queries.classExistsInDictionary).toHaveBeenCalledWith(
        expect.anything(),
        'Existing',
        'UserGlobals',
      );
      expect(queries.redefineClass).not.toHaveBeenCalled();
    });

    it('shows a success message with the class name when an existing class definition is saved', () => {
      const uri = Uri.parse('gemstone://1/Globals/Array/definition');
      vi.mocked(queries.redefineClass).mockReturnValueOnce(redefined('Array'));

      provider.writeFile(uri, encode("Object subclass: 'Array'\n  instVarNames: #()"), {
        create: false,
        overwrite: true,
      });

      expect(window.showInformationMessage).toHaveBeenCalledWith(
        'Class definition updated for Array',
      );
    });

    it('emits onClassDefinitionCompiled when an existing class definition is saved with unchanged name', async () => {
      const uri = Uri.parse('gemstone://1/Globals/Array/definition');
      vi.mocked(queries.redefineClass).mockReturnValueOnce(redefined('Array'));
      const listener = vi.fn();
      provider.onClassDefinitionCompiled(listener);

      provider.writeFile(uri, encode("Object subclass: 'Array'\n  instVarNames: #()"), {
        create: false,
        overwrite: true,
      });
      await new Promise((resolve) => setImmediate(resolve));

      expect(listener).toHaveBeenCalledTimes(1);
      const event = listener.mock.calls[0][0];
      expect(event.previousUriIsTemplate).toBe(false);
      // The reopened definition URI repeats the class name so the tab shows it.
      expect(event.uri.toString()).toBe('gemstone://1/Globals/Array/definition/Array');
      expect(event.previousUri.toString()).toBe(uri.toString());
    });

    it('emits onClassDefinitionCompiled with the new uri when an existing class definition is saved with a changed name', async () => {
      const previousUri = Uri.parse('gemstone://1/Globals/Array/definition');
      vi.mocked(queries.redefineClass).mockReturnValueOnce(redefined('RenamedArray'));
      const listener = vi.fn();
      provider.onClassDefinitionCompiled(listener);

      provider.writeFile(
        previousUri,
        encode("Object subclass: 'RenamedArray'\n  instVarNames: #()"),
        { create: false, overwrite: true },
      );
      await new Promise((resolve) => setImmediate(resolve));

      expect(listener).toHaveBeenCalledTimes(1);
      const event = listener.mock.calls[0][0];
      expect(event.previousUriIsTemplate).toBe(false);
      expect(event.previousUri.toString()).toBe(previousUri.toString());
      expect(event.uri.toString()).toBe(
        'gemstone://1/Globals/RenamedArray/definition/RenamedArray',
      );
    });

    it('does not fire onClassDefinitionCompiled and sets a diagnostic when an existing class definition save throws', async () => {
      const uri = Uri.parse('gemstone://1/Globals/Array/definition');
      vi.mocked(queries.redefineClass).mockImplementationOnce(() => {
        throw new BrowserQueryError('Syntax error', 0);
      });
      const listener = vi.fn();
      provider.onClassDefinitionCompiled(listener);

      expect(() =>
        provider.writeFile(uri, encode("Object subclass: 'Array'"), {
          create: false,
          overwrite: true,
        }),
      ).toThrow();
      await new Promise((resolve) => setImmediate(resolve));

      expect(listener).not.toHaveBeenCalled();
      const collection = vi.mocked(languages.createDiagnosticCollection).mock.results[0].value;
      expect(collection.set).toHaveBeenCalledWith(
        uri,
        expect.arrayContaining([expect.objectContaining({ message: 'Syntax error' })]),
      );
    });

    it('fires onDidChangeFile with the definition uri on successful compile', () => {
      const uri = Uri.parse('gemstone://1/Globals/Array/definition');
      vi.mocked(queries.redefineClass).mockReturnValueOnce(redefined('Array'));
      const listener = vi.fn();
      provider.onDidChangeFile(listener);

      provider.writeFile(uri, encode("Object subclass: 'Array'\n  instVarNames: #()"), {
        create: false,
        overwrite: true,
      });

      expect(listener).toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ type: 1, uri })]),
      );
    });

    describe('mirror sync after save', () => {
      const makeExportManager = () => ({
        syncClass: vi.fn(() => Promise.resolve()),
        scheduleRefresh: vi.fn(),
      });

      it('re-files-out the edited class after a method save', () => {
        const em = makeExportManager();
        const p = new GemStoneFileSystemProvider(
          makeSessionManager(),
          em as unknown as ExportManager,
        );
        p.writeFile(
          Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A'),
          encode('at: i\n  ^self basicAt: i'),
          { create: false, overwrite: true },
        );
        expect(em.syncClass).toHaveBeenCalledWith(
          expect.objectContaining({ id: 1 }),
          'Globals',
          'Array',
        );
      });

      it('syncs the compiled class name after a definition save with unchanged name', () => {
        vi.mocked(queries.redefineClass).mockReturnValueOnce(redefined('Array'));
        const em = makeExportManager();
        const p = new GemStoneFileSystemProvider(
          makeSessionManager(),
          em as unknown as ExportManager,
        );
        p.writeFile(
          Uri.parse('gemstone://1/Globals/Array/definition'),
          encode("Object subclass: 'Array'\n  instVarNames: #()"),
          { create: false, overwrite: true },
        );
        expect(em.syncClass).toHaveBeenCalledWith(
          expect.objectContaining({ id: 1 }),
          'Globals',
          'Array',
        );
      });

      it('syncs the new class name after a definition save that renames the class', () => {
        vi.mocked(queries.redefineClass).mockReturnValueOnce(redefined('RenamedArray'));
        const em = makeExportManager();
        const p = new GemStoneFileSystemProvider(
          makeSessionManager(),
          em as unknown as ExportManager,
        );
        p.writeFile(
          Uri.parse('gemstone://1/Globals/Array/definition'),
          encode("Object subclass: 'RenamedArray'\n  instVarNames: #()"),
          { create: false, overwrite: true },
        );
        expect(em.syncClass).toHaveBeenCalledWith(
          expect.objectContaining({ id: 1 }),
          'Globals',
          'RenamedArray',
        );
      });

      it('syncs the compiled class name after a new-class save', () => {
        vi.mocked(queries.redefineClass).mockReturnValueOnce(redefined('Foo'));
        const em = makeExportManager();
        const p = new GemStoneFileSystemProvider(
          makeSessionManager(),
          em as unknown as ExportManager,
        );
        p.writeFile(
          Uri.parse('gemstone://1/UserGlobals/new-class'),
          encode("Object subclass: 'Foo'\n  inDictionary: UserGlobals"),
          { create: true, overwrite: true },
        );
        expect(em.syncClass).toHaveBeenCalledWith(
          expect.objectContaining({ id: 1 }),
          'UserGlobals',
          'Foo',
        );
      });

      it('does not call syncClass when new-class compilation throws', () => {
        vi.mocked(queries.redefineClass).mockImplementationOnce(() => {
          throw new BrowserQueryError('Syntax error', 0);
        });
        const em = makeExportManager();
        const p = new GemStoneFileSystemProvider(
          makeSessionManager(),
          em as unknown as ExportManager,
        );
        expect(() =>
          p.writeFile(
            Uri.parse('gemstone://1/UserGlobals/new-class'),
            encode("Object subclass: 'MyClass'\n  inDictionary: UserGlobals"),
            { create: true, overwrite: true },
          ),
        ).toThrow();
        expect(em.syncClass).not.toHaveBeenCalled();
      });

      it('does not throw when no export manager is wired', () => {
        const p = new GemStoneFileSystemProvider(makeSessionManager());
        expect(() =>
          p.writeFile(
            Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A'),
            encode('at: i\n  ^1'),
            { create: false, overwrite: true },
          ),
        ).not.toThrow();
      });
    });

    it('compiles new-method on save', () => {
      const uri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/new-method');
      const source = 'foo\n  ^42';
      vi.mocked(queries.compileMethod).mockReturnValueOnce('Compiled: Array >> foo');
      provider.writeFile(uri, encode(source), { create: true, overwrite: true });
      expect(queries.compileMethod).toHaveBeenCalledWith(
        expect.anything(),
        'Array',
        false,
        'accessing',
        source,
        0,
        'Globals',
      );
    });

    it('emits onMethodCompiled event when new-method compiles successfully', async () => {
      const newMethodUri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/new-method');
      const source = 'foo\n  ^42';
      vi.mocked(queries.compileMethod).mockReturnValueOnce('Compiled: Array >> foo');
      const listener = vi.fn();
      provider.onMethodCompiled(listener);

      provider.writeFile(newMethodUri, encode(source), { create: true, overwrite: true });
      await new Promise((resolve) => setImmediate(resolve));

      expect(listener).toHaveBeenCalledTimes(1);
      const event = listener.mock.calls[0][0];
      expect(event.previousUri.toString()).toBe(newMethodUri.toString());
      expect(event.uri.toString()).toBe('gemstone://1/Globals/Array/instance/accessing/foo');
      expect(event.previousUriIsTemplate).toBe(true);
    });

    it('emits onMethodCompiled when an existing method is saved with unchanged selector', async () => {
      const methodUri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A');
      vi.mocked(queries.compileMethod).mockReturnValueOnce('Compiled: Array >> at:');
      const listener = vi.fn();
      provider.onMethodCompiled(listener);

      provider.writeFile(methodUri, encode('at: i\n  ^self basicAt: i'), {
        create: false,
        overwrite: true,
      });
      await new Promise((resolve) => setImmediate(resolve));

      expect(listener).toHaveBeenCalledTimes(1);
      const event = listener.mock.calls[0][0];
      expect(event.previousUriIsTemplate).toBe(false);
      expect(event.uri.toString()).toBe(methodUri.toString());
      expect(event.previousUri.toString()).toBe(methodUri.toString());
    });

    it('emits onMethodCompiled when an existing method is saved with a changed selector', async () => {
      const previousUri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A');
      vi.mocked(queries.compileMethod).mockReturnValueOnce('Compiled: Array >> newSelector');
      const listener = vi.fn();
      provider.onMethodCompiled(listener);

      provider.writeFile(previousUri, encode('newSelector\n  ^42'), {
        create: false,
        overwrite: true,
      });
      await new Promise((resolve) => setImmediate(resolve));

      expect(listener).toHaveBeenCalledTimes(1);
      const event = listener.mock.calls[0][0];
      expect(event.previousUriIsTemplate).toBe(false);
      expect(event.previousUri.toString()).toBe(previousUri.toString());
      expect(event.uri.toString()).toBe(
        'gemstone://1/Globals/Array/instance/accessing/newSelector',
      );
    });

    it('announces that methods changed when a method is saved', async () => {
      const methodUri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A');
      vi.mocked(queries.compileMethod).mockReturnValueOnce('Compiled: Array >> at:');
      // An earlier test's save announces on the next turn; let it land before listening.
      await new Promise((resolve) => setImmediate(resolve));
      const listener = vi.fn();
      const subscription = onDidChangeMethods(listener);

      provider.writeFile(methodUri, encode('at: i\n  ^self basicAt: i'), {
        create: false,
        overwrite: true,
      });
      await new Promise((resolve) => setImmediate(resolve));
      subscription.dispose();

      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('does not announce that methods changed when a method fails to compile', async () => {
      const methodUri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A');
      vi.mocked(queries.compileMethod).mockReturnValueOnce('Error: expected a primary');
      // An earlier test's save announces on the next turn; let it land before listening.
      await new Promise((resolve) => setImmediate(resolve));
      const listener = vi.fn();
      const subscription = onDidChangeMethods(listener);

      try {
        provider.writeFile(methodUri, encode('at: i\n  ^'), { create: false, overwrite: true });
      } catch {
        // The compile error itself is covered elsewhere.
      }
      await new Promise((resolve) => setImmediate(resolve));
      subscription.dispose();

      expect(listener).not.toHaveBeenCalled();
    });

    it('trims trailing whitespace from the selector when building the compiled method uri', async () => {
      const newMethodUri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/new-method');
      vi.mocked(queries.compileMethod).mockReturnValueOnce('Compiled: Array >> foo ');
      const listener = vi.fn();
      provider.onMethodCompiled(listener);

      provider.writeFile(newMethodUri, encode('foo\n  ^42'), { create: true, overwrite: true });
      await new Promise((resolve) => setImmediate(resolve));

      const event = listener.mock.calls[0][0];
      expect(event.uri.toString()).toBe('gemstone://1/Globals/Array/instance/accessing/foo');
    });

    it('trims leading whitespace from the selector when building the compiled method uri', async () => {
      const newMethodUri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/new-method');
      vi.mocked(queries.compileMethod).mockReturnValueOnce('Compiled: Array >>  foo');
      const listener = vi.fn();
      provider.onMethodCompiled(listener);

      provider.writeFile(newMethodUri, encode('foo\n  ^42'), { create: true, overwrite: true });
      await new Promise((resolve) => setImmediate(resolve));

      const event = listener.mock.calls[0][0];
      expect(event.uri.toString()).toBe('gemstone://1/Globals/Array/instance/accessing/foo');
    });

    it('does not fire onMethodCompiled after dispose', async () => {
      const newMethodUri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/new-method');
      vi.mocked(queries.compileMethod).mockReturnValueOnce('Compiled: Array >> foo');
      const listener = vi.fn();
      provider.onMethodCompiled(listener);

      provider.dispose();
      provider.writeFile(newMethodUri, encode('foo\n  ^42'), { create: true, overwrite: true });
      await new Promise((resolve) => setImmediate(resolve));

      expect(listener).not.toHaveBeenCalled();
    });

    it('fails the save and sets a diagnostic when a new-method compile result names no selector', () => {
      const uri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/new-method');
      const source = 'foo\n  ^42';
      const listener = vi.fn();
      provider.onMethodCompiled(listener);
      vi.mocked(queries.compileMethod).mockReturnValueOnce('Class not found: Array');

      expect(() =>
        provider.writeFile(uri, encode(source), { create: true, overwrite: true }),
      ).toThrow();
      expect(listener).not.toHaveBeenCalled();
      const collection = vi.mocked(languages.createDiagnosticCollection).mock.results[0].value;
      expect(collection.set).toHaveBeenCalledWith(
        uri,
        expect.arrayContaining([expect.objectContaining({ message: 'Class not found: Array' })]),
      );
    });

    it('shows success message after compiling a method', () => {
      const uri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A');
      provider.writeFile(uri, encode('at: i\n  ^self basicAt: i'), {
        create: false,
        overwrite: true,
      });
      expect(window.showInformationMessage).toHaveBeenCalledWith(
        expect.stringContaining('Compiled method Array>>#at:'),
      );
    });

    it('shows success message for class-side method compilation', () => {
      const uri = Uri.parse('gemstone://1/Globals/Array/class/creation/new%3A');
      provider.writeFile(uri, encode('new: size\n  ^self basicNew: size'), {
        create: false,
        overwrite: true,
      });
      expect(queries.compileMethod).toHaveBeenCalledWith(
        expect.anything(),
        'Array',
        true,
        'creation',
        'new: size\n  ^self basicNew: size',
        0,
        'Globals',
      );
    });

    it('fires onDidChangeFile event on success', () => {
      const listener = vi.fn();
      provider.onDidChangeFile(listener);

      const uri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A');
      provider.writeFile(uri, encode('at: i\n  ^self basicAt: i'), {
        create: false,
        overwrite: true,
      });

      expect(listener).toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ type: 1, uri })]),
      );
    });
  });

  describe('writeFile diagnostics', () => {
    const encode = (s: string) => new TextEncoder().encode(s);

    function getDiagCollection() {
      // The provider creates the collection during field initialization (constructor),
      // which runs after vi.clearAllMocks() in the outer beforeEach.
      return vi.mocked(languages.createDiagnosticCollection).mock.results[0].value;
    }

    // A save that pretended to work left the tab clean while its text was not in the
    // stone, and VS Code then reloaded the old method over it, or closed it unasked.
    it('fails the save, so VS Code keeps the edit unsaved', () => {
      vi.mocked(queries.compileMethod).mockImplementationOnce(() => {
        throw new BrowserQueryError('Syntax error near line 3, column 5', 100);
      });
      const uri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A');
      expect(() => {
        provider.writeFile(uri, encode('bad code'), { create: false, overwrite: true });
      }).toThrow('Syntax error near line 3, column 5');
    });

    it('sets a diagnostic on compile failure', () => {
      vi.mocked(queries.compileMethod).mockImplementationOnce(() => {
        throw new BrowserQueryError('Syntax error near line 3, column 5', 100);
      });
      const uri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A');
      expect(() =>
        provider.writeFile(uri, encode('bad code'), { create: false, overwrite: true }),
      ).toThrow();

      const collection = getDiagCollection();
      expect(collection.set).toHaveBeenCalledWith(
        uri,
        expect.arrayContaining([
          expect.objectContaining({ message: 'Syntax error near line 3, column 5' }),
        ]),
      );
    });

    it('parses line number from error message for the diagnostic range', () => {
      vi.mocked(queries.compileMethod).mockImplementationOnce(() => {
        throw new BrowserQueryError('Error at line 5: unexpected token', 0);
      });
      const uri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A');
      expect(() =>
        provider.writeFile(uri, encode('bad code'), { create: false, overwrite: true }),
      ).toThrow();

      const collection = getDiagCollection();
      const [[, diags]] = (collection.set as ReturnType<typeof vi.fn>).mock.calls;
      expect(diags[0].range.start.line).toBe(4); // line 5 → 0-indexed = 4
    });

    it('uses line 0 when no line number in the error message', () => {
      vi.mocked(queries.compileMethod).mockImplementationOnce(() => {
        throw new BrowserQueryError('Generic compile error', 0);
      });
      const uri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A');
      expect(() =>
        provider.writeFile(uri, encode('bad code'), { create: false, overwrite: true }),
      ).toThrow();

      const collection = getDiagCollection();
      const [[, diags]] = (collection.set as ReturnType<typeof vi.fn>).mock.calls;
      expect(diags[0].range.start.line).toBe(0);
    });

    // A busy session refuses the save before anything is compiled. Treated as a
    // compile error, the save "succeeded": VS Code cleared the unsaved-changes
    // dot over an edit GemStone never received, and Ctrl+S then did nothing.
    describe('a save refused because the session is busy with a run', () => {
      const busy = () =>
        new BrowserQueryError('This session is busy with a run that is still going.', 2203);

      it.each([
        ['a method', 'gemstone://1/Globals/Array/instance/accessing/at%3A', 'compileMethod'],
        ['a class definition', 'gemstone://1/Globals/Array/definition', 'redefineClass'],
      ] as const)('fails the save of %s, so its changes stay unsaved', (_what, path, query) => {
        vi.mocked(queries[query]).mockImplementationOnce(() => {
          throw busy();
        });
        const uri = Uri.parse(path);

        expect(() =>
          provider.writeFile(uri, encode('whatever'), { create: false, overwrite: true }),
        ).toThrow('This session is busy with a run');
      });

      it('marks nothing as wrong with the code', () => {
        vi.mocked(queries.compileMethod).mockImplementationOnce(() => {
          throw busy();
        });
        const uri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A');

        expect(() =>
          provider.writeFile(uri, encode('at: index\n  ^self basicAt: index'), {
            create: false,
            overwrite: true,
          }),
        ).toThrow();
        expect(getDiagCollection().set).not.toHaveBeenCalled();
      });
    });

    it('hands VS Code a file system whose refused save rejects, never throws, so a retry of that document still runs', async () => {
      registerGemStoneFileSystem(provider);
      // The mock is declared without parameters, so its calls are typed as empty.
      const [scheme, registered] = vi.mocked(workspace.registerFileSystemProvider).mock
        .calls[0] as unknown as [string, FileSystemProvider];
      vi.mocked(queries.compileMethod).mockImplementationOnce(() => {
        throw new BrowserQueryError('This session is busy with a run that is still going.', 2203);
      });
      const uri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/new-method');
      let answer: unknown;

      const save = () =>
        (answer = registered.writeFile(uri, encode('size\n  ^0'), {
          create: true,
          overwrite: true,
        }));

      expect(scheme).toBe('gemstone');
      expect(save).not.toThrow();
      await expect(answer).rejects.toThrow('This session is busy with a run');
    });

    it('clears diagnostics on successful compile', () => {
      const uri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A');
      provider.writeFile(uri, encode('at: index\n  ^self basicAt: index'), {
        create: false,
        overwrite: true,
      });

      const collection = getDiagCollection();
      expect(collection.delete).toHaveBeenCalledWith(uri);
      expect(collection.set).not.toHaveBeenCalled();
    });

    it('rethrows non-BrowserQueryError exceptions', () => {
      vi.mocked(queries.compileMethod).mockImplementationOnce(() => {
        throw new Error('Unexpected internal error');
      });
      const uri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A');
      expect(() => {
        provider.writeFile(uri, encode('bad code'), { create: false, overwrite: true });
      }).toThrow('Unexpected internal error');
    });
  });

  describe('session lookup', () => {
    it('throws Unavailable when session is gone', async () => {
      const mgr = {
        getSessions: vi.fn(() => []),
        getSession: vi.fn(() => undefined),
      } as unknown as SessionManager;
      const p = new GemStoneFileSystemProvider(mgr);
      const uri = Uri.parse('gemstone://99/Globals/Array/definition');
      await expect(p.readFile(uri)).rejects.toThrow();
    });

    // The tab asking is the user's only copy of its edit once the session is gone.
    it("closes the ended session's tabs, but not one holding unsaved text", async () => {
      vi.mocked(window.tabGroups.close).mockClear();
      const clean = {
        input: new TabInputText(Uri.parse('gemstone://99/Globals/Array/definition')),
      };
      const dirty = {
        input: new TabInputText(Uri.parse('gemstone://99/Globals/Array/instance/accessing/at%3A')),
        isDirty: true,
      };
      window.tabGroups.all = [{ tabs: [clean, dirty] }];
      const mgr = {
        getSessions: vi.fn(() => []),
        getSession: vi.fn(() => undefined),
      } as unknown as SessionManager;
      const p = new GemStoneFileSystemProvider(mgr);

      await expect(
        p.readFile(Uri.parse('gemstone://99/Globals/Array/definition')),
      ).rejects.toThrow();
      await new Promise((resolve) => setImmediate(resolve));

      expect(window.tabGroups.close).toHaveBeenCalledWith([clean]);
    });

    // VS Code shows this inside "Failed to save …": it must say what to do.
    it('says an editor of an ended session cannot be saved, and how to keep its text', () => {
      const mgr = {
        getSessions: vi.fn(() => []),
        getSession: vi.fn(() => undefined),
      } as unknown as SessionManager;
      const p = new GemStoneFileSystemProvider(mgr);
      const uri = Uri.parse('gemstone://99/Globals/Array/definition');

      expect(() =>
        p.writeFile(uri, new TextEncoder().encode('x'), { create: false, overwrite: true }),
      ).toThrow(
        'GemStone session 99 has ended, so this editor can no longer be saved or reloaded. ' +
          'Copy its text if you want to keep it.',
      );
    });
  });

  describe('URI parsing', () => {
    it('parses method URI with special characters', async () => {
      const uri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3Aput%3A');
      await provider.readFile(uri);
      expect(queries.methodSource).toHaveBeenCalledWith(
        expect.anything(),
        'Array',
        false,
        'at:put:',
        0,
        'Globals',
      );
    });

    it('parses class side correctly', async () => {
      const uri = Uri.parse('gemstone://1/Globals/Array/class/creation/new%3A');
      await provider.readFile(uri);
      expect(queries.methodSource).toHaveBeenCalledWith(
        expect.anything(),
        'Array',
        true,
        'new:',
        0,
        'Globals',
      );
    });

    it('distinguishes new-method from regular method', async () => {
      // new-method URI
      const uri1 = Uri.parse('gemstone://1/Globals/Array/instance/accessing/new-method');
      const content1 = new TextDecoder().decode(await provider.readFile(uri1));
      expect(content1).toContain('messageSelector');

      // regular method called "size"
      const uri2 = Uri.parse('gemstone://1/Globals/Array/instance/accessing/size');
      await provider.readFile(uri2);
      expect(queries.methodSource).toHaveBeenCalledWith(
        expect.anything(),
        'Array',
        false,
        'size',
        0,
        'Globals',
      );
    });
  });
});

describe('parseMethodUri', () => {
  it('returns the method coordinates for a saved method source', () => {
    const uri = Uri.parse('gemstone://1/Globals/Array/class/creation/new%3A?env=2');

    expect(parseMethodUri(uri)).toEqual({
      sessionId: 1,
      dictName: 'Globals',
      className: 'Array',
      isMeta: true,
      selector: 'new:',
      environmentId: 2,
      dictIndex: undefined,
      diffView: false,
    });
  });

  it('recovers a selector that contains slashes rather than truncating at the first segment', () => {
    const uri = buildMethodUri({
      kind: 'method',
      sessionId: 1,
      dictName: 'Globals',
      className: 'Fraction',
      isMeta: false,
      category: 'arithmetic',
      selector: '/',
      environmentId: 0,
    });

    expect(parseMethodUri(uri)?.selector).toBe('/');
  });

  it('strips the base/session-override diff label and marks the view read-only', () => {
    const uri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/size%20%28base%29');

    const ref = parseMethodUri(uri);

    expect(ref?.selector).toBe('size');
    expect(ref?.diffView).toBe(true);
  });

  it('rejects a new-method template URI', () => {
    const uri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/new-method');

    expect(parseMethodUri(uri)).toBeNull();
  });

  it('rejects a class-definition URI', () => {
    const uri = Uri.parse('gemstone://1/Globals/Array/definition');

    expect(parseMethodUri(uri)).toBeNull();
  });

  it('rejects a non-gemstone URI', () => {
    expect(parseMethodUri(Uri.parse('file:///tmp/x.st'))).toBeNull();
  });
});

describe('isMethodEditorUri', () => {
  it('is true for a method source editor', () => {
    expect(
      isMethodEditorUri(Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A')),
    ).toBe(true);
  });

  it('is false for a class-definition, comment, or new-method editor', () => {
    expect(isMethodEditorUri(Uri.parse('gemstone://1/Globals/Array/definition'))).toBe(false);
    expect(isMethodEditorUri(Uri.parse('gemstone://1/Globals/Array/comment'))).toBe(false);
    expect(
      isMethodEditorUri(Uri.parse('gemstone://1/Globals/Array/instance/accessing/new-method')),
    ).toBe(false);
  });

  it('is false for a non-gemstone document and for no editor', () => {
    expect(isMethodEditorUri(Uri.parse('file:///tmp/x.st'))).toBe(false);
    expect(isMethodEditorUri(undefined)).toBe(false);
  });
});

describe('buildMethodUri', () => {
  it('uses the gemstone scheme', () => {
    const uri = buildMethodUri({
      kind: 'method',
      sessionId: 42,
      dictName: 'Globals',
      className: 'Array',
      isMeta: false,
      category: 'accessing',
      selector: 'at',
      environmentId: 0,
    });
    expect(uri.scheme).toBe('gemstone');
  });

  it('uses the session id as the authority', () => {
    const uri = buildMethodUri({
      kind: 'method',
      sessionId: 42,
      dictName: 'Globals',
      className: 'Array',
      isMeta: false,
      category: 'accessing',
      selector: 'at',
      environmentId: 0,
    });
    expect(uri.authority).toBe('42');
  });

  it('places the dictionary name at path segment 1', () => {
    const uri = buildMethodUri({
      kind: 'method',
      sessionId: 1,
      dictName: 'UserGlobals',
      className: 'Array',
      isMeta: false,
      category: 'accessing',
      selector: 'at',
      environmentId: 0,
    });
    expect(uri.path.split('/')[1]).toBe('UserGlobals');
  });

  it('places the class name at path segment 2', () => {
    const uri = buildMethodUri({
      kind: 'method',
      sessionId: 1,
      dictName: 'Globals',
      className: 'String',
      isMeta: false,
      category: 'accessing',
      selector: 'at',
      environmentId: 0,
    });
    expect(uri.path.split('/')[2]).toBe('String');
  });

  it('places "instance" at path segment 3 when isMeta is false', () => {
    const uri = buildMethodUri({
      kind: 'method',
      sessionId: 1,
      dictName: 'Globals',
      className: 'Array',
      isMeta: false,
      category: 'accessing',
      selector: 'at',
      environmentId: 0,
    });
    expect(uri.path.split('/')[3]).toBe('instance');
  });

  it('places "class" at path segment 3 when isMeta is true', () => {
    const uri = buildMethodUri({
      kind: 'method',
      sessionId: 1,
      dictName: 'Globals',
      className: 'Array',
      isMeta: true,
      category: 'accessing',
      selector: 'at',
      environmentId: 0,
    });
    expect(uri.path.split('/')[3]).toBe('class');
  });

  it('places the method category at path segment 4', () => {
    const uri = buildMethodUri({
      kind: 'method',
      sessionId: 1,
      dictName: 'Globals',
      className: 'Array',
      isMeta: false,
      category: 'accessing',
      selector: 'at',
      environmentId: 0,
    });
    expect(uri.path.split('/')[4]).toBe('accessing');
  });

  it('places the selector at path segment 5', () => {
    const uri = buildMethodUri({
      kind: 'method',
      sessionId: 1,
      dictName: 'Globals',
      className: 'Array',
      isMeta: false,
      category: 'accessing',
      selector: 'at:put:',
      environmentId: 0,
    });
    expect(uri.path.split('/')[5]).toBe('at:put:');
  });

  it('omits the env query parameter when environmentId is 0', () => {
    const uri = buildMethodUri({
      kind: 'method',
      sessionId: 1,
      dictName: 'Globals',
      className: 'Array',
      isMeta: false,
      category: 'accessing',
      selector: 'at',
      environmentId: 0,
    });
    expect(uri.query).toBe('');
  });

  it('appends the env query parameter when environmentId is non-zero', () => {
    const uri = buildMethodUri({
      kind: 'method',
      sessionId: 1,
      dictName: 'Globals',
      className: 'Array',
      isMeta: false,
      category: 'accessing',
      selector: 'at',
      environmentId: 2,
    });
    expect(uri.query).toBe('env=2');
  });

  it('appends base=1 when the base flag is set', () => {
    const uri = buildMethodUri({
      kind: 'method',
      sessionId: 1,
      dictName: 'Globals',
      className: 'Character',
      isMeta: false,
      category: 'converting',
      selector: 'isVowel',
      environmentId: 0,
      base: true,
    });
    expect(uri.query).toBe('base=1');
  });

  it('combines env and base in the query', () => {
    const uri = buildMethodUri({
      kind: 'method',
      sessionId: 1,
      dictName: 'Globals',
      className: 'Character',
      isMeta: false,
      category: 'converting',
      selector: 'isVowel',
      environmentId: 2,
      base: true,
    });
    expect(uri.query).toBe('env=2&base=1');
  });

  it('throws when dictName contains a slash', () => {
    expect(() =>
      buildMethodUri({
        kind: 'method',
        sessionId: 1,
        dictName: 'User/Globals',
        className: 'Array',
        isMeta: false,
        category: 'accessing',
        selector: 'at',
        environmentId: 0,
      }),
    ).toThrow("Dictionary name must not contain '/': User/Globals");
  });

  it('throws when className contains a slash', () => {
    expect(() =>
      buildMethodUri({
        kind: 'method',
        sessionId: 1,
        dictName: 'Globals',
        className: 'My/Class',
        isMeta: false,
        category: 'accessing',
        selector: 'at',
        environmentId: 0,
      }),
    ).toThrow("Class name must not contain '/': My/Class");
  });

  it('carries a slash-bearing category through the path and back', () => {
    // `initialize/release` is a stock GemStone category. Rejecting it threw from
    // anywhere a row for such a method was built, taking the Methods pane with it.
    const uri = buildMethodUri({
      kind: 'method',
      sessionId: 1,
      dictName: 'Globals',
      className: 'Array',
      isMeta: false,
      category: 'initialize/release',
      selector: 'at',
      environmentId: 0,
    });

    // Escaped in the path, so the category stays one segment and the selector
    // still starts at the segment after it.
    expect(uri.path).not.toContain('initialize/release');
    expect(parseUri(uri)).toMatchObject({
      kind: 'method',
      category: 'initialize/release',
      selector: 'at',
    });
  });

  it('does not throw for a raw binary selector containing a slash', () => {
    // '/' and '//' are ordinary Smalltalk binary selectors; buildMethodUri must
    // escape them into the path rather than reject them.
    expect(() =>
      buildMethodUri({
        kind: 'method',
        sessionId: 1,
        dictName: 'Globals',
        className: 'Number',
        isMeta: false,
        category: 'arithmetic',
        selector: '/',
        environmentId: 0,
      }),
    ).not.toThrow();
    expect(() =>
      buildMethodUri({
        kind: 'method',
        sessionId: 1,
        dictName: 'Globals',
        className: 'Integer',
        isMeta: false,
        category: 'arithmetic',
        selector: '//',
        environmentId: 0,
      }),
    ).not.toThrow();
  });
});

describe('buildNewMethodUri', () => {
  it('uses the gemstone scheme', () => {
    const uri = buildNewMethodUri(42, 'Globals', 'Array', false, 'accessing', 0);
    expect(uri.scheme).toBe('gemstone');
  });

  it('uses the session id as the authority', () => {
    const uri = buildNewMethodUri(42, 'Globals', 'Array', false, 'accessing', 0);
    expect(uri.authority).toBe('42');
  });

  it('places the dictionary name at path segment 1', () => {
    const uri = buildNewMethodUri(1, 'UserGlobals', 'Array', false, 'accessing', 0);
    expect(uri.path.split('/')[1]).toBe('UserGlobals');
  });

  it('places the class name at path segment 2', () => {
    const uri = buildNewMethodUri(1, 'Globals', 'Array', false, 'accessing', 0);
    expect(uri.path.split('/')[2]).toBe('Array');
  });

  it('places "instance" at path segment 3 when isMeta is false', () => {
    const uri = buildNewMethodUri(1, 'Globals', 'Array', false, 'accessing', 0);
    expect(uri.path.split('/')[3]).toBe('instance');
  });

  it('places "class" at path segment 3 when isMeta is true', () => {
    const uri = buildNewMethodUri(1, 'Globals', 'Array', true, 'accessing', 0);
    expect(uri.path.split('/')[3]).toBe('class');
  });

  it('places the method category at path segment 4', () => {
    const uri = buildNewMethodUri(1, 'Globals', 'Array', false, 'accessing', 0);
    expect(uri.path.split('/')[4]).toBe('accessing');
  });

  it('omits the env query parameter when environmentId is 0', () => {
    const uri = buildNewMethodUri(1, 'Globals', 'Array', false, 'accessing', 0);
    expect(uri.query).toBe('');
  });

  it('appends the env query parameter when environmentId is non-zero', () => {
    const uri = buildNewMethodUri(1, 'Globals', 'Array', false, 'accessing', 2);
    expect(uri.query).toBe('env=2');
  });

  it('throws when dictName contains a slash', () => {
    expect(() => buildNewMethodUri(1, 'User/Globals', 'Array', false, 'accessing', 0)).toThrow(
      "Dictionary name must not contain '/': User/Globals",
    );
  });

  it('throws when className contains a slash', () => {
    expect(() => buildNewMethodUri(1, 'Globals', 'My/Class', false, 'accessing', 0)).toThrow(
      "Class name must not contain '/': My/Class",
    );
  });

  it('carries a slash-bearing category through the path and back', () => {
    expect(
      parseUri(buildNewMethodUri(1, 'Globals', 'Array', false, 'initialize/release', 0)),
    ).toMatchObject({ category: 'initialize/release' });
  });
});

describe('buildClassDefinitionUri', () => {
  it('uses the gemstone scheme', () => {
    const uri = buildClassDefinitionUri(42, 'Globals', 'Array');
    expect(uri.scheme).toBe('gemstone');
  });

  it('uses the session id as the authority', () => {
    const uri = buildClassDefinitionUri(42, 'Globals', 'Array');
    expect(uri.authority).toBe('42');
  });

  it('places the dictionary name at path segment 1', () => {
    const uri = buildClassDefinitionUri(1, 'UserGlobals', 'Array');
    expect(uri.path.split('/')[1]).toBe('UserGlobals');
  });

  it('places the class name at path segment 2', () => {
    const uri = buildClassDefinitionUri(1, 'Globals', 'MyClass');
    expect(uri.path.split('/')[2]).toBe('MyClass');
  });

  it('places "definition" at path segment 3', () => {
    const uri = buildClassDefinitionUri(1, 'Globals', 'Array');
    expect(uri.path.split('/')[3]).toBe('definition');
  });

  it('throws when dictName contains a slash', () => {
    expect(() => buildClassDefinitionUri(1, 'User/Globals', 'Array')).toThrow(
      "Dictionary name must not contain '/': User/Globals",
    );
  });

  it('throws when className contains a slash', () => {
    expect(() => buildClassDefinitionUri(1, 'Globals', 'My/Class')).toThrow(
      "Class name must not contain '/': My/Class",
    );
  });
});

describe('escapeSelectorSlashes / unescapeSelectorSlashes', () => {
  /**
   * A binary selector can contain `/`, and a slash in a URI path segment is collapsed by
   * VS Code's path normalization even when percent-encoded — which silently loses part of the
   * selector. These two are the round trip that keeps `//` addressable.
   */
  it('round-trips a selector containing slashes', () => {
    for (const selector of ['/', '//', 'at:put:', '+', 'a/b/c', '']) {
      expect(unescapeSelectorSlashes(escapeSelectorSlashes(selector))).toBe(selector);
    }
  });

  it('leaves no raw slash for the path to collapse', () => {
    expect(escapeSelectorSlashes('//')).not.toContain('/');
  });

  it('leaves a selector with no slash untouched', () => {
    expect(escapeSelectorSlashes('at:put:')).toBe('at:put:');
    expect(unescapeSelectorSlashes('at:put:')).toBe('at:put:');
  });

  it('turns a literal sentinel back into a slash — which is why the sentinel is what it is', () => {
    // The encoding is not injective: unescape maps the sentinel to '/' whether it got there by
    // escaping or was in the selector already. That is only safe because the sentinel is
    // FRACTION SLASH, which no Smalltalk selector contains. Pinned so a future change to a
    // more ordinary sentinel character has to confront the round trip it would break.
    const sentinel = escapeSelectorSlashes('/');

    expect(sentinel).toBe('⁄');
    expect(unescapeSelectorSlashes(sentinel)).toBe('/');
  });
});

describe('tabInputUri', () => {
  it('answers the document uri of a text tab', () => {
    const uri = Uri.parse('gemstone://1/UserGlobals/Account/definition');

    expect(tabInputUri({ input: new TabInputText(uri) } as never)).toBe(uri);
  });

  it('answers the MODIFIED side of a diff tab, which is the editable one', () => {
    const original = Uri.parse('gemstone://1/UserGlobals/Account/instance/accessing/x?base=1');
    const modified = Uri.parse('gemstone://1/UserGlobals/Account/instance/accessing/x');

    expect(tabInputUri({ input: new TabInputTextDiff(original, modified) } as never)).toBe(
      modified,
    );
  });

  it('answers undefined for a tab kind that has no editable document', () => {
    expect(tabInputUri({ input: undefined } as never)).toBeUndefined();
    expect(tabInputUri({ input: { webview: {} } } as never)).toBeUndefined();
  });
});

describe('buildClassCommentUri', () => {
  it('places "comment" at path segment 3', () => {
    const uri = buildClassCommentUri(1, 'Globals', 'Array');
    expect(uri.path.split('/')[3]).toBe('comment');
  });

  it('labels the editor tab with the class name so it reads "<Class> comment"', () => {
    const uri = buildClassCommentUri(1, 'Globals', 'Array');

    const basename = decodeURIComponent(uri.path.split('/').pop() as string);
    expect(basename).toBe('Array comment');
  });

  it('scopes the lookup to the dictionary index via the query', () => {
    const uri = buildClassCommentUri(1, 'Globals', 'Array', 9);
    expect(uri.query).toBe('dict=9');
  });

  it('round-trips back to the class comment through parseUri', () => {
    const parsed = parseUri(buildClassCommentUri(1, 'Globals', 'Array', 9));

    expect(parsed).toMatchObject({ kind: 'comment', className: 'Array', dictIndex: 9 });
  });

  it('throws when className contains a slash', () => {
    expect(() => buildClassCommentUri(1, 'Globals', 'My/Class')).toThrow(
      "Class name must not contain '/': My/Class",
    );
  });
});

describe('closeGemstoneTabsForSession', () => {
  it("closes this session's gemstone tabs (definition, method, diff) and leaves the rest", async () => {
    vi.mocked(window.tabGroups.close).mockClear();
    const s1def = { input: new TabInputText(Uri.parse('gemstone://1/Globals/Array/definition')) };
    const s1method = {
      input: new TabInputText(Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A')),
    };
    const s1diff = {
      input: new TabInputTextDiff(
        Uri.parse('gemstone://1/Globals/Array/instance/x/y%20(base)?base=1'),
        Uri.parse('gemstone://1/Globals/Array/instance/x/y%20(session%20override)'),
      ),
    };
    const s2def = { input: new TabInputText(Uri.parse('gemstone://2/Globals/Array/definition')) };
    const plainFile = { input: new TabInputText(Uri.parse('file:///tmp/Array.gs')) };
    window.tabGroups.all = [{ tabs: [s1def, s1method, s1diff, s2def, plainFile] }];

    await closeGemstoneTabsForSession(1);

    expect(window.tabGroups.close).toHaveBeenCalledWith([s1def, s1method, s1diff]);
  });

  // Closing a dirty tab asks to save it, and the session behind it has gone.
  it('can leave the tabs holding unsaved text open', async () => {
    vi.mocked(window.tabGroups.close).mockClear();
    const clean = { input: new TabInputText(Uri.parse('gemstone://1/Globals/Array/definition')) };
    const dirty = {
      input: new TabInputText(Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A')),
      isDirty: true,
    };
    window.tabGroups.all = [{ tabs: [clean, dirty] }];

    await closeGemstoneTabsForSession(1, { keepUnsaved: true });

    expect(window.tabGroups.close).toHaveBeenCalledWith([clean]);
  });

  it('does nothing when no gemstone tab belongs to the session', async () => {
    vi.mocked(window.tabGroups.close).mockClear();
    window.tabGroups.all = [
      { tabs: [{ input: new TabInputText(Uri.parse('gemstone://9/Globals/Array/definition')) }] },
    ];

    await closeGemstoneTabsForSession(1);

    expect(window.tabGroups.close).not.toHaveBeenCalled();
  });
});

describe('installStaleGemstoneTabReaper', () => {
  it('closes gemstone tabs whose session is not live and leaves the rest', () => {
    vi.mocked(window.tabGroups.close).mockClear();
    const noSessions = { getSession: vi.fn(() => undefined) } as unknown as SessionManager;
    const staleMethod = {
      input: new TabInputText(Uri.parse('gemstone://7/Globals/Array/instance/accessing/at%3A')),
    };
    const plainFile = { input: new TabInputText(Uri.parse('file:///tmp/Array.gs')) };
    window.tabGroups.all = [{ tabs: [staleMethod, plainFile] }];

    installStaleGemstoneTabReaper(noSessions);

    expect(window.tabGroups.close).toHaveBeenCalledWith([staleMethod]);
  });

  // Its session is gone, so VS Code's "save?" could only fail; the text is the
  // user's only copy, and the stranded-edits notice tells them it is there.
  it('leaves the stale tab of a session that ended here open while it holds unsaved text', () => {
    vi.mocked(window.tabGroups.close).mockClear();
    const noSessions = {
      getSession: vi.fn(() => undefined),
      endedHere: vi.fn((id: number) => id === 7),
    } as unknown as SessionManager;
    const clean = { input: new TabInputText(Uri.parse('gemstone://7/Globals/Array/definition')) };
    const dirty = {
      input: new TabInputText(Uri.parse('gemstone://7/Globals/Array/instance/accessing/at%3A')),
      isDirty: true,
    };
    window.tabGroups.all = [{ tabs: [clean, dirty] }];

    installStaleGemstoneTabReaper(noSessions);

    expect(window.tabGroups.close).toHaveBeenCalledWith([clean]);
  });

  // Restored after a reload, it names a session of the window before; a login here
  // could take that number, and its Save would then compile into another stone.
  it('closes an unsaved tab restored from before a reload, letting VS Code ask to save', () => {
    vi.mocked(window.tabGroups.close).mockClear();
    const noSessions = {
      getSession: vi.fn(() => undefined),
      endedHere: vi.fn(() => false),
    } as unknown as SessionManager;
    const restored = {
      input: new TabInputText(Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A')),
      isDirty: true,
    };
    window.tabGroups.all = [{ tabs: [restored] }];

    installStaleGemstoneTabReaper(noSessions);

    expect(window.tabGroups.close).toHaveBeenCalledWith([restored]);
  });

  // Its save left it looking saved, but the stone still has the old source.
  it("reaps a session's tabs as soon as the session is removed", () => {
    vi.mocked(window.tabGroups.close).mockClear();
    let removedCb: () => void = () => {};
    const noSessions = {
      getSession: vi.fn(() => undefined),
      onDidRemoveSession: vi.fn((cb: () => void) => {
        removedCb = cb;
        return { dispose() {} };
      }),
    } as unknown as SessionManager;
    window.tabGroups.all = [];
    installStaleGemstoneTabReaper(noSessions);
    const stale = { input: new TabInputText(Uri.parse('gemstone://7/Globals/Array/definition')) };
    window.tabGroups.all = [{ tabs: [stale] }];

    removedCb();

    expect(window.tabGroups.close).toHaveBeenCalledWith([stale]);
  });

  it('leaves gemstone tabs whose session is live', () => {
    vi.mocked(window.tabGroups.close).mockClear();
    const session = makeSession(3);
    const mgr = {
      getSession: vi.fn((id: number) => (id === 3 ? session : undefined)),
    } as unknown as SessionManager;
    const liveTab = { input: new TabInputText(Uri.parse('gemstone://3/Globals/Array/definition')) };
    window.tabGroups.all = [{ tabs: [liveTab] }];

    installStaleGemstoneTabReaper(mgr);

    expect(window.tabGroups.close).not.toHaveBeenCalled();
  });

  it('does not throw with a stale tab present when no session manager is available', () => {
    vi.mocked(window.tabGroups.close).mockClear();
    const staleTab = {
      input: new TabInputText(Uri.parse('gemstone://7/Globals/Array/definition')),
    };
    window.tabGroups.all = [{ tabs: [staleTab] }];

    expect(() =>
      installStaleGemstoneTabReaper(undefined as unknown as SessionManager),
    ).not.toThrow();

    expect(window.tabGroups.close).toHaveBeenCalledWith([staleTab]);
  });

  it('watches for tabs appearing after activation (wins the restore race)', () => {
    vi.mocked(window.tabGroups.onDidChangeTabs).mockClear();
    const noSessions = { getSession: vi.fn(() => undefined) } as unknown as SessionManager;
    window.tabGroups.all = [];

    installStaleGemstoneTabReaper(noSessions);

    expect(window.tabGroups.onDidChangeTabs).toHaveBeenCalled();
  });

  it('reaps stale tabs on a tab change and when the session selection changes', () => {
    vi.mocked(window.tabGroups.close).mockClear();
    vi.mocked(window.tabGroups.onDidChangeTabs).mockClear();
    let sessionCb: () => void = () => {};
    const noSessions = {
      getSession: vi.fn(() => undefined),
      onDidChangeSelection: vi.fn((cb: () => void) => {
        sessionCb = cb;
        return { dispose() {} };
      }),
    } as unknown as SessionManager;
    window.tabGroups.all = [];

    installStaleGemstoneTabReaper(noSessions);

    const tabCb = (
      vi.mocked(window.tabGroups.onDidChangeTabs).mock.calls[0] as unknown[]
    )[0] as () => void;
    const stale = { input: new TabInputText(Uri.parse('gemstone://7/Globals/Array/definition')) };
    window.tabGroups.all = [{ tabs: [stale] }];

    tabCb();
    expect(window.tabGroups.close).toHaveBeenCalledWith([stale]);

    vi.mocked(window.tabGroups.close).mockClear();
    sessionCb();
    expect(window.tabGroups.close).toHaveBeenCalledWith([stale]);
  });
});

describe('parseUri', () => {
  const method = { kind: 'method' as const, sessionId: 1, dictName: 'Globals', className: 'Array' };

  it('round-trips an instance method built by buildMethodUri', () => {
    const uri = buildMethodUri({
      ...method,
      isMeta: false,
      category: 'accessing',
      selector: 'at:',
      environmentId: 0,
    });

    expect(parseUri(uri)).toMatchObject({
      kind: 'method',
      className: 'Array',
      isMeta: false,
      category: 'accessing',
      selector: 'at:',
      environmentId: 0,
    });
  });

  // `%` is a legal binary selector character, and a category is any string. The
  // path arrives already decoded, so decoding it again threw on a lone '%' and
  // turned a literal '%41' into 'A'. Round-tripped through toString, as VS Code
  // hands the URI back.
  it.each([
    ['accessing', '%'],
    ['accessing', '%%'],
    ['accessing', '%41'],
    ['accessing', '%/'],
    ['50% off', 'foo'],
    ['%41 literal', 'foo'],
  ])('round-trips category %j with selector %j', (category, selector) => {
    const uri = Uri.parse(
      buildMethodUri({ ...method, isMeta: false, category, selector, environmentId: 0 }).toString(),
    );

    expect(parseUri(uri)).toMatchObject({ kind: 'method', category, selector });
  });

  it('lists a category containing "%" as a breadcrumb folder', () => {
    const uri = Uri.parse(
      buildMethodUri({
        ...method,
        isMeta: false,
        category: '50% off',
        selector: 'foo',
        environmentId: 0,
      }).toString(),
    );
    const folder = uri.with({ path: uri.path.slice(0, uri.path.lastIndexOf('/')) });

    expect(parseDirUri(folder)).toMatchObject({ kind: 'category', category: '50% off' });
  });

  it('marks the class side when the method is meta', () => {
    const uri = buildMethodUri({
      ...method,
      isMeta: true,
      category: 'instance creation',
      selector: 'new',
      environmentId: 0,
    });

    expect(parseUri(uri)).toMatchObject({ kind: 'method', isMeta: true, selector: 'new' });
  });

  it('preserves a non-default environment id', () => {
    const uri = buildMethodUri({
      ...method,
      isMeta: false,
      category: 'accessing',
      selector: 'at:',
      environmentId: 2,
    });

    expect(parseUri(uri)).toMatchObject({ environmentId: 2 });
  });

  it('preserves the dictionary index that scopes the class lookup', () => {
    const uri = buildMethodUri({
      ...method,
      isMeta: false,
      category: 'accessing',
      selector: 'at:',
      environmentId: 0,
      dictIndex: 7,
    });

    expect(parseUri(uri)).toMatchObject({ dictIndex: 7 });
  });

  it('preserves the base-source flag used by the override diff', () => {
    const uri = buildMethodUri({
      ...method,
      isMeta: false,
      category: 'accessing',
      selector: 'at:',
      environmentId: 0,
      base: true,
    });

    expect(parseUri(uri)).toMatchObject({ base: true });
  });

  it('recovers a selector that contains a slash', () => {
    const uri = buildMethodUri({
      ...method,
      isMeta: false,
      category: 'arithmetic',
      selector: escapeSelectorSlashes('//'),
      environmentId: 0,
    });

    expect(parseUri(uri)).toMatchObject({ selector: '//' });
  });

  it('round-trips a raw single-slash binary selector', () => {
    const uri = buildMethodUri({
      ...method,
      isMeta: false,
      category: 'arithmetic',
      selector: '/',
      environmentId: 0,
    });

    expect(parseUri(uri)).toMatchObject({ selector: '/' });
  });

  it('round-trips a raw double-slash binary selector', () => {
    const uri = buildMethodUri({
      ...method,
      isMeta: false,
      category: 'arithmetic',
      selector: '//',
      environmentId: 0,
    });

    expect(parseUri(uri)).toMatchObject({ selector: '//' });
  });

  it('round-trips a class definition built by buildClassDefinitionUri', () => {
    const uri = buildClassDefinitionUri(1, 'Globals', 'Array', 5);

    expect(parseUri(uri)).toMatchObject({
      kind: 'definition',
      dictName: 'Globals',
      className: 'Array',
      dictIndex: 5,
    });
  });

  it('round-trips a new-method template built by buildNewMethodUri', () => {
    const uri = buildNewMethodUri(1, 'Globals', 'Array', true, 'accessing', 0);

    expect(parseUri(uri)).toMatchObject({
      kind: 'new-method',
      className: 'Array',
      isMeta: true,
      category: 'accessing',
    });
  });

  it('accepts the legacy four-segment class-definition form', () => {
    const parsed = parseUri(Uri.parse('gemstone://1/Globals/Array/definition'));

    expect(parsed).toMatchObject({ kind: 'definition', className: 'Array' });
  });

  it('recognizes a class-definition editor whose tab-label segment repeats the class name', () => {
    const parsed = parseUri(Uri.parse('gemstone://1/Globals/Array/definition/Array'));

    expect(parsed).toMatchObject({ kind: 'definition', className: 'Array' });
  });

  it('recognizes a class-comment editor', () => {
    const parsed = parseUri(Uri.parse('gemstone://1/Globals/Array/comment'));

    expect(parsed).toMatchObject({ kind: 'comment', className: 'Array' });
  });

  it('recognizes a class-comment editor whose tab-label segment carries the class name', () => {
    const parsed = parseUri(Uri.parse('gemstone://1/Globals/Array/comment/Array%20comment'));

    expect(parsed).toMatchObject({ kind: 'comment', className: 'Array' });
  });

  /**
   * The gate that keeps a comment save out of the method-compile path in
   * `activate()`'s change handler — where it used to be forwarded as a method
   * compile, costing a `getClassEnvironments` round trip that redrew the Methods
   * pane while leaving the Classes pane, the only one whose row changed, alone.
   * Both comment URI shapes have to be recognised, or the guard half-works.
   */
  describe('isClassCommentUri', () => {
    it('recognises the 5-segment URI the builder actually emits', () => {
      expect(isClassCommentUri(buildClassCommentUri(1, 'Globals', 'Array'))).toBe(true);
    });

    it('recognises the legacy 4-segment form', () => {
      expect(isClassCommentUri(Uri.parse('gemstone://1/Globals/Array/comment'))).toBe(true);
    });

    it.each([
      ['a method', 'gemstone://1/Globals/Array/instance/accessing/size'],
      ['a class definition', 'gemstone://1/Globals/Array/definition'],
      ['a new-method template', 'gemstone://1/Globals/Array/instance/accessing/new-method'],
      ['a new-class template', 'gemstone://1/Globals/new-class'],
    ])('is false for %s', (_what, uri) => {
      expect(isClassCommentUri(Uri.parse(uri))).toBe(false);
    });

    it('is false for a document that is not ours at all', () => {
      expect(isClassCommentUri(Uri.parse('file:///tmp/Array/comment'))).toBe(false);
    });
  });

  it('recognizes the new-class template and its category', () => {
    const parsed = parseUri(Uri.parse('gemstone://1/UserGlobals/new-class?category=Widgets'));

    expect(parsed).toMatchObject({
      kind: 'new-class',
      dictName: 'UserGlobals',
      category: 'Widgets',
    });
  });

  // The query arrives already decoded, like the path. Decoding it again threw
  // ("URI malformed") on a category holding a lone '%', and turned a literal
  // '%41' into 'A'. A literal '&' read as a parameter separator, cutting the
  // category short. The builder's own '%25' / '%26' escapes must not swallow the
  // same text typed literally, nor a fullwidth '＆'. A class category is free text,
  // so all of these are legal names.
  it.each([
    '50% off',
    '%41',
    '%',
    'Kernel-Numbers',
    'Logical/Bits',
    'a=b',
    'a+b',
    'a#b',
    'Logical & Bits',
    'a&dict=9',
    '%26',
    '%25',
    'ロジック＆ビット',
  ])('reads back the new-class category %j as written', (category) => {
    const uri = buildNewClassUri(1, 'UserGlobals', category);

    expect(parseUri(uri)).toMatchObject({ kind: 'new-class', dictName: 'UserGlobals', category });
  });

  it('treats a decorated override-diff selector as a read-only diff view', () => {
    const parsed = parseUri(
      Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A%20(base)?base=1'),
    );

    expect(parsed).toMatchObject({ kind: 'method', selector: 'at:', diffView: true, base: true });
  });

  it('throws FileNotFound for a path that matches no known shape', () => {
    expect(() => parseUri(Uri.parse('gemstone://1/Globals'))).toThrow();
  });
});

describe('listOpenGemstoneTabs', () => {
  it('returns each open gemstone source tab with its uri', () => {
    const uri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A');
    const tab = { input: new TabInputText(uri) };
    window.tabGroups.all = [{ tabs: [tab] }];

    expect(listOpenGemstoneTabs()).toEqual([{ tab, uri }]);
  });

  it('ignores editors that are not gemstone documents', () => {
    window.tabGroups.all = [{ tabs: [{ input: new TabInputText(Uri.parse('file:///tmp/x.st')) }] }];

    expect(listOpenGemstoneTabs()).toEqual([]);
  });

  it('excludes the override-diff comparison, which is a diff tab not a source editor', () => {
    const baseUri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A%20(base)');
    const overUri = Uri.parse('gemstone://1/Globals/Array/instance/accessing/at%3A');
    window.tabGroups.all = [{ tabs: [{ input: new TabInputTextDiff(baseUri, overUri) }] }];

    expect(listOpenGemstoneTabs()).toEqual([]);
  });
});

describe('notifyChanged (#434)', () => {
  /**
   * An undo recompiles a method straight over GCI, so `writeFile` never runs and VS Code is
   * never told the resource changed. Without this the editor keeps showing the source the
   * undo discarded, and the next save writes it straight back.
   */
  let provider: GemStoneFileSystemProvider;

  beforeEach(() => {
    vi.clearAllMocks();
    provider = new GemStoneFileSystemProvider(makeSessionManager());
  });

  it('fires onDidChangeFile for every uri it is given', () => {
    const listener = vi.fn();
    provider.onDidChangeFile(listener);
    const a = Uri.parse('gemstone://1/UserGlobals/Account/instance/accessing/balance');
    const b = Uri.parse('gemstone://1/UserGlobals/Account/instance/accessing/total');

    provider.notifyChanged([a, b]);

    expect(listener).toHaveBeenCalledWith([
      { type: FileChangeType.Changed, uri: a },
      { type: FileChangeType.Changed, uri: b },
    ]);
  });

  it('stays quiet when there is nothing to announce', () => {
    const listener = vi.fn();
    provider.onDidChangeFile(listener);

    provider.notifyChanged([]);

    expect(listener).not.toHaveBeenCalled();
  });
});

describe('recording a save for undo (#434)', () => {
  /**
   * A save is snapshotted BEFORE it compiles, because that is the only moment the previous
   * source still exists. What is pinned here is which slots get snapshotted — in particular
   * the two-slot case, which is the one a reader would not guess: editing an existing
   * method's MESSAGE PATTERN compiles a new method and leaves the original in place, so
   * undoing has to take the new one away without disturbing the old.
   */
  const session = makeSession();
  let provider: GemStoneFileSystemProvider;

  const write = (uri: ReturnType<typeof buildMethodUri>, source: string): void =>
    provider.writeFile(uri, new TextEncoder().encode(source), { create: true, overwrite: true });

  const existingMethodUri = buildMethodUri({
    kind: 'method',
    sessionId: 1,
    dictName: 'Globals',
    className: 'Array',
    isMeta: false,
    category: 'accessing',
    selector: 'at:',
    environmentId: 0,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    resetUndoStacks();
    provider = new GemStoneFileSystemProvider(makeSessionManager());
    vi.mocked(queries.compileMethod).mockReturnValue('Compiled: Array >> at:');
  });

  it('records a Save when the method was already there', () => {
    vi.mocked(captureMethodSlots).mockReturnValue([
      { exists: true, source: 'at: i\n  ^1', category: 'accessing' },
    ]);

    write(existingMethodUri, 'at: i\n  ^2');

    const entry = peekUndoEntry(session.id);
    expect(entry).toMatchObject({ kind: 'methodEdit', label: 'Save Array>>#at:' });
  });

  it('records an Add when the method is new', () => {
    vi.mocked(captureMethodSlots).mockReturnValue([
      { exists: false, source: null, category: null },
    ]);
    vi.mocked(queries.compileMethod).mockReturnValue('Compiled: Array >> total');

    write(buildNewMethodUri(1, 'Globals', 'Array', false, 'accessing', 0), 'total\n  ^42');

    expect(peekUndoEntry(session.id)).toMatchObject({ label: 'Add Array>>#total' });
  });

  it('snapshots both selectors when the message pattern changes', () => {
    vi.mocked(captureMethodSlots).mockReturnValue([
      { exists: true, source: 'at: i\n  ^1', category: 'accessing' },
      { exists: false, source: null, category: null },
    ]);
    vi.mocked(queries.compileMethod).mockReturnValue('Compiled: Array >> at:put:');

    write(existingMethodUri, 'at: i put: v\n  ^v');

    expect(vi.mocked(captureMethodSlots).mock.calls[0][1].map((s) => s.selector)).toEqual([
      'at:',
      'at:put:',
    ]);
    // The original is left exactly as it was, so reversing has nothing to do there; only
    // the newly compiled selector is undone.
    const entry = peekUndoEntry(session.id);
    expect(entry).toMatchObject({ label: 'Add Array>>#at:put:' });
    expect(entry?.kind === 'methodEdit' && entry.after[0]).toEqual({
      exists: true,
      source: 'at: i\n  ^1',
      category: 'accessing',
    });
  });

  it('records nothing when the save changed nothing', () => {
    vi.mocked(captureMethodSlots).mockReturnValue([
      { exists: true, source: 'at: i\n  ^1', category: 'accessing' },
    ]);

    write(existingMethodUri, 'at: i\n  ^1');

    expect(peekUndoEntry(session.id)).toBeUndefined();
  });

  it('puts Undo on the toast that follows the save', () => {
    // The affordance with no discovery cost: it is where the user is already looking at the
    // moment they would want it.
    vi.mocked(captureMethodSlots).mockReturnValue([
      { exists: true, source: 'at: i\n  ^1', category: 'accessing' },
    ]);

    write(existingMethodUri, 'at: i\n  ^2');

    expect(window.showInformationMessage).toHaveBeenCalledWith(
      'Compiled method Array>>#at:',
      'Undo',
    );
  });

  it('leaves the toast plain when nothing was recorded — no dead Undo button', () => {
    vi.mocked(captureMethodSlots).mockImplementation(() => {
      throw new Error('session busy');
    });

    write(existingMethodUri, 'at: i\n  ^2');

    expect(window.showInformationMessage).toHaveBeenCalledWith('Compiled method Array>>#at:');
  });

  it('saves normally when the snapshot fails — undo is never allowed to break an edit', () => {
    vi.mocked(captureMethodSlots).mockImplementation(() => {
      throw new Error('session busy');
    });

    expect(() => write(existingMethodUri, 'at: i\n  ^2')).not.toThrow();
    expect(queries.compileMethod).toHaveBeenCalled();
    expect(peekUndoEntry(session.id)).toBeUndefined();
  });
});

describe('recording a class definition save for revert (#434)', () => {
  /**
   * Reverting a class edit is not the same shape as reverting a method edit, and the reason
   * is a GemStone fact worth stating: re-sending `Object subclass: …` with a changed shape
   * answers a NEW, EMPTY version — it does not carry the methods forward. So the only
   * faithful way back is the earlier class OBJECT, which the capture stashes in the stone
   * before the save. What is pinned here is that the capture happens before the compile, and
   * that the entry is named for what actually happened.
   */
  const session = makeSession();
  let provider: GemStoneFileSystemProvider;

  const write = (uri: ReturnType<typeof buildClassDefinitionUri>, source: string): void =>
    provider.writeFile(uri, new TextEncoder().encode(source), { create: true, overwrite: true });

  const definitionUri = buildClassDefinitionUri(1, 'UserGlobals', 'Array');
  const DEF = "Object subclass: 'Array'\n  instVarNames: #('a')\n  category: 'demo'";

  const boundState = (oop: string) => ({ bound: true, oop, selectors: [] });
  const unboundState = { bound: false, oop: null, selectors: [] };

  beforeEach(() => {
    vi.clearAllMocks();
    resetUndoStacks();
    provider = new GemStoneFileSystemProvider(makeSessionManager());
    vi.mocked(queries.redefineClass).mockReturnValue(redefined('Array'));
    vi.mocked(queries.recategorizeClass).mockReturnValue('Recategorized: Array');
    vi.mocked(queries.canClassBeWritten).mockReturnValue(true);
    // `clearAllMocks` clears recorded calls but leaves a `mockReturnValueOnce` queue in place,
    // and a save that records a class edit never consumes the category recorder's second read —
    // so without this reset one test's leftover listing answers the next one's first read.
    vi.mocked(queries.getClassesWithCategory).mockReset().mockReturnValue([]);
  });

  it('stashes the bound version before compiling, not after', () => {
    // After the compile the earlier version is no longer the bound one, and there is nothing
    // left to identify it by.
    const order: string[] = [];
    vi.mocked(captureClassSlots).mockImplementation((_e, _slots, keys) => {
      order.push(keys?.[0] ? 'capture-with-stash' : 'capture-plain');
      return [boundState('1')];
    });
    vi.mocked(queries.redefineClass).mockImplementation(() => {
      order.push('compile');
      return redefined('Array');
    });

    write(definitionUri, DEF);

    expect(order[0]).toBe('capture-with-stash');
    expect(order[1]).toBe('compile');
  });

  it('records a redefinition when the save produced a new version', () => {
    vi.mocked(captureClassSlots)
      .mockReturnValueOnce([boundState('1')])
      .mockReturnValueOnce([boundState('2')]);

    write(definitionUri, DEF);

    expect(peekUndoEntry(session.id)).toMatchObject({
      kind: 'classEdit',
      label: 'Redefine class Array',
      stashKeys: ['JasperUndoStash_1'],
    });
  });

  it('records nothing when the definition was unchanged', () => {
    // An identical redefinition answers the SAME class object, so there is no new version
    // and nothing to revert.
    vi.mocked(captureClassSlots).mockReturnValue([boundState('1')]);

    write(definitionUri, DEF);

    expect(peekUndoEntry(session.id)).toBeUndefined();
  });

  it('records the refiling when a save changes only the class category', () => {
    // The class object is the same one either side — an unchanged shape is not re-versioned,
    // and `category:` is a label rather than a reshape — so the class recording has nothing to
    // reverse. Without the category recording the save went unrecorded, and Undo went on
    // offering the change BEFORE it: pressing it on a class you had just recategorized reverted
    // the creation and took the class away.
    vi.mocked(captureClassSlots).mockReturnValue([boundState('1')]);
    vi.mocked(queries.getClassesWithCategory)
      .mockReturnValueOnce([{ className: 'Array', category: 'NewCat', hasComment: false }])
      .mockReturnValueOnce([{ className: 'Array', category: 'NewCat2', hasComment: false }]);

    write(definitionUri, "Object subclass: 'Array'\n  instVarNames: #('a')\n  category: 'NewCat2'");

    expect(peekUndoEntry(session.id)).toMatchObject({
      kind: 'classCategoryEdit',
      label: 'Move class Array to category NewCat2',
      changes: [{ className: 'Array', before: 'NewCat', after: 'NewCat2' }],
    });
  });

  it('names an emptied category line for what it does', () => {
    vi.mocked(captureClassSlots).mockReturnValue([boundState('1')]);
    vi.mocked(queries.getClassesWithCategory)
      .mockReturnValueOnce([{ className: 'Array', category: 'NewCat', hasComment: false }])
      .mockReturnValueOnce([{ className: 'Array', category: '', hasComment: false }]);

    write(definitionUri, "Object subclass: 'Array'\n  instVarNames: #('a')\n  category: ''");

    expect(peekUndoEntry(session.id)).toMatchObject({
      kind: 'classCategoryEdit',
      label: 'Clear the class category of Array',
    });
  });

  it('records one entry, not two, when a save reshapes the class AND refiles it', () => {
    // The earlier class version carries its own category, so rebinding it puts both back. A
    // second entry would make the user press Undo twice for one save.
    vi.mocked(captureClassSlots)
      .mockReturnValueOnce([boundState('1')])
      .mockReturnValueOnce([boundState('2')]);
    vi.mocked(queries.getClassesWithCategory)
      .mockReturnValueOnce([{ className: 'Array', category: 'NewCat', hasComment: false }])
      .mockReturnValueOnce([{ className: 'Array', category: 'NewCat2', hasComment: false }]);

    write(
      definitionUri,
      "Object subclass: 'Array'\n  instVarNames: #('a' 'b')\n  category: 'NewCat2'",
    );

    expect(peekUndoEntry(session.id)).toMatchObject({
      kind: 'classEdit',
      label: 'Redefine class Array',
    });
    popUndoEntry(session.id);
    expect(peekUndoEntry(session.id)).toBeUndefined();
  });

  it('records nothing when a new class lands in a category, since creating it is the change', () => {
    vi.mocked(captureClassSlots)
      .mockReturnValueOnce([unboundState])
      .mockReturnValueOnce([boundState('2')]);
    vi.mocked(queries.redefineClass).mockReturnValue(redefined('Fresh'));
    vi.mocked(queries.getClassesWithCategory)
      .mockReturnValueOnce([])
      .mockReturnValueOnce([{ className: 'Fresh', category: 'NewCat', hasComment: false }]);

    write(
      Uri.parse('gemstone://1/UserGlobals/new-class'),
      "Object subclass: 'Fresh'\n  inDictionary: UserGlobals\n  category: 'NewCat'",
    );

    expect(peekUndoEntry(session.id)).toMatchObject({
      kind: 'classEdit',
      label: 'Add class Fresh',
    });
    popUndoEntry(session.id);
    expect(peekUndoEntry(session.id)).toBeUndefined();
  });

  it('records an Add for a new class, with no earlier version to keep', () => {
    vi.mocked(captureClassSlots)
      .mockReturnValueOnce([unboundState])
      .mockReturnValueOnce([boundState('2')]);
    vi.mocked(queries.classExistsInDictionary).mockReturnValue(false);
    vi.mocked(queries.redefineClass).mockReturnValue(redefined('Fresh'));

    write(
      Uri.parse('gemstone://1/UserGlobals/new-class'),
      "Object subclass: 'Fresh'\n  inDictionary: UserGlobals\n  category: 'demo'",
    );

    const entry = peekUndoEntry(session.id);
    expect(entry).toMatchObject({ kind: 'classEdit', label: 'Add class Fresh' });
    // Nothing was bound, so nothing was stashed — a key resolving to nil would be a lie.
    expect(entry?.kind === 'classEdit' && entry.stashKeys).toEqual([null]);
  });

  it('records an Add for a new class named with a symbol', () => {
    vi.mocked(captureClassSlots)
      .mockReturnValueOnce([unboundState])
      .mockReturnValueOnce([boundState('2')]);
    vi.mocked(queries.classExistsInDictionary).mockReturnValue(false);
    vi.mocked(queries.redefineClass).mockReturnValue(redefined('Fresh'));

    write(
      Uri.parse('gemstone://1/UserGlobals/new-class'),
      "Object subclass: #Fresh\n  inDictionary: UserGlobals\n  category: 'demo'",
    );

    expect(peekUndoEntry(session.id)).toMatchObject({
      kind: 'classEdit',
      label: 'Add class Fresh',
    });
  });

  it('records an Add when a definition save renames the class into a new one', () => {
    // Editing the name in a class-definition editor does not rename anything — it compiles a
    // definition for a class that does not exist yet, and the class the tab was opened on is
    // left exactly as it was. Watching the tab's class would therefore see no change and
    // record nothing, leaving the class the user just created unrevertible.
    vi.mocked(captureClassSlots)
      .mockReturnValueOnce([unboundState])
      .mockReturnValueOnce([boundState('2')]);
    vi.mocked(queries.redefineClass).mockReturnValue(redefined('Renamed'));

    write(definitionUri, "Object subclass: 'Renamed'\n  instVarNames: #('a')\n  category: 'demo'");

    // The slot watched is the class the DEFINITION names, not the URI's.
    expect(vi.mocked(captureClassSlots).mock.calls[0][1]).toEqual([
      { dict: 'UserGlobals', className: 'Renamed' },
    ]);
    expect(peekUndoEntry(session.id)).toMatchObject({
      kind: 'classEdit',
      label: 'Add class Renamed',
    });
  });

  it('records the class in the dictionary the definition moved it to', () => {
    vi.mocked(captureClassSlots)
      .mockReturnValueOnce([unboundState])
      .mockReturnValueOnce([boundState('2')]);
    vi.mocked(queries.redefineClass).mockReturnValue(redefined('Moved'));

    write(definitionUri, "Object subclass: 'Moved'\n  inDictionary: OtherDict\n  category: 'demo'");

    // Watching UserGlobals would see nothing change there and record nothing at all.
    expect(vi.mocked(captureClassSlots).mock.calls[0][1]).toEqual([
      { dict: 'OtherDict', className: 'Moved' },
    ]);
    expect(peekUndoEntry(session.id)).toMatchObject({
      kind: 'classEdit',
      label: 'Add class Moved',
      slots: [{ dict: 'OtherDict', className: 'Moved' }],
    });
  });

  it('says a renamed-into-existence class was created, not updated', () => {
    vi.mocked(captureClassSlots)
      .mockReturnValueOnce([unboundState])
      .mockReturnValueOnce([boundState('2')]);
    vi.mocked(queries.redefineClass).mockReturnValue(redefined('Renamed'));

    write(definitionUri, "Object subclass: 'Renamed'\n  instVarNames: #('a')\n  category: 'demo'");

    expect(window.showInformationMessage).toHaveBeenCalledWith('Class created: Renamed', 'Revert');
  });

  it('saves normally when the capture fails — revert is never allowed to break a save', () => {
    vi.mocked(captureClassSlots).mockImplementation(() => {
      throw new Error('session busy');
    });

    expect(() => write(definitionUri, DEF)).not.toThrow();
    expect(queries.redefineClass).toHaveBeenCalled();
    expect(peekUndoEntry(session.id)).toBeUndefined();
  });

  it('records the subclasses the save re-versioned with the class, so Revert puts them back', () => {
    vi.mocked(captureClassSlots)
      .mockReturnValueOnce([boundState('1')])
      .mockReturnValueOnce([boundState('2'), boundState('6')]);
    vi.mocked(queries.redefineClass).mockReturnValue(
      redefined('Array', {
        newVersion: true,
        reversionedSubclasses: [
          {
            slot: { dict: 3, className: 'SubArray' },
            before: boundState('5'),
            stashKey: 'JasperUndoStash_1_s1',
          },
        ],
      }),
    );

    write(definitionUri, DEF);

    // The save is asked to stash each subclass's earlier version itself.
    expect(vi.mocked(queries.redefineClass).mock.calls[0][4]).toBe('JasperUndoStash_1');
    expect(peekUndoEntry(session.id)).toMatchObject({
      label: 'Redefine class Array',
      slots: [
        { dict: 'UserGlobals', className: 'Array' },
        { dict: 3, className: 'SubArray' },
      ],
      before: [boundState('1'), boundState('5')],
      stashKeys: ['JasperUndoStash_1', 'JasperUndoStash_1_s1'],
    });
  });

  it('still names the methods left behind when the class is not writable', () => {
    vi.mocked(queries.canClassBeWritten).mockReturnValueOnce(false);
    vi.mocked(captureClassSlots).mockReturnValue([boundState('1')]);
    vi.mocked(queries.redefineClass).mockReturnValue(
      redefined('Array', {
        newVersion: true,
        notCopied: [
          {
            className: 'Array',
            isMeta: false,
            selector: 'total',
            offset: 0,
            reason: 'undefined symbol: a',
            source: 'total\n  ^ a',
          },
        ],
      }),
    );

    write(definitionUri, DEF);

    const [message, ...buttons] = vi.mocked(window.showWarningMessage).mock.calls[0];
    expect(message).toContain('NOT persisted');
    expect(message).toContain('Array>>total (undefined symbol: a)');
    expect(buttons).toEqual(['Show Details']);
    expect(window.createWebviewPanel).toHaveBeenCalledTimes(1);
  });

  it('releases the earlier versions it held when the class is not writable, since nothing can revert', () => {
    vi.mocked(queries.canClassBeWritten).mockReturnValueOnce(false);
    vi.mocked(captureClassSlots).mockReturnValue([boundState('1')]);
    vi.mocked(queries.redefineClass).mockReturnValue(
      redefined('Array', {
        newVersion: true,
        reversionedSubclasses: [
          {
            slot: { dict: 3, className: 'SubArray' },
            before: boundState('5'),
            stashKey: 'JasperUndoStash_1_s1',
          },
        ],
      }),
    );

    write(definitionUri, DEF);

    expect(vi.mocked(releaseStashKeys).mock.calls.at(-1)?.[1]).toEqual([
      'JasperUndoStash_1',
      'JasperUndoStash_1_s1',
    ]);
  });

  it('releases the earlier version it held when the definition does not compile', () => {
    vi.mocked(captureClassSlots).mockReturnValue([boundState('1')]);
    vi.mocked(queries.redefineClass).mockImplementation(() => {
      throw new Error('CompileError');
    });

    expect(() => write(definitionUri, DEF)).toThrow();
    expect(vi.mocked(releaseStashKeys).mock.calls.at(-1)?.[1]).toEqual(['JasperUndoStash_1']);
  });

  it('still offers Undo of a category change when methods were left behind and the class went unrecorded', () => {
    vi.mocked(captureClassSlots).mockImplementation(() => {
      throw new Error('session busy');
    });
    vi.mocked(queries.getClassesWithCategory)
      .mockReturnValueOnce([{ className: 'Array', category: 'NewCat', hasComment: false }])
      .mockReturnValueOnce([{ className: 'Array', category: 'NewCat2', hasComment: false }]);
    vi.mocked(queries.redefineClass).mockReturnValue(
      redefined('Array', {
        newVersion: true,
        notCopied: [
          {
            className: 'Array',
            isMeta: false,
            selector: 'total',
            offset: 0,
            reason: 'undefined symbol: a',
            source: 'total\n  ^ a',
          },
        ],
      }),
    );

    write(definitionUri, "Object subclass: 'Array'\n  instVarNames: #('a')\n  category: 'NewCat2'");

    expect(peekUndoEntry(session.id)).toMatchObject({
      kind: 'classCategoryEdit',
      label: 'Move class Array to category NewCat2',
    });
  });

  it('reads no subclasses before a save, so a save that keeps the shape costs nothing extra', () => {
    vi.mocked(captureClassSlots).mockReturnValue([boundState('1')]);

    write(definitionUri, DEF);

    expect(vi.mocked(captureClassSlots).mock.calls[0][1]).toEqual([
      { dict: 'UserGlobals', className: 'Array' },
    ]);
  });

  it('says the methods and subclasses moved to the new version', () => {
    vi.mocked(captureClassSlots)
      .mockReturnValueOnce([boundState('1')])
      .mockReturnValueOnce([boundState('2')]);
    vi.mocked(queries.redefineClass).mockReturnValue(
      redefined('Array', {
        newVersion: true,
        reversionedSubclasses: [
          { slot: { dict: 3, className: 'SubArray' }, before: boundState('5'), stashKey: null },
        ],
      }),
    );

    write(definitionUri, DEF);

    expect(window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining('Its subclass SubArray was given a new version too'),
      'Revert',
    );
    expect(window.showWarningMessage).not.toHaveBeenCalled();
  });

  it('warns, naming each method left on the earlier version, and offers Revert', () => {
    vi.mocked(captureClassSlots)
      .mockReturnValueOnce([boundState('1')])
      .mockReturnValueOnce([boundState('2')]);
    vi.mocked(queries.redefineClass).mockReturnValue(
      redefined('Array', {
        newVersion: true,
        notCopied: [
          {
            className: 'Array',
            isMeta: false,
            selector: 'total',
            offset: 0,
            reason: 'undefined symbol: a',
            source: 'total\n  ^ a',
          },
        ],
      }),
    );

    write(definitionUri, DEF);

    const [message, ...buttons] = vi.mocked(window.showWarningMessage).mock.calls[0];
    expect(message).toContain('stays only on the earlier one: Array>>total (undefined symbol: a)');
    expect(message).toContain('Revert puts every earlier version back.');
    expect(buttons).toEqual(['Show Details', 'Revert']);
  });

  it('opens the details page at once, so Revert does not depend on the notice', async () => {
    vi.mocked(captureClassSlots)
      .mockReturnValueOnce([boundState('1')])
      .mockReturnValueOnce([boundState('2')]);
    vi.mocked(queries.redefineClass).mockReturnValue(
      redefined('Array', {
        newVersion: true,
        notCopied: [
          {
            className: 'Array',
            isMeta: false,
            selector: 'total',
            offset: 0,
            reason: 'undefined symbol: a',
            source: 'total\n  ^ a',
          },
        ],
      }),
    );
    vi.mocked(window.showWarningMessage)
      .mockResolvedValueOnce('Show Details')
      .mockResolvedValueOnce(undefined);

    write(definitionUri, DEF);
    expect(window.createWebviewPanel).toHaveBeenCalledTimes(1);
    const panel = vi.mocked(window.createWebviewPanel).mock.results[0].value as {
      reveal: ReturnType<typeof vi.fn>;
    };
    await new Promise((r) => setTimeout(r, 0));

    // Show Details brings the open page forward rather than opening a second one.
    expect(panel.reveal).toHaveBeenCalled();
    expect(window.createWebviewPanel).toHaveBeenCalledTimes(1);
    expect(window.showWarningMessage).toHaveBeenCalledTimes(2);
  });

  it('opens no details page, and shows no notice, for a save an action claimed as its own', () => {
    vi.mocked(captureClassSlots)
      .mockReturnValueOnce([boundState('1')])
      .mockReturnValueOnce([boundState('2')]);
    vi.mocked(queries.redefineClass).mockReturnValue(
      redefined('Array', {
        newVersion: true,
        notCopied: [
          {
            className: 'Array',
            isMeta: false,
            selector: 'total',
            offset: 0,
            reason: 'undefined symbol: a',
            source: 'total\n  ^ a',
          },
        ],
      }),
    );
    const collector: UndoCollector = { sessionId: 1, entries: [] };
    claimSave(definitionUri.toString(), DEF, collector);

    write(definitionUri, DEF);

    expect(window.createWebviewPanel).not.toHaveBeenCalled();
    expect(window.showWarningMessage).not.toHaveBeenCalled();
    expect(collector.entries.map((e) => e.kind)).toEqual(['classEdit']);
  });

  it('opens no details page when everything came across', () => {
    vi.mocked(captureClassSlots)
      .mockReturnValueOnce([boundState('1')])
      .mockReturnValueOnce([boundState('2')]);
    vi.mocked(queries.redefineClass).mockReturnValue(redefined('Array', { newVersion: true }));

    write(definitionUri, DEF);

    expect(window.createWebviewPanel).not.toHaveBeenCalled();
  });
});

describe('classCompiledTarget', () => {
  // Two dictionaries can share a name, so a compiled definition's position is what says which
  // one it was compiled in (#396).
  it('reads the class, its dictionary and its position off a definition URI', () => {
    expect(classCompiledTarget(buildClassDefinitionUri(1, 'Shared', 'Shadowed', 3))).toEqual({
      sessionId: 1,
      dictName: 'Shared',
      className: 'Shadowed',
      dictIndex: 3,
    });
  });

  it('answers no position for a definition URI that carries none', () => {
    expect(classCompiledTarget(buildClassDefinitionUri(1, 'Shared', 'Shadowed'))?.dictIndex).toBe(
      undefined,
    );
  });

  it('answers nothing for a URI too short to name a class', () => {
    expect(classCompiledTarget(Uri.parse('gemstone://1/Shared'))).toBeUndefined();
  });

  it('reads a dictionary name containing "%" as written', () => {
    const uri = Uri.parse(buildClassDefinitionUri(1, '50%41', 'Shadowed').toString());

    expect(classCompiledTarget(uri)).toMatchObject({ dictName: '50%41', className: 'Shadowed' });
  });
});

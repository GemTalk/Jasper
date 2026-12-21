import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

vi.mock('../topazFileIn', () => ({
  fileInClass: vi.fn(() => ({
    success: true,
    errors: [],
    compiledMethods: 2,
    compiledClassDef: true,
    deletedMethods: 0,
  })),
}));

vi.mock('../systemBrowser', () => ({
  SystemBrowser: { refresh: vi.fn() },
}));

vi.mock('../browserQueries', () => ({
  deleteClass: vi.fn(
    (_s: unknown, _d: unknown, className: string) => `Deleted class: ${className}`,
  ),
  removeDictionary: vi.fn((_s: unknown, dict: unknown) => `Removed dictionary: ${String(dict)}`),
  getDictionaryNames: vi.fn(() => ['UserGlobals', 'Globals']),
  defaultQueryExecutorUsing: vi.fn(() => () => ''),
}));
// The undo recorder's symbol-list read — mocked so the flow records without a stone (#434).
vi.mock('../undo/queries/dictionaryQueries', () => ({ captureDictionary: vi.fn() }));
const classDeletion = vi.hoisted(() => ({ commit: vi.fn() }));
vi.mock('../undo/recordClassEdit', () => ({ beginClassDeletion: vi.fn(() => classDeletion) }));

import * as vscode from 'vscode';
import { FileInManager, newClassTemplate } from '../fileInManager';
import { SessionManager, ActiveSession } from '../sessionManager';
import { ExportManager } from '../exportManager';
import { GemStoneLogin } from '../loginTypes';
import { fileInClass } from '../topazFileIn';
import { SystemBrowser } from '../systemBrowser';
import { beginClassDeletion } from '../undo/recordClassEdit';
import * as queries from '../browserQueries';
import { captureDictionary } from '../undo/queries/dictionaryQueries';
import { peekUndoEntry, resetUndoStacks, undoStackDepth } from '../undo/undoStack';
import { SEARCH_RESYNC_COMMAND, SYMBOL_LIST_CHANGED_COMMAND } from '../undo/afterUndo';
import { fakeActiveSession } from './fakeActiveSession';

function createMockSession(overrides?: Partial<GemStoneLogin>): ActiveSession {
  return fakeActiveSession({
    id: 1,
    gci: {},
    handle: {},
    login: {
      label: 'Test',
      version: '3.7.2',
      gem_host: 'localhost',
      stone: 'gs64stone',
      gs_user: 'DataCurator',
      gs_password: '',
      netldi: 'gs64ldi',
      host_user: '',
      host_password: '',
      ...overrides,
    },
    stoneVersion: '3.7.2',
  });
}

function createMockSessionManager(sessions: ActiveSession[] = []): SessionManager {
  return {
    getSessions: vi.fn(() => sessions),
  } as unknown as SessionManager;
}

function createMockExportManager(
  overrides: {
    exportRoot?: string;
    sessionRoot?: string;
    isWriting?: boolean;
  } = {},
): ExportManager {
  return {
    getExportRoot: vi.fn(() => overrides.exportRoot ?? '/workspace/gemstone'),
    getSessionRoot: vi.fn(
      () => overrides.sessionRoot ?? '/workspace/gemstone/localhost/gs64stone/DataCurator',
    ),
    isWriting: overrides.isWriting ?? false,
    removeClassFile: vi.fn(),
    forgetDictionary: vi.fn(),
    scheduleRefresh: vi.fn(),
  } as unknown as ExportManager;
}

describe('FileInManager', () => {
  let manager: FileInManager;
  let mockSessionManager: SessionManager;
  let mockExportManager: ExportManager;
  let mockSession: ActiveSession;

  beforeEach(() => {
    vi.clearAllMocks();
    // clearAllMocks keeps a one-shot reply a test set but never used (a delete that stopped
    // before reaching the stone), and the next test would get it.
    vi.mocked(queries.getDictionaryNames).mockReset().mockReturnValue(['UserGlobals', 'Globals']);
    vi.mocked(queries.removeDictionary)
      .mockReset()
      .mockImplementation((_s, dict) => `Removed dictionary: ${String(dict)}`);
    vi.mocked(queries.deleteClass)
      .mockReset()
      .mockImplementation((_s, _d, className) => `Deleted class: ${className}`);
    (fileInClass as ReturnType<typeof vi.fn>).mockReturnValue({
      success: true,
      errors: [],
      compiledMethods: 2,
      compiledClassDef: true,
      deletedMethods: 0,
    });
    mockSession = createMockSession();
    mockSessionManager = createMockSessionManager([mockSession]);
    mockExportManager = createMockExportManager();
    manager = new FileInManager(mockSessionManager, mockExportManager);
  });

  describe('resolveSessionFromPath', () => {
    it('matches session by gem_host/stone/gs_user path segments', () => {
      const fsPath = '/workspace/gemstone/localhost/gs64stone/DataCurator/1-UserGlobals/MyClass.gs';
      const result = manager.resolveSessionFromPath(fsPath);
      expect(result).toBe(mockSession);
    });

    it('returns undefined for paths outside export root', () => {
      const fsPath = '/other/path/MyClass.gs';
      const result = manager.resolveSessionFromPath(fsPath);
      expect(result).toBeUndefined();
    });

    it('returns undefined when no session matches', () => {
      const fsPath = '/workspace/gemstone/otherhost/otherstone/otheruser/1-Dict/MyClass.gs';
      const result = manager.resolveSessionFromPath(fsPath);
      expect(result).toBeUndefined();
    });

    it('returns undefined when session root is undefined', () => {
      mockExportManager = createMockExportManager();
      (mockExportManager.getSessionRoot as ReturnType<typeof vi.fn>).mockReturnValue(undefined);
      manager = new FileInManager(mockSessionManager, mockExportManager);

      const result = manager.resolveSessionFromPath('/some/path/MyClass.gs');
      expect(result).toBeUndefined();
    });

    it("does not take a second session's _2 folder for the first one's", () => {
      const fsPath = '/workspace/gemstone/localhost/gs64stone/DataCurator_2/1-UserGlobals/A.gs';
      expect(manager.resolveSessionFromPath(fsPath)).toBeUndefined();
    });

    it('matches the correct session among multiple', () => {
      const session2 = createMockSession({ gem_host: 'remote', stone: 'prod', gs_user: 'Admin' });
      session2.id = 2;
      mockSessionManager = createMockSessionManager([mockSession, session2]);
      (mockExportManager.getSessionRoot as ReturnType<typeof vi.fn>).mockImplementation(
        (s: ActiveSession) =>
          `/workspace/gemstone/${s.login.gem_host}/${s.login.stone}/${s.login.gs_user}`,
      );
      manager = new FileInManager(mockSessionManager, mockExportManager);

      const fsPath = '/workspace/gemstone/remote/prod/Admin/1-Globals/Object.gs';
      const result = manager.resolveSessionFromPath(fsPath);
      expect(result).toBe(session2);
    });
  });

  describe('newClassTemplate', () => {
    it('includes class definition with Object superclass', () => {
      const template = newClassTemplate('MyClass', 'UserGlobals');
      expect(template).toContain("Object subclass: 'MyClass'");
    });

    it('uses the given dictionary name in inDictionary:', () => {
      const template = newClassTemplate('MyClass', 'UserGlobals');
      expect(template).toContain('inDictionary: UserGlobals');
    });

    it('includes a comment template', () => {
      const template = newClassTemplate('MyClass', 'UserGlobals');
      expect(template).toContain("MyClass comment: 'A brief description of MyClass.'");
    });

    it('includes class-side new method with instance creation category', () => {
      const template = newClassTemplate('MyClass', 'UserGlobals');
      expect(template).toContain("category: 'instance creation'");
      expect(template).toContain('classmethod: MyClass');
      expect(template).toContain('new');
      expect(template).toContain('self basicNew');
      expect(template).toContain('initialize');
      expect(template).toContain('yourself');
    });

    it('includes instance-side initialize method with initialization category', () => {
      const template = newClassTemplate('MyClass', 'UserGlobals');
      expect(template).toContain("category: 'initialization'");
      expect(template).toContain('method: MyClass');
      expect(template).toContain('super initialize.');
    });

    it('uses class name and dictionary name in all appropriate places', () => {
      const template = newClassTemplate('Account', 'Published');
      expect(template).toContain("Object subclass: 'Account'");
      expect(template).toContain('inDictionary: Published');
      expect(template).toContain('classmethod: Account');
      expect(template).toContain('method: Account');
      expect(template).toContain("Account comment: 'A brief description of Account.'");
    });

    it('includes standard class definition fields', () => {
      const template = newClassTemplate('MyClass', 'UserGlobals');
      expect(template).toContain('instVarNames: #()');
      expect(template).toContain('classVars: #()');
      expect(template).toContain('classInstVars: #()');
      expect(template).toContain('poolDictionaries: #()');
      expect(template).toContain('options: #()');
    });
  });

  describe('handleFileCreate', () => {
    let tmpDir: string;
    let exportRoot: string;
    let createHandler: (e: { files: vscode.Uri[] }) => void;

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'filein-test-'));
      exportRoot = tmpDir;
      mockExportManager = createMockExportManager({ exportRoot, sessionRoot: exportRoot });
      manager = new FileInManager(mockSessionManager, mockExportManager);

      (vscode.workspace.onDidCreateFiles as ReturnType<typeof vi.fn>).mockImplementation(
        (handler: (e: { files: vscode.Uri[] }) => void) => {
          createHandler = handler;
          return { dispose: () => {} };
        },
      );
      const context = { subscriptions: [] } as unknown as vscode.ExtensionContext;
      manager.register(context);
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    function createUri(fsPath: string): vscode.Uri {
      return { scheme: 'file', fsPath } as unknown as vscode.Uri;
    }

    it('populates an empty .gs file with template', () => {
      const dictDir = path.join(exportRoot, '1-UserGlobals');
      fs.mkdirSync(dictDir, { recursive: true });
      const filePath = path.join(dictDir, 'MyClass.gs');
      fs.writeFileSync(filePath, '', 'utf-8');

      createHandler({ files: [createUri(filePath)] });

      const content = fs.readFileSync(filePath, 'utf-8');
      expect(content).toContain("Object subclass: 'MyClass'");
      expect(content).toContain('inDictionary: UserGlobals');
    });

    it('extracts dictionary name from numbered directory', () => {
      const dictDir = path.join(exportRoot, '3-Published');
      fs.mkdirSync(dictDir, { recursive: true });
      const filePath = path.join(dictDir, 'Account.gs');
      fs.writeFileSync(filePath, '', 'utf-8');

      createHandler({ files: [createUri(filePath)] });

      const content = fs.readFileSync(filePath, 'utf-8');
      expect(content).toContain('inDictionary: Published');
      expect(content).toContain("Object subclass: 'Account'");
    });

    it('skips non-empty files', () => {
      const dictDir = path.join(exportRoot, '1-UserGlobals');
      fs.mkdirSync(dictDir, { recursive: true });
      const filePath = path.join(dictDir, 'MyClass.gs');
      fs.writeFileSync(filePath, 'existing content', 'utf-8');

      createHandler({ files: [createUri(filePath)] });

      const content = fs.readFileSync(filePath, 'utf-8');
      expect(content).toBe('existing content');
    });

    it('skips non-.gs files with an extension', () => {
      const dictDir = path.join(exportRoot, '1-UserGlobals');
      fs.mkdirSync(dictDir, { recursive: true });
      const filePath = path.join(dictDir, 'notes.txt');
      fs.writeFileSync(filePath, '', 'utf-8');

      createHandler({ files: [createUri(filePath)] });

      const content = fs.readFileSync(filePath, 'utf-8');
      expect(content).toBe('');
    });

    it('appends .gs and populates template when file has no extension', () => {
      const dictDir = path.join(exportRoot, '1-UserGlobals');
      fs.mkdirSync(dictDir, { recursive: true });
      const filePath = path.join(dictDir, 'MyClass');
      fs.writeFileSync(filePath, '', 'utf-8');

      createHandler({ files: [createUri(filePath)] });

      expect(fs.existsSync(filePath)).toBe(false);
      const renamed = filePath + '.gs';
      expect(fs.existsSync(renamed)).toBe(true);
      const content = fs.readFileSync(renamed, 'utf-8');
      expect(content).toContain("Object subclass: 'MyClass'");
    });

    it('skips files outside export root', () => {
      const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), 'other-'));
      const dictDir = path.join(otherDir, '1-UserGlobals');
      fs.mkdirSync(dictDir, { recursive: true });
      const filePath = path.join(dictDir, 'MyClass.gs');
      fs.writeFileSync(filePath, '', 'utf-8');

      createHandler({ files: [createUri(filePath)] });

      const content = fs.readFileSync(filePath, 'utf-8');
      expect(content).toBe('');
      fs.rmSync(otherDir, { recursive: true, force: true });
    });

    it('uses raw directory name as dict name when no numeric prefix', () => {
      const dictDir = path.join(exportRoot, 'UserGlobals');
      fs.mkdirSync(dictDir, { recursive: true });
      const filePath = path.join(dictDir, 'MyClass.gs');
      fs.writeFileSync(filePath, '', 'utf-8');

      createHandler({ files: [createUri(filePath)] });

      const content = fs.readFileSync(filePath, 'utf-8');
      expect(content).toContain('inDictionary: UserGlobals');
      expect(content).toContain("Object subclass: 'MyClass'");
    });

    it('skips when isWriting is true', () => {
      Object.defineProperty(mockExportManager, 'isWriting', {
        get: () => true,
        configurable: true,
      });

      const dictDir = path.join(exportRoot, '1-UserGlobals');
      fs.mkdirSync(dictDir, { recursive: true });
      const filePath = path.join(dictDir, 'MyClass.gs');
      fs.writeFileSync(filePath, '', 'utf-8');

      createHandler({ files: [createUri(filePath)] });

      const content = fs.readFileSync(filePath, 'utf-8');
      expect(content).toBe('');
    });

    it('skips non-file scheme URIs', () => {
      const dictDir = path.join(exportRoot, '1-UserGlobals');
      fs.mkdirSync(dictDir, { recursive: true });
      const filePath = path.join(dictDir, 'MyClass.gs');
      fs.writeFileSync(filePath, '', 'utf-8');

      const uri = { scheme: 'gemstone', fsPath: filePath } as unknown as vscode.Uri;
      createHandler({ files: [uri] });

      const content = fs.readFileSync(filePath, 'utf-8');
      expect(content).toBe('');
    });

    it('files in the template and refreshes the browser', () => {
      const dictDir = path.join(exportRoot, '1-UserGlobals');
      fs.mkdirSync(dictDir, { recursive: true });
      const filePath = path.join(dictDir, 'NewClass.gs');
      fs.writeFileSync(filePath, '', 'utf-8');

      createHandler({ files: [createUri(filePath)] });

      expect(fileInClass).toHaveBeenCalledWith(
        mockSession,
        expect.stringContaining("Object subclass: 'NewClass'"),
      );
      expect(SystemBrowser.refresh).toHaveBeenCalledWith(mockSession.id);
    });

    it('files in and refreshes browser when file has no extension', () => {
      const dictDir = path.join(exportRoot, '1-UserGlobals');
      fs.mkdirSync(dictDir, { recursive: true });
      const filePath = path.join(dictDir, 'James');
      fs.writeFileSync(filePath, '', 'utf-8');

      createHandler({ files: [createUri(filePath)] });

      expect(fileInClass).toHaveBeenCalledWith(
        mockSession,
        expect.stringContaining("Object subclass: 'James'"),
      );
      expect(SystemBrowser.refresh).toHaveBeenCalledWith(mockSession.id);
    });

    it('closes the stale tab when file is renamed to .gs', () => {
      const dictDir = path.join(exportRoot, '1-UserGlobals');
      fs.mkdirSync(dictDir, { recursive: true });
      const filePath = path.join(dictDir, 'James');
      fs.writeFileSync(filePath, '', 'utf-8');

      const mockClose = vi.fn();
      const mockTab = { input: { uri: { fsPath: filePath } } };
      (vscode.window as Record<string, unknown>).tabGroups = {
        all: [{ tabs: [mockTab] }],
        close: mockClose,
      };

      createHandler({ files: [createUri(filePath)] });

      expect(mockClose).toHaveBeenCalledWith(mockTab);
    });
  });

  describe('handleFileDelete', () => {
    let deleteHandler: (e: { files: vscode.Uri[] }) => void;

    beforeEach(() => {
      mockExportManager = createMockExportManager();
      manager = new FileInManager(mockSessionManager, mockExportManager);

      (vscode.workspace.onDidDeleteFiles as ReturnType<typeof vi.fn>).mockImplementation(
        (handler: (e: { files: vscode.Uri[] }) => void) => {
          deleteHandler = handler;
          return { dispose: () => {} };
        },
      );
      const context = { subscriptions: [] } as unknown as vscode.ExtensionContext;
      manager.register(context);
    });

    function createUri(fsPath: string): vscode.Uri {
      return { scheme: 'file', fsPath } as unknown as vscode.Uri;
    }

    it('removes class from GemStone when .gs file is deleted', () => {
      const fsPath = '/workspace/gemstone/localhost/gs64stone/DataCurator/1-UserGlobals/MyClass.gs';
      deleteHandler({ files: [createUri(fsPath)] });

      expect(queries.deleteClass).toHaveBeenCalledWith(mockSession, 1, 'MyClass');
    });

    // On an auto-commit session the delete is committed at once, so a stray `git clean` in
    // the mirror needs Undo to come back from.
    it('records the class for Undo before removing it', () => {
      const fsPath = '/workspace/gemstone/localhost/gs64stone/DataCurator/1-UserGlobals/MyClass.gs';
      deleteHandler({ files: [createUri(fsPath)] });

      expect(beginClassDeletion).toHaveBeenCalledWith(mockSession, [
        { dict: 1, className: 'MyClass' },
      ]);
      expect(vi.mocked(beginClassDeletion).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(queries.deleteClass).mock.invocationCallOrder[0],
      );
      expect(classDeletion.commit).toHaveBeenCalledOnce();
      // Drop the (already-deleted) class from the persisted mirror state too.
      expect(mockExportManager.removeClassFile).toHaveBeenCalledWith(
        mockSession,
        1,
        'UserGlobals',
        'MyClass',
      );
      expect(SystemBrowser.refresh).toHaveBeenCalledWith(mockSession.id);
    });

    it('records the removal, so Undo can put the dictionary back (#434)', () => {
      // Deleting the mirror directory is the same destructive act as the Explorer's Remove
      // Dictionary, and gets the same way back -- including the POSITION it held.
      resetUndoStacks();
      vi.mocked(captureDictionary).mockReturnValue({
        present: true,
        name: 'Published',
        index: 3,
      });
      vi.mocked(queries.getDictionaryNames).mockReturnValueOnce([
        'UserGlobals',
        'Globals',
        'Published',
      ]);
      const fsPath = '/workspace/gemstone/localhost/gs64stone/DataCurator/3-Published';

      deleteHandler({ files: [createUri(fsPath)] });

      const entry = peekUndoEntry(mockSession.id);
      expect(entry).toMatchObject({
        kind: 'dictionaryEdit',
        label: 'Remove dictionary Published',
        before: { present: true, name: 'Published', index: 3 },
        after: { present: false },
      });
      // The dictionary itself is pinned in SessionTemps: unlisting does not destroy it, but
      // nothing else references it once it is off the list.
      expect(entry?.kind === 'dictionaryEdit' && entry.stashKey).not.toBeNull();
      // The name is taken from the directory, with the index prefix stripped.
      expect(captureDictionary).toHaveBeenCalledWith(
        expect.anything(),
        'Published',
        expect.any(String),
        3,
      );
    });

    it('records nothing when the removal itself failed', () => {
      resetUndoStacks();
      vi.mocked(captureDictionary).mockReturnValue({
        present: true,
        name: 'Published',
        index: 3,
      });
      vi.mocked(queries.removeDictionary).mockImplementationOnce(() => {
        throw new Error('boom');
      });
      const fsPath = '/workspace/gemstone/localhost/gs64stone/DataCurator/3-Published';

      deleteHandler({ files: [createUri(fsPath)] });

      expect(undoStackDepth(mockSession.id)).toBe(0);
    });

    it('removes dictionary from GemStone when directory is deleted', () => {
      vi.mocked(queries.getDictionaryNames).mockReturnValueOnce([
        'UserGlobals',
        'Globals',
        'Published',
      ]);
      const fsPath = '/workspace/gemstone/localhost/gs64stone/DataCurator/3-Published';
      deleteHandler({ files: [createUri(fsPath)] });

      expect(queries.removeDictionary).toHaveBeenCalledWith(mockSession, 3);
      // Reconcile the mirror after the dictionary is gone.
      expect(mockExportManager.scheduleRefresh).toHaveBeenCalledWith(mockSession);
      expect(SystemBrowser.refresh).toHaveBeenCalledWith(mockSession.id);
    });

    // The Explorer keys every dictionary it shows by position, and the removal shifts every
    // dictionary after it up one.
    it('tells the GemStone Explorer the symbol list changed', () => {
      deleteHandler({
        files: [createUri('/workspace/gemstone/localhost/gs64stone/DataCurator/2-Globals')],
      });

      expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
        SYMBOL_LIST_CHANGED_COMMAND,
        mockSession.id,
      );
    });

    it('leaves the GemStone Explorer alone when the dictionary was not removed', () => {
      vi.mocked(queries.removeDictionary).mockReturnValueOnce('Dictionary not found');

      deleteHandler({
        files: [createUri('/workspace/gemstone/localhost/gs64stone/DataCurator/2-Globals')],
      });

      expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith(
        SYMBOL_LIST_CHANGED_COMMAND,
        expect.anything(),
      );
    });

    // Deleting 2-Foo and 3-Bar together: once Foo is gone, Baz holds position 3.
    describe("when a folder's number is out of date", () => {
      const root = '/workspace/gemstone/localhost/gs64stone/DataCurator';

      beforeEach(() => {
        vi.mocked(queries.getDictionaryNames).mockReturnValue(['UserGlobals', 'Bar', 'Baz']);
      });

      afterEach(() => {
        vi.mocked(queries.getDictionaryNames).mockReturnValue(['UserGlobals', 'Globals']);
      });

      // By position, never by name: the stone resolves a name through every dictionary's
      // contents, so a global with the same name in an earlier dictionary would answer.
      it('removes the dictionary the folder names, at the position it holds now', () => {
        deleteHandler({ files: [createUri(`${root}/3-Bar`)] });

        expect(queries.removeDictionary).toHaveBeenCalledWith(mockSession, 2);
      });

      it('removes the class from the dictionary the folder names', () => {
        deleteHandler({ files: [createUri(`${root}/3-Bar/Account.gs`)] });

        expect(queries.deleteClass).toHaveBeenCalledWith(mockSession, 2, 'Account');
        expect(beginClassDeletion).toHaveBeenCalledWith(mockSession, [
          { dict: 2, className: 'Account' },
        ]);
      });

      it('drops the class from the mirror under the folder it was deleted from', () => {
        deleteHandler({ files: [createUri(`${root}/3-Bar/Account.gs`)] });

        expect(mockExportManager.removeClassFile).toHaveBeenCalledWith(
          mockSession,
          3,
          'Bar',
          'Account',
        );
      });

      it('records Undo for, and names, the dictionary the folder names', () => {
        resetUndoStacks();
        vi.mocked(captureDictionary).mockReturnValue({ present: true, name: 'Bar', index: 2 });

        deleteHandler({ files: [createUri(`${root}/3-Bar`)] });

        expect(captureDictionary).toHaveBeenCalledWith(
          expect.anything(),
          'Bar',
          expect.any(String),
          2,
        );
        expect(peekUndoEntry(mockSession.id)).toMatchObject({ label: 'Remove dictionary Bar' });
      });

      // Removals only move dictionaries up, so of two with the folder's name, the one the
      // folder stood for is the nearest at or before its number.
      it('picks, of two dictionaries with the same name, the one the folder stood for', () => {
        vi.mocked(queries.getDictionaryNames).mockReturnValue(['UserGlobals', 'Bar', 'Baz', 'Bar']);

        deleteHandler({ files: [createUri(`${root}/5-Bar`)] });

        expect(queries.removeDictionary).toHaveBeenCalledWith(mockSession, 4);
        expect(captureDictionary).toHaveBeenCalledWith(
          expect.anything(),
          'Bar',
          expect.any(String),
          4,
        );
      });

      it('reports a dictionary that is no longer on the symbol list, by name, and removes nothing', () => {
        deleteHandler({ files: [createUri(`${root}/7-Gone`)] });

        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
          expect.stringContaining('"Gone"'),
        );
        expect(queries.removeDictionary).not.toHaveBeenCalled();
      });

      it('deletes no class from a dictionary that is no longer on the symbol list', () => {
        deleteHandler({ files: [createUri(`${root}/7-Gone/Account.gs`)] });

        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
          expect.stringContaining('Account'),
        );
        expect(queries.deleteClass).not.toHaveBeenCalled();
      });
    });

    it('removes exactly the dictionaries selected when several are deleted at once', () => {
      resetUndoStacks();
      const symbolList = ['UserGlobals', 'Foo', 'Bar', 'Baz'];
      vi.mocked(queries.getDictionaryNames).mockImplementation(() => [...symbolList]);
      vi.mocked(queries.removeDictionary).mockImplementation((_s, dict) => {
        const at = typeof dict === 'number' ? dict - 1 : symbolList.indexOf(dict);
        const [removed] = symbolList.splice(at, 1);
        return `Removed dictionary: ${removed}`;
      });
      vi.mocked(captureDictionary).mockImplementation((_e, name) => ({
        present: true,
        name,
        index: symbolList.indexOf(name) + 1,
      }));
      const root = '/workspace/gemstone/localhost/gs64stone/DataCurator';
      try {
        deleteHandler({ files: [createUri(`${root}/2-Foo`), createUri(`${root}/3-Bar`)] });

        expect(symbolList).toEqual(['UserGlobals', 'Baz']);
        expect(undoStackDepth(mockSession.id)).toBe(2);
        expect(peekUndoEntry(mockSession.id)).toMatchObject({ label: 'Remove dictionary Bar' });
      } finally {
        vi.mocked(queries.getDictionaryNames).mockImplementation(() => ['UserGlobals', 'Globals']);
        vi.mocked(queries.removeDictionary).mockImplementation(
          (_s, dict) => `Removed dictionary: ${String(dict)}`,
        );
        vi.mocked(captureDictionary).mockReset();
      }
    });

    it('removes a dictionary whose folder has no number, by its place in the symbol list', () => {
      deleteHandler({
        files: [createUri('/workspace/gemstone/localhost/gs64stone/DataCurator/Globals')],
      });

      expect(queries.removeDictionary).toHaveBeenCalledWith(mockSession, 2);
    });

    it('treats a dictionary the stone did not remove as still there', () => {
      vi.mocked(queries.removeDictionary).mockReturnValueOnce('Dictionary not found');

      deleteHandler({
        files: [createUri('/workspace/gemstone/localhost/gs64stone/DataCurator/2-Globals')],
      });

      expect(mockExportManager.forgetDictionary).toHaveBeenCalledWith(mockSession, 2, 'Globals');
      expect(SystemBrowser.refresh).not.toHaveBeenCalled();
    });

    it('reports a class file whose dictionary is gone, and does not say it was deleted', () => {
      vi.mocked(queries.deleteClass).mockReturnValueOnce('Dictionary not found');

      deleteHandler({
        files: [
          createUri('/workspace/gemstone/localhost/gs64stone/DataCurator/2-Globals/MyClass.gs'),
        ],
      });

      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining('Dictionary not found'),
      );
      expect(classDeletion.commit).not.toHaveBeenCalled();
    });

    // The .gs is already gone from disk; with its saved hash left in place, the next sync
    // would count the class unchanged and never write the file again.
    it('gives the class file back at the next sync when the stone did not delete the class', () => {
      vi.mocked(queries.deleteClass).mockImplementationOnce(() => {
        throw new Error('GCI error');
      });

      deleteHandler({
        files: [
          createUri('/workspace/gemstone/localhost/gs64stone/DataCurator/1-UserGlobals/MyClass.gs'),
        ],
      });

      expect(mockExportManager.removeClassFile).toHaveBeenCalledWith(
        mockSession,
        1,
        'UserGlobals',
        'MyClass',
      );
      expect(mockExportManager.scheduleRefresh).toHaveBeenCalledWith(mockSession);
    });

    it('gives a dictionary folder back at the next sync when the stone did not remove it', () => {
      vi.mocked(queries.removeDictionary).mockImplementationOnce(() => {
        throw new Error('session busy');
      });

      deleteHandler({
        files: [createUri('/workspace/gemstone/localhost/gs64stone/DataCurator/2-Globals')],
      });

      expect(mockExportManager.forgetDictionary).toHaveBeenCalledWith(mockSession, 2, 'Globals');
      expect(mockExportManager.scheduleRefresh).toHaveBeenCalledWith(mockSession);
    });

    it('tells GemStone Search and the GemStone Explorer when a class file is deleted', () => {
      deleteHandler({
        files: [
          createUri('/workspace/gemstone/localhost/gs64stone/DataCurator/1-UserGlobals/MyClass.gs'),
        ],
      });

      expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
        SEARCH_RESYNC_COMMAND,
        mockSession.id,
      );
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith('gemstone.explorer.refresh');
    });

    it('says so, and deletes nothing, when the symbol list cannot be read', () => {
      vi.mocked(queries.getDictionaryNames).mockImplementationOnce(() => {
        throw new Error('session busy');
      });

      deleteHandler({
        files: [createUri('/workspace/gemstone/localhost/gs64stone/DataCurator/2-Globals')],
      });

      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining('session busy'),
      );
      expect(queries.removeDictionary).not.toHaveBeenCalled();
      expect(beginClassDeletion).not.toHaveBeenCalled();
    });

    it('ignores a deleted file in the mirror that is not a class file, without asking the stone', () => {
      deleteHandler({
        files: [
          createUri('/workspace/gemstone/localhost/gs64stone/DataCurator/1-UserGlobals/notes.txt'),
        ],
      });

      expect(queries.getDictionaryNames).not.toHaveBeenCalled();
      expect(queries.deleteClass).not.toHaveBeenCalled();
      expect(queries.removeDictionary).not.toHaveBeenCalled();
    });

    it('reports a dictionary that is no longer there, and offers no Undo for it', () => {
      resetUndoStacks();
      vi.mocked(captureDictionary).mockReturnValue({ present: true, name: 'Globals', index: 2 });
      vi.mocked(queries.removeDictionary).mockReturnValueOnce('Dictionary not found');

      deleteHandler({
        files: [createUri('/workspace/gemstone/localhost/gs64stone/DataCurator/2-Globals')],
      });

      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining('"Globals"'),
      );
      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining('Dictionary not found'),
      );
      expect(undoStackDepth(mockSession.id)).toBe(0);
    });

    it('reports a class that is no longer there, and does not say it was deleted', () => {
      vi.mocked(queries.deleteClass).mockReturnValueOnce('Class not found: MyClass');

      deleteHandler({
        files: [
          createUri('/workspace/gemstone/localhost/gs64stone/DataCurator/1-UserGlobals/MyClass.gs'),
        ],
      });

      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining('Class not found'),
      );
      const notices = vi.mocked(vscode.window.showInformationMessage).mock.calls;
      expect(notices.map((c) => String(c[0]))).not.toContainEqual(
        expect.stringContaining('Deleted class'),
      );
      expect(classDeletion.commit).not.toHaveBeenCalled();
    });

    it('skips files outside export root', () => {
      const fsPath = '/other/path/MyClass.gs';
      deleteHandler({ files: [createUri(fsPath)] });

      expect(queries.deleteClass).not.toHaveBeenCalled();
      expect(queries.removeDictionary).not.toHaveBeenCalled();
    });

    it('skips when isWriting is true', () => {
      Object.defineProperty(mockExportManager, 'isWriting', {
        get: () => true,
        configurable: true,
      });

      const fsPath = '/workspace/gemstone/localhost/gs64stone/DataCurator/1-UserGlobals/MyClass.gs';
      deleteHandler({ files: [createUri(fsPath)] });

      expect(queries.deleteClass).not.toHaveBeenCalled();
    });

    it('skips non-file scheme URIs', () => {
      const uri = {
        scheme: 'gemstone',
        fsPath: '/workspace/gemstone/localhost/gs64stone/DataCurator/1-UserGlobals/MyClass.gs',
      } as unknown as vscode.Uri;
      deleteHandler({ files: [uri] });

      expect(queries.deleteClass).not.toHaveBeenCalled();
    });

    it('skips when no session matches the path', () => {
      const fsPath = '/workspace/gemstone/otherhost/otherstone/otheruser/1-Dict/MyClass.gs';
      deleteHandler({ files: [createUri(fsPath)] });

      expect(queries.deleteClass).not.toHaveBeenCalled();
    });

    it('skips directories that are not recognized dictionaries', () => {
      const fsPath = '/workspace/gemstone/localhost/gs64stone/DataCurator/notes';
      deleteHandler({ files: [createUri(fsPath)] });

      expect(queries.removeDictionary).not.toHaveBeenCalled();
    });

    it('looks up dict index by name for directories without numeric prefix', () => {
      const fsPath = '/workspace/gemstone/localhost/gs64stone/DataCurator/UserGlobals/MyClass.gs';
      deleteHandler({ files: [createUri(fsPath)] });

      expect(queries.deleteClass).toHaveBeenCalledWith(mockSession, 1, 'MyClass');
    });

    it('shows error when class deletion fails', () => {
      // Once-only: a sticky mockImplementation here survives the suite's
      // clearAllMocks() and makes deleteClass throw in every later test under
      // sequence.shuffle (breaking the happy-path removeClassFile assertions).
      vi.mocked(queries.deleteClass).mockImplementationOnce(() => {
        throw new Error('GCI error');
      });

      const fsPath = '/workspace/gemstone/localhost/gs64stone/DataCurator/1-UserGlobals/MyClass.gs';
      deleteHandler({ files: [createUri(fsPath)] });

      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining('Failed to remove class'),
      );
    });

    it('shows error when dictionary deletion fails', () => {
      // Once-only — see the note on the class-deletion test above.
      vi.mocked(queries.removeDictionary).mockImplementationOnce(() => {
        throw new Error('GCI error');
      });

      const fsPath = '/workspace/gemstone/localhost/gs64stone/DataCurator/1-UserGlobals';
      deleteHandler({ files: [createUri(fsPath)] });

      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining('Failed to remove dictionary'),
      );
    });

    it('parses multi-digit dictionary index correctly', () => {
      const names = Array.from({ length: 12 }, (_, i) => `Dict${i + 1}`);
      names[11] = 'Published';
      vi.mocked(queries.getDictionaryNames).mockReturnValueOnce(names);
      const fsPath = '/workspace/gemstone/localhost/gs64stone/DataCurator/12-Published/Account.gs';
      deleteHandler({ files: [createUri(fsPath)] });

      expect(queries.deleteClass).toHaveBeenCalledWith(mockSession, 12, 'Account');
    });
  });
});

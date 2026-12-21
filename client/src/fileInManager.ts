import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { SessionManager, ActiveSession } from './sessionManager';
import { ExportManager, isInsideRoot } from './exportManager';
import { fileInClass } from './topazFileIn';
import { SystemBrowser } from './systemBrowser';
import * as queries from './browserQueries';
import { beginDictionaryRemoval } from './undo/recordDictionaryEdit';
import { beginClassDeletion } from './undo/recordClassEdit';
import { notifyUndoable } from './undo/undoableToast';
import { refreshExplorer, refreshSearch, refreshSymbolList } from './undo/afterUndo';
import { messageOf } from './messageOf';

interface DictFolder {
  folderIndex: number;
  name: string;
  /** Where the dictionary is now, or undefined when none by its name is on the list. */
  position: number | undefined;
}

/**
 * Where the dictionary a numbered folder stood for is now. The number goes stale as soon as an
 * earlier dictionary is removed (deleting `2-Foo` and `3-Bar` together leaves Baz at 3), so of
 * several with the folder's name, the one it stood for is taken to be the nearest at or before
 * its number. A dictionary inserted earlier in the list (an Undo putting one back, a new one at
 * position 1) moves it the other way; for a unique name the fallback to the first match still
 * finds it, but with namesakes after an insertion an earlier one can be picked.
 */
function currentPosition(names: string[], name: string, folderIndex: number): number | undefined {
  const positions = names.flatMap((n, i) => (n === name ? [i + 1] : []));
  const atOrBefore = positions.filter((p) => p <= folderIndex);
  return atOrBefore.length > 0 ? atOrBefore[atOrBefore.length - 1] : positions[0];
}

/**
 * Generate a Topaz file-out template for a new class.
 */
export function newClassTemplate(className: string, dictName: string): string {
  return `! Class definition for ${className}
run
Object subclass: '${className}'
  instVarNames: #()
  classVars: #()
  classInstVars: #()
  poolDictionaries: #()
  inDictionary: ${dictName}
  category: ''
  options: #()
%

doit
${className} comment: 'A brief description of ${className}.'
%

! ------------------- Class methods for ${className}

category: 'instance creation'
classmethod: ${className}
new

\t^ self basicNew
\t\tinitialize;
\t\tyourself
%

! ------------------- Instance methods for ${className}

category: 'initialization'
method: ${className}
initialize

\tsuper initialize.
%
`;
}

/**
 * Manages file events for exported GemStone .gs files.
 *
 * Handles new class creation (file-in template) and class/dictionary deletion.
 * Method editing is handled via the GemStoneFileSystemProvider (gemstone:// scheme).
 */
export class FileInManager {
  private disposables: vscode.Disposable[] = [];

  constructor(
    private sessionManager: SessionManager,
    private exportManager: ExportManager,
  ) {}

  register(context: vscode.ExtensionContext): void {
    const createSub = vscode.workspace.onDidCreateFiles((e) => {
      for (const file of e.files) {
        this.handleFileCreate(file);
      }
    });
    const deleteSub = vscode.workspace.onDidDeleteFiles((e) => {
      for (const file of e.files) {
        this.handleFileDelete(file);
      }
    });
    this.disposables.push(createSub, deleteSub);
    context.subscriptions.push(createSub, deleteSub);
  }

  private handleFileCreate(uri: vscode.Uri): void {
    if (uri.scheme !== 'file') return;
    if (this.exportManager.isWriting) return;

    if (!this.resolveSessionFromPath(uri.fsPath)) return;

    // Append .gs if the file has no extension
    let filePath = uri.fsPath;
    if (!path.extname(filePath)) {
      const newPath = filePath + '.gs';
      fs.renameSync(filePath, newPath);
      filePath = newPath;
    }

    if (!filePath.endsWith('.gs')) return;

    // Check the file is empty (newly created)
    try {
      const stat = fs.statSync(filePath);
      if (stat.size > 0) return;
    } catch {
      return;
    }

    // Extract class name from filename and dictionary name from parent dir
    const className = path.basename(filePath, '.gs');
    const dictDir = path.basename(path.dirname(filePath));
    const dictMatch = dictDir.match(/^\d+-(.*)/);
    const dictName = dictMatch ? dictMatch[1] : dictDir;

    const template = newClassTemplate(className, dictName);
    fs.writeFileSync(filePath, template, 'utf-8');

    // File in the template so the class exists in GemStone
    const session = this.resolveSessionFromPath(filePath);
    if (session) {
      fileInClass(session, template);
      // Reconcile the mirror so the new class is filed under canonical source.
      this.exportManager.scheduleRefresh(session);
      SystemBrowser.refresh(session.id);
    }

    if (filePath !== uri.fsPath) {
      // Close the stale tab for the original file
      for (const group of vscode.window.tabGroups.all) {
        for (const tab of group.tabs) {
          const input = tab.input as { uri?: vscode.Uri } | undefined;
          if (input?.uri?.fsPath === uri.fsPath) {
            vscode.window.tabGroups.close(tab);
          }
        }
      }
      // Open the renamed file
      vscode.window.showTextDocument(vscode.Uri.file(filePath));
    }
  }

  private handleFileDelete(uri: vscode.Uri): void {
    if (uri.scheme !== 'file') return;
    if (this.exportManager.isWriting) return;

    const session = this.resolveSessionFromPath(uri.fsPath);
    if (!session) return;

    const sessionRoot = this.exportManager.getSessionRoot(session)!;
    const relative = path.relative(sessionRoot, uri.fsPath);
    const parts = relative.split(path.sep);
    const isClassFile = uri.fsPath.endsWith('.gs') && parts.length >= 2;
    if (!isClassFile && parts.length !== 1) return;

    let dict: DictFolder | undefined;
    try {
      dict = this.resolveDictFolder(parts[0], session);
    } catch (e: unknown) {
      vscode.window.showErrorMessage(
        `Failed to read the symbol list from GemStone: ${messageOf(e)}`,
      );
      return;
    }
    if (!dict) return;
    const { position } = dict;

    if (isClassFile) {
      const className = path.basename(uri.fsPath, '.gs');
      const failed = (why: string): void => {
        vscode.window.showErrorMessage(
          `Failed to remove class "${className}" from GemStone: ${why}`,
        );
      };
      if (position === undefined) {
        failed(`no dictionary called "${dict.name}" is on the symbol list`);
        return;
      }
      // Recorded for Undo like every other class delete: on an auto-commit session the delete
      // is committed at once, so Undo is the only way back from a stray `git clean`.
      const recording = beginClassDeletion(session, [{ dict: position, className }]);
      try {
        const answer = queries.deleteClass(session, position, className);
        if (!answer.startsWith('Deleted class:')) {
          failed(answer);
          this.resyncClassFile(session, dict, className);
          return;
        }
        notifyUndoable(`Deleted class ${className}`, recording?.commit());
        // The .gs is already gone; drop it from the persisted mirror state too.
        this.exportManager.removeClassFile(session, dict.folderIndex, dict.name, className);
        SystemBrowser.refresh(session.id);
        void refreshSearch(session.id);
        void refreshExplorer();
      } catch (e: unknown) {
        failed(messageOf(e));
        this.resyncClassFile(session, dict, className);
      }
    } else {
      const failed = (why: string): void => {
        vscode.window.showErrorMessage(
          `Failed to remove dictionary "${dict.name}" from GemStone: ${why}`,
        );
      };
      if (position === undefined) {
        failed('it is not on the symbol list');
        return;
      }
      // Stash the dictionary and its POSITION before unlisting it, so Undo can put it back
      // with every class it holds (#434). Deleting the mirror directory is the same
      // destructive act as the Explorer's Remove Dictionary, and gets the same way back.
      const recording = beginDictionaryRemoval(session, dict.name, position);
      try {
        const answer = queries.removeDictionary(session, position);
        if (!answer.startsWith('Removed dictionary:')) {
          failed(answer);
          this.resyncDictionaryFolder(session, dict);
          return;
        }
        // Reconcile the mirror (the dir is gone; drop its classes from state).
        this.exportManager.scheduleRefresh(session);
        SystemBrowser.refresh(session.id);
        void refreshSymbolList(session.id);
        notifyUndoable(`Removed dictionary ${dict.name}`, recording?.commit());
      } catch (e: unknown) {
        failed(messageOf(e));
        this.resyncDictionaryFolder(session, dict);
      }
    }
  }

  /** After a dictionary removal that did not happen: the same trap as `resyncClassFile`, for
   *  every class in the folder. */
  private resyncDictionaryFolder(session: ActiveSession, dict: DictFolder): void {
    this.exportManager.forgetDictionary(session, dict.folderIndex, dict.name);
    this.exportManager.scheduleRefresh(session);
  }

  /**
   * After a class delete that did not happen: the .gs is already gone from disk, and while its
   * saved hash stays, the next sync counts the class unchanged and never writes the file again.
   */
  private resyncClassFile(session: ActiveSession, dict: DictFolder, className: string): void {
    this.exportManager.removeClassFile(session, dict.folderIndex, dict.name, className);
    this.exportManager.scheduleRefresh(session);
  }

  /**
   * The dictionary a mirror folder (`{index}-{dictName}` or plain `{dictName}`) stands for, and
   * its position on the symbol list now. Always a position, never a name for the stone to look
   * up: `symbolList objectNamed:` searches every dictionary's contents, so a global of the same
   * name in an earlier dictionary would answer instead.
   */
  private resolveDictFolder(dictDir: string, session: ActiveSession): DictFolder | undefined {
    const dictNames = queries.getDictionaryNames(session);
    const match = dictDir.match(/^(\d+)-(.*)/);
    if (!match) {
      const at = dictNames.indexOf(dictDir) + 1;
      return at > 0 ? { folderIndex: at, name: dictDir, position: at } : undefined;
    }
    const folderIndex = parseInt(match[1], 10);
    const name = match[2];
    return { folderIndex, name, position: currentPosition(dictNames, name, folderIndex) };
  }

  /**
   * Map a .gs file path back to the active session whose export area contains it.
   */
  resolveSessionFromPath(fsPath: string): ActiveSession | undefined {
    return this.sessionManager.getSessions().find((session) => {
      const sessionRoot = this.exportManager.getSessionRoot(session);
      if (!sessionRoot) return false;
      return isInsideRoot(sessionRoot, fsPath);
    });
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
  }
}

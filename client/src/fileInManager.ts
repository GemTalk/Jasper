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
import { refreshSymbolList } from './undo/afterUndo';

interface DictFolder {
  folderIndex: number;
  name: string;
  target: number | string;
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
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
        `Failed to read the symbol list from GemStone: ${errorMessage(e)}`,
      );
      return;
    }
    if (!dict) return;

    if (isClassFile) {
      const className = path.basename(uri.fsPath, '.gs');
      // Recorded for Undo like every other class delete: on an auto-commit session the delete
      // is committed at once, so Undo is the only way back from a stray `git clean`.
      const recording = beginClassDeletion(session, [{ dict: dict.target, className }]);
      try {
        const answer = queries.deleteClass(session, dict.target, className);
        if (!answer.startsWith('Deleted class:')) {
          vscode.window.showErrorMessage(
            `Failed to remove class "${className}" from GemStone: ${answer}`,
          );
          return;
        }
        notifyUndoable(`Deleted class ${className}`, recording?.commit());
        // The .gs is already gone; drop it from the persisted mirror state too.
        this.exportManager.removeClassFile(session, dict.folderIndex, dict.name, className);
        SystemBrowser.refresh(session.id);
      } catch (e: unknown) {
        vscode.window.showErrorMessage(
          `Failed to remove class "${className}" from GemStone: ${errorMessage(e)}`,
        );
      }
    } else {
      // Stash the dictionary and its POSITION before unlisting it, so Undo can put it back
      // with every class it holds (#434). Deleting the mirror directory is the same
      // destructive act as the Explorer's Remove Dictionary, and gets the same way back.
      const recording = beginDictionaryRemoval(session, dict.name);
      try {
        const answer = queries.removeDictionary(session, dict.target);
        if (!answer.startsWith('Removed dictionary:')) {
          vscode.window.showErrorMessage(`Failed to remove dictionary from GemStone: ${answer}`);
          return;
        }
        // Reconcile the mirror (the dir is gone; drop its classes from state).
        this.exportManager.scheduleRefresh(session);
        SystemBrowser.refresh(session.id);
        void refreshSymbolList(session.id);
        notifyUndoable(`Removed dictionary ${dict.name}`, recording?.commit());
      } catch (e: unknown) {
        vscode.window.showErrorMessage(
          `Failed to remove dictionary from GemStone: ${errorMessage(e)}`,
        );
      }
    }
  }

  /**
   * The dictionary a mirror folder (`{index}-{dictName}` or plain `{dictName}`) stands for.
   * `target` is what to hand the stone: the folder's number goes stale as soon as an earlier
   * dictionary is removed (deleting `2-Foo` and `3-Bar` together leaves Baz at 3), so it is
   * used only while the dictionary there still has the folder's name.
   */
  private resolveDictFolder(dictDir: string, session: ActiveSession): DictFolder | undefined {
    const dictNames = queries.getDictionaryNames(session);
    const match = dictDir.match(/^(\d+)-(.*)/);
    if (match) {
      const folderIndex = parseInt(match[1], 10);
      const name = match[2];
      const target = dictNames[folderIndex - 1] === name ? folderIndex : name;
      return { folderIndex, name, target };
    }
    const idx = dictNames.indexOf(dictDir) + 1;
    return idx > 0 ? { folderIndex: idx, name: dictDir, target: idx } : undefined;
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

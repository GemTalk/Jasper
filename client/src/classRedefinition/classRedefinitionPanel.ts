/**
 * Showing what a class-definition save left on the earlier class version, with Revert.
 *
 * Revert runs the ordinary Undo, so it asks first and reverses only the session's latest change;
 * the button is live only while this save's entry is that change in the selected session, and
 * follows the stack as it moves.
 */
import * as vscode from 'vscode';
import * as crypto from 'crypto';
import type { ClassRedefinition } from '../queries/redefineClass';
import {
  renderClassRedefinitionHtml,
  revertStatusText,
  RevertState,
} from './classRedefinitionPanelHtml';
import { readWebviewScript } from '../webviewAssets';
import { onUndoEntriesReleased, onUndoStackChanged, peekUndoEntry } from '../undo/undoStack';
import { UNDO_COMMAND } from '../undo/undoUi';
import { UndoEntry } from '../undo/undoTypes';

const panelJs = readWebviewScript('classRedefinitionPanelView.js', 'classRedefinition');

export interface ClassRedefinitionPanelOptions {
  redefinition: ClassRedefinition;
  sessionId: number;
  /** The save's undo entry; undefined when the save was not recorded. */
  entry: UndoEntry | undefined;
  /** The session Undo acts on is the selected one, so Revert needs this one selected. */
  selectedSessionId: () => number | undefined;
}

export function classRedefinitionRevertState(
  entry: UndoEntry | undefined,
  sessionId: number,
  selectedSessionId: number | undefined,
  released: boolean,
): RevertState {
  if (!entry)
    return { kind: 'unavailable', why: 'This save was not recorded, so it cannot be reverted.' };
  if (released) return { kind: 'unavailable', why: 'This save is no longer on the undo stack.' };
  if (peekUndoEntry(sessionId)?.id !== entry.id) {
    return {
      kind: 'unavailable',
      why: 'A later change is on top of the undo stack; undo it first.',
    };
  }
  if (selectedSessionId !== sessionId) {
    return { kind: 'unavailable', why: `Select session ${sessionId} to revert this save.` };
  }
  return { kind: 'available' };
}

export function showClassRedefinitionPanel(
  opts: ClassRedefinitionPanelOptions,
): vscode.WebviewPanel {
  const { redefinition, sessionId, entry, selectedSessionId } = opts;
  let released = false;
  const state = (): RevertState =>
    classRedefinitionRevertState(entry, sessionId, selectedSessionId(), released);

  const panel = vscode.window.createWebviewPanel(
    'gemstoneClassRedefinition',
    `New version of ${redefinition.className}`,
    { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
    { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] },
  );
  const nonce = crypto.randomBytes(16).toString('hex');
  panel.webview.html = renderClassRedefinitionHtml({
    redefinition,
    revert: state(),
    nonce,
    script: panelJs,
  });

  // A closed panel's webview throws when touched, and Undo's promise settles after the page
  // has closed itself on the reverted save.
  let disposed = false;
  const close = (): void => {
    disposed = true;
    panel.dispose();
  };
  const post = (): void => {
    if (disposed) return;
    const s = state();
    void panel.webview.postMessage({
      type: 'revertState',
      available: s.kind === 'available',
      status: revertStatusText(s),
    });
  };
  const stopStack = onUndoStackChanged(post);
  const stopReleased = onUndoEntriesReleased((sid, entries, reason) => {
    if (!entry || sid !== sessionId || !entries.some((e) => e.id === entry.id)) return;
    // Reverted, the decision this page supports is made, and the notice confirms it.
    if (reason === 'spent' || reason === 'dropped') {
      close();
      return;
    }
    released = true;
    post();
  });
  panel.onDidChangeViewState(post);

  panel.webview.onDidReceiveMessage((m: unknown) => {
    const command = (m as { command?: string } | undefined)?.command;
    if (command === 'close') close();
    if (command === 'revert') {
      if (state().kind !== 'available') {
        post();
        return;
      }
      // Undo opens its plan in the active group. The panel opened without taking focus, and a
      // click inside a webview does not always make its group active, so focus it first.
      panel.reveal(panel.viewColumn, false);
      void Promise.resolve(vscode.commands.executeCommand(UNDO_COMMAND)).finally(post);
    }
  });
  panel.onDidDispose(() => {
    disposed = true;
    stopStack();
    stopReleased();
  });
  return panel;
}

import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../webviewAssets', () => ({ readWebviewScript: vi.fn(() => '') }));

import * as vscode from 'vscode';
import {
  classRedefinitionRevertState,
  showClassRedefinitionPanel,
} from '../classRedefinitionPanel';
import { clearUndoStack, popUndoEntry, pushUndoEntry, resetUndoStacks } from '../../undo/undoStack';
import { UNDO_COMMAND } from '../../undo/undoUi';
import type { ClassRedefinition } from '../../queries/redefineClass';
import type { UndoEntry } from '../../undo/undoTypes';

const redefinition: ClassRedefinition = {
  className: 'DemoClient',
  newVersion: true,
  oldDefinition: "Object subclass: 'DemoClient'",
  newDefinition: "Object subclass: 'DemoClient'",
  reversionedSubclasses: [],
  notCopied: [],
  notReversioned: [],
};

const push = (label: string): UndoEntry =>
  pushUndoEntry({ kind: 'methodEdit', sessionId: 1, label, slots: [], before: [], after: [] });

interface MockPanel {
  webview: {
    html: string;
    postMessage: ReturnType<typeof vi.fn>;
    onDidReceiveMessage: ReturnType<typeof vi.fn>;
  };
  dispose: () => void;
}

const open = (entry: UndoEntry | undefined, selected: number | undefined = 1) => {
  showClassRedefinitionPanel({
    redefinition,
    sessionId: 1,
    entry,
    selectedSessionId: () => selected,
  });
  const panel = vi.mocked(vscode.window.createWebviewPanel).mock.results.at(-1)?.value as MockPanel;
  const send = vi.mocked(panel.webview.onDidReceiveMessage).mock.calls[0][0] as (
    m: unknown,
  ) => void;
  const lastState = () => panel.webview.postMessage.mock.calls.at(-1)?.[0];
  return { panel, send, lastState };
};

beforeEach(() => {
  vi.clearAllMocks();
  resetUndoStacks();
});

describe('whether the page’s Revert can run', () => {
  it('can run while the save is the latest change in the selected session', () => {
    const entry = push('Redefine class DemoClient');
    expect(classRedefinitionRevertState(entry, 1, 1, false)).toEqual({ kind: 'available' });
  });

  it('cannot run when the save was not recorded', () => {
    expect(classRedefinitionRevertState(undefined, 1, 1, false).kind).toBe('unavailable');
  });

  it('cannot run once a later change is on top, since Undo reverses that first', () => {
    const entry = push('Redefine class DemoClient');
    push('Save DemoClient>>#name');
    expect(classRedefinitionRevertState(entry, 1, 1, false)).toMatchObject({
      kind: 'unavailable',
      why: 'A later change is on top of the undo stack; undo it first.',
    });
  });

  it('cannot run while another session is selected', () => {
    const entry = push('Redefine class DemoClient');
    expect(classRedefinitionRevertState(entry, 1, 2, false)).toMatchObject({
      why: 'Select session 1 to revert this save.',
    });
  });
});

describe('the page’s Revert', () => {
  it('runs the ordinary Undo, which asks first, when it can run', () => {
    const entry = push('Redefine class DemoClient');
    const { send } = open(entry);
    send({ command: 'revert' });
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(UNDO_COMMAND);
  });

  it('focuses the page before Revert, so Undo opens its plan in the page’s group', () => {
    const entry = push('Redefine class DemoClient');
    const { panel, send } = open(entry);
    const reveal = (panel as unknown as { reveal: ReturnType<typeof vi.fn> }).reveal;
    send({ command: 'revert' });
    expect(reveal).toHaveBeenCalledWith(expect.anything(), false);
    expect(reveal.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(vscode.commands.executeCommand).mock.invocationCallOrder[0],
    );
  });

  it('does nothing but explain when a later change is on top', () => {
    const entry = push('Redefine class DemoClient');
    push('Save DemoClient>>#name');
    const { send, lastState } = open(entry);
    send({ command: 'revert' });
    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
    expect(lastState()).toMatchObject({ available: false });
  });

  it('leaves the closed page alone when the Revert it started finishes', async () => {
    const entry = push('Redefine class DemoClient');
    const { panel, send } = open(entry);
    vi.mocked(vscode.commands.executeCommand).mockImplementationOnce(async () => {
      popUndoEntry(1);
    });
    const posted = panel.webview.postMessage.mock.calls.length;
    send({ command: 'revert' });
    await new Promise((r) => setTimeout(r, 0));
    expect(panel.webview.postMessage.mock.calls.length).toBe(posted);
  });

  it('closes once the save is reverted, however it was reverted', () => {
    const entry = push('Redefine class DemoClient');
    const { panel } = open(entry);
    const dispose = vi.spyOn(panel, 'dispose');
    popUndoEntry(1);
    expect(dispose).toHaveBeenCalled();
  });

  it('says why Revert went away when the save leaves the stack without being reverted', () => {
    const entry = push('Redefine class DemoClient');
    const { lastState } = open(entry);
    clearUndoStack(1);
    expect(lastState()).toEqual({
      type: 'revertState',
      available: false,
      status: 'This save is no longer on the undo stack.',
    });
  });

  it('closes when asked', () => {
    const { panel, send } = open(push('Redefine class DemoClient'));
    const dispose = vi.spyOn(panel, 'dispose');
    send({ command: 'close' });
    expect(dispose).toHaveBeenCalled();
  });
});

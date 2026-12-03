import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import * as vscode from 'vscode';
import {
  discardEdits,
  saveEdits,
  strandedEditsMessage,
  unsavedEditsOn,
  unsavedEditsSummary,
  watchForStrandedEdits,
} from '../unsavedSessionEdits';

function doc(uri: string, isDirty = true, saves = true): vscode.TextDocument {
  return {
    uri: vscode.Uri.parse(uri),
    isDirty,
    save: vi.fn(async () => saves),
    getText: () => '',
  } as unknown as vscode.TextDocument;
}

/** `document` with text it reads as one line, offsets standing in for columns. */
function withText(document: vscode.TextDocument, text: string): vscode.TextDocument {
  const d = document as unknown as Record<string, unknown>;
  d.text = text;
  d.getText = () => d.text;
  d.positionAt = (offset: number) => new vscode.Position(0, offset);
  return document;
}

const method = (s = 1, sel = 'at%3A', side = 'instance') =>
  doc(`gemstone://${s}/Globals/Array/${side}/accessing/${sel}`);
const definition = (s = 1) => doc(`gemstone://${s}/Globals/Account/definition/Account`);
const comment = (s = 1) => doc(`gemstone://${s}/Globals/Account/comment/Account%20comment`);
const newClass = (s = 1) => doc(`gemstone://${s}/UserGlobals/new-class`);
const newMethod = (s = 1) => doc(`gemstone://${s}/Globals/Array/class/accessing/new-method`);

describe('finding the unsaved edits on a session', () => {
  it("lists only this session's unsaved GemStone editors", () => {
    const mine = method(1);
    const found = unsavedEditsOn(1, [
      mine,
      method(2),
      doc('gemstone://1/Globals/Array/instance/accessing/size', false),
      doc('file:///tmp/Array.gs'),
      // Another scheme can carry the same authority.
      doc('vscode-remote://1/Globals/Array/definition'),
    ]);

    expect(found.map((e) => e.document)).toEqual([mine]);
  });

  // A class definition can rebuild its class: a method compiled before it would be
  // left on the old class version.
  it('puts class shapes first, then comments, then methods', () => {
    const m = method();
    const nm = newMethod();
    const c = comment();
    const d = definition();
    const nc = newClass();

    const found = unsavedEditsOn(1, [m, c, nm, d, nc]);

    expect(found.map((e) => e.document)).toEqual([d, nc, c, m, nm]);
  });

  it('names each edit the way a Smalltalk developer would', () => {
    const found = unsavedEditsOn(1, [
      definition(),
      newClass(),
      comment(),
      method(1, 'at%3Aput%3A'),
      method(1, 'new', 'class'),
      newMethod(),
    ]);

    expect(found.map((e) => e.label)).toEqual([
      'Account class definition',
      'new class in UserGlobals',
      'Account comment',
      'Array>>at:put:',
      'Array class>>new',
      'new method in Array class',
    ]);
  });

  it('finds nothing when every editor is saved', () => {
    expect(unsavedEditsOn(1, [doc('gemstone://1/Globals/Array/definition', false)])).toEqual([]);
  });
});

describe('summarizing unsaved edits', () => {
  it('counts one edit in the singular and names it', () => {
    expect(unsavedEditsSummary(['Array>>at:'])).toBe('1 unsaved edit (Array>>at:)');
  });

  it('counts several edits in the plural and names them all', () => {
    expect(unsavedEditsSummary(['Array>>at:', 'Account comment'])).toBe(
      '2 unsaved edits (Array>>at:, Account comment)',
    );
  });
});

describe('saving unsaved edits in order', () => {
  it('saves every edit, in the order given, and reports no failure', async () => {
    const order: string[] = [];
    const a = definition();
    const b = method();
    vi.mocked(a.save).mockImplementation(async () => (order.push('a'), true));
    vi.mocked(b.save).mockImplementation(async () => (order.push('b'), true));

    const failed = await saveEdits(unsavedEditsOn(1, [b, a]));

    expect(failed).toBeUndefined();
    expect(order).toEqual(['a', 'b']);
  });

  // A failed compile leaves VS Code's own error on screen; going on would commit a
  // half-saved set of edits.
  it('stops at the first edit that does not save, and says where it is', async () => {
    const bad = doc('gemstone://1/Globals/Account/definition/Account', true, false);
    const later = method();

    const failedAt = await saveEdits(unsavedEditsOn(1, [later, bad]));

    expect(failedAt).toBe(0);
    expect(later.save).not.toHaveBeenCalled();
  });

  // Two new methods in one class share a label, so only the place tells them apart.
  it('says where the failed edit is, not just which label it has', async () => {
    const first = newMethod();
    const second = doc('gemstone://1/Globals/Array/class/accessing/new-method', true, false);

    expect(await saveEdits(unsavedEditsOn(1, [first, second]))).toBe(1);
  });
});

describe('saving unsaved edits when a save throws', () => {
  // A save that throws, rather than answering false, must still stop the logout.
  it('counts an edit whose save throws as one that did not save', async () => {
    const bad = method();
    vi.mocked(bad.save).mockRejectedValueOnce(new Error('session busy'));
    const later = method(1, 'size');

    const failedAt = await saveEdits(unsavedEditsOn(1, [bad, later]));

    expect(failedAt).toBe(0);
    expect(later.save).not.toHaveBeenCalled();
  });
});

describe('discarding unsaved edits', () => {
  beforeEach(() => {
    vi.mocked(vscode.commands.executeCommand).mockReset();
    vi.mocked(vscode.window.showTextDocument).mockClear();
  });

  it('reverts each edit in its own editor', async () => {
    const a = method();
    const b = comment();
    const shown: vscode.TextDocument[] = [];
    vi.mocked(vscode.window.showTextDocument).mockImplementation(async (d: unknown) => {
      shown.push(d as vscode.TextDocument);
      return {} as vscode.TextEditor;
    });
    const revertedWhileShowing: vscode.TextDocument[] = [];
    vi.mocked(vscode.commands.executeCommand).mockImplementation(async (id: string) => {
      if (id === 'workbench.action.files.revert')
        revertedWhileShowing.push(shown[shown.length - 1]);
      return undefined;
    });

    await discardEdits(unsavedEditsOn(1, [a, b]));

    expect(revertedWhileShowing).toEqual([b, a]);
  });

  // A revert that fails leaves that tab dirty; the rest must still be reverted.
  it('goes on to the next edit when one cannot be reverted', async () => {
    const a = comment();
    const b = method();
    vi.mocked(vscode.commands.executeCommand)
      .mockRejectedValueOnce(new Error('gone'))
      .mockResolvedValueOnce(undefined);

    await expect(discardEdits(unsavedEditsOn(1, [a, b]))).resolves.toBeInstanceOf(Function);

    expect(vscode.commands.executeCommand).toHaveBeenCalledTimes(2);
  });

  // Shown anywhere else, VS Code opens a second editor on it in the active group.
  it('reverts each edit in the editor group that already shows it', async () => {
    const a = method();
    const groups = vscode.window.tabGroups as { all: unknown };
    groups.all = [
      { viewColumn: 1, tabs: [{ input: new vscode.TabInputText(vscode.Uri.parse('file:///x')) }] },
      { viewColumn: 2, tabs: [{ input: new vscode.TabInputText(a.uri) }] },
    ];
    try {
      await discardEdits(unsavedEditsOn(1, [a]));
    } finally {
      const groups = vscode.window.tabGroups as { all: unknown };
      groups.all = [];
    }

    expect(vscode.window.showTextDocument).toHaveBeenCalledWith(
      a,
      expect.objectContaining({ viewColumn: 2 }),
    );
  });

  // A logout GemStone refuses leaves the session open, and the edits must come back.
  it('can put back the text it discarded', async () => {
    const a = withText(method(), 'at: i\n\t^mine');
    vi.mocked(vscode.commands.executeCommand).mockImplementation(async () => {
      (a as unknown as { text: string }).text = 'at: i\n\t^stored';
      return undefined;
    });
    vi.mocked(vscode.workspace.applyEdit).mockClear();

    const putBack = await discardEdits(unsavedEditsOn(1, [a]));
    await putBack();

    const [applied] = vi.mocked(vscode.workspace.applyEdit).mock.calls[0] as unknown as [
      { edits: { uri: vscode.Uri; edit: { range: vscode.Range; newText: string } }[] },
    ];
    expect(applied.edits).toEqual([
      {
        uri: a.uri,
        edit: expect.objectContaining({
          newText: 'at: i\n\t^mine',
          range: new vscode.Range(0, 0, 0, 'at: i\n\t^stored'.length),
        }),
      },
    ]);
  });
});

describe('telling the user about edits stranded by a session that ended', () => {
  it('says why the session ended, that it could not ask, and where the text is', () => {
    expect(strandedEditsMessage(3, 'its gem was ended', ['Array>>at:', 'Account comment'])).toBe(
      'Session 3 ended because its gem was ended, so Jasper could not offer to save ' +
        '2 unsaved edits (Array>>at:, Account comment). Their text is still in the editor tabs: ' +
        'copy it before closing them if you want to keep it.',
    );
  });

  it('speaks of one edit in the singular', () => {
    expect(strandedEditsMessage(3, 'its gem was ended', ['Array>>at:'])).toBe(
      'Session 3 ended because its gem was ended, so Jasper could not offer to save ' +
        '1 unsaved edit (Array>>at:). Its text is still in its editor tab: ' +
        'copy it before closing the tab if you want to keep it.',
    );
  });

  it('says nothing when the session left no unsaved edits', () => {
    expect(strandedEditsMessage(3, 'its gem was ended', [])).toBeUndefined();
  });
});

describe('noticing edits stranded when a session is removed', () => {
  beforeEach(() => vi.mocked(vscode.window.showWarningMessage).mockReset());

  function sessions(why: string | undefined) {
    let removed: (id: number) => void = () => {};
    return {
      onDidRemoveSession: vi.fn((cb: (id: number) => void) => {
        removed = cb;
        return { dispose() {} };
      }),
      whyEnded: vi.fn(() => why),
      remove: (id: number) => removed(id),
    };
  }

  it('warns about the unsaved edits left on a session that ended without asking', () => {
    const s = sessions('its database was stopped');
    watchForStrandedEdits(s, () => [method(4), method(5)]);

    s.remove(4);

    expect(s.whyEnded).toHaveBeenCalledWith(4);
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      strandedEditsMessage(4, 'its database was stopped', ['Array>>at:']),
    );
  });

  // The Logout command asked first, and saved or reverted what the user chose.
  it('stays quiet about a session whose logout asked first', () => {
    const s = sessions(undefined);
    watchForStrandedEdits(s, () => [method(4)]);

    s.remove(4);

    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
  });

  it('stays quiet when the session left nothing unsaved', () => {
    const s = sessions('its database was stopped');
    watchForStrandedEdits(s, () => [doc('gemstone://4/Globals/Array/definition', false)]);

    s.remove(4);

    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
  });
});

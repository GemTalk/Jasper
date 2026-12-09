import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

vi.mock('vscode-languageclient/node', () => ({
  LanguageClient: class {
    start() {}
    stop() {
      return Promise.resolve();
    }
    sendRequest() {
      return Promise.resolve(null);
    }
  },
  TransportKind: { ipc: 0 },
}));

vi.mock('../browserQueries', () => ({
  BrowserQueryError: class BrowserQueryError extends Error {
    gciErrorNumber: number;
    constructor(message: string, gciErrorNumber = 0) {
      super(message);
      this.gciErrorNumber = gciErrorNumber;
    }
  },
  compileMethod: vi.fn(() => 'Compiled: Array >> foo'),
  checkRefactoringSupportAvailable: vi.fn(() => false),
  checkRegexSupportAvailable: vi.fn(() => false),
}));

import * as vscode from 'vscode';
import * as extension from '../extension';
import { GemStoneFileSystemProvider } from '../gemstoneFileSystemProvider';
import type { SessionManager } from '../sessionManager';
import type { GemStoneLoginItem } from '../loginTreeProvider';
import * as queries from '../browserQueries';
import { InFlightGuard } from '../inFlightGuard';
import { DEFAULT_LOGIN } from '../loginTypes';
import { _resetGciLogForTests, getGciLog } from '../gciLog';
import { fakeActiveSession } from './fakeActiveSession';
import { onDidChangeMethods } from '../methodsChanged';
import { INSPECT_CONFLICT } from '../conflictInspect';

/** Let the toast's `.then` run: it is a microtask, and announceSessionAction returns void. */
const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Replace the mocked `tabGroups.all`, keeping the cast in one place. */
function setTabs(groups: { tabs: vscode.Tab[] }[]): void {
  (vscode.window.tabGroups as unknown as { all: { tabs: vscode.Tab[] }[] }).all = groups;
}

describe('openTextEditorOn', () => {
  const uri = vscode.Uri.parse('gemstone://1/SymbolDictionary/Array/instance/accessing/at:');

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(vscode.workspace.openTextDocument).mockReset();
    vi.mocked(vscode.window.showTextDocument).mockReset();
    vi.mocked(vscode.window.showErrorMessage).mockReset();
    vi.mocked(vscode.window.showErrorMessage).mockResolvedValue(undefined);
  });

  it('opens and shows the document with preview disabled, without logging an error', async () => {
    const document = { uri, getText: vi.fn(() => '') } as unknown as vscode.TextDocument;
    vi.mocked(vscode.workspace.openTextDocument).mockResolvedValue(document);
    vi.mocked(vscode.window.showTextDocument).mockResolvedValue({} as vscode.TextEditor);

    await extension.openTextEditorOn(uri);

    expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith(uri);
    expect(vscode.window.showTextDocument).toHaveBeenCalledWith(document, { preview: false });
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it('logs an error when openTextDocument fails and does not call showTextDocument', async () => {
    const error = new Error('open failed');
    vi.mocked(vscode.workspace.openTextDocument).mockRejectedValue(error);

    await extension.openTextEditorOn(uri);

    expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith(uri);
    expect(vscode.window.showTextDocument).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).toHaveBeenCalledTimes(1);
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      `Failed to open text editor on ${uri.toString()}`,
      'Show Details',
    );
  });

  it('logs an error when showTextDocument fails after openTextDocument succeeds', async () => {
    const document = { uri, getText: vi.fn(() => '') } as unknown as vscode.TextDocument;
    const error = new Error('show failed');
    vi.mocked(vscode.workspace.openTextDocument).mockResolvedValue(document);
    vi.mocked(vscode.window.showTextDocument).mockRejectedValue(error);

    await extension.openTextEditorOn(uri);

    expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith(uri);
    expect(vscode.window.showTextDocument).toHaveBeenCalledWith(document, { preview: false });
    expect(vscode.window.showErrorMessage).toHaveBeenCalledTimes(1);
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      `Failed to open text editor on ${uri.toString()}`,
      'Show Details',
    );
  });
});

describe('closeTextEditorOn', () => {
  const targetUri = vscode.Uri.parse('gemstone://1/SymbolDictionary/Array/instance/accessing/at:');
  const otherUri = vscode.Uri.parse(
    'gemstone://1/SymbolDictionary/Array/instance/accessing/at:put:',
  );

  const makeTextTab = (uri: vscode.Uri): vscode.Tab =>
    ({
      input: new vscode.TabInputText(uri),
    }) as unknown as vscode.Tab;

  beforeEach(() => {
    vi.restoreAllMocks();
    setTabs([]);
    vi.mocked(vscode.window.tabGroups.close).mockReset();
    vi.mocked(vscode.window.showErrorMessage).mockReset();
    vi.mocked(vscode.window.showErrorMessage).mockResolvedValue(undefined);
  });

  it('does nothing when no tabs are opened for the given uri', async () => {
    setTabs([{ tabs: [] }]);

    await extension.closeTextEditorOn(targetUri);

    expect(vscode.window.tabGroups.close).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it('closes one matching opened tab (happy path)', async () => {
    const tab = makeTextTab(targetUri);
    setTabs([{ tabs: [tab] }]);
    vi.mocked(vscode.window.tabGroups.close).mockResolvedValue(undefined as never);

    await extension.closeTextEditorOn(targetUri);

    expect(vscode.window.tabGroups.close).toHaveBeenCalledTimes(1);
    expect(vscode.window.tabGroups.close).toHaveBeenCalledWith(tab);
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it('logs error when closing one matching opened tab fails', async () => {
    const tab = makeTextTab(targetUri);
    const error = new Error('close failed');
    setTabs([{ tabs: [tab] }]);
    vi.mocked(vscode.window.tabGroups.close).mockRejectedValue(error);

    await extension.closeTextEditorOn(targetUri);

    expect(vscode.window.tabGroups.close).toHaveBeenCalledTimes(1);
    expect(vscode.window.showErrorMessage).toHaveBeenCalledTimes(1);
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      `Failed to close text editor on ${targetUri.toString()}`,
      'Show Details',
    );
  });

  it('closes both tabs when more than one matching tab is opened (happy path)', async () => {
    const tab1 = makeTextTab(targetUri);
    const tab2 = makeTextTab(targetUri);
    setTabs([{ tabs: [tab1, tab2] }]);
    vi.mocked(vscode.window.tabGroups.close).mockResolvedValue(undefined as never);

    await extension.closeTextEditorOn(targetUri);

    expect(vscode.window.tabGroups.close).toHaveBeenCalledTimes(2);
    expect(vscode.window.tabGroups.close).toHaveBeenNthCalledWith(1, tab1);
    expect(vscode.window.tabGroups.close).toHaveBeenNthCalledWith(2, tab2);
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it('handles per-tab failure: first fails and second still closes', async () => {
    const tab1 = makeTextTab(targetUri);
    const tab2 = makeTextTab(targetUri);
    const error = new Error('first close failed');
    setTabs([{ tabs: [tab1, tab2] }]);
    vi.mocked(vscode.window.tabGroups.close)
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(undefined as never);

    await extension.closeTextEditorOn(targetUri);

    expect(vscode.window.tabGroups.close).toHaveBeenCalledTimes(2);
    expect(vscode.window.tabGroups.close).toHaveBeenNthCalledWith(1, tab1);
    expect(vscode.window.tabGroups.close).toHaveBeenNthCalledWith(2, tab2);
    expect(vscode.window.showErrorMessage).toHaveBeenCalledTimes(1);
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      `Failed to close text editor on ${targetUri.toString()}`,
      'Show Details',
    );
  });

  it('does not close tabs for different uris', async () => {
    const matching = makeTextTab(targetUri);
    const different = makeTextTab(otherUri);
    const notText = { input: { uri: targetUri } } as unknown as vscode.Tab;
    setTabs([{ tabs: [matching, different, notText] }]);
    vi.mocked(vscode.window.tabGroups.close).mockResolvedValue(undefined as never);

    await extension.closeTextEditorOn(targetUri);

    expect(vscode.window.tabGroups.close).toHaveBeenCalledTimes(1);
    expect(vscode.window.tabGroups.close).toHaveBeenCalledWith(matching);
  });
});

describe('handleMethodCompiled', () => {
  const uri = vscode.Uri.parse('gemstone://1/SymbolDictionary/Array/instance/accessing/at:');
  const previousUri = vscode.Uri.parse(
    'gemstone://1/SymbolDictionary/Array/instance/accessing/at:put:',
  );

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(vscode.workspace.openTextDocument).mockReset();
    vi.mocked(vscode.window.showTextDocument).mockReset();
    vi.mocked(vscode.window.tabGroups.close).mockReset();
    vi.mocked(vscode.window.showErrorMessage).mockResolvedValue(undefined);
    setTabs([]);
  });

  it('opens the new uri and closes the previous tab when the previous URI is a template', async () => {
    const document = { uri, getText: vi.fn(() => '') } as unknown as vscode.TextDocument;
    vi.mocked(vscode.workspace.openTextDocument).mockResolvedValue(document);
    vi.mocked(vscode.window.showTextDocument).mockResolvedValue({} as vscode.TextEditor);
    const previousTab = { input: new vscode.TabInputText(previousUri) } as unknown as vscode.Tab;
    setTabs([{ tabs: [previousTab] }]);
    vi.mocked(vscode.window.tabGroups.close).mockResolvedValue(undefined as never);

    await extension.handleMethodCompiled({ uri, previousUri, previousUriIsTemplate: true });

    expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith(uri);
    expect(vscode.window.tabGroups.close).toHaveBeenCalledWith(previousTab);
    expect(vi.mocked(vscode.workspace.openTextDocument).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(vscode.window.tabGroups.close).mock.invocationCallOrder[0],
    );
  });

  it('does nothing when uri equals previousUri (selector unchanged)', async () => {
    setTabs([]);

    await extension.handleMethodCompiled({ uri, previousUri: uri, previousUriIsTemplate: false });

    expect(vscode.workspace.openTextDocument).not.toHaveBeenCalled();
    expect(vscode.window.tabGroups.close).not.toHaveBeenCalled();
  });

  it('opens the new uri but does not close the previous tab when the previous URI is not a template', async () => {
    const document = { uri, getText: vi.fn(() => '') } as unknown as vscode.TextDocument;
    vi.mocked(vscode.workspace.openTextDocument).mockResolvedValue(document);
    vi.mocked(vscode.window.showTextDocument).mockResolvedValue({} as vscode.TextEditor);
    const previousTab = { input: new vscode.TabInputText(previousUri) } as unknown as vscode.Tab;
    setTabs([{ tabs: [previousTab] }]);

    await extension.handleMethodCompiled({ uri, previousUri, previousUriIsTemplate: false });

    expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith(uri);
    expect(vscode.window.tabGroups.close).not.toHaveBeenCalled();
  });
});

describe('handleClassDefinitionCompiled', () => {
  const previousUri = vscode.Uri.parse('gemstone://1/Globals/new-class');
  const uri = vscode.Uri.parse('gemstone://1/Globals/MyClass/definition');

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(vscode.workspace.openTextDocument).mockReset();
    vi.mocked(vscode.window.showTextDocument).mockReset();
    vi.mocked(vscode.window.tabGroups.close).mockReset();
    vi.mocked(vscode.window.showErrorMessage).mockResolvedValue(undefined);
    setTabs([]);
  });

  it('opens the definition uri when uri differs from previousUri', async () => {
    const document = { uri, getText: vi.fn(() => '') } as unknown as vscode.TextDocument;
    vi.mocked(vscode.workspace.openTextDocument).mockResolvedValue(document);
    vi.mocked(vscode.window.showTextDocument).mockResolvedValue({} as vscode.TextEditor);

    await extension.handleClassDefinitionCompiled({
      uri,
      previousUri,
      previousUriIsTemplate: true,
    });

    expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith(uri);
  });

  it('does not open an editor when uri equals previousUri', async () => {
    await extension.handleClassDefinitionCompiled({
      uri,
      previousUri: uri,
      previousUriIsTemplate: false,
    });

    expect(vscode.workspace.openTextDocument).not.toHaveBeenCalled();
  });

  it('opens the definition uri and closes the previous tab when the previous URI is a template', async () => {
    const document = { uri, getText: vi.fn(() => '') } as unknown as vscode.TextDocument;
    vi.mocked(vscode.workspace.openTextDocument).mockResolvedValue(document);
    vi.mocked(vscode.window.showTextDocument).mockResolvedValue({} as vscode.TextEditor);
    const previousTab = { input: new vscode.TabInputText(previousUri) } as unknown as vscode.Tab;
    setTabs([{ tabs: [previousTab] }]);
    vi.mocked(vscode.window.tabGroups.close).mockResolvedValue(undefined as never);

    await extension.handleClassDefinitionCompiled({
      uri,
      previousUri,
      previousUriIsTemplate: true,
    });

    expect(vscode.workspace.openTextDocument).toHaveBeenCalledWith(uri);
    expect(vscode.window.tabGroups.close).toHaveBeenCalledWith(previousTab);
  });

  it('does not close any tab when the previous URI is not a template', async () => {
    const document = { uri, getText: vi.fn(() => '') } as unknown as vscode.TextDocument;
    vi.mocked(vscode.workspace.openTextDocument).mockResolvedValue(document);
    vi.mocked(vscode.window.showTextDocument).mockResolvedValue({} as vscode.TextEditor);

    await extension.handleClassDefinitionCompiled({
      uri,
      previousUri,
      previousUriIsTemplate: false,
    });

    expect(vscode.window.tabGroups.close).not.toHaveBeenCalled();
  });
});

describe('onMethodCompiled event subscription (functional)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('handleMethodCompiled is invoked when new-method is compiled', async () => {
    vi.mocked(queries.compileMethod).mockReturnValueOnce('Compiled: Array >> foo');

    const makeSession = (id = 1) =>
      fakeActiveSession({
        id,
        gci: {},
        handle: {},
        login: { label: 'Test', gs_user: 'DataCurator' },
        stoneVersion: '3.7.2',
      });

    const sessionManager = {
      getSessions: vi.fn(() => [makeSession(1)]),
      getSession: vi.fn((id: number) => (id === 1 ? makeSession(1) : undefined)),
    } as unknown as SessionManager;

    const provider = new GemStoneFileSystemProvider(sessionManager);
    const handler = vi.spyOn(extension, 'handleMethodCompiled');

    provider.onMethodCompiled(handler);

    const newMethodUri = vscode.Uri.parse(
      'gemstone://1/Globals/Array/instance/accessing/new-method',
    );
    const source = 'foo\n  ^42';

    provider.writeFile(newMethodUri, new TextEncoder().encode(source), {
      create: true,
      overwrite: true,
    });
    await new Promise((resolve) => setImmediate(resolve));

    expect(handler).toHaveBeenCalledTimes(1);
    const event = handler.mock.calls[0][0];
    expect(event.previousUri.toString()).toBe(newMethodUri.toString());
    expect(event.uri.toString()).toBe('gemstone://1/Globals/Array/instance/accessing/foo');
    expect(event.previousUriIsTemplate).toBe(true);
  });
});

// A Commit or Abort that says nothing looks exactly like one that never ran —
// and both are reachable from the Command Palette, where there is no row
// highlighting to show anything happened.
describe('announceSessionAction', () => {
  const DESCRIPTION = 'Session 3 — DataCurator on gs64stone (localhost)';

  it.each(['Commit', 'Abort'] as const)('pops a success toast after a %s', (action) => {
    extension.announceSessionAction(action, DESCRIPTION, { success: true });

    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      `${DESCRIPTION}: ${action} succeeded.`,
    );
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it.each(['Commit', 'Abort'] as const)(
    'reports a failed %s as an error, not a success',
    (action) => {
      extension.announceSessionAction(action, DESCRIPTION, {
        success: false,
        reason: 'Session not found',
      });

      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        `${DESCRIPTION}: ${action} failed — Session not found`,
      );
      expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
    },
  );

  // GemStone REFUSES a commit that conflicts; it does not fail it. The two read
  // very differently to someone deciding whether their stone is broken or their
  // colleague got there first.
  it('says refused, not failed, when the stone turned the commit down', () => {
    extension.announceSessionAction('Commit', DESCRIPTION, {
      success: false,
      verb: 'refused',
      reason: 'Write-Write on 2 objects. Abort for a fresh view, then try again.',
    });

    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      `${DESCRIPTION}: Commit refused — Write-Write on 2 objects. ` +
        `Abort for a fresh view, then try again.`,
    );
  });

  it('offers no button when there is nothing more to show', () => {
    extension.announceSessionAction('Commit', DESCRIPTION, {
      success: false,
      reason: 'Session not found',
    });

    expect(vi.mocked(vscode.window.showErrorMessage).mock.calls[0]).toHaveLength(1);
  });

  describe('with a conflict set to show', () => {
    const DETAILS = 'commitResult: failure\n\nWrite-Write — 1 object\n  12200193  Account';
    let channel: { appendLine: ReturnType<typeof vi.fn>; show: ReturnType<typeof vi.fn> };

    beforeEach(() => {
      _resetGciLogForTests();
      channel = getGciLog() as unknown as typeof channel;
      vi.mocked(vscode.window.showErrorMessage).mockResolvedValue(undefined);
    });

    const announce = () =>
      extension.announceSessionAction('Commit', DESCRIPTION, {
        success: false,
        verb: 'refused',
        reason: 'Write-Write on 1 object. Abort for a fresh view, then try again.',
        details: DETAILS,
      });

    it('puts the button on the toast', () => {
      announce();

      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
        expect.stringContaining('Commit refused'),
        extension.SHOW_CONFLICTS,
      );
    });

    it('writes the conflict set to the GemStone GCI channel and reveals it when pressed', async () => {
      vi.mocked(vscode.window.showErrorMessage).mockResolvedValue(
        extension.SHOW_CONFLICTS as unknown as vscode.MessageItem,
      );

      announce();
      await flushMicrotasks();

      const written = channel.appendLine.mock.calls.map((c) => c[0]).join('\n');
      expect(written).toContain('12200193  Account');
      expect(written).toContain(DESCRIPTION);
      expect(channel.show).toHaveBeenCalled();
    });

    // The channel is full of routine GCI traffic, so the report has to land at
    // the bottom of a view that is already open. An append is what scrolls the
    // Output view, and there is no command to scroll it afterwards — so the show
    // must come first, or the user opens the channel wherever they last left it.
    it('opens the channel before writing, so the report is what you land on', async () => {
      vi.mocked(vscode.window.showErrorMessage).mockResolvedValue(
        extension.SHOW_CONFLICTS as unknown as vscode.MessageItem,
      );

      announce();
      await flushMicrotasks();

      expect(channel.show.mock.invocationCallOrder[0]).toBeLessThan(
        channel.appendLine.mock.invocationCallOrder[0],
      );
    });

    it('writes nothing when the toast is dismissed', async () => {
      announce();
      await flushMicrotasks();

      expect(channel.show).not.toHaveBeenCalled();
    });

    describe('when the stone named objects that can be opened', () => {
      const inspect = vi.fn();
      const announceInspectable = () =>
        extension.announceSessionAction('Commit', DESCRIPTION, {
          success: false,
          verb: 'refused',
          reason: 'Write-Write on 1 object. Abort for a fresh view, then try again.',
          details: DETAILS,
          inspect,
        });

      beforeEach(() => inspect.mockReset());

      it('offers Inspect beside Show Conflicts', () => {
        announceInspectable();

        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
          expect.stringContaining('Commit refused'),
          extension.SHOW_CONFLICTS,
          INSPECT_CONFLICT,
        );
      });

      it('opens the Inspector, and writes nothing to the channel, when Inspect is pressed', async () => {
        vi.mocked(vscode.window.showErrorMessage).mockResolvedValue(
          INSPECT_CONFLICT as unknown as vscode.MessageItem,
        );

        announceInspectable();
        await flushMicrotasks();

        expect(inspect).toHaveBeenCalledTimes(1);
        expect(channel.appendLine).not.toHaveBeenCalled();
      });

      it("hands Inspect this toast's report, which it closes, to offer again", async () => {
        vi.mocked(vscode.window.showErrorMessage).mockResolvedValue(
          INSPECT_CONFLICT as unknown as vscode.MessageItem,
        );

        announceInspectable();
        await flushMicrotasks();
        const showConflicts = inspect.mock.calls[0][0] as () => void;
        showConflicts();

        const written = channel.appendLine.mock.calls.map((c) => c[0]).join('\n');
        expect(written).toContain(`${DESCRIPTION}: Commit refused.`);
        expect(written).toContain('12200193  Account');
      });

      it('offers Inspect alone when there is no report to show', () => {
        extension.announceSessionAction('Commit', DESCRIPTION, {
          success: false,
          verb: 'refused',
          reason: 'Write-Write on 1 object. Abort for a fresh view, then try again.',
          inspect,
        });

        expect(vi.mocked(vscode.window.showErrorMessage).mock.calls.at(-1)?.slice(1)).toEqual([
          INSPECT_CONFLICT,
        ]);
      });

      it('does not open the Inspector when Show Conflicts is pressed', async () => {
        vi.mocked(vscode.window.showErrorMessage).mockResolvedValue(
          extension.SHOW_CONFLICTS as unknown as vscode.MessageItem,
        );

        announceInspectable();
        await flushMicrotasks();

        expect(inspect).not.toHaveBeenCalled();
      });
    });

    // The toast's result is a Thenable in VS Code and plain undefined from a stub
    // that was never given one; neither may throw past the caller.
    it('survives a toast that answers nothing at all', async () => {
      vi.mocked(vscode.window.showErrorMessage).mockReturnValue(
        undefined as unknown as Thenable<vscode.MessageItem | undefined>,
      );

      expect(() => announce()).not.toThrow();
      await flushMicrotasks();
      expect(channel.show).not.toHaveBeenCalled();
    });
  });
});

describe('deciding a logout', () => {
  beforeEach(() => vi.mocked(vscode.window.showWarningMessage).mockReset());

  const session = fakeActiveSession({ id: 4, login: DEFAULT_LOGIN });
  function manager(hasRun: boolean, runIgnoresStop = false) {
    return {
      hasRun: vi.fn(() => hasRun),
      stopRun: vi.fn(async () => runIgnoresStop),
      commit: vi.fn(() => ({ success: true, err: { number: 0, message: '' } })),
    };
  }
  const answer = (...choices: (string | undefined)[]) =>
    choices.forEach((c) =>
      vi
        .mocked(vscode.window.showWarningMessage)
        .mockResolvedValueOnce(c as unknown as vscode.MessageItem),
    );

  // A long Rowan load or test run must not be lost to a logout the user backed out of.
  it('asks before stopping a run, and leaves it going when the user cancels', async () => {
    const m = manager(true);
    answer(undefined);

    const decided = await extension.decideLogout(session, m, () => true);

    expect(decided.logOut).toBe(false);
    expect(m.stopRun).not.toHaveBeenCalled();
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringMatching(/^A run is still going on session 4 — .*\. Stop it and log out\?$/),
      { modal: true },
      extension.STOP_AND_LOG_OUT,
    );
  });

  it('stops the run once the user agrees, then asks about uncommitted changes', async () => {
    const m = manager(true);
    answer(extension.STOP_AND_LOG_OUT, 'Logout Anyway');

    const decided = await extension.decideLogout(session, m, () => true);

    expect(decided).toEqual({ logOut: true, runIgnoresStop: false });
    expect(m.stopRun).toHaveBeenCalledWith(4);
    expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(2);
  });

  // Saving compiles on the session: before the stop it would be refused as busy.
  it('looks for unsaved edits only once the run is stopped', async () => {
    const m = manager(true);
    answer(extension.STOP_AND_LOG_OUT, 'Logout Anyway');
    const steps: string[] = [];
    m.stopRun.mockImplementation(async () => (steps.push('stop'), false));
    const unsavedOf = vi.fn(() => (steps.push('look'), { labels: ['Array>>at:'], save: vi.fn() }));

    await extension.decideLogout(session, m, () => false, unsavedOf);

    expect(steps).toEqual(['stop', 'look']);
    expect(unsavedOf).toHaveBeenCalledWith(session);
    expect(vi.mocked(vscode.window.showWarningMessage).mock.calls[1][0]).toContain(
      '1 unsaved edit (Array>>at:)',
    );
  });

  it('asks nothing more of an idle session than about its changes', async () => {
    const m = manager(false);

    const decided = await extension.decideLogout(session, m, () => false);

    expect(decided.logOut).toBe(true);
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
  });
});

describe('the Logout command with unsaved edits', () => {
  beforeEach(() => {
    vi.mocked(vscode.window.showWarningMessage).mockReset();
    vi.mocked(vscode.window.showErrorMessage).mockReset();
  });

  const session = fakeActiveSession({ id: 4, login: DEFAULT_LOGIN });
  const edit = { document: {} as vscode.TextDocument, label: 'Array>>at:' };
  function setUp({ runIgnoresStop = false, hasRun = false } = {}) {
    const steps: string[] = [];
    const manager = {
      hasRun: vi.fn(() => hasRun),
      stopRun: vi.fn(async () => runIgnoresStop),
      commit: vi.fn(
        () => (steps.push('commit'), { success: true, err: { number: 0, message: '' } }),
      ),
      logout: vi.fn(async () => (steps.push('logout'), true)),
    };
    // A saved editor is no longer dirty.
    const edits = {
      of: vi.fn(() => (steps.includes('save') ? [] : [edit])),
      save: vi.fn(async () => (steps.push('save'), undefined)),
      discard: vi.fn(async () => {
        steps.push('discard');
        return async () => void steps.push('restore');
      }),
    };
    return { steps, manager, edits };
  }
  const answer = (...choices: (string | undefined)[]) =>
    choices.forEach((c) =>
      vi
        .mocked(vscode.window.showWarningMessage)
        .mockResolvedValueOnce(c as unknown as vscode.MessageItem),
    );

  it('saves and commits the edits before logging out, discarding nothing', async () => {
    const { steps, manager, edits } = setUp();
    answer(extension.SAVE_COMMIT_AND_LOG_OUT);

    const loggedOut = await extension.logOutAsking(session, manager, () => false, edits);

    expect(loggedOut).toBe(true);
    expect(steps).toEqual(['save', 'commit', 'logout']);
    // No reason: the user was asked, so no stranded-edits notice follows.
    expect(manager.logout).toHaveBeenCalledWith(4, false);
  });

  // Reverted while the session can still serve the stored source, so the tabs
  // then close without VS Code's "save?", whose Save could only fail.
  it('discards the edits, before the logout, when the user logs out anyway', async () => {
    const { steps, manager, edits } = setUp();
    answer('Logout Anyway');

    await extension.logOutAsking(session, manager, () => false, edits);

    expect(steps).toEqual(['discard', 'logout']);
    expect(edits.discard).toHaveBeenCalledWith([edit]);
    expect(manager.logout).toHaveBeenCalledWith(4, false);
  });

  // A revert reads the stored source through the session, which the run holds;
  // the question said the text stays in its tab.
  it('leaves the edits in their tabs when a run that ignores every stop holds the session', async () => {
    const { steps, manager, edits } = setUp({ hasRun: true, runIgnoresStop: true });
    answer(extension.STOP_AND_LOG_OUT, 'Logout Anyway');

    await extension.logOutAsking(session, manager, () => false, edits);

    expect(steps).toEqual(['logout']);
    expect(manager.logout).toHaveBeenCalledWith(4, true);
  });

  it('touches nothing when the user cancels', async () => {
    const { steps, manager, edits } = setUp();
    answer(undefined);

    const loggedOut = await extension.logOutAsking(session, manager, () => false, edits);

    expect(loggedOut).toBe(false);
    expect(steps).toEqual([]);
  });

  it('says why, and keeps the session, when GemStone refuses the logout', async () => {
    const { manager, edits } = setUp();
    answer('Logout Anyway');
    manager.logout.mockRejectedValueOnce(new Error('Session 4 could not be logged out'));

    const loggedOut = await extension.logOutAsking(session, manager, () => false, edits);

    expect(loggedOut).toBe(false);
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      'Session 4 could not be logged out',
    );
  });

  // The session is still open, so the user must not lose the text they chose to discard.
  it('puts the discarded edits back when GemStone refuses the logout', async () => {
    const { steps, manager, edits } = setUp();
    answer('Logout Anyway');
    manager.logout.mockRejectedValueOnce(new Error('Session 4 could not be logged out'));

    await extension.logOutAsking(session, manager, () => false, edits);

    expect(steps).toEqual(['discard', 'restore']);
  });
});

describe('logging out with unsaved edits', () => {
  beforeEach(() => {
    vi.mocked(vscode.window.showWarningMessage).mockReset();
    vi.mocked(vscode.window.showErrorMessage).mockReset();
  });

  const LABEL = 'DataCurator on gs64stone (localhost)';
  const ok = () => ({ success: true, err: { number: 0, message: '' } });
  const pick = (choice: string | undefined) =>
    vi
      .mocked(vscode.window.showWarningMessage)
      .mockResolvedValue(choice as unknown as vscode.MessageItem);
  const asked = () =>
    vi.mocked(vscode.window.showWarningMessage).mock.calls[0] as unknown as [
      string,
      { detail: string },
      ...string[],
    ];
  /** `labels` to save, the one at `failsAt` not compiling. */
  function unsaved(labels: string[], failsAt?: number) {
    const steps: string[] = [];
    return {
      steps,
      prompt: {
        labels,
        save: vi.fn(async () => {
          steps.push('save');
          return failsAt;
        }),
      },
    };
  }

  // Saving only compiles into the session; the logout would discard it uncommitted.
  it('asks even when the transaction is clean, naming the unsaved edits', async () => {
    pick('Logout Anyway');
    const { prompt } = unsaved(['Array>>at:', 'Account comment']);

    await extension.confirmLogoutWithUncommittedChanges(
      3,
      LABEL,
      false,
      vi.fn(),
      true,
      false,
      prompt,
    );

    const [title, options, ...buttons] = asked();
    expect(title).toBe('Session 3 has 2 unsaved edits (Array>>at:, Account comment).');
    expect(options.detail).toContain('Logging out discards them.');
    expect(buttons).toEqual([extension.SAVE_COMMIT_AND_LOG_OUT, 'Logout Anyway']);
  });

  it('speaks of a single unsaved edit as "it"', async () => {
    pick('Logout Anyway');
    const { prompt } = unsaved(['Array>>at:']);

    await extension.confirmLogoutWithUncommittedChanges(
      3,
      LABEL,
      false,
      vi.fn(),
      true,
      false,
      prompt,
    );

    expect(asked()[1].detail).toBe(
      'Logging out discards it. Save and commit first to keep your work.',
    );
  });

  it('speaks of a single unsaved edit as "it" when a run holds the session', async () => {
    pick('Logout Anyway');
    const { prompt } = unsaved(['Array>>at:']);

    await extension.confirmLogoutWithUncommittedChanges(
      3,
      LABEL,
      undefined,
      vi.fn(),
      true,
      true,
      prompt,
    );

    expect(asked()[1].detail).toBe(
      'Its run ignored every stop and still holds the session, so its edit cannot be saved ' +
        'or committed. Its text stays in its tab after logging out, to copy if you want to ' +
        'keep it; any uncommitted work is discarded.',
    );
  });

  it('speaks of a single unsaved edit in the singular when the commit state is unknown', async () => {
    pick(undefined);
    const { prompt } = unsaved(['Array>>at:']);

    await extension.confirmLogoutWithUncommittedChanges(
      3,
      LABEL,
      undefined,
      vi.fn(),
      true,
      false,
      prompt,
    );

    expect(asked()[1].detail).toMatch(/^Logging out discards the unsaved edit, and may discard/);
  });

  it('names both losses when there are uncommitted changes as well', async () => {
    pick(undefined);
    const { prompt } = unsaved(['Array>>at:']);

    await extension.confirmLogoutWithUncommittedChanges(
      3,
      LABEL,
      true,
      vi.fn(),
      true,
      false,
      prompt,
    );

    expect(asked()[0]).toBe('Session 3 has uncommitted changes and 1 unsaved edit (Array>>at:).');
  });

  it('says the uncommitted changes are uncertain when the commit state could not be read', async () => {
    pick(undefined);
    const { prompt } = unsaved(['Array>>at:']);

    await extension.confirmLogoutWithUncommittedChanges(
      3,
      LABEL,
      undefined,
      vi.fn(),
      true,
      false,
      prompt,
    );

    const [title, options] = asked();
    expect(title).toBe(
      'Session 3 has 1 unsaved edit (Array>>at:) and may have uncommitted changes.',
    );
    expect(options.detail).toBe(
      'Logging out discards the unsaved edit, and may discard uncommitted work: its commit ' +
        'state could not be checked. Save and commit first to keep your work.',
    );
  });

  it('saves, then commits, then logs out', async () => {
    pick(extension.SAVE_COMMIT_AND_LOG_OUT);
    const { prompt, steps } = unsaved(['Array>>at:']);
    const commit = vi.fn(() => (steps.push('commit'), ok()));

    const decision = await extension.confirmLogoutWithUncommittedChanges(
      3,
      LABEL,
      false,
      commit,
      true,
      false,
      prompt,
    );

    expect(decision).toBe('proceed');
    expect(steps).toEqual(['save', 'commit']);
    expect(commit).toHaveBeenCalledWith(3);
  });

  it('stays logged in, and commits nothing, when an edit does not save', async () => {
    pick(extension.SAVE_COMMIT_AND_LOG_OUT);
    const { prompt } = unsaved(['Account class definition', 'Array>>at:'], 0);
    const commit = vi.fn(ok);

    const decision = await extension.confirmLogoutWithUncommittedChanges(
      3,
      LABEL,
      true,
      commit,
      true,
      false,
      prompt,
    );

    expect(decision).toBe('cancel');
    expect(commit).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      `Session 3 — ${LABEL}: Account class definition could not be saved, so nothing was ` +
        'committed. Not logging out.',
    );
  });

  // The edits before the failing one compiled, so their tabs look saved; only a commit keeps them.
  it('names the edits that saved but were not committed when a later one does not compile', async () => {
    pick(extension.SAVE_COMMIT_AND_LOG_OUT);
    const { prompt } = unsaved(['Account class definition', 'Account comment', 'Array>>at:'], 2);

    await extension.confirmLogoutWithUncommittedChanges(
      3,
      LABEL,
      true,
      vi.fn(ok),
      true,
      false,
      prompt,
    );

    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      `Session 3 — ${LABEL}: Array>>at: could not be saved, so nothing was committed. ` +
        'Account class definition and Account comment did save, but are not committed. ' +
        'Not logging out.',
    );
  });

  // Two new methods in one class share a label; the one that saved must still be named.
  it('names an edit that saved even when the one that failed has the same label', async () => {
    pick(extension.SAVE_COMMIT_AND_LOG_OUT);
    const { prompt } = unsaved(['new method in Foo', 'new method in Foo'], 1);

    await extension.confirmLogoutWithUncommittedChanges(
      3,
      LABEL,
      true,
      vi.fn(ok),
      true,
      false,
      prompt,
    );

    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      `Session 3 — ${LABEL}: new method in Foo could not be saved, so nothing was committed. ` +
        'new method in Foo did save, but is not committed. Not logging out.',
    );
  });

  it('stays logged in when the commit after saving is refused', async () => {
    pick(extension.SAVE_COMMIT_AND_LOG_OUT);
    const { prompt } = unsaved(['Array>>at:']);
    const commit = vi.fn(() => ({
      success: false,
      err: { number: 4001, message: 'no privilege' },
    }));

    const decision = await extension.confirmLogoutWithUncommittedChanges(
      3,
      LABEL,
      false,
      commit,
      true,
      false,
      prompt,
    );

    expect(decision).toBe('cancel');
    expect(vi.mocked(vscode.window.showErrorMessage).mock.calls[0][0]).toContain(
      'Not logging out.',
    );
  });

  it('stays logged in, saying why, when the commit after saving throws', async () => {
    pick(extension.SAVE_COMMIT_AND_LOG_OUT);
    const { prompt } = unsaved(['Array>>at:']);
    const commit = vi.fn(() => {
      throw new Error('Session not found');
    });

    const decision = await extension.confirmLogoutWithUncommittedChanges(
      3,
      LABEL,
      false,
      commit,
      true,
      false,
      prompt,
    );

    expect(decision).toBe('cancel');
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      `Session 3 — ${LABEL}: Commit failed — Session not found. Not logging out.`,
    );
  });

  it('neither saves nor commits when the user logs out anyway', async () => {
    pick('Logout Anyway');
    const { prompt } = unsaved(['Array>>at:']);
    const commit = vi.fn(ok);

    const decision = await extension.confirmLogoutWithUncommittedChanges(
      3,
      LABEL,
      true,
      commit,
      true,
      false,
      prompt,
    );

    expect(decision).toBe('proceed');
    expect(prompt.save).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
  });

  it('cancels, saving nothing, when the user dismisses the question', async () => {
    pick(undefined);
    const { prompt } = unsaved(['Array>>at:']);

    const decision = await extension.confirmLogoutWithUncommittedChanges(
      3,
      LABEL,
      false,
      vi.fn(),
      true,
      false,
      prompt,
    );

    expect(decision).toBe('cancel');
    expect(prompt.save).not.toHaveBeenCalled();
  });

  // Saving compiles on the session, which the run still holds.
  it('offers no save when a run that ignores every stop holds the session', async () => {
    pick('Logout Anyway');
    const { prompt } = unsaved(['Array>>at:']);

    await extension.confirmLogoutWithUncommittedChanges(
      3,
      LABEL,
      undefined,
      vi.fn(),
      true,
      true,
      prompt,
    );

    const [, options, ...buttons] = asked();
    expect(buttons).toEqual(['Logout Anyway']);
    expect(options.detail).toContain('cannot be saved or committed');
    expect(options.detail).toContain('Its text stays in its tab');
    expect(prompt.save).not.toHaveBeenCalled();
  });

  // Saved but uncommittable is still lost at logout, so Save would only mislead.
  it('offers no save to a session that is not in a transaction', async () => {
    pick('Logout Anyway');
    const { prompt } = unsaved(['Array>>at:']);

    await extension.confirmLogoutWithUncommittedChanges(
      3,
      LABEL,
      false,
      vi.fn(),
      false,
      false,
      prompt,
    );

    const [, options, ...buttons] = asked();
    expect(buttons).toEqual(['Logout Anyway']);
    expect(options.detail).toContain('not in a transaction');
  });

  it('keeps the plain Commit & Logout button when nothing is unsaved', async () => {
    pick(undefined);

    await extension.confirmLogoutWithUncommittedChanges(3, LABEL, true, vi.fn(), true, false, {
      labels: [],
      save: vi.fn(),
    });

    expect(asked().slice(2)).toEqual(['Commit & Logout', 'Logout Anyway']);
  });
});

describe('confirmLogoutWithUncommittedChanges', () => {
  beforeEach(() => {
    vi.mocked(vscode.window.showWarningMessage).mockReset();
    vi.mocked(vscode.window.showErrorMessage).mockReset();
  });

  it('proceeds without prompting when the transaction is clean', async () => {
    const commit = vi.fn();

    const decision = await extension.confirmLogoutWithUncommittedChanges(
      3,
      'DataCurator on gs64stone (localhost)',
      false,
      commit,
    );

    expect(decision).toBe('proceed');
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
  });

  it('commits then proceeds when the user chooses to commit before logging out', async () => {
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(
      'Commit & Logout' as unknown as vscode.MessageItem,
    );
    const commit = vi.fn(() => ({ success: true, err: { number: 0, message: '' } }));

    const decision = await extension.confirmLogoutWithUncommittedChanges(
      3,
      'DataCurator on gs64stone (localhost)',
      true,
      commit,
    );

    expect(commit).toHaveBeenCalledWith(3);
    expect(decision).toBe('proceed');
  });

  it('cancels the logout when the requested commit fails', async () => {
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(
      'Commit & Logout' as unknown as vscode.MessageItem,
    );
    const commit = vi.fn(() => ({
      success: false,
      err: { number: 4001, message: 'no privilege' },
    }));

    const decision = await extension.confirmLogoutWithUncommittedChanges(
      3,
      'DataCurator on gs64stone (localhost)',
      true,
      commit,
    );

    expect(decision).toBe('cancel');
    // Which stone the commit that just failed was headed for: a slot number on
    // its own does not say, and this is the message that decides whether the
    // user logs out over unsaved work.
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining('Session 3 — DataCurator on gs64stone (localhost): Commit failed'),
    );
  });

  // A commit the stone REFUSED used to read as a bare TransactionError here — at
  // exactly the moment the user is deciding whether to log out over work that is
  // still sitting there uncommitted.
  it('says the commit was refused, not that it failed with a TransactionError', async () => {
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(
      'Commit & Logout' as unknown as vscode.MessageItem,
    );
    const commit = vi.fn(() => ({
      success: false,
      err: {
        number: 2738,
        message:
          'a TransactionError occurred (error 2738), reason:commitConflicts, commit conflicts',
        reason: 'commitConflicts',
      },
    }));

    const decision = await extension.confirmLogoutWithUncommittedChanges(
      3,
      'DataCurator on gs64stone (localhost)',
      true,
      commit,
    );

    expect(decision).toBe('cancel');
    const message = vi.mocked(vscode.window.showErrorMessage).mock.calls[0][0];
    expect(message).toContain('Commit refused');
    expect(message).toContain('another session committed a change this transaction also made');
    expect(message).toContain('Not logging out.');
    expect(message).not.toContain('TransactionError');
  });

  it('offers no commit, and says why, when a run that ignores every stop holds the session', async () => {
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(
      'Logout Anyway' as unknown as vscode.MessageItem,
    );
    const commit = vi.fn();

    const decision = await extension.confirmLogoutWithUncommittedChanges(
      3,
      'DataCurator on gs64stone (localhost)',
      undefined,
      commit,
      true,
      true,
    );

    expect(decision).toBe('proceed');
    const [title, options, ...buttons] = vi.mocked(vscode.window.showWarningMessage).mock
      .calls[0] as unknown as [string, { detail: string }, ...string[]];
    expect(title).toBe('Session 3 may have uncommitted changes.');
    expect(options.detail).toMatch(/ignored every stop .* cannot be checked or committed/);
    expect(buttons).toEqual(['Logout Anyway']);
    expect(commit).not.toHaveBeenCalled();
  });

  it('proceeds without committing when the user chooses to log out anyway', async () => {
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(
      'Logout Anyway' as unknown as vscode.MessageItem,
    );
    const commit = vi.fn();

    const decision = await extension.confirmLogoutWithUncommittedChanges(
      3,
      'DataCurator on gs64stone (localhost)',
      true,
      commit,
    );

    expect(decision).toBe('proceed');
    expect(commit).not.toHaveBeenCalled();
  });

  it('cancels when the user dismisses the prompt', async () => {
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(undefined);
    const commit = vi.fn();

    const decision = await extension.confirmLogoutWithUncommittedChanges(
      3,
      'DataCurator on gs64stone (localhost)',
      true,
      commit,
    );

    expect(decision).toBe('cancel');
    expect(commit).not.toHaveBeenCalled();
  });

  it('still prompts when the commit state could not be determined', async () => {
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(
      'Logout Anyway' as unknown as vscode.MessageItem,
    );
    const commit = vi.fn();

    const decision = await extension.confirmLogoutWithUncommittedChanges(
      3,
      'DataCurator on gs64stone (localhost)',
      undefined,
      commit,
    );

    expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
    expect(decision).toBe('proceed');
  });

  // Outside a transaction a session can still HOLD uncommitted work: GemStone
  // allows the write and `System needsCommit` reports it — it is
  // `commitTransaction` that raises 2030. So the warning still has to fire, or
  // logging out of a manualBegin session discards that work without a word. What
  // goes away is "Commit & Logout", the one button that could only fail there.
  it('still warns a session that is not in a transaction, minus the commit button', async () => {
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(
      'Logout Anyway' as unknown as vscode.MessageItem,
    );
    const commit = vi.fn();

    const decision = await extension.confirmLogoutWithUncommittedChanges(
      3,
      'DataCurator on gs64stone (localhost)',
      true,
      commit,
      false,
    );

    expect(decision).toBe('proceed');
    expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
    const [title, options, ...buttons] = vi.mocked(vscode.window.showWarningMessage).mock.calls[0];
    expect(title).toContain('has uncommitted changes');
    expect(buttons).toEqual(['Logout Anyway']);
    expect(options.detail).toContain('cannot be committed');
    expect(commit).not.toHaveBeenCalled();
  });

  it('offers Commit & Logout to a session that is in a transaction', async () => {
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(
      'Commit & Logout' as unknown as vscode.MessageItem,
    );
    const commit = vi.fn(() => ({ success: true, err: { number: 0, message: '' } }));

    const decision = await extension.confirmLogoutWithUncommittedChanges(
      3,
      'DataCurator on gs64stone (localhost)',
      true,
      commit,
      true,
    );

    expect(decision).toBe('proceed');
    expect(commit).toHaveBeenCalledWith(3);
    const buttons = vi.mocked(vscode.window.showWarningMessage).mock.calls[0].slice(2);
    expect(buttons).toEqual(['Commit & Logout', 'Logout Anyway']);
  });

  it('logs out without committing when the user picks Logout Anyway', async () => {
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(
      'Logout Anyway' as unknown as vscode.MessageItem,
    );
    const commit = vi.fn();

    const decision = await extension.confirmLogoutWithUncommittedChanges(
      3,
      'DataCurator on gs64stone (localhost)',
      true,
      commit,
      true,
    );

    expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
    expect(decision).toBe('proceed');
    // The whole point of the other button: this one must not commit.
    expect(commit).not.toHaveBeenCalled();
  });

  it('keeps the commit button when the transaction state could not be read', async () => {
    // canCommit's rule: an unread state keeps the button.
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(
      'Logout Anyway' as unknown as vscode.MessageItem,
    );

    const decision = await extension.confirmLogoutWithUncommittedChanges(
      3,
      'DataCurator on gs64stone (localhost)',
      true,
      vi.fn(),
      undefined,
    );

    expect(vscode.window.showWarningMessage).toHaveBeenCalledTimes(1);
    expect(vi.mocked(vscode.window.showWarningMessage).mock.calls[0].slice(2)).toEqual([
      'Commit & Logout',
      'Logout Anyway',
    ]);
    expect(decision).toBe('proceed');
  });
});

describe('transactionModeSwitchDetail', () => {
  // Switching modes aborts, every time — GemStone does it as part of switching
  // and there is no asking it not to — so the dialog always says so, and then
  // says what the abort would actually cost.
  it('always names the abort, whatever the session is holding', () => {
    for (const needsCommit of [true, false, undefined]) {
      expect(extension.transactionModeSwitchDetail(needsCommit)).toContain(
        'aborts the current transaction',
      );
    }
  });

  it('names the uncommitted changes it would discard', () => {
    expect(extension.transactionModeSwitchDetail(true)).toContain(
      'discards this session’s uncommitted changes',
    );
  });

  it('warns about unsaved exported edits, which the post-switch refresh overwrites', () => {
    expect(extension.transactionModeSwitchDetail(false, { exportEdits: true, tabs: [] })).toContain(
      extension.UNSAVED_EXPORT_EDITS_WARNING,
    );
  });

  it('says an unsaved method tab keeps its text through the switch', () => {
    const detail = extension.transactionModeSwitchDetail(false, {
      exportEdits: false,
      tabs: ['Array>>at:'],
    });
    expect(detail).toContain('1 unsaved edit (Array>>at:) stays in its tab.');
    expect(detail).not.toContain('.gs');
  });

  it('says plainly when nothing is at stake, rather than warning about nothing', () => {
    expect(extension.transactionModeSwitchDetail(false)).toContain('nothing is lost');
  });

  it('warns anyway when the commit state could not be checked', () => {
    // A failed probe is not evidence that there is nothing to lose.
    expect(extension.transactionModeSwitchDetail(undefined)).toContain('could not be checked');
  });
});

describe('sessionActionConfirmation', () => {
  const LABEL = 'DataCurator on gs64stone (localhost)';

  // A session row, the Databases panel and the Explorer title bar all name the
  // session by where the click landed, so they only interrupt for a loss.
  it('puts up nothing when the caller named the session and nothing is at stake', () => {
    expect(
      extension.sessionActionConfirmation({
        action: 'Commit',
        sessionId: 3,
        sessionLabel: LABEL,
        warning: null,
        ask: false,
      }),
    ).toBeNull();
  });

  // The Command Palette invokes with no argument and acts in the current
  // session — which the palette does not show — so it says which one.
  it.each(['Commit', 'Abort'] as const)('asks which session a palette %s will act on', (action) => {
    expect(
      extension.sessionActionConfirmation({
        action,
        sessionId: 3,
        sessionLabel: LABEL,
        warning: null,
        ask: true,
      }),
    ).toEqual({
      message: `${action} session 3?`,
      detail: LABEL,
      confirmLabel: action,
    });
  });

  it('keeps the warning under the session it belongs to', () => {
    expect(
      extension.sessionActionConfirmation({
        action: 'Abort',
        sessionId: 7,
        sessionLabel: LABEL,
        warning: 'This discards this session’s uncommitted changes.',
        ask: true,
      }),
    ).toEqual({
      message: 'Abort session 7?',
      detail: `${LABEL}\n\nThis discards this session’s uncommitted changes.`,
      confirmLabel: 'Abort Anyway',
    });
  });

  // A row's Abort still warns, and still names the session while doing it.
  it('warns without being asked to, when the caller named the session', () => {
    const confirmation = extension.sessionActionConfirmation({
      action: 'Abort',
      sessionId: 7,
      sessionLabel: LABEL,
      warning: 'This discards this session’s uncommitted changes.',
      ask: false,
    });

    expect(confirmation?.message).toBe('Abort session 7?');
    expect(confirmation?.detail).toContain(LABEL);
    expect(confirmation?.confirmLabel).toBe('Abort Anyway');
  });
});

describe('abortConfirmMessage', () => {
  const none = { exportEdits: false, tabs: [] };
  const exportEdits = { exportEdits: true, tabs: [] };

  it('needs no confirmation when the transaction is clean and no editors are dirty', () => {
    expect(extension.abortConfirmMessage(false, none)).toBeNull();
  });

  it('warns about the transaction when there are uncommitted changes', () => {
    expect(extension.abortConfirmMessage(true, none)).toMatch(/uncommitted changes/);
  });

  it('warns that it cannot be sure when the commit state is unknown', () => {
    expect(extension.abortConfirmMessage(undefined, none)).toMatch(/could not be checked/);
  });

  it('warns that unsaved exported .gs files will be overwritten, even when the transaction is clean', () => {
    expect(extension.abortConfirmMessage(false, exportEdits)).toBe(
      extension.UNSAVED_EXPORT_EDITS_WARNING,
    );
  });

  it('names unsaved method tabs and says they keep their text, not that .gs files are overwritten', () => {
    expect(
      extension.abortConfirmMessage(false, {
        exportEdits: false,
        tabs: ['Array>>at:', 'Account comment'],
      }),
    ).toBe('2 unsaved edits (Array>>at:, Account comment) stay in their tabs.');
  });

  it('mentions every stake when the transaction is dirty and editors of both kinds are unsaved', () => {
    const message = extension.abortConfirmMessage(true, {
      exportEdits: true,
      tabs: ['Array>>at:'],
    });
    expect(message).toMatch(/uncommitted changes/);
    expect(message).toContain('1 unsaved edit (Array>>at:) stays in its tab.');
    expect(message).toContain(extension.UNSAVED_EXPORT_EDITS_WARNING);
  });
});

describe('what the question before a Commit says about unsaved editors', () => {
  it('asks nothing when no editor is unsaved', () => {
    expect(extension.commitUnsavedWarning({ exportEdits: false, tabs: [] })).toBeNull();
  });

  it('names unsaved method tabs and says the commit leaves them out', () => {
    expect(extension.commitUnsavedWarning({ exportEdits: false, tabs: ['Array>>at:'] })).toBe(
      '1 unsaved edit (Array>>at:) won’t be committed.',
    );
  });

  it('warns only about exported .gs files when no method tab is unsaved', () => {
    expect(extension.commitUnsavedWarning({ exportEdits: true, tabs: [] })).toBe(
      extension.UNSAVED_EXPORT_EDITS_WARNING,
    );
  });

  it('keeps the .gs warning for unsaved exported files, which the refresh after it overwrites', () => {
    expect(extension.commitUnsavedWarning({ exportEdits: true, tabs: ['Array>>at:'] })).toBe(
      `1 unsaved edit (Array>>at:) won’t be committed.\n${extension.UNSAVED_EXPORT_EDITS_WARNING}`,
    );
  });
});

describe("the Commit question names only the committing session's unsaved tabs", () => {
  const session = (id: number) =>
    fakeActiveSession({ id, login: { ...DEFAULT_LOGIN, label: 'Test' } });
  const dirtyTab = (sessionId: number, selector: string) =>
    ({
      uri: vscode.Uri.parse(`gemstone://${sessionId}/Globals/Array/instance/accessing/${selector}`),
      isDirty: true,
      getText: () => '',
    }) as unknown as vscode.TextDocument;
  const documents = [dirtyTab(1, 'at%3A'), dirtyTab(2, 'size')];

  it("asks about session 1's unsaved tab, not session 2's, and not about .gs files", () => {
    const one = session(1);
    const exportEdits = vi.fn(() => false);
    const unsaved = extension.unsavedWorkOn(one, exportEdits, documents);

    const confirmation = extension.commitConfirmation(one, unsaved, false);

    expect(exportEdits).toHaveBeenCalledWith(one);
    expect(confirmation?.detail).toContain('1 unsaved edit (Array>>at:) won’t be committed.');
    expect(confirmation?.detail).not.toContain('size');
    expect(confirmation?.detail).not.toContain('.gs');
    expect(confirmation?.confirmLabel).toBe('Commit Anyway');
  });

  it('commits without asking when only another session has unsaved tabs', () => {
    const unsaved = extension.unsavedWorkOn(session(3), () => false, documents);

    expect(extension.commitConfirmation(session(3), unsaved, false)).toBeNull();
  });
});

describe('withLoginGuard', () => {
  const item = { login: DEFAULT_LOGIN } as unknown as GemStoneLoginItem;

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  }

  it('ignores a repeat connect for the same target while one is in flight', async () => {
    const guard = new InFlightGuard();
    const inFlight = deferred<void>();
    const handler = vi.fn(() => inFlight.promise);
    const guarded = extension.withLoginGuard(guard, handler);

    const firstRun = guarded(item);
    await guarded(item);
    inFlight.resolve();
    await firstRun;

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('connects again for a fresh click once the previous attempt settles', async () => {
    const guard = new InFlightGuard();
    const handler = vi.fn(async () => {});
    const guarded = extension.withLoginGuard(guard, handler);

    await guarded(item);
    await guarded(item);

    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('connects concurrently to two different targets', async () => {
    const guard = new InFlightGuard();
    const handler = vi.fn(async () => {});
    const guarded = extension.withLoginGuard(guard, handler);
    const otherStone = {
      login: { ...DEFAULT_LOGIN, stone: 'otherstone' },
    } as unknown as GemStoneLoginItem;

    await Promise.all([guarded(item), guarded(otherStone)]);

    expect(handler).toHaveBeenCalledTimes(2);
  });
});

describe('maybeOpenGettingStarted', () => {
  const SEEN_KEY = 'gemstone.hasSeenGettingStarted';

  function fakeContext(alreadySeen?: boolean) {
    const store = new Map<string, unknown>();
    if (alreadySeen !== undefined) store.set(SEEN_KEY, alreadySeen);
    const context = {
      globalState: {
        get: (key: string) => store.get(key),
        update: (key: string, value: unknown) => {
          if (value === undefined) store.delete(key);
          else store.set(key, value);
          return Promise.resolve();
        },
      },
    } as unknown as vscode.ExtensionContext;
    return { context, store };
  }

  const walkthroughOpenings = () =>
    vi
      .mocked(vscode.commands.executeCommand)
      .mock.calls.filter((c) => c[0] === 'workbench.action.openWalkthrough');

  beforeEach(() => {
    vi.mocked(vscode.commands.executeCommand).mockReset();
  });

  it('opens the walkthrough on the first activation', () => {
    const { context, store } = fakeContext();

    extension.maybeOpenGettingStarted(context);

    expect(walkthroughOpenings()).toHaveLength(1);
    expect(store.get(SEEN_KEY)).toBe(true);
  });

  it('stays out of the way once it has already been shown', () => {
    const { context } = fakeContext(true);

    extension.maybeOpenGettingStarted(context);

    expect(walkthroughOpenings()).toHaveLength(0);
  });

  it('opens only once per machine, however many times it is called', () => {
    const { context } = fakeContext();

    extension.maybeOpenGettingStarted(context);
    extension.maybeOpenGettingStarted(context);
    extension.maybeOpenGettingStarted(context);

    expect(walkthroughOpenings()).toHaveLength(1);
  });
});

describe('Refresh Browser', () => {
  function caches(session = fakeActiveSession({ id: 1 })) {
    return {
      symbolProvider: { invalidateCache: vi.fn() },
      completionProvider: { invalidateCache: vi.fn() },
      exportManager: { refreshSession: vi.fn(async () => {}) },
      sessionManager: { getSelectedSession: vi.fn(() => session) },
    };
  }

  it('drops the symbols and completions read from the stone', async () => {
    const deps = caches();

    await extension.dropStoneCaches(deps);

    expect(deps.symbolProvider.invalidateCache).toHaveBeenCalledTimes(1);
    expect(deps.completionProvider.invalidateCache).toHaveBeenCalledTimes(1);
  });

  it('announces that methods changed, so senders and implementors are counted again', async () => {
    const listener = vi.fn();
    const subscription = onDidChangeMethods(listener);

    await extension.dropStoneCaches(caches());
    subscription.dispose();

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("refreshes the selected session's exported files", async () => {
    const session = fakeActiveSession({ id: 1 });
    const deps = caches(session);

    await extension.dropStoneCaches(deps);

    expect(deps.exportManager.refreshSession).toHaveBeenCalledWith(session);
  });

  it('refreshes no exported files with no session selected', async () => {
    const deps = caches();
    deps.sessionManager.getSelectedSession.mockReturnValue(undefined as never);

    await extension.dropStoneCaches(deps);

    expect(deps.exportManager.refreshSession).not.toHaveBeenCalled();
  });
});

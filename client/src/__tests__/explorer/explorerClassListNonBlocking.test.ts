/**
 * Every place the Explorer needs the class list, or one class by name, asks for it without
 * blocking VS Code, and a busy session or a Cancel ends the step without a second message.
 *
 * The blocking whole-list read throws here, so a test that reaches it fails outright rather than
 * passing on a mock that happened to answer.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', async () => ({
  ...(await import('./nonBlockingClassReads.js')).nonBlockingClassSelectionReads(),
  BrowserQueryError: class extends Error {},
  quietly: <T>(query: () => T): T => query(),
  isBusyRefusal: (e: unknown) => e instanceof Error && e.message === 'busy',
  isQuietEnding: (e: unknown) =>
    (e instanceof Error && e.message === 'busy') ||
    (e instanceof Error && e.name === 'NbCancelledError'),
  getAllClassNames: vi.fn(() => {
    throw new Error('the blocking class list was read');
  }),
  getAllClassNamesAsync: vi.fn(),
  getClassNameEntriesForAsync: vi.fn(),
  getDictionaryNamesAsync: vi.fn(),
  canClassBeWritten: vi.fn(() => false),
  getClassesWithCategory: vi.fn(() => []),
  getDictionaryListingAsync: vi.fn(),
  getClassEnvironments: vi.fn(() => []),
  getDictionaryNames: vi.fn(() => ['UserGlobals', 'Legacy']),
  getClassHierarchy: vi.fn(() => []),
  getClassDescendantNames: vi.fn(() => []),
  getMethodInstVarAccess: vi.fn(() => []),
  isKernelClass: vi.fn(() => false),
}));
vi.mock('../../gciLog', () => ({
  logInfo: vi.fn(),
  logWarning: vi.fn(),
  logError: vi.fn(),
  getGciLog: vi.fn(() => ({ show: vi.fn(), appendLine: vi.fn() })),
  _resetGciLogForTests: vi.fn(),
}));
vi.mock('../../grailStubGenerator', () => ({ generateAndSaveGrailStub: vi.fn() }));

import * as vscode from 'vscode';
import { __resetConfig } from '../../__mocks__/vscode';
import { ExplorerController, HierarchyItem } from '../../gemstoneExplorer';
import {
  canClassBeWritten,
  getAllClassNamesAsync,
  getClassesWithCategory,
  getClassEnvironments,
  getClassNameEntriesForAsync,
  getDictionaryListingAsync,
  getDictionaryNamesAsync,
} from '../../browserQueries';
import { generateAndSaveGrailStub } from '../../grailStubGenerator';
import { NbCancelledError } from '../../nbRunner';
import type { SessionManager, ActiveSession } from '../../sessionManager';

const SESSION_ID = 7;
const BUSY = new Error('busy');

const ACCOUNT_IN_USER_GLOBALS = { className: 'Account', dictName: 'UserGlobals', dictIndex: 1 };
const CLASSES = [
  ACCOUNT_IN_USER_GLOBALS,
  { className: 'Ledger', dictName: 'UserGlobals', dictIndex: 1 },
  { className: 'Account', dictName: 'Legacy', dictIndex: 2 },
];

let selected: ActiveSession | undefined;

function makeController(): ExplorerController {
  const session = { id: SESSION_ID } as ActiveSession;
  selected = session;
  const sessionManager = {
    getSelectedSession: () => selected,
    getSession: (id: number) => (id === SESSION_ID ? session : undefined),
    resolveSession: () => Promise.resolve(session),
  } as unknown as SessionManager;
  const ctl = new ExplorerController(sessionManager);
  const view = () => ({
    reveal: vi.fn(async () => {}),
    selection: [],
    description: '',
    visible: true,
  });
  ctl.setViews({
    dict: view(),
    category: view(),
    klass: view(),
    hierarchy: view(),
    method: view(),
  } as never);
  return ctl;
}

/** A Hierarchy node the hierarchy query could not place in a dictionary. */
const unplacedNode = (className: string) => new HierarchyItem(className, '', 'ancestor', 0, false);

/** The gemstone:// URIs the run opened, in order. */
function openedUris(): string[] {
  return vi
    .mocked(vscode.workspace.openTextDocument)
    .mock.calls.map(([arg]) => String((arg as vscode.Uri)?.toString?.() ?? arg));
}

/** The last class picker a run created. */
function lastQuickPick() {
  return vi.mocked(vscode.window.createQuickPick).mock.results.at(-1)?.value as {
    items: vscode.QuickPickItem[];
    __hide(): void;
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetConfig();
  vi.mocked(getAllClassNamesAsync).mockResolvedValue(CLASSES);
  vi.mocked(getClassNameEntriesForAsync).mockImplementation(async (_s, name) =>
    CLASSES.filter((e) => e.className === name),
  );
  vi.mocked(getDictionaryNamesAsync).mockResolvedValue(['UserGlobals', 'Legacy']);
  vi.mocked(getClassesWithCategory).mockReturnValue([
    { className: 'Account', category: 'Finance', hasComment: false },
  ]);
  vi.mocked(getDictionaryListingAsync).mockImplementation(async (s, dict) => ({
    entries: getClassesWithCategory(s, dict),
    definedIvarCounts: new Map(),
    definedClassVarCounts: new Map(),
    classVersions: new Map(),
  }));
  vi.mocked(getClassEnvironments).mockReturnValue([
    { isMeta: false, envId: 0, category: 'accessing', selectors: ['balance'] },
  ]);
  vi.mocked(vscode.window.showQuickPick).mockReset();
});

describe('Find Class', () => {
  it('lands on a named class by asking the stone for that class alone', async () => {
    const ctl = makeController();

    await ctl.findClass('Account', SESSION_ID, 'Legacy');

    expect(getClassNameEntriesForAsync).toHaveBeenCalledWith(expect.anything(), 'Account');
    expect(getAllClassNamesAsync).not.toHaveBeenCalled();
    expect(ctl.state.dictName).toBe('Legacy');
    expect(ctl.state.className).toBe('Account');
  });

  it('reads every class name, without blocking VS Code, for a name that matches only by case', async () => {
    const ctl = makeController();

    await ctl.findClass('ledger', SESSION_ID);

    expect(getAllClassNamesAsync).toHaveBeenCalledTimes(1);
    expect(ctl.state.className).toBe('Ledger');
  });

  it('offers every class, without blocking VS Code, when no name is given', async () => {
    const ctl = makeController();

    await ctl.findClass(undefined, SESSION_ID);

    const offered = vi.mocked(vscode.window.showQuickPick).mock
      .calls[0][0] as vscode.QuickPickItem[];
    expect(offered.map((i) => i.label)).toEqual(['Account', 'Ledger', 'Account']);
  });

  it('falls back to every class name when looking up the named class fails', async () => {
    const ctl = makeController();
    vi.mocked(getClassNameEntriesForAsync).mockRejectedValue(new Error('lookup broke'));

    await ctl.findClass('Account', SESSION_ID);

    expect(getAllClassNamesAsync).toHaveBeenCalledTimes(1);
    expect(ctl.state.className).toBe('Account');
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it('reports the failure once when both the named lookup and the full list fail', async () => {
    const ctl = makeController();
    vi.mocked(getClassNameEntriesForAsync).mockRejectedValue(new Error('lookup broke'));
    vi.mocked(getAllClassNamesAsync).mockRejectedValue(new Error('stone gone'));

    await ctl.findClass('Account', SESSION_ID);

    expect(ctl.state.className).toBeUndefined();
    expect(vscode.window.showErrorMessage).toHaveBeenCalledTimes(1);
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      'Failed to load classes: stone gone',
    );
  });

  it('stays put with no second message when the session is busy', async () => {
    const ctl = makeController();
    vi.mocked(getClassNameEntriesForAsync).mockRejectedValue(BUSY);
    vi.mocked(getAllClassNamesAsync).mockRejectedValue(BUSY);

    await ctl.findClass('Account', SESSION_ID);
    await ctl.findClass(undefined, SESSION_ID);

    expect(ctl.state.className).toBeUndefined();
    expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it('stays put quietly when the user cancels the load', async () => {
    const ctl = makeController();
    vi.mocked(getAllClassNamesAsync).mockRejectedValue(new NbCancelledError());

    await ctl.findClass(undefined, SESSION_ID);

    expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it('says why when the class list fails to load', async () => {
    const ctl = makeController();
    vi.mocked(getAllClassNamesAsync).mockRejectedValue(new Error('stone gone'));

    await ctl.findClass(undefined, SESSION_ID);

    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      'Failed to load classes: stone gone',
    );
  });

  it('stays put when the user switched sessions while the class was looked up', async () => {
    const ctl = makeController();
    vi.mocked(getClassNameEntriesForAsync).mockImplementation(async (_s, name) => {
      selected = { id: SESSION_ID + 1 } as ActiveSession;
      return CLASSES.filter((e) => e.className === name);
    });

    await ctl.findClass('Account', SESSION_ID);

    expect(ctl.state.className).toBeUndefined();
  });
});

describe('Move Method to Class…', () => {
  const payload = {
    selector: 'balance',
    isMeta: false,
    category: 'accessing',
    className: 'Account',
    dictName: 'UserGlobals',
    dictIndex: 1,
  };

  it('offers every class but the one the method is in, without blocking VS Code', async () => {
    const ctl = makeController();
    vi.spyOn(ctl, 'dragPayloads').mockReturnValue([payload] as never);
    // This picker filters as the user types, which the shared mock's picker can't.
    const picker = vi.mocked(vscode.window.createQuickPick).getMockImplementation()!;
    vi.mocked(vscode.window.createQuickPick).mockImplementationOnce(() =>
      Object.assign(picker(), { onDidChangeValue: vi.fn() }),
    );

    const done = ctl.moveMethodsToClassPrompt([]);
    await vi.waitFor(() => expect(vscode.window.createQuickPick).toHaveBeenCalled());
    const offered = lastQuickPick().items.map((i) => `${i.label} ${i.description}`);
    lastQuickPick().__hide();
    await done;

    expect(offered).toEqual(['Account Legacy', 'Ledger UserGlobals']);
  });

  it('opens no picker and says nothing more when the session is busy', async () => {
    const ctl = makeController();
    vi.spyOn(ctl, 'dragPayloads').mockReturnValue([payload] as never);
    vi.mocked(getAllClassNamesAsync).mockRejectedValue(BUSY);

    await ctl.moveMethodsToClassPrompt([]);

    expect(vscode.window.createQuickPick).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });
});

describe('Generate Grail Stub with no class selected', () => {
  it('offers the class list without blocking VS Code', async () => {
    const ctl = makeController();

    await ctl.generateGrailStub();

    const offered = vi.mocked(vscode.window.showQuickPick).mock
      .calls[0][0] as vscode.QuickPickItem[];
    expect(offered.map((i) => `${i.label} ${i.description}`)).toEqual([
      'Account UserGlobals',
      'Ledger UserGlobals',
      'Account Legacy',
    ]);
  });

  it('opens no picker and never claims there are no classes when the session is busy', async () => {
    const ctl = makeController();
    vi.mocked(getAllClassNamesAsync).mockRejectedValue(BUSY);

    await ctl.generateGrailStub();

    expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
    expect(generateAndSaveGrailStub).not.toHaveBeenCalled();
  });
});

describe('finding one class by name', () => {
  it('lands an Undo on the class by asking the stone for that class alone', async () => {
    const ctl = makeController();

    await ctl.revealMethodByName('Account', 'balance', false, 'Legacy');

    expect(getClassNameEntriesForAsync).toHaveBeenCalledWith(expect.anything(), 'Account');
    expect(getAllClassNamesAsync).not.toHaveBeenCalled();
    expect(ctl.state.dictName).toBe('Legacy');
    expect(ctl.state.className).toBe('Account');
  });

  it('leaves an Undo landing where it was when the session is busy', async () => {
    const ctl = makeController();
    vi.mocked(getClassNameEntriesForAsync).mockRejectedValue(BUSY);

    await ctl.revealMethodByName('Account', 'balance', false);

    expect(ctl.state.className).toBeUndefined();
  });

  it('shows the Assistant its class by asking the stone for that class alone', async () => {
    const ctl = makeController();

    const answer = await ctl.showClassForAssistant('Account', 'Legacy');

    expect(answer).toBeUndefined();
    expect(getClassNameEntriesForAsync).toHaveBeenCalledWith(expect.anything(), 'Account');
    expect(getAllClassNamesAsync).not.toHaveBeenCalled();
    expect(ctl.state.dictName).toBe('Legacy');
  });

  it('tells the Assistant which dictionary does not hold the class', async () => {
    const ctl = makeController();

    expect(await ctl.showClassForAssistant('Ledger', 'Legacy')).toBe('No class Ledger in Legacy.');
    expect(await ctl.showClassForAssistant('Nope')).toBe('No class named Nope.');
  });

  it('leaves an Undo landing where it was when the user switched sessions during the lookup', async () => {
    const ctl = makeController();
    vi.mocked(getClassNameEntriesForAsync).mockImplementation(async (_s, name) => {
      selected = { id: SESSION_ID + 1 } as ActiveSession;
      return CLASSES.filter((e) => e.className === name);
    });

    await ctl.revealMethodByName('Account', 'balance', false);

    expect(ctl.state.className).toBeUndefined();
  });

  it('answers the Assistant in words, rather than failing, when the session is busy or stopped', async () => {
    const ctl = makeController();
    vi.mocked(getClassNameEntriesForAsync).mockRejectedValueOnce(BUSY);
    vi.mocked(getClassNameEntriesForAsync).mockRejectedValueOnce(new NbCancelledError());

    expect(await ctl.showClassForAssistant('Account')).toBe('busy');
    expect(await ctl.showClassForAssistant('Account')).toBe(new NbCancelledError().message);
    expect(ctl.state.className).toBeUndefined();
  });

  it('tells the Assistant, and shows nothing, when the session changed during the lookup', async () => {
    const ctl = makeController();
    vi.mocked(getClassNameEntriesForAsync).mockImplementation(async (_s, name) => {
      selected = { id: SESSION_ID + 1 } as ActiveSession;
      return CLASSES.filter((e) => e.className === name);
    });

    expect(await ctl.showClassForAssistant('Account')).toBe(
      'The selected GemStone session changed.',
    );
    expect(ctl.state.className).toBeUndefined();
  });
});

describe('a class command on a Hierarchy node', () => {
  it('opens the definition in the dictionary the node names, without blocking VS Code', async () => {
    const ctl = makeController();
    const node = new HierarchyItem('Account', 'Legacy', 'self', 0, false, undefined, 2);

    await ctl.openHierarchyDefinition(node);

    expect(getDictionaryNamesAsync).toHaveBeenCalled();
    expect(openedUris().some((u) => u.includes('/Legacy/Account/'))).toBe(true);
  });

  it('opens the comment of a node no dictionary was found for, looking the class up by name', async () => {
    const ctl = makeController();

    await ctl.openHierarchyComment(unplacedNode('Ledger'));

    expect(getClassNameEntriesForAsync).toHaveBeenCalledWith(
      expect.anything(),
      'Ledger',
      undefined,
    );
    expect(openedUris().some((u) => u.includes('/UserGlobals/Ledger/'))).toBe(true);
  });

  it("says it can't locate a class no dictionary binds", async () => {
    const ctl = makeController();

    await ctl.openHierarchyDefinition(unplacedNode('Nope'));

    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith("Can't locate class Nope.");
    expect(openedUris()).toEqual([]);
  });

  it('checks the class it found can be written before moving it to another dictionary', async () => {
    const ctl = makeController();

    await ctl.moveClassToDictionary(unplacedNode('Ledger'));

    expect(canClassBeWritten).toHaveBeenCalledWith(expect.anything(), 'Ledger', 1);
  });

  it('checks the class it found can be written before removing it', async () => {
    const ctl = makeController();

    await ctl.removeClass(unplacedNode('Ledger'));

    expect(canClassBeWritten).toHaveBeenCalledWith(expect.anything(), 'Ledger', 1);
  });

  it('opens nothing when the user switched sessions during the lookup', async () => {
    const ctl = makeController();
    vi.mocked(getClassNameEntriesForAsync).mockImplementation(async (_s, name) => {
      selected = { id: SESSION_ID + 1 } as ActiveSession;
      return CLASSES.filter((e) => e.className === name);
    });

    await ctl.openHierarchyDefinition(unplacedNode('Ledger'));

    expect(openedUris()).toEqual([]);
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
  });

  it('ends a class command quietly when the user cancels the lookup', async () => {
    const ctl = makeController();
    vi.mocked(getClassNameEntriesForAsync).mockRejectedValue(new NbCancelledError());

    await ctl.moveClassToDictionary(unplacedNode('Ledger'));
    await ctl.moveClassToCategory(unplacedNode('Ledger'));
    await ctl.removeClass(unplacedNode('Ledger'));
    await ctl.openHierarchyComment(unplacedNode('Ledger'));
    await ctl.generateGrailStub(unplacedNode('Ledger'));

    expect(canClassBeWritten).not.toHaveBeenCalled();
    expect(generateAndSaveGrailStub).not.toHaveBeenCalled();
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it('ends a class command quietly when the session is busy', async () => {
    const ctl = makeController();
    vi.mocked(getClassNameEntriesForAsync).mockRejectedValue(BUSY);

    await ctl.removeClass(unplacedNode('Ledger'));

    expect(canClassBeWritten).not.toHaveBeenCalled();
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
  });

  it('generates a Grail stub for the class it found', async () => {
    const ctl = makeController();

    await ctl.generateGrailStub(unplacedNode('Ledger'));

    expect(generateAndSaveGrailStub).toHaveBeenCalledWith(
      expect.anything(),
      'Ledger',
      'UserGlobals',
      1,
    );
  });
});

describe('a class compiled into another dictionary', () => {
  function onUserGlobals() {
    const ctl = makeController();
    ctl.state.dictName = 'UserGlobals';
    ctl.state.dictIndex = 1;
    vi.mocked(getClassesWithCategory).mockReturnValue([]);
    return ctl;
  }

  it('does not jump there when the user switched sessions before the lookup answered', async () => {
    const ctl = onUserGlobals();
    let answer!: (names: string[]) => void;
    vi.mocked(getDictionaryNamesAsync).mockReturnValue(
      new Promise<string[]>((resolve) => (answer = resolve)),
    );
    const reveal = vi.spyOn(ctl as unknown as { revealClass: () => void }, 'revealClass');
    const titles = vi.spyOn(ctl as unknown as { syncTitles: () => void }, 'syncTitles');

    void ctl.onExternalClassCompiled(SESSION_ID, 'Account', 'Legacy', 2);
    await vi.waitFor(() => expect(getDictionaryNamesAsync).toHaveBeenCalled());
    titles.mockClear();
    const otherSession = { id: SESSION_ID + 1 } as ActiveSession;
    // The jump looks at the selected session once the lookup answers; record when it does.
    const looked = vi.spyOn(ctl, 'session').mockReturnValue(otherSession);
    answer(['UserGlobals', 'Legacy']);

    await vi.waitFor(() => expect(looked).toHaveBeenCalled());
    expect(reveal).not.toHaveBeenCalled();
    expect(titles).not.toHaveBeenCalled();
  });

  it('does not pull the panes away from a class the user clicked while the lookup ran', async () => {
    const ctl = onUserGlobals();
    let answer!: (names: string[]) => void;
    vi.mocked(getDictionaryNamesAsync).mockReturnValue(
      new Promise<string[]>((resolve) => (answer = resolve)),
    );
    const reveal = vi.spyOn(ctl as unknown as { revealClass: () => void }, 'revealClass');
    const looked = vi.spyOn(ctl, 'session');

    void ctl.onExternalClassCompiled(SESSION_ID, 'Account', 'Legacy', 2);
    await vi.waitFor(() => expect(getDictionaryNamesAsync).toHaveBeenCalled());
    ctl.state.className = 'Ledger'; // the user's click
    looked.mockClear();
    answer(['UserGlobals', 'Legacy']);

    await vi.waitFor(() => expect(looked).toHaveBeenCalled());
    expect(reveal).not.toHaveBeenCalled();
    expect(ctl.state.className).toBe('Ledger');
  });

  it('stays on the current dictionary, without an error, when the lookup is refused', async () => {
    const ctl = onUserGlobals();
    vi.mocked(getDictionaryNamesAsync).mockRejectedValue(BUSY);
    const reveal = vi.spyOn(ctl as unknown as { revealClass: () => void }, 'revealClass');
    const titles = vi.spyOn(ctl as unknown as { syncTitles: () => void }, 'syncTitles');

    void ctl.onExternalClassCompiled(SESSION_ID, 'Account', 'Legacy', 2);

    await vi.waitFor(() => expect(titles).toHaveBeenCalled());
    expect(reveal).not.toHaveBeenCalled();
    expect(ctl.state.dictName).toBe('UserGlobals');
  });
});

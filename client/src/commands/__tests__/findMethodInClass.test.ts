import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
// The class list is a non-blocking query, which the fake GCI below doesn't run; it answers
// classListPayload through the real parser.
vi.mock('../../browserQueries', async (orig) => {
  const { getAllClassNamesAsync } = await import('../../queries/getAllClassNames.js');
  return {
    ...(await orig()),
    getAllClassNamesAsync: vi.fn(() => getAllClassNamesAsync(async () => classListPayload)),
  };
});

import * as vscode from 'vscode';
import * as queries from '../../browserQueries';
import { NbCancelledError } from '../../nbRunner';
import { ActiveSession, SessionManager } from '../../sessionManager';
import { GciError } from '../../gciLibrary';
import { ClassPickItem } from '../classPicker';
import { SystemBrowser } from '../../systemBrowser';
import { findMethodInClass } from '../findMethodInClass';
import { fakeActiveSession } from '../../__tests__/fakeActiveSession';

const noErr: GciError = {
  number: 0,
  message: '',
  reason: '',
  context: 0n,
  category: 0n,
  exceptionObj: 0n,
  args: [],
  argCount: 0,
  fatal: 0,
};

// The class picker the command drives is a `createQuickPick` instance; the mock
// adds `__accept`/`__hide` (see `__mocks__/vscode.ts`) to fire its handlers.
type QuickPickHandle = vscode.QuickPick<ClassPickItem> & {
  __accept(): Promise<void>;
  __hide(): void;
};

const { classListPayload } = vi.hoisted(() => ({
  classListPayload: '1\tUserGlobals\tArray\n2\tGlobals\tString\n',
}));
const methodListPayload = '0\tprinting\tfoo\n1\taccessing\tbar\n';

function createMockSession(executeAndFetchString = vi.fn(() => '')): ActiveSession {
  const mockGci = {
    GciTsPerform: vi.fn(() => ({ result: 2000n, err: { ...noErr } })),
    GciTsNewString: vi.fn(() => ({ result: 3000n, err: { ...noErr } })),
    GciTsNewSymbol: vi.fn(() => ({ result: 4000n, err: { ...noErr } })),
    GciTsCompileMethod: vi.fn(() => ({ result: 5000n, err: { ...noErr } })),
    GciTsExecuteFetchBytes: vi.fn(() => ({ data: '', err: { ...noErr } })),
    GciTsPerformFetchBytes: vi.fn(() => ({ data: '', err: { ...noErr } })),
    executeAndFetchString,
    GciTsClearStack: vi.fn(),
  };

  return fakeActiveSession({
    id: 1,
    gci: mockGci,
    handle: {},
    login: { label: 'Test' },
    stoneVersion: '3.7.2',
  });
}

// The command loads the class list (mocked above), then the method list (via getMethodList),
// which goes through executeAndFetchString.
function createSequencedSession(methodPayload = methodListPayload): ActiveSession {
  return createMockSession(vi.fn(() => '').mockReturnValueOnce(methodPayload));
}

function lastQuickPick(): QuickPickHandle {
  const results = vi.mocked(vscode.window.createQuickPick).mock.results;
  return results[results.length - 1].value;
}

// Kicks off the command, waits for the class picker to appear, and hands back
// everything a test needs to drive and assert on it. The command can't simply be
// awaited here (that would deadlock: the test waiting on the command, the command
// parked on the class-pick promise waiting for an onDidAccept/onDidHide the test
// hasn't fired yet). So it's kicked off unawaited; vi.waitFor then polls until the
// command has advanced through its earlier awaits (resolveSession, the class list)
// and reached createQuickPick().show(). Polling — rather than a fixed flush tick —
// tolerates that chain spanning however many ticks. The test then inspects/fires
// the picker and finally awaits `done`.
async function openClassPicker(methodPayload = methodListPayload) {
  const session = createSequencedSession(methodPayload);
  const sessionManager = {
    resolveSession: vi.fn().mockResolvedValue(session),
  } as unknown as SessionManager;
  const done = findMethodInClass(sessionManager);
  await vi.waitFor(() => expect(vscode.window.createQuickPick).toHaveBeenCalled());
  return { session, qp: lastQuickPick(), done };
}

// Resolves the class picker by accepting a class, then lets the command finish.
// With no className, accepts whatever is pre-highlighted (the default); with
// one, selects that class from the list instead.
async function acceptClass(
  qp: QuickPickHandle,
  done: Promise<void>,
  className?: string,
): Promise<void> {
  qp.selectedItems = className
    ? qp.items.filter((i) => i.entry.className === className)
    : qp.activeItems;
  await qp.__accept();
  await done;
}

// Dismisses the class picker (Escape/cancel), then lets the command finish.
async function dismissPicker(qp: QuickPickHandle, done: Promise<void>): Promise<void> {
  qp.__hide();
  await done;
}

function expectNavigatedTo(sessionId: number, dictName: string, className: string): void {
  expect(SystemBrowser.navigateTo).toHaveBeenCalledWith(sessionId, {
    dictName,
    className,
    isMeta: false,
    selector: 'foo',
    category: 'printing',
    environmentId: 0,
  });
}

describe('findMethodInClass', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(SystemBrowser, 'navigateTo').mockReturnValue(true);
    vi.mocked(vscode.window.showQuickPick).mockResolvedValue({
      label: 'foo',
      description: 'printing',
      method: { isMeta: false, category: 'printing', selector: 'foo' },
    } as unknown as vscode.QuickPickItem);
  });

  it('opens no class picker, and loads no methods, when the user cancels the class list', async () => {
    vi.mocked(queries.getAllClassNamesAsync).mockRejectedValueOnce(new NbCancelledError());
    const session = createSequencedSession();

    await findMethodInClass({
      resolveSession: vi.fn().mockResolvedValue(session),
    } as unknown as SessionManager);

    expect(vscode.window.createQuickPick).not.toHaveBeenCalled();
    expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  describe('when a class is selected in the System Browser', () => {
    beforeEach(() => {
      vi.spyOn(SystemBrowser, 'getSelectedClassName').mockReturnValue({
        dictName: 'UserGlobals',
        className: 'Array',
        dictIndex: 1,
      });
    });

    it('still shows the class picker, with the selected class pre-highlighted', async () => {
      const { qp, done } = await openClassPicker();

      expect(vscode.window.createQuickPick).toHaveBeenCalled();
      expect(qp.activeItems).toHaveLength(1);
      expect(qp.activeItems[0].entry).toEqual({
        dictIndex: 1,
        dictName: 'UserGlobals',
        className: 'Array',
      });

      await dismissPicker(qp, done);
    });

    it('navigates using the pre-highlighted class when the default is accepted', async () => {
      const { session, qp, done } = await openClassPicker();

      await acceptClass(qp, done);

      expectNavigatedTo(session.id, 'UserGlobals', 'Array');
    });

    it('navigates using a different class when the user picks another item', async () => {
      const { session, qp, done } = await openClassPicker();

      await acceptClass(qp, done, 'String');

      expectNavigatedTo(session.id, 'Globals', 'String');
    });

    it('does not navigate when the class picker is dismissed', async () => {
      const { qp, done } = await openClassPicker();

      await dismissPicker(qp, done);

      expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
      expect(SystemBrowser.navigateTo).not.toHaveBeenCalled();
    });

    it('does not navigate when the method pick is cancelled', async () => {
      vi.mocked(vscode.window.showQuickPick).mockResolvedValue(undefined);
      const { qp, done } = await openClassPicker();

      await acceptClass(qp, done);

      expect(SystemBrowser.navigateTo).not.toHaveBeenCalled();
    });

    it('shows an informational message when the class has no methods', async () => {
      const { qp, done } = await openClassPicker('');

      await acceptClass(qp, done);

      expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
        'No methods found for Array.',
      );
      expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
    });
  });

  describe('method list order', () => {
    beforeEach(() => {
      vi.spyOn(SystemBrowser, 'getSelectedClassName').mockReturnValue(null);
    });

    it('lists instance-side methods by selector, then class-side methods by selector', async () => {
      // The stone answers category by category: instance side, then class side.
      const unsorted =
        '0\tprinting\tprintOn:\n0\taccessing\tname\n0\taccessing\tage\n' +
        '1\tinstance creation\tnew\n1\tdefaults\tdefaultName\n';
      const { qp, done } = await openClassPicker(unsorted);

      await acceptClass(qp, done, 'Array');

      const shown = vi.mocked(vscode.window.showQuickPick).mock
        .calls[0][0] as vscode.QuickPickItem[];
      expect(shown.map((i) => i.label)).toEqual([
        'age',
        'name',
        'printOn:',
        '(class) defaultName',
        '(class) new',
      ]);
    });

    it('keeps operators and _ methods together and orders numbers by value', async () => {
      const unsorted =
        '0\tarithmetic\t/\n0\tarithmetic\tabs\n0\ttesting\ttest10\n0\ttesting\ttest2\n' +
        '0\tarithmetic\t\\\\\n0\tprivate\t_bottomBit\n0\tcomparing\t~=\n';
      const { qp, done } = await openClassPicker(unsorted);

      await acceptClass(qp, done, 'Array');

      const shown = vi.mocked(vscode.window.showQuickPick).mock
        .calls[0][0] as vscode.QuickPickItem[];
      expect(shown.map((i) => i.label)).toEqual([
        '_bottomBit',
        '/',
        '\\\\',
        '~=',
        'abs',
        'test2',
        'test10',
      ]);
    });
  });

  describe('when no class is selected in the System Browser', () => {
    beforeEach(() => {
      vi.spyOn(SystemBrowser, 'getSelectedClassName').mockReturnValue(null);
    });

    it('shows the class picker with nothing pre-highlighted', async () => {
      const { qp, done } = await openClassPicker();

      expect(qp.activeItems).toHaveLength(0);

      await dismissPicker(qp, done);
    });

    it('navigates to the picked method using the class picked from the list', async () => {
      const { session, qp, done } = await openClassPicker();

      await acceptClass(qp, done, 'Array');

      expectNavigatedTo(session.id, 'UserGlobals', 'Array');
    });

    it('opens the method directly when no System Browser is open for the session', async () => {
      vi.mocked(SystemBrowser.navigateTo).mockReturnValue(false);
      const { qp, done } = await openClassPicker();

      await acceptClass(qp, done, 'Array');

      expect(vscode.commands.executeCommand).toHaveBeenCalledTimes(1);
      const [command, uri] = vi.mocked(vscode.commands.executeCommand).mock.calls[0];
      expect(command).toBe('gemstone.openDocument');
      expect(String(uri)).toContain('UserGlobals');
      expect(String(uri)).toContain('Array');
    });

    it('does not load methods when the class pick is cancelled', async () => {
      const { qp, done } = await openClassPicker();

      await dismissPicker(qp, done);

      expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
      expect(SystemBrowser.navigateTo).not.toHaveBeenCalled();
    });
  });
});

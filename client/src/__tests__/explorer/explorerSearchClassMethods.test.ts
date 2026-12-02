import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
// `printOn:` reads the `count` instance variable and `add:` does not, so a `reads:count` filter
// shows the first and hides the second.
vi.mock('../../browserQueries', () => ({
  getClassEnvironments: vi.fn(() => []),
  getMethodInstVarAccess: vi.fn(() => [
    { isMeta: false, selector: 'printOn:', reads: ['count'], writes: [] },
  ]),
}));

import { ClassItem, ExplorerController, MethodItem } from '../../gemstoneExplorer';
import { Uri, commands, window } from '../../__mocks__/vscode';
import type { SessionManager, ActiveSession } from '../../sessionManager';

/**
 * The 🔍 on the Methods pane searches the class it shows, in GemStone Search, and picking a result
 * there lands on a row the user can see.
 */

const SESSION = { id: 1 } as ActiveSession;

const info = (selector: string) => ({
  selector,
  category: 'misc',
  overrideBits: 0,
  sessionBit: 0,
});

function fakeView() {
  return {
    reveal: vi.fn(async (_item: unknown, _opts?: { focus?: boolean }) => {}),
    selection: [] as unknown[],
    description: '',
    visible: true,
  };
}

function controllerShowing(className: string | undefined) {
  const sessionManager = { getSelectedSession: () => SESSION } as unknown as SessionManager;
  const ctl = new ExplorerController(sessionManager);
  ctl.state.dictName = 'UserGlobals';
  ctl.state.dictIndex = 1;
  ctl.state.className = className;
  const klass = fakeView();
  const method = fakeView();
  ctl.setViews({
    dict: fakeView(),
    category: fakeView(),
    klass,
    hierarchy: fakeView(),
    method,
  } as never);
  vi.spyOn(ctl, 'selectorsFor').mockImplementation((isMeta: boolean) =>
    isMeta ? [info('new')] : [info('add:'), info('printOn:')],
  );
  return { ctl, klass, method };
}

const methodUri = (side: 'instance' | 'class', selector: string) =>
  Uri.parse(`gemstone://1/UserGlobals/Counter/${side}/misc/${encodeURIComponent(selector)}`);

const revealedSelector = (method: ReturnType<typeof fakeView>) =>
  (method.reveal.mock.calls.at(-1)?.[0] as MethodItem | undefined)?.info.selector;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the Methods pane's search button", () => {
  it('opens GemStone Search with the instance side of the class filled in', async () => {
    const { ctl } = controllerShowing('Counter');
    ctl.setMethodSide(false);

    await ctl.searchClassMethods();

    expect(commands.executeCommand).toHaveBeenCalledWith('gemstone.search', 'Counter>>');
  });

  it('opens GemStone Search with the class side filled in when the pane shows the class side', async () => {
    const { ctl } = controllerShowing('Counter');
    ctl.setMethodSide(true);

    await ctl.searchClassMethods();

    expect(commands.executeCommand).toHaveBeenCalledWith('gemstone.search', 'Counter class>>');
  });

  it('uses the class still highlighted in the Classes pane when the Explorer lost track of it', async () => {
    const { ctl, klass } = controllerShowing(undefined);
    klass.selection = [new ClassItem('Counter')];
    vi.spyOn(
      ctl as unknown as { selectedClassInTree: () => ClassItem },
      'selectedClassInTree',
    ).mockReturnValue(new ClassItem('Counter'));

    await ctl.searchClassMethods();

    expect(commands.executeCommand).toHaveBeenCalledWith('gemstone.search', 'Counter>>');
  });

  it('asks for a class, and opens nothing, when no class is selected', async () => {
    const { ctl } = controllerShowing(undefined);

    await ctl.searchClassMethods();

    expect(window.showWarningMessage).toHaveBeenCalledWith('Select a class first.');
    expect(commands.executeCommand).not.toHaveBeenCalledWith('gemstone.search', expect.anything());
  });
});

describe('picking a GemStone Search result for the class the Explorer shows', () => {
  it('clears a Methods filter that hides the method, so its row is shown', async () => {
    const { ctl, method } = controllerShowing('Counter');
    ctl.filterMethodsByIvar('reads', 'count', 'Counter');
    const uri = methodUri('instance', 'add:');
    ctl.markAttributedOpen(uri);

    await ctl.syncToEditor(uri);

    expect(ctl.getFilter('gemstoneExplorerMethods')).toBeUndefined();
    expect(revealedSelector(method)).toBe('add:');
  });

  it('keeps a Methods filter that already shows the method', async () => {
    const { ctl, method } = controllerShowing('Counter');
    ctl.filterMethodsByIvar('reads', 'count', 'Counter');
    const uri = methodUri('instance', 'printOn:');
    ctl.markAttributedOpen(uri);

    await ctl.syncToEditor(uri);

    expect(ctl.getFilter('gemstoneExplorerMethods')).toBe('reads:count');
    expect(revealedSelector(method)).toBe('printOn:');
  });

  it('switches to the class side and clears the instance-variable filter for a class-side method', async () => {
    const { ctl, method } = controllerShowing('Counter');
    ctl.filterMethodsByIvar('reads', 'count', 'Counter');
    const uri = methodUri('class', 'new');
    ctl.markAttributedOpen(uri);

    await ctl.syncToEditor(uri);

    expect(ctl.showClassMethods).toBe(true);
    expect(ctl.getFilter('gemstoneExplorerMethods')).toBeUndefined();
    expect(revealedSelector(method)).toBe('new');
  });

  it('switches to the instance side for an instance-side method', async () => {
    const { ctl, method } = controllerShowing('Counter');
    ctl.setMethodSide(true);
    const uri = methodUri('instance', 'add:');
    ctl.markAttributedOpen(uri);

    await ctl.syncToEditor(uri);

    expect(ctl.showClassMethods).toBe(false);
    expect(revealedSelector(method)).toBe('add:');
  });

  it('leaves the filter alone on a plain switch to an editor tab, which nobody asked to jump to', async () => {
    const { ctl } = controllerShowing('Counter');
    ctl.filterMethodsByIvar('reads', 'count', 'Counter');

    await ctl.syncToEditor(methodUri('instance', 'add:'));

    expect(ctl.getFilter('gemstoneExplorerMethods')).toBe('reads:count');
  });
});

import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', () => ({}));

import * as vscode from '../../__mocks__/vscode';
import { ExplorerController, MethodItem, registerGemStoneExplorer } from '../../gemstoneExplorer';
import { MethodSourceLineItem } from '../../explorerSideBySide';
import type { SessionManager, ActiveSession } from '../../sessionManager';

/**
 * How the side-by-side views are wired up when the Explorer registers: which pane a click,
 * a keybinding or a title button reaches. The behaviour behind each is tested on the
 * controller (explorerClassMethodsPane / explorerClassMethodPreview); this pins the hookup,
 * which those tests can't see.
 */

type FakeView = {
  id: string;
  selection: unknown[];
  onSelection?: (e: { selection: unknown[] }) => void;
  onVisibility?: (e: { visible: boolean }) => void;
};

let views: Record<string, FakeView>;

function register(): void {
  views = {};
  vi.mocked(vscode.window.createTreeView).mockImplementation(((id: string) => {
    const view: FakeView = { id, selection: [] };
    views[id] = view;
    return {
      onDidChangeVisibility: (f: FakeView['onVisibility']) => void (view.onVisibility = f),
      onDidChangeSelection: (f: FakeView['onSelection']) => void (view.onSelection = f),
      onDidChangeCheckboxState: vi.fn(),
      onDidCollapseElement: vi.fn(),
      onDidExpandElement: vi.fn(),
      reveal: vi.fn(async () => {}),
      dispose: vi.fn(),
      get selection() {
        return view.selection;
      },
    };
  }) as never);
  const session = { id: 1 } as ActiveSession;
  registerGemStoneExplorer(
    {
      subscriptions: [],
      globalState: { get: vi.fn(), update: vi.fn(async () => {}), keys: () => [] },
      extensionPath: '/x',
    } as unknown as import('vscode').ExtensionContext,
    {
      getSelectedSession: () => session,
      resolveSession: () => Promise.resolve(session),
      onDidChangeSelection: vi.fn(() => ({ dispose: vi.fn() })),
      onDidRemoveSession: vi.fn(() => ({ dispose: vi.fn() })),
    } as unknown as SessionManager,
  );
}

function command(id: string): (...args: unknown[]) => unknown {
  const found = vi.mocked(vscode.commands.registerCommand).mock.calls.find((c) => c[0] === id);
  if (!found) throw new Error(`${id} is not registered`);
  return found[1] as (...args: unknown[]) => unknown;
}

const row = (isMeta: boolean, selector: string) =>
  new MethodItem(isMeta, { selector, category: 'c', overrideBits: 0, sessionBit: 0 }, 'c');

const proto = ExplorerController.prototype;

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.spyOn(proto, 'openClickedMethod').mockResolvedValue(true);
  register();
});

describe('the side-by-side views, as registered', () => {
  it.each([
    ['class', 'gemstoneExplorerClassMethods'],
    ['instance', 'gemstoneExplorerInstanceMethods'],
    [undefined, 'gemstoneExplorerMethods'],
  ])(
    'open the method selected in the focused pane to the side on Ctrl+Enter (%s)',
    (pane, viewId) => {
      for (const id of [
        'gemstoneExplorerMethods',
        'gemstoneExplorerInstanceMethods',
        'gemstoneExplorerClassMethods',
      ])
        views[id].selection = [row(id.includes('Class'), id)];

      command('gemstone.explorer.openSelectedMethodToSide')(pane);

      expect(proto.openClickedMethod).toHaveBeenCalledWith(views[viewId].selection[0], 'pin');
    },
  );

  it('open the method of a selected source line to the side on Ctrl+Enter', () => {
    const method = row(true, 'new');
    views.gemstoneExplorerClassMethods.selection = [new MethodSourceLineItem(method, 0, 'new')];

    command('gemstone.explorer.openSelectedMethodToSide')('class');

    expect(proto.openClickedMethod).toHaveBeenCalledWith(method, 'pin');
  });

  it.each(['gemstoneExplorerInstanceMethods', 'gemstoneExplorerClassMethods'])(
    'send a click on a method in %s through the same path as the Methods pane',
    (viewId) => {
      const clicked = row(viewId.includes('Class'), 'new');

      views[viewId].onSelection!({ selection: [clicked] });

      expect(proto.openClickedMethod).toHaveBeenCalledWith(clicked);
    },
  );

  it.each([
    ['gemstoneExplorerInstanceMethods', 'instance'],
    ['gemstoneExplorerClassMethods', 'class'],
  ])('tell the controller when %s comes into view', (viewId, side) => {
    const seen = vi.spyOn(proto, 'onSidePaneVisibilityChanged');

    views[viewId].onVisibility!({ visible: true });

    expect(seen).toHaveBeenCalledWith(side, true);
  });

  it('send a click on a source line to the controller', () => {
    const clicks = vi.spyOn(proto, 'handleSourceLineClick').mockReturnValue();
    const line = new MethodSourceLineItem(row(true, 'new'), 0, 'new');

    command('gemstone.explorer.sourceLineClicked')(line);

    expect(clicks).toHaveBeenCalledWith(line);
  });

  it.each([
    ['gemstone.explorer.openMethodsSideBySide', 'setSideBySideOpen', [true]],
    ['gemstone.explorer.closeMethodsSideBySide', 'setSideBySideOpen', [false]],
    ['gemstone.explorer.toggleMethodsSideBySide', 'toggleSideBySide', []],
    ['gemstone.explorer.groupSideBySideByCategory', 'setSideBySideGrouped', [true]],
    ['gemstone.explorer.showSideBySideFlat', 'setSideBySideGrouped', [false]],
    ['gemstone.explorer.searchClassSideMethods', 'searchClassMethods', [true]],
    ['gemstone.explorer.searchInstanceSideMethods', 'searchClassMethods', [false]],
  ] as const)('run %s as %s', (id, method, args) => {
    const spy = vi.spyOn(proto, method).mockResolvedValue();

    void command(id)();

    expect(spy).toHaveBeenCalledWith(...args);
  });
});

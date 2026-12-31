import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../browserQueries', () => ({}));

import { Uri, commands, window, __resetConfig, __setConfig } from '../../__mocks__/vscode';
import {
  ExplorerController,
  MethodCategoryItem,
  MethodDragAndDrop,
  MethodItem,
} from '../../gemstoneExplorer';
import { ClassSideEditorDecorationProvider } from '../../classSideEditorDecoration';
import { explorerRowUri } from '../../activeEditorDecoration';
import type { SessionManager, ActiveSession } from '../../sessionManager';
import type { EnvCategoryLine } from '../../browserQueries';
import type * as vscode from 'vscode';

// A class with one instance-side and one class-side method. `stored` stands in for the
// window's globalState.
function makeController(stored = new Map<string, unknown>()): ExplorerController {
  const session = { id: 1 } as ActiveSession;
  const sessionManager = { getSelectedSession: () => session } as unknown as SessionManager;
  const memento = {
    get: (key: string) => stored.get(key),
    update: async (key: string, value: unknown) => void stored.set(key, value),
  } as unknown as vscode.Memento;
  const ctl = new ExplorerController(sessionManager, undefined, undefined, memento);
  ctl.state.dictName = 'UserGlobals';
  ctl.state.className = 'Demo';
  ctl.state.dictIndex = 1;
  (ctl as unknown as { envLines: EnvCategoryLine[] }).envLines = [
    { isMeta: false, envId: 0, category: 'accessing', selectors: ['at:'] },
    { isMeta: true, envId: 0, category: 'instance creation', selectors: ['new'] },
  ];
  return ctl;
}

async function openSideBySide(): Promise<ExplorerController> {
  const ctl = makeController();
  await ctl.setSideBySideOpen(true);
  return ctl;
}

function pane() {
  return {
    description: '',
    message: undefined as string | undefined,
    visible: true,
    reveal: vi.fn(async (_row: unknown, _opts?: unknown) => {}),
    selection: [] as unknown[],
  };
}

function attachViews(ctl: ExplorerController) {
  const views = {
    dict: pane(),
    category: pane(),
    klass: pane(),
    hierarchy: pane(),
    method: pane(),
    instanceMethod: pane(),
    classMethod: pane(),
  };
  ctl.setViews(views as never);
  return views;
}

const info = (selector: string, category: string) => ({
  selector,
  category,
  overrideBits: 0,
  sessionBit: 0,
});

const executeCommand = commands.executeCommand as ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  __resetConfig();
});

describe('the side-by-side method panes', () => {
  it('start closed, with no rows, in every new window', () => {
    const ctl = makeController();

    expect(ctl.sideBySideOpen).toBe(false);
    expect(ctl.instanceMethodProvider.getChildren()).toEqual([]);
    expect(ctl.classMethodProvider.getChildren()).toEqual([]);
  });

  it('show the instance side and the class side next to each other once opened', async () => {
    const ctl = await openSideBySide();

    const instance = ctl.instanceMethodProvider.getChildren() as MethodCategoryItem[];
    const klass = ctl.classMethodProvider.getChildren() as MethodCategoryItem[];

    expect(instance.map((c) => [c.isMeta, c.category])).toEqual([[false, 'accessing']]);
    expect(klass.map((c) => [c.isMeta, c.category])).toEqual([[true, 'instance creation']]);
  });

  it('bring their Panel tab to the front on every open, so they are easy to find', async () => {
    const ctl = await openSideBySide();
    executeCommand.mockClear();

    await ctl.setSideBySideOpen(true);

    expect(executeCommand).toHaveBeenCalledWith('gemstoneExplorerInstanceMethods.focus');
  });

  it('say whether they are open through the context key their views are shown by', async () => {
    const ctl = await openSideBySide();
    expect(executeCommand).toHaveBeenCalledWith('setContext', 'gemstone.explorer.sideBySide', true);

    await ctl.setSideBySideOpen(false);

    expect(executeCommand).toHaveBeenCalledWith(
      'setContext',
      'gemstone.explorer.sideBySide',
      false,
    );
    expect(ctl.classMethodProvider.getChildren()).toEqual([]);
  });

  it("give the Explorer's Methods pane back as they found it, side toggle included", async () => {
    const ctl = await openSideBySide();

    ctl.setMethodSide(true);
    await ctl.setSideBySideOpen(false);

    expect(ctl.showClassMethods).toBe(true);
    const cats = ctl.methodProvider.getChildren() as MethodCategoryItem[];
    expect(cats.map((c) => c.category)).toEqual(['instance creation']);
  });

  it('mark their rows to show their source when clicked, unlike the Methods pane rows', async () => {
    const ctl = await openSideBySide();

    const [category] = ctl.instanceMethodProvider.getChildren() as MethodCategoryItem[];
    const rows = ctl.instanceMethodProvider.getChildren(category) as MethodItem[];
    await ctl.setSideBySideOpen(false);
    const explorerRows = ctl.methodProvider.getChildren(category) as MethodItem[];

    expect(rows.map((r) => [r.info.selector, r.inSideBySidePane])).toEqual([['at:', true]]);
    expect(explorerRows.map((r) => r.inSideBySidePane)).toEqual([false]);
  });

  it('list methods flat when grouping by category is off', async () => {
    __setConfig('gemstone', 'explorer.groupMethodsByCategory', false);
    const ctl = await openSideBySide();

    const rows = ctl.classMethodProvider.getChildren() as MethodItem[];

    expect(rows.map((r) => [r.isMeta, r.info.selector, r.inSideBySidePane])).toEqual([
      [true, 'new', true],
    ]);
  });

  it("group by category on their own toggle, leaving the Methods pane's grouping alone", async () => {
    __setConfig('gemstone', 'explorer.groupMethodsByCategory', false);
    const ctl = await openSideBySide();

    await ctl.setSideBySideGrouped(true);

    const sideRows = ctl.classMethodProvider.getChildren() as MethodCategoryItem[];
    await ctl.setSideBySideOpen(false);
    const explorerRows = ctl.methodProvider.getChildren() as MethodItem[];
    expect(sideRows.map((r) => [r.constructor.name, r.category])).toEqual([
      ['MethodCategoryItem', 'instance creation'],
    ]);
    expect(explorerRows.map((r) => r.constructor.name)).toEqual(['MethodItem']);
    expect(executeCommand).toHaveBeenCalledWith(
      'setContext',
      'gemstone.explorer.sideBySideGrouped',
      true,
    );
  });

  it('remember their grouping in the next window', async () => {
    const stored = new Map<string, unknown>();
    const first = makeController(stored);
    await first.setSideBySideGrouped(false);

    const next = makeController(stored);

    expect(next.sideBySideGrouped()).toBe(false);
  });

  it("follow the Methods pane's grouping until their own is chosen", () => {
    __setConfig('gemstone', 'explorer.groupMethodsByCategory', false);

    expect(makeController().sideBySideGrouped()).toBe(false);
  });

  it('keep the Methods pane a link back for as long as they are open, whatever Panel tab shows', async () => {
    const ctl = await openSideBySide();

    expect(ctl.methodProvider.getChildren()).toEqual([]);
    // GemStone Search, say, takes the Panel: the lists are covered, not closed.
    ctl.onSidePaneVisibilityChanged('instance', false);
    ctl.onSidePaneVisibilityChanged('class', false);
    expect(ctl.methodProvider.getChildren()).toEqual([]);

    await ctl.setSideBySideOpen(false);
    expect(ctl.methodProvider.getChildren()).not.toEqual([]);
  });

  it('close from the pressed Methods pane button, and open from it otherwise', async () => {
    const ctl = await openSideBySide();

    await ctl.toggleSideBySide();
    expect(ctl.sideBySideOpen).toBe(false);

    await ctl.toggleSideBySide();
    expect(ctl.sideBySideOpen).toBe(true);
  });

  it.each([
    [true, 'classMethod', 'new', 'instance creation'],
    [false, 'instanceMethod', 'at:', 'accessing'],
  ] as const)(
    'select and expand the row a jump lands on in the list for its side (class side: %s)',
    async (isMeta, pane, selector, category) => {
      const ctl = await openSideBySide();
      const views = attachViews(ctl);
      const reveal = (
        ctl as unknown as {
          revealMethodRow(m: boolean, i: ReturnType<typeof info>): Promise<void>;
        }
      ).revealMethodRow.bind(ctl);

      await reveal(isMeta, info(selector, category));

      expect(views[pane].reveal).toHaveBeenCalledTimes(1);
      // Expanded, so the method's source shows under it.
      expect(views[pane].reveal).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ expand: true }),
      );
      expect(views.method.reveal).not.toHaveBeenCalled();
      expect(ctl.showClassMethods).toBe(false);
    },
  );

  it('build the jumped-to row the way the list groups it', async () => {
    __setConfig('gemstone', 'explorer.groupMethodsByCategory', false);
    const ctl = await openSideBySide();
    await ctl.setSideBySideGrouped(true);
    const views = attachViews(ctl);
    const reveal = (
      ctl as unknown as {
        revealMethodRow(m: boolean, i: ReturnType<typeof info>): Promise<void>;
      }
    ).revealMethodRow.bind(ctl);

    await reveal(true, info('new', 'instance creation'));

    const [row] = views.classMethod.reveal.mock.calls[0] as unknown as [MethodItem];
    expect(row.displayCategory).toBe('instance creation');
  });

  it('give each class its own rows, so a method expanded in one class starts collapsed in the next', async () => {
    const ctl = await openSideBySide();
    const newRow = () => {
      const [category] = ctl.classMethodProvider.getChildren() as MethodCategoryItem[];
      const rows = ctl.classMethodProvider.getChildren(category) as MethodItem[];
      return rows.find((r) => r.info.selector === 'new');
    };
    const inDemo = newRow();

    ctl.state.className = 'Other';
    const inOther = newRow();

    // VS Code keeps a row expanded by its id.
    expect(inOther?.id).toBeDefined();
    expect(inOther?.id).not.toBe(inDemo?.id);
  });

  it('reveal a jumped-to row, and a row coming back into view, with the id the list gave it', async () => {
    const ctl = await openSideBySide();
    const views = attachViews(ctl);
    const [category] = ctl.classMethodProvider.getChildren() as MethodCategoryItem[];
    const listed = (ctl.classMethodProvider.getChildren(category) as MethodItem[])[0];
    const reveal = (
      ctl as unknown as {
        revealMethodRow(m: boolean, i: ReturnType<typeof info>): Promise<void>;
      }
    ).revealMethodRow.bind(ctl);

    await reveal(true, info('new', 'instance creation'));
    ctl.onSidePaneVisibilityChanged('class', true);
    await vi.waitFor(() => expect(views.classMethod.reveal).toHaveBeenCalledTimes(2));

    for (const [row] of views.classMethod.reveal.mock.calls as unknown as [MethodItem][])
      expect(row.id).toBe(listed.id);
  });

  it('leave a jump to the Methods pane while they are closed', async () => {
    const ctl = makeController();
    const views = attachViews(ctl);
    const reveal = (
      ctl as unknown as {
        revealMethodRow(m: boolean, i: ReturnType<typeof info>): Promise<void>;
      }
    ).revealMethodRow.bind(ctl);

    await reveal(true, info('new', 'instance creation'));

    expect(views.method.reveal).toHaveBeenCalledTimes(1);
    expect(ctl.showClassMethods).toBe(true);
  });

  it('select the current method again in a list that comes back into view', async () => {
    const ctl = await openSideBySide();
    const views = attachViews(ctl);
    ctl.state.selectedSelector = 'new';
    ctl.state.selectedIsMeta = true;

    ctl.onSidePaneVisibilityChanged('class', true);
    ctl.onSidePaneVisibilityChanged('instance', true);

    await vi.waitFor(() => expect(views.classMethod.reveal).toHaveBeenCalledTimes(1));
    expect(views.instanceMethod.reveal).not.toHaveBeenCalled();
  });

  it('show a new method category in the list for its side, grouping the lists if they were flat', async () => {
    __setConfig('gemstone', 'explorer.groupMethodsByCategory', false);
    const ctl = await openSideBySide();
    await ctl.setSideBySideGrouped(false);
    const views = attachViews(ctl);
    vi.mocked(window.showInputBox).mockResolvedValue('converting');

    await ctl.newMethodCategory(true);

    expect(ctl.sideBySideGrouped()).toBe(true);
    expect(ctl.groupMethodsByCategory()).toBe(false);
    expect(window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining('side-by-side methods'),
    );
    const [category] = views.classMethod.reveal.mock.calls[0] as unknown as [MethodCategoryItem];
    expect(category).toEqual(expect.objectContaining({ isMeta: true, category: 'converting' }));
    expect(views.method.reveal).not.toHaveBeenCalled();
  });

  // VS Code still opens its find box in a list from the keyboard (Ctrl+F, or typing).
  it("close their find boxes too before a jump, so the row it lands on isn't hidden", async () => {
    const ctl = await openSideBySide();
    attachViews(ctl);
    executeCommand.mockClear();

    await ctl.closeMethodsFindBox();

    const run = executeCommand.mock.calls.map((c) => c[0] as string);
    expect(run).toEqual(
      expect.arrayContaining([
        'gemstoneExplorerInstanceMethods.focus',
        'gemstoneExplorerClassMethods.focus',
      ]),
    );
    expect(run.filter((c) => c === 'list.closeFind')).toHaveLength(3);
  });

  it('leave closed lists out of closing find boxes', async () => {
    const ctl = makeController();
    attachViews(ctl);

    await ctl.closeMethodsFindBox();

    const run = executeCommand.mock.calls.map((c) => c[0] as string);
    expect(run).not.toContain('gemstoneExplorerClassMethods.focus');
    expect(run.filter((c) => c === 'list.closeFind')).toHaveLength(1);
  });

  it.each([
    [true, 'Demo class>>'],
    [false, 'Demo>>'],
  ] as const)(
    "seed GemStone Search with each list's own side, whatever the Methods pane shows (class side: %s)",
    async (isMeta, seed) => {
      const ctl = await openSideBySide();
      ctl.setMethodSide(!isMeta);

      await ctl.searchClassMethods(isMeta);

      expect(executeCommand).toHaveBeenCalledWith('gemstone.search', seed);
    },
  );

  it('say whether a class is selected, once each time that changes, for their empty message', () => {
    const ctl = makeController();
    attachViews(ctl);
    const sent = () =>
      executeCommand.mock.calls.filter(
        (c) => c[0] === 'setContext' && c[1] === 'gemstone.explorer.hasClass',
      );
    expect(sent().map((c) => c[2])).toEqual([true]);

    attachViews(ctl);
    ctl.state.className = undefined;
    attachViews(ctl);

    expect(sent().map((c) => c[2])).toEqual([true, false]);
  });

  it('redraw whenever the Methods pane redraws', () => {
    const ctl = makeController();
    const instance = vi.fn();
    const klass = vi.fn();
    ctl.instanceMethodProvider.onDidChangeTreeData(instance);
    ctl.classMethodProvider.onDidChangeTreeData(klass);

    ctl.methodProvider.refresh();

    expect(instance).toHaveBeenCalledTimes(1);
    expect(klass).toHaveBeenCalledTimes(1);
  });

  it('refuse a drop from the other side, which would only recategorize the method', async () => {
    const ctl = await openSideBySide();
    const move = vi.spyOn(ctl, 'dragMoveToCategory').mockResolvedValue();
    ctl.setPendingMethodDrag([
      {
        selector: 'at:',
        isMeta: false,
        category: 'accessing',
        className: 'Demo',
        dictName: 'UserGlobals',
        dictIndex: 1,
      },
    ]);
    const transfer = { get: () => ({}) } as unknown as vscode.DataTransfer;

    await new MethodDragAndDrop(ctl).handleDrop(
      new MethodCategoryItem(true, 'instance creation', false),
      transfer,
    );

    expect(move).not.toHaveBeenCalled();
    expect(window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining('Move to Class/Instance Side'),
    );
  });

  it('still move a method between categories on its own side', async () => {
    const ctl = await openSideBySide();
    const move = vi.spyOn(ctl, 'dragMoveToCategory').mockResolvedValue();
    const payload = {
      selector: 'new',
      isMeta: true,
      category: 'instance creation',
      className: 'Demo',
      dictName: 'UserGlobals',
      dictIndex: 1,
    };
    ctl.setPendingMethodDrag([payload]);
    const transfer = { get: () => ({}) } as unknown as vscode.DataTransfer;

    await new MethodDragAndDrop(ctl).handleDrop(
      new MethodCategoryItem(true, 'examples', false),
      transfer,
    );

    expect(move).toHaveBeenCalledWith([payload], 'examples');
  });
});

describe('class-side methods are marked wherever they show', () => {
  it('draws a class-side row with the class-coloured method icon', () => {
    const klass = new MethodItem(true, info('new', 'instance creation'), 'instance creation');
    const instance = new MethodItem(false, info('at:', 'accessing'), 'accessing');

    const icon = (row: MethodItem) =>
      row.iconPath as unknown as { id: string; color?: { id: string } };

    expect(icon(klass)).toEqual(
      expect.objectContaining({ id: 'symbol-method', color: { id: 'symbolIcon.classForeground' } }),
    );
    expect(icon(instance).color).toBeUndefined();
  });

  const methodUri = (side: 'class' | 'instance', selector = 'new') =>
    Uri.from({
      scheme: 'gemstone',
      authority: '1',
      path: `/UserGlobals/Demo/${side}/instance creation/${selector}`,
    });

  it('badges a class-side method tab and names the method in full in its hover', () => {
    const decoration = new ClassSideEditorDecorationProvider().provideFileDecoration(
      methodUri('class'),
    );

    expect(decoration).toEqual(expect.objectContaining({ badge: 'C', tooltip: 'Demo class>>new' }));
  });

  it('leaves an instance-side method tab unmarked', () => {
    expect(
      new ClassSideEditorDecorationProvider().provideFileDecoration(methodUri('instance', 'at:')),
    ).toBeUndefined();
  });

  it('leaves the Explorer row alone, since its icon already shows the side', () => {
    expect(
      new ClassSideEditorDecorationProvider().provideFileDecoration(
        explorerRowUri(methodUri('class')),
      ),
    ).toBeUndefined();
  });

  it('badges a new class-side method template too', () => {
    const uri = Uri.from({
      scheme: 'gemstone',
      authority: '1',
      path: '/UserGlobals/Demo/class/instance creation/new-method',
    });

    expect(new ClassSideEditorDecorationProvider().provideFileDecoration(uri)?.badge).toBe('C');
  });

  it('ignores documents that are not GemStone methods', () => {
    expect(
      new ClassSideEditorDecorationProvider().provideFileDecoration(Uri.file('/tmp/class/x')),
    ).toBeUndefined();
  });
});

interface MenuEntry {
  command: string;
  when?: string;
  group?: string;
}
const pkg = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'package.json'), 'utf-8'),
) as {
  contributes: {
    menus: Record<string, MenuEntry[]>;
    views: Record<string, { id: string; when?: string; size?: number }[]>;
    viewsWelcome: { view: string; contents: string; when?: string }[];
    keybindings: { command: string; when?: string; args?: unknown }[];
  };
};
const titleCommands = (view: string) =>
  pkg.contributes.menus['view/title']
    .filter((m) =>
      (m.when ?? '')
        .split('&&')[0]
        .split('||')
        .some((clause) => clause.trim() === `view == ${view}`),
    )
    .map((m) => m.command);

describe('the side-by-side panes in the manifest', () => {
  it('offers every Methods-pane row action on the rows of both side-by-side panes', () => {
    const rowMenus = pkg.contributes.menus['view/item/context'].filter((m) =>
      (m.when ?? '').includes('view == gemstoneExplorerMethods'),
    );

    expect(rowMenus.length).toBeGreaterThan(0);
    for (const entry of rowMenus) {
      expect(entry.when, entry.command).toContain('view == gemstoneExplorerClassMethods');
      expect(entry.when, entry.command).toContain('view == gemstoneExplorerInstanceMethods');
    }
  });

  it('puts the instance list, class list and Source view side by side, shown only while open', () => {
    const [container, views] = Object.entries(pkg.contributes.views).find(([, vs]) =>
      vs.some((v) => v.id === 'gemstoneExplorerClassMethods'),
    )!;

    expect(container).not.toBe('gemstoneExplorer');
    expect(views.map((v) => v.id)).toEqual([
      'gemstoneExplorerInstanceMethods',
      'gemstoneExplorerClassMethods',
      'gemstoneClassMethodSource',
    ]);
    for (const view of views) {
      expect(view.when).toContain('gemstone.explorer.sideBySide');
      // Equal shares, so the views start out the same width.
      expect(view.size).toBe(1);
    }
  });

  it('puts instance-side New Method and New Method Category buttons on the Instance Methods title bar', () => {
    expect(titleCommands('gemstoneExplorerInstanceMethods')).toEqual(
      expect.arrayContaining([
        'gemstone.explorer.newInstanceMethod',
        'gemstone.explorer.newInstanceMethodCategory',
        'gemstone.explorer.searchInstanceSideMethods',
      ]),
    );
  });

  it('puts class-side New Method and New Method Category buttons on its title bar', () => {
    const buttons = titleCommands('gemstoneExplorerClassMethods');

    expect(buttons).toEqual(
      expect.arrayContaining([
        'gemstone.explorer.newClassMethod',
        'gemstone.explorer.newClassMethodCategory',
        'gemstone.explorer.searchClassSideMethods',
      ]),
    );
  });

  it.each(['gemstoneExplorerInstanceMethods', 'gemstoneExplorerClassMethods'])(
    'gives %s its own category toggle, not the Methods pane one',
    (view) => {
      const buttons = titleCommands(view);

      expect(buttons).toEqual(
        expect.arrayContaining([
          'gemstone.explorer.groupSideBySideByCategory',
          'gemstone.explorer.showSideBySideFlat',
        ]),
      );
      expect(buttons).not.toContain('gemstone.explorer.groupMethodsByCategory');
      expect(buttons).not.toContain('gemstone.explorer.showMethodsFlat');
    },
  );

  it.each([
    ['gemstoneExplorerInstanceMethods', 'This class has no instance methods.'],
    ['gemstoneExplorerClassMethods', 'This class has no class methods.'],
  ])('says why %s is empty: no methods on that side, or no class selected', (view, none) => {
    const welcome = pkg.contributes.viewsWelcome.filter((w) => w.view === view);

    expect(welcome).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ contents: none, when: 'gemstone.explorer.hasClass' }),
        expect.objectContaining({
          contents: 'Select a class to see its methods.',
          when: '!gemstone.explorer.hasClass',
        }),
      ]),
    );
  });

  it('leaves the Methods pane a link back while the lists are open', () => {
    const welcome = pkg.contributes.viewsWelcome.find((w) => w.view === 'gemstoneExplorerMethods');

    expect(welcome?.when).toBe('gemstone.explorer.sideBySide');
    expect(welcome?.contents).toContain('(command:gemstone.explorer.closeMethodsSideBySide)');
  });

  it.each(['gemstoneExplorerInstanceMethods', 'gemstoneExplorerClassMethods'])(
    "puts the Explorer's Refresh on %s, for methods an Execute It changed",
    (view) => {
      expect(titleCommands(view)).toContain('gemstone.explorer.refresh');
    },
  );

  it.each(['gemstoneExplorerInstanceMethods', 'gemstoneExplorerClassMethods'])(
    'leaves the Filter button off %s: a filter there hides methods whose source was read',
    (view) => {
      expect(titleCommands(view).filter((c) => c.endsWith('.filter'))).toEqual([]);
    },
  );

  it.each(['gemstoneExplorerInstanceMethods', 'gemstoneExplorerClassMethods'])(
    "keeps %s's title bar to its own buttons: closing is the Methods pane's, the Symbol Guide the Explorer's",
    (view) => {
      expect(titleCommands(view)).not.toContain('gemstone.explorer.closeMethodsSideBySide');
      expect(titleCommands(view)).not.toContain('gemstone.showSymbolGuide.explorer');
    },
  );

  it('keeps one button on the Methods pane title bar that opens them and, pressed, puts them back', () => {
    const entry = pkg.contributes.menus['view/title'].find(
      (m) => m.command === 'gemstone.explorer.toggleMethodsSideBySide',
    ) as MenuEntry & { toggled?: string };

    expect(entry?.when).toBe('view == gemstoneExplorerMethods');
    expect(entry?.toggled).toBe('gemstone.explorer.sideBySide');
  });

  it.each([
    'gemstoneExplorerMethods.filter',
    'gemstone.explorer.showClassMethods',
    'gemstone.explorer.showInstanceMethods',
    'gemstone.explorer.showMethodsFlat',
    'gemstone.explorer.groupMethodsByCategory',
    'gemstone.clearTestResults',
    'gemstone.explorer.newMethodCategory',
    'gemstone.explorer.newMethod',
    'gemstone.explorer.searchClassMethods',
  ])('hides %s on the Methods pane while it has no rows to act on', (command) => {
    const entry = pkg.contributes.menus['view/title'].find(
      (m) => m.command === command && (m.when ?? '').startsWith('view == gemstoneExplorerMethods'),
    );

    expect(entry?.when).toContain('!gemstone.explorer.sideBySide');
  });

  it.each([
    ['gemstoneExplorerClassMethods', 'class'],
    ['gemstoneExplorerInstanceMethods', 'instance'],
  ])('opens the method selected in %s to the side with Ctrl+Enter', (view, pane) => {
    const binding = pkg.contributes.keybindings.find(
      (k) =>
        k.command === 'gemstone.explorer.openSelectedMethodToSide' &&
        k.when === `focusedView == ${view}`,
    );

    expect(binding?.args).toBe(pane);
  });
});

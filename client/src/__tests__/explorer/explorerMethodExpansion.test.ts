import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
const methodSource = vi.fn<(...args: unknown[]) => Promise<string>>();
vi.mock('../../browserQueries', () => ({
  methodSource: (...a: unknown[]) => methodSource(...a),
  // The reload a save makes of the class's method list.
  getClassEnvironmentsAsync: async () => [
    { isMeta: true, envId: 0, category: 'instance creation', selectors: ['new', 'named:'] },
  ],
}));

import { TreeItemCollapsibleState, Uri } from '../../__mocks__/vscode';
import {
  ExplorerController,
  MethodItem,
  MethodSourceLineItem,
  SourceLineDecorationProvider,
} from '../../gemstoneExplorer';
import type { SessionManager, ActiveSession } from '../../sessionManager';
import type { EnvCategoryLine } from '../../browserQueries';

// With the side-by-side lists open, unless `open` is false.
function makeController(open = true) {
  const session = { id: 1, connection: {} } as unknown as ActiveSession;
  const sessionManager = { getSelectedSession: () => session } as unknown as SessionManager;
  const ctl = new ExplorerController(sessionManager);
  ctl.state.dictName = 'UserGlobals';
  ctl.state.className = 'Starship';
  ctl.state.dictIndex = 1;
  (ctl as unknown as { envLines: EnvCategoryLine[] }).envLines = [
    { isMeta: false, envId: 0, category: 'accessing', selectors: ['name'] },
    { isMeta: true, envId: 0, category: 'instance creation', selectors: ['new', 'named:'] },
  ];
  void ctl.setSideBySideOpen(open);
  const openMethod = vi.fn(async () => {});
  (ctl as unknown as { openMethod: typeof openMethod }).openMethod = openMethod;
  return { ctl, openMethod };
}

// A row of the side-by-side lists; `inExplorer` makes it a row of the Explorer's Methods pane.
const row = (
  isMeta: boolean,
  selector: string,
  category = 'instance creation',
  inExplorer = false,
) => {
  const item = new MethodItem(
    isMeta,
    { selector, category, overrideBits: 0, sessionBit: 0 },
    category,
  );
  item.inSideBySidePane = !inExplorer;
  return item;
};

const labels = (rows: MethodSourceLineItem[]) => rows.map((r) => r.label);

beforeEach(() => {
  vi.clearAllMocks();
  methodSource.mockReset();
});

describe('clicking a method in a side-by-side list', () => {
  it('expands it in place instead of opening an editor, and lists it in the trail', async () => {
    const { ctl, openMethod } = makeController();
    const record = vi.spyOn(ctl.history, 'record');

    await expect(ctl.openClickedMethod(row(true, 'new'))).resolves.toBe(true);

    expect(openMethod).not.toHaveBeenCalled();
    expect(ctl.state.selectedSelector).toBe('new');
    expect(ctl.state.selectedIsMeta).toBe(true);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ className: 'Starship', selector: 'new', isMeta: true }),
      expect.anything(),
    );
  });

  it('opens the method for editing on a double-click', async () => {
    const { ctl, openMethod } = makeController();

    await ctl.openClickedMethod(row(true, 'new'), 'keep');

    expect(openMethod).toHaveBeenCalledWith(expect.anything(), 'keep');
  });

  it("leaves a click in the Explorer's own Methods pane opening an editor", async () => {
    const { ctl, openMethod } = makeController();

    await ctl.openClickedMethod(row(false, 'name', 'accessing', true));

    expect(openMethod).toHaveBeenCalledTimes(1);
  });

  it('is not used while the side-by-side lists are closed', async () => {
    const { ctl, openMethod } = makeController(false);

    await ctl.openClickedMethod(row(true, 'new'));

    expect(openMethod).toHaveBeenCalledTimes(1);
  });
});

describe('an expanded method in a side-by-side list', () => {
  it('can be expanded, where a Methods pane row cannot', () => {
    const { ctl } = makeController();
    const [category] = ctl.classMethodProvider.getChildren();
    const [side] = ctl.classMethodProvider.getChildren(category as never) as MethodItem[];
    const closed = makeController(false).ctl;
    closed.setMethodSide(true);
    const [explorerCategory] = closed.methodProvider.getChildren();
    const [explorer] = closed.methodProvider.getChildren(explorerCategory as never) as MethodItem[];

    expect(side.collapsibleState).toBe(TreeItemCollapsibleState.Collapsed);
    expect(explorer.collapsibleState).toBe(TreeItemCollapsibleState.None);
  });

  it('shows its source a line a row, read from its own side', async () => {
    const { ctl } = makeController();
    methodSource.mockResolvedValue('new\n\t^super new initialize\n');

    const rows = await ctl.methodSourceLines(row(true, 'new'));

    expect(labels(rows)).toEqual(['│ new', '│     ^super new initialize', '│ ']);
    expect(methodSource.mock.calls[0].slice(1, 4)).toEqual(['Starship', true, 'new']);
  });

  it('reads its source once however often it is expanded', async () => {
    const { ctl } = makeController();
    methodSource.mockResolvedValue('new ^1');

    await ctl.methodSourceLines(row(true, 'new'));
    await ctl.methodSourceLines(row(true, 'new'));

    expect(methodSource).toHaveBeenCalledTimes(1);
  });

  it('reads its source again after a save, to show what was compiled', async () => {
    const { ctl } = makeController();
    methodSource.mockResolvedValueOnce('new ^1').mockResolvedValueOnce('new ^2');
    await ctl.methodSourceLines(row(true, 'new'));

    ctl.onExternalMethodCompiled(1, 'Starship', 'new');

    expect(labels(await ctl.methodSourceLines(row(true, 'new')))).toEqual(['│ new ^2']);
  });

  it('reads its source again on Refresh, since an Execute It may have changed it', async () => {
    const { ctl } = makeController();
    const forget = vi.spyOn(ctl, 'forgetSourceReads');
    (ctl as unknown as { sessionManager: unknown }).sessionManager = {
      getSelectedSession: () => undefined,
    };

    await ctl.refreshRetainingSelection();

    expect(forget).toHaveBeenCalledTimes(1);
  });

  it('shows the first lines of a long method and says how many more there are', async () => {
    const { ctl } = makeController();
    methodSource.mockResolvedValue(Array.from({ length: 205 }, (_, i) => `line ${i}`).join('\n'));

    const rows = await ctl.methodSourceLines(row(true, 'new'));

    expect(rows).toHaveLength(201);
    expect(rows.at(-1)?.label).toBe('… 5 more lines; double-click to open the method');
  });

  it('says why when its source could not be read, and tries again next time', async () => {
    const { ctl } = makeController();
    methodSource.mockRejectedValueOnce(new Error('the session is busy'));
    methodSource.mockResolvedValueOnce('new ^1');

    const failed = await ctl.methodSourceLines(row(true, 'new'));
    const retried = await ctl.methodSourceLines(row(true, 'new'));

    expect(labels(failed)).toEqual(['Could not read the source: the session is busy']);
    expect(labels(retried)).toEqual(['│ new ^1']);
  });

  it('says so when the method is gone from the class', async () => {
    const { ctl } = makeController();
    methodSource.mockResolvedValue('');

    expect(labels(await ctl.methodSourceLines(row(true, 'new')))).toEqual([
      'This method is no longer in the class.',
    ]);
  });

  it('is the parent of its source lines, so a line can be revealed', async () => {
    const { ctl } = makeController();
    methodSource.mockResolvedValue('new ^1');
    const method = row(true, 'new');

    const [line] = await ctl.methodSourceLines(method);

    expect(ctl.classMethodProvider.getParent(line)).toBe(method);
  });
});

describe('a source line', () => {
  it('reads as a quote of code: a bar down its left, and coloured as code', async () => {
    const { ctl } = makeController();
    methodSource.mockResolvedValue('new ^1');

    const [line] = await ctl.methodSourceLines(row(true, 'new'));
    const decoration = new SourceLineDecorationProvider().provideFileDecoration(line.resourceUri!);

    expect(line.label).toBe('│ new ^1');
    expect(decoration?.color).toEqual(expect.objectContaining({ id: 'textPreformat.foreground' }));
  });

  it('leaves a note about the source plain, without the bar or the colour', async () => {
    const { ctl } = makeController();
    methodSource.mockResolvedValue('');

    const [note] = await ctl.methodSourceLines(row(true, 'new'));

    expect(note.label).toBe('This method is no longer in the class.');
    expect(note.resourceUri).toBeUndefined();
  });

  it('colours nothing but source lines', () => {
    const provider = new SourceLineDecorationProvider();

    expect(
      provider.provideFileDecoration(Uri.parse('gemstone://1/UserGlobals/Starship/class/x/new')),
    ).toBeUndefined();
  });

  it('opens its method for editing on a double-click, and does nothing on one click', async () => {
    const { ctl, openMethod } = makeController();
    methodSource.mockResolvedValue('new ^1');
    const [line] = await ctl.methodSourceLines(row(true, 'new'));

    ctl.handleSourceLineClick(line);
    expect(openMethod).not.toHaveBeenCalled();
    ctl.handleSourceLineClick(line);

    expect(openMethod).toHaveBeenCalledWith(line.method, 'keep');
  });

  it('carries none of the method menus', async () => {
    const { ctl } = makeController();
    methodSource.mockResolvedValue('new ^1');

    const [line] = await ctl.methodSourceLines(row(true, 'new'));

    expect(line.contextValue).not.toMatch(/explorerMethod/);
  });
});

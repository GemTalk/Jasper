import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
const methodSource = vi.fn<(...args: unknown[]) => Promise<string>>();
vi.mock('../../browserQueries', () => ({
  methodSource: (...a: unknown[]) => methodSource(...a),
  // The reload a save makes of the class's method list.
  getClassEnvironmentsAsync: async () => [
    { isMeta: true, envId: 0, category: 'instance creation', selectors: ['new', 'named:'] },
  ],
}));

import { __resetConfig } from '../../__mocks__/vscode';
import { ExplorerController, MethodItem } from '../../gemstoneExplorer';
import {
  MethodPreviewViewProvider,
  renderMethodPreviewHtml,
  type MethodPreviewContent,
} from '../../explorerMethodPreview';
import type { SessionManager, ActiveSession } from '../../sessionManager';
import type { EnvCategoryLine } from '../../browserQueries';

// With the side-by-side panes open, unless `open` is false.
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
  const shown: MethodPreviewContent[] = [];
  const preview = { show: (c: MethodPreviewContent) => shown.push(c) };
  ctl.setMethodPreview(preview as unknown as MethodPreviewViewProvider);
  const openMethod = vi.fn(async () => {});
  (ctl as unknown as { openMethod: typeof openMethod }).openMethod = openMethod;
  return { ctl, shown, openMethod };
}

// A row of the side-by-side panes; `inExplorer` makes it a row of the Explorer's Methods pane.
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

beforeEach(() => {
  vi.clearAllMocks();
  __resetConfig();
  methodSource.mockReset();
});

describe('the Source view beside the side-by-side panes', () => {
  it('shows a clicked class method there instead of opening an editor', async () => {
    const { ctl, shown, openMethod } = makeController();
    methodSource.mockResolvedValue('new\n  ^super new initialize');

    const ok = await ctl.openClickedMethod(row(true, 'new'));

    expect(ok).toBe(true);
    expect(openMethod).not.toHaveBeenCalled();
    expect(shown.at(-1)).toEqual({
      kind: 'source',
      title: 'Starship class>>new',
      source: 'new\n  ^super new initialize',
    });
    expect(methodSource.mock.calls[0].slice(1, 4)).toEqual(['Starship', true, 'new']);
  });

  it('lists a previewed method in the Actions & Navigation trail, as opening it would', async () => {
    const { ctl } = makeController();
    const record = vi.spyOn(ctl.history, 'record');
    methodSource.mockResolvedValue('new ^1');

    await ctl.openClickedMethod(row(true, 'new'));

    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ className: 'Starship', selector: 'new', isMeta: true }),
      expect.anything(),
    );
  });

  it('leaves the trail alone when the source could not be read', async () => {
    const { ctl } = makeController();
    const record = vi.spyOn(ctl.history, 'record');
    methodSource.mockRejectedValue(new Error('busy'));

    await ctl.openClickedMethod(row(true, 'new'));

    expect(record).not.toHaveBeenCalled();
  });

  it('shows a method a jump lands on, such as a trail row, without adding to the trail', async () => {
    const { ctl, shown } = makeController();
    const record = vi.spyOn(ctl.history, 'record');
    methodSource.mockResolvedValue('defaultFuel ^1000');
    const reveal = (
      ctl as unknown as {
        revealMethodRow(m: boolean, i: ReturnType<typeof row>['info']): Promise<void>;
      }
    ).revealMethodRow.bind(ctl);

    await reveal(true, {
      selector: 'new',
      category: 'instance creation',
      overrideBits: 0,
      sessionBit: 0,
    });
    await vi.waitFor(() =>
      expect(shown.at(-1)).toEqual(
        expect.objectContaining({ kind: 'source', title: 'Starship class>>new' }),
      ),
    );

    // revealMethodRow records the jump once itself; the Source view adds nothing.
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('does not read a jumped-to method again while it is already shown', async () => {
    const { ctl } = makeController();
    methodSource.mockResolvedValue('new ^1');
    await ctl.openClickedMethod(row(true, 'new'));
    const reveal = (
      ctl as unknown as {
        revealMethodRow(m: boolean, i: ReturnType<typeof row>['info']): Promise<void>;
      }
    ).revealMethodRow.bind(ctl);

    await reveal(true, {
      selector: 'new',
      category: 'instance creation',
      overrideBits: 0,
      sessionBit: 0,
    });

    expect(methodSource).toHaveBeenCalledTimes(1);
  });

  it('reads the method on show again on Refresh, since an Execute It may have changed it', async () => {
    const { ctl, shown } = makeController();
    methodSource.mockResolvedValueOnce('new ^1').mockResolvedValueOnce('new ^2');
    await ctl.openClickedMethod(row(true, 'new'));
    const record = vi.spyOn(ctl.history, 'record');

    ctl.rereadPreview();

    await vi.waitFor(() =>
      expect(shown.at(-1)).toEqual(expect.objectContaining({ source: 'new ^2' })),
    );
    expect(record).not.toHaveBeenCalled();
  });

  it('opens the method for editing on a double-click', async () => {
    const { ctl, openMethod } = makeController();

    await ctl.openClickedMethod(row(true, 'new'), 'keep');

    expect(openMethod).toHaveBeenCalledWith(expect.anything(), 'keep');
    expect(methodSource).not.toHaveBeenCalled();
  });

  it('opens a double-click in the Source view itself for editing', async () => {
    const { ctl, openMethod } = makeController();
    methodSource.mockResolvedValue('new ^1');
    await ctl.openClickedMethod(row(true, 'new'));

    ctl.openPreviewedMethod();

    expect(openMethod).toHaveBeenCalledWith(
      expect.objectContaining({ info: expect.objectContaining({ selector: 'new' }) }),
      'keep',
    );
  });

  it('shows a clicked instance method there too, named without "class"', async () => {
    const { ctl, shown, openMethod } = makeController();
    methodSource.mockResolvedValue('name ^name');

    await ctl.openClickedMethod(row(false, 'name', 'accessing'));

    expect(openMethod).not.toHaveBeenCalled();
    expect(shown.at(-1)).toEqual(
      expect.objectContaining({ kind: 'source', title: 'Starship>>name' }),
    );
    expect(methodSource.mock.calls[0].slice(1, 4)).toEqual(['Starship', false, 'name']);
  });

  it("leaves a click in the Explorer's own Methods pane opening an editor", async () => {
    const { ctl, openMethod } = makeController();

    await ctl.openClickedMethod(row(false, 'name', 'accessing', true));

    expect(openMethod).toHaveBeenCalledTimes(1);
    expect(methodSource).not.toHaveBeenCalled();
  });

  it('is not used while the side-by-side panes are closed', async () => {
    const { ctl, openMethod } = makeController(false);

    await ctl.openClickedMethod(row(true, 'new'));

    expect(openMethod).toHaveBeenCalledTimes(1);
    expect(methodSource).not.toHaveBeenCalled();
  });

  it('ends on the method clicked last, however the reads finish', async () => {
    const { ctl, shown } = makeController();
    let finishFirst!: (s: string) => void;
    methodSource
      .mockImplementationOnce(() => new Promise((resolve) => (finishFirst = resolve)))
      .mockResolvedValueOnce('named: aString ^2');

    const first = ctl.openClickedMethod(row(true, 'new'));
    await ctl.openClickedMethod(row(true, 'named:'));
    finishFirst('new ^1');
    await first;

    expect(shown.at(-1)).toEqual(
      expect.objectContaining({ kind: 'source', title: 'Starship class>>named:' }),
    );
  });

  it('reads the source once when VS Code reports the click twice', async () => {
    const { ctl } = makeController();
    methodSource.mockResolvedValue('new ^1');

    await Promise.all([
      ctl.openClickedMethod(row(true, 'new')),
      ctl.openClickedMethod(row(true, 'new')),
    ]);

    expect(methodSource).toHaveBeenCalledTimes(1);
  });

  it('says so when the method is gone from the class', async () => {
    const { ctl, shown } = makeController();
    methodSource.mockResolvedValue('');

    await ctl.openClickedMethod(row(true, 'new'));

    expect(shown.at(-1)).toEqual(expect.objectContaining({ kind: 'problem' }));
  });

  it('goes blank when the Explorer moves to another class', async () => {
    const { ctl, shown, openMethod } = makeController();
    methodSource.mockResolvedValue('new ^1');
    await ctl.openClickedMethod(row(true, 'new'));

    ctl.state.className = 'Shuttle';
    ctl.methodProvider.refresh();
    ctl.openPreviewedMethod();

    expect(shown.at(-1)).toEqual({ kind: 'empty' });
    expect(openMethod).not.toHaveBeenCalled();
  });

  it('reads the method again after it is saved, adding nothing to the trail', async () => {
    const { ctl, shown } = makeController();
    methodSource.mockResolvedValueOnce('new ^1').mockResolvedValueOnce('new ^2');
    await ctl.openClickedMethod(row(true, 'new'));

    const record = vi.spyOn(ctl.history, 'record');

    ctl.onExternalMethodCompiled(1, 'Starship', 'new');
    await vi.waitFor(() => expect(methodSource).toHaveBeenCalledTimes(2));
    expect(record).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(shown.at(-1)).toEqual(expect.objectContaining({ source: 'new ^2' })),
    );
  });
});

describe('the Source view page', () => {
  it('shows the source as text, never as markup', () => {
    const html = renderMethodPreviewHtml({
      kind: 'source',
      title: 'Starship class>>new',
      source: '<script>alert(1)</script>',
    });

    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)');
  });

  it('says how to use it before anything is clicked', () => {
    expect(renderMethodPreviewHtml({ kind: 'empty' })).toContain('Double-click to open it');
  });

  it('sits beside the side-by-side panes, shown only with them', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'package.json'), 'utf-8'),
    ) as { contributes: { views: Record<string, { id: string; when?: string }[]> } };
    const container = Object.values(pkg.contributes.views).find((vs) =>
      vs.some((v) => v.id === 'gemstoneExplorerClassMethods'),
    )!;
    const source = container.find((v) => v.id === 'gemstoneClassMethodSource');

    expect(source?.when).toBe(container.find((v) => v.id === 'gemstoneExplorerClassMethods')?.when);
  });
});

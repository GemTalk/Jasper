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

import { MethodItem } from '../../gemstoneExplorer';
import {
  MethodPreviewViewProvider,
  renderMethodPreviewHtml,
  type MethodPreviewContent,
} from '../../explorerMethodPreview';
import { sideRow, starshipController } from '../helpers/sideBySideStarship';

// With the lists open, and a Source view that records what it is asked to show.
function makeController() {
  const { ctl, openMethod } = starshipController();
  const shown: MethodPreviewContent[] = [];
  ctl.setMethodPreview({
    show: (c: MethodPreviewContent) => shown.push(c),
  } as unknown as MethodPreviewViewProvider);
  return { ctl, shown, openMethod };
}

const row = sideRow;

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.clearAllMocks();
  methodSource.mockReset();
});

describe('the Source view beside the side-by-side lists', () => {
  it('shows a method clicked in either list, named with its side', async () => {
    const { ctl, shown, openMethod } = makeController();
    methodSource.mockResolvedValueOnce('new ^1').mockResolvedValueOnce('name ^name');

    await ctl.openClickedMethod(row(true, 'new'));
    await settle();
    expect(shown.at(-1)).toEqual({
      kind: 'source',
      title: 'Starship class>>new',
      source: 'new ^1',
    });

    await ctl.openClickedMethod(row(false, 'name', 'accessing'));
    await settle();
    expect(shown.at(-1)).toEqual({ kind: 'source', title: 'Starship>>name', source: 'name ^name' });
    expect(openMethod).not.toHaveBeenCalled();
  });

  it('reads a method once for its expanded rows and the view together', async () => {
    const { ctl } = makeController();
    methodSource.mockResolvedValue('new ^1');
    const method = row(true, 'new');

    await ctl.openClickedMethod(method);
    await ctl.methodSourceLines(method);

    expect(methodSource).toHaveBeenCalledTimes(1);
  });

  it('shows a method a jump lands on, such as a trail row', async () => {
    const { ctl, shown } = makeController();
    methodSource.mockResolvedValue('new ^1');
    const reveal = (
      ctl as unknown as {
        revealMethodRow(m: boolean, i: MethodItem['info']): Promise<void>;
      }
    ).revealMethodRow.bind(ctl);

    await reveal(true, row(true, 'new').info);
    await settle();

    expect(shown.at(-1)).toEqual(expect.objectContaining({ title: 'Starship class>>new' }));
  });

  it('opens a jumped-to method as a side-by-side row, so its wait shows in that list', async () => {
    const { ctl, openMethod } = makeController();
    methodSource.mockResolvedValue('new ^1');
    const reveal = (
      ctl as unknown as {
        revealMethodRow(m: boolean, i: MethodItem['info']): Promise<void>;
      }
    ).revealMethodRow.bind(ctl);
    await reveal(true, row(true, 'new').info);

    ctl.openPreviewedMethod();

    expect(openMethod).toHaveBeenCalledWith(
      expect.objectContaining({ inSideBySidePane: true }),
      'keep',
    );
  });

  it('ends on the method clicked last, however the reads finish', async () => {
    const { ctl, shown } = makeController();
    let finishFirst!: (s: string) => void;
    methodSource
      .mockImplementationOnce(() => new Promise((resolve) => (finishFirst = resolve)))
      .mockResolvedValueOnce('named: aString ^2');

    await ctl.openClickedMethod(row(true, 'new'));
    await ctl.openClickedMethod(row(true, 'named:'));
    await settle();
    finishFirst('new ^1');
    await settle();

    expect(shown.at(-1)).toEqual(expect.objectContaining({ title: 'Starship class>>named:' }));
  });

  it('opens the method it shows for editing on a double-click', async () => {
    const { ctl, openMethod } = makeController();
    methodSource.mockResolvedValue('new ^1');
    await ctl.openClickedMethod(row(true, 'new'));

    ctl.openPreviewedMethod();

    expect(openMethod).toHaveBeenCalledWith(
      expect.objectContaining({ info: expect.objectContaining({ selector: 'new' }) }),
      'keep',
    );
  });

  it('goes blank, and opens nothing, once the Explorer moves to another class', async () => {
    const { ctl, shown, openMethod } = makeController();
    methodSource.mockResolvedValue('new ^1');
    await ctl.openClickedMethod(row(true, 'new'));

    ctl.state.className = 'Shuttle';
    ctl.methodProvider.refresh();
    ctl.openPreviewedMethod();

    expect(shown.at(-1)).toEqual({ kind: 'empty' });
    expect(openMethod).not.toHaveBeenCalled();
  });

  it('goes blank when the side-by-side lists are closed', async () => {
    const { ctl, shown } = makeController();
    methodSource.mockResolvedValue('new ^1');
    await ctl.openClickedMethod(row(true, 'new'));

    await ctl.setSideBySideOpen(false);

    expect(shown.at(-1)).toEqual({ kind: 'empty' });
  });

  it('goes blank, and opens nothing, once its method is removed', async () => {
    const { ctl, shown, openMethod } = makeController();
    methodSource.mockResolvedValue('new ^1');
    await ctl.openClickedMethod(row(true, 'new'));

    (ctl as unknown as { envLines: unknown[] }).envLines = [
      { isMeta: true, envId: 0, category: 'instance creation', selectors: ['named:'] },
    ];
    ctl.methodProvider.refresh();
    ctl.openPreviewedMethod();

    expect(shown.at(-1)).toEqual({ kind: 'empty' });
    expect(openMethod).not.toHaveBeenCalled();
  });

  it('opens a method moved to another category since it was clicked under its new category', async () => {
    const { ctl, openMethod } = makeController();
    methodSource.mockResolvedValue('new ^1');
    await ctl.openClickedMethod(row(true, 'new'));

    (ctl as unknown as { envLines: unknown[] }).envLines = [
      { isMeta: true, envId: 0, category: 'creation', selectors: ['new'] },
    ];
    ctl.methodProvider.refresh();
    ctl.openPreviewedMethod();

    // The editor's address names the category, and a save compiles into it.
    expect(openMethod).toHaveBeenCalledWith(
      expect.objectContaining({ info: expect.objectContaining({ category: 'creation' }) }),
      'keep',
    );
  });

  it('reads the method again after a save, or on Refresh', async () => {
    const { ctl, shown } = makeController();
    methodSource.mockResolvedValueOnce('new ^1').mockResolvedValueOnce('new ^2');
    await ctl.openClickedMethod(row(true, 'new'));
    await settle();

    ctl.forgetSourceReads();
    await settle();

    expect(shown.at(-1)).toEqual(expect.objectContaining({ source: 'new ^2' }));
  });

  it('says why when the source could not be read', async () => {
    const { ctl, shown } = makeController();
    methodSource.mockRejectedValue(new Error('the session is busy'));

    await ctl.openClickedMethod(row(true, 'new'));
    await settle();

    expect(shown.at(-1)).toEqual({
      kind: 'problem',
      title: 'Starship class>>new',
      message: 'Could not read the source: the session is busy',
    });
  });

  it('says so when the method is gone from the class', async () => {
    const { ctl, shown } = makeController();
    methodSource.mockResolvedValue('');

    await ctl.openClickedMethod(row(true, 'new'));
    await settle();

    expect(shown.at(-1)).toEqual(expect.objectContaining({ kind: 'problem' }));
  });
});

describe('the Source view page', () => {
  function fakeView() {
    let onMessage: (m: unknown) => void = () => {};
    let onDispose: () => void = () => {};
    const view = {
      onDidDispose: (f: () => void) => {
        onDispose = f;
        return { dispose: () => {} };
      },
      dispose: () => onDispose(),
      webview: {
        options: {},
        html: '',
        onDidReceiveMessage: (f: (m: unknown) => void) => {
          onMessage = f;
          return { dispose: () => {} };
        },
      },
    };
    return { view, send: (m: unknown) => onMessage(m) };
  }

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

  it('shows what it was given before VS Code first drew it', () => {
    const preview = new MethodPreviewViewProvider(() => {});
    preview.show({ kind: 'source', title: 'Starship class>>new', source: 'new ^1' });
    const { view } = fakeView();

    preview.resolveWebviewView(view as never);

    expect(view.webview.html).toContain('Starship class&gt;&gt;new');
  });

  it('keeps working once VS Code disposes the page, and draws the latest on the next one', () => {
    const preview = new MethodPreviewViewProvider(() => {});
    const first = fakeView();
    preview.resolveWebviewView(first.view as never);
    first.view.webview.html = 'disposed';
    first.view.dispose();

    preview.show({ kind: 'source', title: 'Starship class>>new', source: 'new ^1' });
    const second = fakeView();
    preview.resolveWebviewView(second.view as never);

    expect(first.view.webview.html).toBe('disposed');
    expect(second.view.webview.html).toContain('Starship class&gt;&gt;new');
  });

  it('opens the method on a double-click in the page, and on nothing else', () => {
    const onOpen = vi.fn();
    const preview = new MethodPreviewViewProvider(onOpen);
    const { view, send } = fakeView();
    preview.resolveWebviewView(view as never);

    send({ kind: 'somethingElse' });
    expect(onOpen).not.toHaveBeenCalled();
    send({ kind: 'open' });
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});

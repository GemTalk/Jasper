import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../gciLog', () => ({ logInfo: vi.fn() }));

import { commands, window, workspace, Uri, ViewColumn } from '../__mocks__/vscode';
import {
  GETTING_STARTED_WALKTHROUGH_ID,
  openGettingStarted,
  openWalkthroughPage,
  PAGE_LINK_COMMANDS,
  runWorkspaceSample,
} from '../walkthroughPage';
import { WORKSPACE_TEMPLATE } from '../workspace';

describe('opening a Getting Started page beside the walkthrough', () => {
  const extensionUri = Uri.file(path.resolve(__dirname, '..', '..', '..'));

  const rendered = '<h1>Connect</h1><a href="command:gemstone.openWalkthrough?%22connect%22">x</a>';
  const panels = () =>
    vi.mocked(window.createWebviewPanel).mock.results.map(
      (r) =>
        r.value as {
          title: string;
          reveal: ReturnType<typeof vi.fn>;
          dispose: () => void;
          webview: { html: string };
        },
    );

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(commands.executeCommand).mockResolvedValue(rendered);
  });

  afterEach(() => {
    for (const panel of panels()) panel.dispose();
    vi.mocked(commands.executeCommand).mockReset();
  });

  it('opens a step page beside the walkthrough, where its links to other steps work', async () => {
    await openWalkthroughPage(extensionUri, 'setup');

    const [command, markdown] = vi.mocked(commands.executeCommand).mock.calls[0];
    expect(command).toBe('markdown.api.render');
    expect(markdown).toContain('Quick Setup');
    const [, title, showOptions, options] = vi.mocked(window.createWebviewPanel).mock
      .calls[0] as unknown[];
    expect(title).toMatch(/\S/);
    expect(showOptions).toMatchObject({ viewColumn: ViewColumn.Beside, preserveFocus: true });
    expect(options).toMatchObject({ enableCommandUris: PAGE_LINK_COMMANDS });
    expect(panels()[0].webview.html).toContain(rendered);
  });

  it('shows the next page in the same panel, titled by its heading', async () => {
    await openWalkthroughPage(extensionUri, 'setup');
    await openWalkthroughPage(extensionUri, 'commit');

    expect(window.createWebviewPanel).toHaveBeenCalledTimes(1);
    expect(panels()[0].reveal).toHaveBeenCalled();
    const heading = /^#\s+(.+)$/m.exec(
      fs.readFileSync(path.join(extensionUri.fsPath, 'resources/walkthrough/commit.md'), 'utf8'),
    )?.[1];
    expect(panels()[0].title).toBe(heading);
  });

  it('opens a new panel after the user closes the old one', async () => {
    await openWalkthroughPage(extensionUri, 'setup');
    panels()[0].dispose();
    await openWalkthroughPage(extensionUri, 'connect');

    expect(window.createWebviewPanel).toHaveBeenCalledTimes(2);
  });

  it.each([['../../package'], ['setup/../connect'], [42], [undefined], ['noSuchPage']])(
    'opens nothing outside the walkthrough pages, and says so, for %s',
    async (page) => {
      await openWalkthroughPage(extensionUri, page);

      expect(commands.executeCommand).not.toHaveBeenCalled();
      expect(window.showErrorMessage).toHaveBeenCalledTimes(1);
    },
  );

  it('tells the user when the page cannot be shown', async () => {
    vi.mocked(commands.executeCommand).mockRejectedValueOnce(new Error('no markdown extension'));

    await openWalkthroughPage(extensionUri, 'setup');

    expect(window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining('no markdown extension'),
    );
  });
});

describe('opening the Getting Started walkthrough', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('opens at the step a link names', async () => {
    await openGettingStarted('connect');
    expect(commands.executeCommand).toHaveBeenCalledWith(
      'workbench.action.openWalkthrough',
      { category: GETTING_STARTED_WALKTHROUGH_ID, step: 'connect' },
      false,
    );
  });

  it.each([[undefined], [{ some: 'tree item' }], ['../connect']])(
    'opens at its start when given no step name, as from a menu: %s',
    async (step) => {
      await openGettingStarted(step);
      expect(commands.executeCommand).toHaveBeenCalledWith(
        'workbench.action.openWalkthrough',
        GETTING_STARTED_WALKTHROUGH_ID,
        false,
      );
    },
  );
});

describe("the walkthrough's Display It and Inspect It buttons", () => {
  const editorOn = (path: string, text: string, viewColumn = 2) => {
    const lines = text.split('\n');
    return {
      viewColumn,
      selection: undefined as unknown,
      document: {
        uri: Uri.from({ scheme: 'untitled', path }),
        lineCount: lines.length,
        lineAt: (i: number) => ({
          text: lines[i],
          range: { end: { character: lines[i].length } },
        }),
      },
    };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    window.visibleTextEditors = [];
  });

  it('runs Display It on the sample line of the workspace on screen', async () => {
    const editor = editorOn('Workspace', WORKSPACE_TEMPLATE);
    window.visibleTextEditors = [editor];
    vi.mocked(window.showTextDocument).mockResolvedValueOnce(editor as never);

    await runWorkspaceSample('gemstone.displayIt');

    expect(window.showTextDocument).toHaveBeenCalledWith(editor.document, 2);
    const line = WORKSPACE_TEMPLATE.split('\n').indexOf('6 * 7');
    expect(editor.selection).toMatchObject({ start: { line }, end: { line } });
    expect(commands.executeCommand).toHaveBeenCalledWith('gemstone.displayIt');
  });

  it('runs Inspect It on its own sample line', async () => {
    const editor = editorOn('Workspace 2', WORKSPACE_TEMPLATE);
    window.visibleTextEditors = [editor];
    vi.mocked(window.showTextDocument).mockResolvedValueOnce(editor as never);

    await runWorkspaceSample('gemstone.inspectIt');

    const line = WORKSPACE_TEMPLATE.split('\n').indexOf('System myUserProfile');
    expect(editor.selection).toMatchObject({ start: { line } });
    expect(commands.executeCommand).toHaveBeenCalledWith('gemstone.inspectIt');
  });

  it('opens a workspace beside the walkthrough when none is on screen', async () => {
    const opened = editorOn('Workspace', WORKSPACE_TEMPLATE);
    vi.mocked(window.showTextDocument).mockResolvedValueOnce(opened as never);

    await runWorkspaceSample('gemstone.displayIt');

    expect(workspace.openTextDocument).toHaveBeenCalled();
    expect(window.showTextDocument).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ viewColumn: ViewColumn.Beside }),
    );
    expect(commands.executeCommand).toHaveBeenCalledWith('gemstone.displayIt');
  });

  it('writes the sample line into a new workspace that opens empty, then runs it', async () => {
    const lines = [''];
    const empty = {
      ...editorOn('Workspace', ''),
      edit: vi.fn(async (cb: (b: { insert: (p: unknown, t: string) => void }) => void) => {
        cb({ insert: (_p, text) => (lines[0] = text + lines[0]) });
        return true;
      }),
    };
    empty.document.lineAt = (i: number) => ({
      text: lines[i],
      range: { end: { character: lines[i].length } },
    });
    vi.mocked(window.showTextDocument).mockResolvedValueOnce(empty as never);

    await runWorkspaceSample('gemstone.displayIt');

    expect(lines[0]).toBe('6 * 7');
    expect(empty.selection).toMatchObject({ start: { line: 0 }, end: { line: 0 } });
    expect(commands.executeCommand).toHaveBeenCalledWith('gemstone.displayIt');
  });

  it('uses a workspace already on screen without the sample, at its cursor, instead of opening another', async () => {
    const edited = editorOn('Workspace 3', 'Object name');
    window.visibleTextEditors = [edited];

    await runWorkspaceSample('gemstone.displayIt');

    expect(workspace.openTextDocument).not.toHaveBeenCalled();
    expect(window.showTextDocument).toHaveBeenCalledWith(edited.document, 2);
    expect(edited.selection).toBeUndefined();
    expect(commands.executeCommand).toHaveBeenCalledWith('gemstone.displayIt');
  });

  it.each([['gemstone.debugIt'], ['workbench.action.quit'], [undefined]])(
    'runs only Display It or Inspect It, never %s',
    async (command) => {
      await runWorkspaceSample(command);
      expect(commands.executeCommand).not.toHaveBeenCalled();
    },
  );
});

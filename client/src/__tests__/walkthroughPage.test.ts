import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as path from 'path';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../gciLog', () => ({ logInfo: vi.fn() }));

import { commands, window, workspace, Uri, ViewColumn } from '../__mocks__/vscode';
import {
  GETTING_STARTED_WALKTHROUGH_ID,
  openGettingStarted,
  openWalkthroughPage,
  runWorkspaceSample,
} from '../walkthroughPage';
import { WORKSPACE_TEMPLATE } from '../workspace';

describe('opening a Getting Started page beside the walkthrough', () => {
  const extensionUri = Uri.file(path.resolve(__dirname, '..', '..', '..'));

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('opens a step page as a Markdown preview to the side', async () => {
    await openWalkthroughPage(extensionUri, 'setup');

    const [command, uri] = vi.mocked(commands.executeCommand).mock.calls[0];
    expect(command).toBe('markdown.showPreviewToSide');
    expect((uri as Uri).path).toMatch(/\/resources\/walkthrough\/setup\.md$/);
  });

  it.each([['../../package'], ['setup/../connect'], [42], [undefined], ['noSuchPage']])(
    'opens nothing outside the walkthrough pages, and says so, for %s',
    async (page) => {
      await openWalkthroughPage(extensionUri, page);

      expect(commands.executeCommand).not.toHaveBeenCalled();
      expect(window.showErrorMessage).toHaveBeenCalledTimes(1);
    },
  );

  it('tells the user when the preview cannot open', async () => {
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

  it('says what to do, and runs nothing, in a workspace without the sample line', async () => {
    const empty = editorOn('Workspace', '');
    vi.mocked(window.showTextDocument).mockResolvedValueOnce(empty as never);

    await runWorkspaceSample('gemstone.displayIt');

    expect(commands.executeCommand).not.toHaveBeenCalled();
    expect(window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining('Put the cursor on an expression'),
    );
  });

  it.each([['gemstone.debugIt'], ['workbench.action.quit'], [undefined]])(
    'runs only Display It or Inspect It, never %s',
    async (command) => {
      await runWorkspaceSample(command);
      expect(commands.executeCommand).not.toHaveBeenCalled();
    },
  );
});

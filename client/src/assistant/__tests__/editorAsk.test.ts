import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import * as vscode from 'vscode';
import {
  ASK_SELECTION_COMMAND,
  ASK_THREAD_CLOSE_COMMAND,
  ASK_THREAD_TO_CHAT_COMMAND,
  AskActionProvider,
  AskLensProvider,
  editorAbout,
  firstQuestion,
  registerEditorAsk,
} from '../editorAsk';
import type { QuickAsk, QuickReply } from '../quickAsk';

type Thread = {
  comments: { body: { value: string }; author: { name: string } }[];
  dispose(): void;
};

function command(name: string): (...args: unknown[]) => unknown {
  const call = vi.mocked(vscode.commands.registerCommand).mock.calls.find((c) => c[0] === name)!;
  return call[1] as (...args: unknown[]) => unknown;
}

function lastThread(): Thread {
  const controller = vi.mocked(vscode.comments.createCommentController).mock.results.at(-1)!
    .value as { threads: Thread[] };
  return controller.threads.at(-1)!;
}

const said = (t: Thread) => t.comments.map((c) => [c.author.name, c.body.value]);

describe('asking about code selected in an editor', () => {
  let quick: { ask: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> };
  let reply: (r: QuickReply) => void;

  beforeEach(() => {
    vi.clearAllMocks();
    quick = {
      ask: vi.fn((_page, _id, _q, _about, r: (r: QuickReply) => void) => (reply = r)),
      stop: vi.fn(),
    };
    registerEditorAsk(() => quick as unknown as QuickAsk);
    const selection = new vscode.Range(1, 6, 1, 15);
    (vscode.window as { activeTextEditor: unknown }).activeTextEditor = {
      selection,
      document: {
        uri: vscode.Uri.parse('gemstone:/Globals/GsFile/class/_setEnvVariable.gs'),
        getText: (r?: unknown) => (r ? '_utfPath:' : 'setEnv\n\tself _utfPath: name'),
      },
    };
    vi.mocked(vscode.window.showInputBox).mockResolvedValue('What is a utf path?');
  });

  it('offers the question on a selection, never on a bare cursor', () => {
    const provider = new AskActionProvider();
    const doc = {} as vscode.TextDocument;

    const onSelection = provider.provideCodeActions(doc, { isEmpty: false } as vscode.Range);
    const onCursor = provider.provideCodeActions(doc, { isEmpty: true } as vscode.Range);

    expect(onSelection.map((a) => a.command?.command)).toEqual([ASK_SELECTION_COMMAND]);
    expect(onCursor).toEqual([]);
  });

  it('first offers to ask what the selection is', () => {
    expect(firstQuestion('_utfPath:')).toBe('What is "_utfPath:"?');
    expect(editorAbout('GsFile class>>x', 'x\n\t^1', '^1')).toContain(
      'They selected this text in it: "^1"',
    );
  });

  it('shows the question and the answer as it arrives in a thread under the selection', async () => {
    await command(ASK_SELECTION_COMMAND)();

    const [, , question, about] = quick.ask.mock.calls[0];
    expect(question).toBe('What is a utf path?');
    expect(about).toContain('self _utfPath: name');
    expect(said(lastThread())).toEqual([
      ['You', 'What is a utf path?'],
      ['Jasper Assistant', '_Thinking..._'],
    ]);

    reply({ command: 'quickText', id: 1, text: 'A path as UTF-8 bytes.' });

    expect(said(lastThread())[1]).toEqual(['Jasper Assistant', 'A path as UTF-8 bytes.']);
  });

  it('asks nothing when the question is cancelled', async () => {
    vi.mocked(vscode.window.showInputBox).mockResolvedValue(undefined);

    await command(ASK_SELECTION_COMMAND)();

    expect(quick.ask).not.toHaveBeenCalled();
  });

  it('carries a thread on to the chat, and closes it, stopping its answer', async () => {
    await command(ASK_SELECTION_COMMAND)();
    reply({ command: 'quickDone', id: 1, text: 'Bytes.' });
    const thread = lastThread();

    command(ASK_THREAD_TO_CHAT_COMMAND)(thread);

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'jasper.carryQuickAnswer',
      expect.objectContaining({ question: 'What is a utf path?', answer: 'Bytes.' }),
    );
    expect(quick.stop).toHaveBeenCalledWith(thread);
    expect(thread.dispose).toHaveBeenCalled();
  });

  it('closes a thread on its Close button', async () => {
    await command(ASK_SELECTION_COMMAND)();
    const thread = lastThread();

    command(ASK_THREAD_CLOSE_COMMAND)(thread);

    expect(thread.dispose).toHaveBeenCalled();
  });

  it('offers a question about the whole method over its first line', () => {
    const [lens] = new AskLensProvider().provideCodeLenses();

    expect(lens.range.start.line).toBe(0);
    expect(lens.command?.command).toBe(ASK_SELECTION_COMMAND);
  });

  it('asks about the whole method when nothing is selected, answering at its top', async () => {
    const editor = (vscode.window as { activeTextEditor: { selection: unknown } }).activeTextEditor;
    editor.selection = new vscode.Range(1, 3, 1, 3);
    vi.mocked(vscode.window.showInputBox).mockResolvedValue('Local commit versus commit?');

    await command(ASK_SELECTION_COMMAND)();

    expect(vi.mocked(vscode.window.showInputBox).mock.calls[0][0]?.value).toBe('');
    const [, , , about] = quick.ask.mock.calls[0];
    expect(about).toContain('self _utfPath: name');
    expect(about).not.toContain('They selected');
    expect((lastThread() as unknown as { range: vscode.Range }).range.start.line).toBe(0);
  });

  it('adds nothing to the Comments view until a question is asked', () => {
    expect(vscode.comments.createCommentController).not.toHaveBeenCalled();
  });
});

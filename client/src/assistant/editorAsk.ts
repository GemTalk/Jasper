// Ask about this in an editor: a question about the selected code, or with nothing selected about
// the whole method, answered in a thread under it. An editor has no room for a page's chip and
// pop-up, so a code lens over a method, the light bulb and the context menu offer the question,
// and VS Code's comment thread, the one widget an extension can put inside an editor's text,
// shows the answer.

import * as vscode from 'vscode';
import { type QuickAsk, type QuickReply, carryToChat, selectedLine } from './quickAsk';

export const ASK_SELECTION_COMMAND = 'jasper.askAboutSelection';
export const ASK_THREAD_TO_CHAT_COMMAND = 'jasper.askThreadToChat';
export const ASK_THREAD_CLOSE_COMMAND = 'jasper.askThreadClose';
export const ASK_CONTROLLER_ID = 'jasper.ask';

/** The languages whose editors offer the question: Smalltalk code. */
export const ASK_LANGUAGES = [
  'gemstone-smalltalk',
  'gemstone-method',
  'gemstone-topaz',
  'gemstone-tonel',
];

/** The most of a document a question about it carries. */
const DOCUMENT_LIMIT = 8000;

/** What Claude is told about a question on `selected` (all of it, when empty) in the document
 *  named `name`. */
export function editorAbout(name: string, text: string, selected: string): string {
  const cut =
    text.length > DOCUMENT_LIMIT ? text.slice(0, DOCUMENT_LIMIT) + '... (cut short)' : text;
  return `The user is reading ${name} in Jasper's editor. Its text:\n${cut}${selectedLine(selected)}`;
}

/** A selection, as the question first offered about it; nothing for no selection. */
export function firstQuestion(selected: string): string {
  if (!selected.trim()) return '';
  const short = selected.length > 60 ? selected.slice(0, 60) + '...' : selected;
  return `What is "${short.replace(/\s+/g, ' ')}"?`;
}

interface AskThread {
  thread: vscode.CommentThread;
  question: string;
  answer: string;
  about: string;
  name: string;
}

class Said implements vscode.Comment {
  mode = vscode.CommentMode.Preview;
  constructor(
    public body: vscode.MarkdownString,
    public author: vscode.CommentAuthorInformation,
  ) {}
}

const YOU = { name: 'You' };
const ASSISTANT = { name: 'Jasper Assistant' };

/** The light bulb's offer on a selection of Smalltalk code. */
export class AskActionProvider implements vscode.CodeActionProvider {
  static readonly kind = vscode.CodeActionKind.Empty.append('jasper').append('ask');

  provideCodeActions(
    document: vscode.TextDocument,
    range: vscode.Range | vscode.Selection,
  ): vscode.CodeAction[] {
    if (range.isEmpty) return [];
    const action = new vscode.CodeAction('Ask the Assistant About This', AskActionProvider.kind);
    action.command = { command: ASK_SELECTION_COMMAND, title: action.title };
    return [action];
  }
}

/** The lens over a method's first line: a question about the whole method. */
export class AskLensProvider implements vscode.CodeLensProvider {
  provideCodeLenses(): vscode.CodeLens[] {
    return [
      new vscode.CodeLens(new vscode.Range(0, 0, 0, 0), {
        title: 'Ask the Assistant about this method',
        tooltip: 'Ask the Jasper Assistant a question about this method; the answer shows here',
        command: ASK_SELECTION_COMMAND,
      }),
    ];
  }
}

/**
 * Registers Ask about this for editors: the command, the light bulb, and the threads that show
 * the answers, `quick` answering them.
 */
export function registerEditorAsk(quick: () => QuickAsk | undefined): vscode.Disposable {
  // Made on the first question: VS Code shows its Comments view once a controller exists.
  let controller: vscode.CommentController | undefined;
  const threads = new Map<vscode.CommentThread, AskThread>();

  const show = (t: AskThread, status?: string) => {
    const answer = new vscode.MarkdownString(t.answer || `_${status ?? 'Thinking...'}_`);
    t.thread.comments = [
      new Said(new vscode.MarkdownString().appendText(t.question), YOU),
      new Said(answer, ASSISTANT),
    ];
  };

  const close = (thread: vscode.CommentThread) => {
    quick()?.stop(thread);
    threads.delete(thread);
    thread.dispose();
  };

  const ask = async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    const answerer = quick();
    if (!answerer) {
      void vscode.window.showInformationMessage(
        'The Jasper Assistant is off: turn on jasper.mcp.enabled to ask it questions.',
      );
      return;
    }
    const { document, selection } = editor;
    const selected = selection.isEmpty ? '' : document.getText(selection);
    const question = await vscode.window.showInputBox({
      title: selected ? 'Ask the Jasper Assistant' : 'Ask the Jasper Assistant about this method',
      value: firstQuestion(selected),
      placeHolder: 'For example: what is the difference between a local commit and a commit here?',
      prompt: selected ? 'The answer shows under the selection.' : 'The answer shows at the top.',
    });
    if (!question?.trim()) return;
    const name = document.uri.scheme === 'file' ? document.fileName : document.uri.path;
    controller ??= vscode.comments.createCommentController(ASK_CONTROLLER_ID, 'Jasper Assistant');
    const where = selection.isEmpty ? new vscode.Range(0, 0, 0, 0) : selection;
    const thread = controller.createCommentThread(document.uri, where, []);
    thread.canReply = false;
    thread.label = 'Jasper Assistant';
    thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    const t: AskThread = {
      thread,
      question: question.trim(),
      answer: '',
      about: editorAbout(name, document.getText(), selected),
      name,
    };
    threads.set(thread, t);
    show(t);
    void answerer.ask(thread, 1, t.question, t.about, (r: QuickReply) => {
      if (!threads.has(thread)) return;
      if (r.command === 'quickText') {
        t.answer += r.text;
        show(t);
      } else if (r.command === 'quickReading') {
        if (t.answer && !/\s$/.test(t.answer)) t.answer += '\n\n';
        show(t, `Reading the stone (${r.tool})...`);
      } else {
        if (r.error) t.answer = `_${r.error}_`;
        else if (r.text) t.answer = r.text;
        show(t);
      }
    });
  };

  return vscode.Disposable.from(
    new vscode.Disposable(() => controller?.dispose()),
    vscode.languages.registerCodeLensProvider(
      { scheme: 'gemstone', language: 'gemstone-method' },
      new AskLensProvider(),
    ),
    vscode.languages.registerCodeActionsProvider(
      ASK_LANGUAGES.map((language) => ({ language })),
      new AskActionProvider(),
      { providedCodeActionKinds: [AskActionProvider.kind] },
    ),
    vscode.commands.registerCommand(ASK_SELECTION_COMMAND, ask),
    vscode.commands.registerCommand(ASK_THREAD_CLOSE_COMMAND, (thread: vscode.CommentThread) =>
      close(thread),
    ),
    vscode.commands.registerCommand(ASK_THREAD_TO_CHAT_COMMAND, (thread: vscode.CommentThread) => {
      const t = threads.get(thread);
      if (!t) return;
      carryToChat({
        label: `Your question about ${t.name}`,
        context: t.about,
        question: t.question,
        answer: t.answer,
      });
      close(thread);
    }),
    new vscode.Disposable(() => [...threads.keys()].forEach(close)),
  );
}

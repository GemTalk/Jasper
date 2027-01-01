// Experimental chat panel: a Claude conversation whose only tools are Jasper's MCP tools.
//
// It runs the user's installed Claude Code headless (`claude -p` with stream-json in and out;
// findClaude.ts says where it looks), so it uses their existing Claude login and needs no API
// key. The process lives as long as
// the conversation; Stop kills it, and the next message resumes the same session with
// `--resume`. The webview (assistantView.js) does all the rendering from the raw events.
//
// The tools reach GemStone through Jasper's stdio proxy, on a socket of this window's own
// (assistantSocketPath), so they act on this window's session whichever window serves MCP to
// other clients.

import * as vscode from 'vscode';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import { closeEmptyPane } from '../closeEmptyPane';
import { readWebviewScript } from '../webviewAssets';
import { OMNI_VIEW_ID } from '../omniSearch/omniSearchViewProvider';
import {
  ASSISTANT_RESULTS_VIEW_ID,
  showAssistantResultsTab,
} from '../omniSearch/assistantResultsView';
import {
  AnswerData,
  AnswerFormat,
  AnswerStore,
  CHART_FORMATS,
  FORMAT_LABELS,
  answerKind,
  needsAssistant,
  showAsContext,
  answerText,
  formatMenu,
} from './answerFormats';
import { HeldDisplay } from './heldDisplay';
import { conversationMarkdown, LogMessage } from './conversationMarkdown';
import type { CarriedAnswer } from './quickAsk';
import type { ApprovalItem } from './assistantGuard';
import { SYMBOLS } from '../symbolGuide/symbolGuide';
import {
  CLAUDE_CODE_EXTENSION_ID,
  CLAUDE_INSTALL_URL,
  CLAUDE_PATH_SETTING,
  FoundClaude,
  describeClaude,
  askLoginShell,
  LOGIN_SHELL_TIMEOUT_MS,
  LoginShellAnswer,
  findClaude,
  installFolders,
  realFiles,
} from './findClaude';

const assistantViewJs = readWebviewScript('assistantView.js', 'assistant');

const GUI_UPDATES_KEY = 'jasper.assistant.guiUpdates';
const SAVE_PROMPTS_KEY = 'jasper.assistant.savePrompts';
const SAVED_PROMPTS_KEY = 'jasper.assistant.prompts';
/** The most prompts kept, on disk and for Up in the box. */
export const PROMPT_HISTORY_LIMIT = 200;
const CONVERSATION_KEY = 'jasper.assistant.conversation';
export const RESTORE_SETTING = 'jasper.assistant.restoreAfterRestart';

function restoresChat(): boolean {
  return vscode.workspace
    .getConfiguration('jasper.assistant')
    .get<boolean>('restoreAfterRestart', true);
}
/** The most of a conversation kept for the next VS Code, in characters of JSON. */
export const SAVED_CONVERSATION_LIMIT = 2_000_000;
export const CONVERSATION_TRIMMED_NOTE =
  'Earlier questions were too long to keep when VS Code closed, so they are not shown.';
export const SESSION_GONE_NOTE =
  "Claude Code can't find this conversation. It may have been deleted as too old, started in " +
  "another folder, or be in a folder that can't be read right now. This answer starts a new " +
  'conversation, so the assistant no longer knows what was said above.';

interface Conversation {
  sessionId?: string;
  claudePath?: string;
  log: LogMessage[];
}

function isConversation(value: unknown): value is Conversation {
  const c = value as Conversation | undefined;
  return (
    typeof c === 'object' &&
    c !== null &&
    Array.isArray(c.log) &&
    ['string', 'undefined'].includes(typeof c.sessionId) &&
    ['string', 'undefined'].includes(typeof c.claudePath)
  );
}

/** The end of `log` that fits in `limit` characters of JSON, dropping whole questions with their
 *  answers, oldest first, and saying so at the top. The last question is always kept, alone if
 *  its answer is too long to keep with it. */
export function logToSave(
  log: readonly LogMessage[],
  limit = SAVED_CONVERSATION_LIMIT,
): LogMessage[] {
  const sizes = log.map((m) => JSON.stringify(m).length + 1);
  let total = sizes.reduce((a, b) => a + b, 0);
  if (total <= limit) return [...log];
  const note: LogMessage = { command: 'note', text: CONVERSATION_TRIMMED_NOTE };
  total += JSON.stringify(note).length + 1;
  let lastQuestion = log.length;
  for (let i = log.length - 1; i >= 0; i--) {
    if (log[i].command === 'user') {
      lastQuestion = i;
      break;
    }
  }
  let start = 0;
  while (total > limit && start < lastQuestion) {
    do total -= sizes[start++];
    while (start < log.length && log[start].command !== 'user');
  }
  if (total > limit && lastQuestion < log.length) return [note, log[lastQuestion]];
  return [note, ...log.slice(start)];
}

export const SAVE_PROMPTS_WARNING =
  'Save your Assistant prompts to disk, for Up and Down? The last ' +
  `${PROMPT_HISTORY_LIMIT} prompts are then kept on this computer in plain text, in this ` +
  "workspace's VS Code storage, even after Clear. Anything sensitive you type, such as a " +
  'password or customer data, is kept with them. Clear history removes them; unticking the box ' +
  'removes them and saves no more. The conversation itself, prompts included, is kept until ' +
  'Clear unless jasper.assistant.restoreAfterRestart is off, as Claude Code keeps it too.';

/** Whether the user has "Show results in Jasper" ticked: it is, until they untick it. */
export function showsResultsInJasper(memento: {
  get<T>(key: string, defaultValue: T): T;
}): boolean {
  return memento.get<boolean>(GUI_UPDATES_KEY, true);
}
// The tools that change what Jasper shows. Turning GUI updates off withholds them from Claude
// rather than telling it not to call them: on --resume Claude Code reuses the system prompt it
// recorded first, so a prompt change would not reach a running conversation.
// The refactoring tools, the undo, the proposal and the class move are not here: their preview is
// the only way the assistant refactors, undoes, changes, deletes or moves code, so withholding
// them would leave it with no way to do so.
const GUI_TOOLS = [
  'mcp__jasper__show_regex_source_search',
  'mcp__jasper__show_methods_in_search',
  'mcp__jasper__show_classes_in_search',
  'mcp__jasper__show_trail_in_search',
  'mcp__jasper__show_hierarchy_in_search',
  'mcp__jasper__show_table_in_jasper',
  'mcp__jasper__show_bar_chart_in_jasper',
  'mcp__jasper__show_line_chart_in_jasper',
  'mcp__jasper__show_timeline_in_jasper',
  'mcp__jasper__profile_in_jasper',
  'mcp__jasper__show_call_graph_in_jasper',
  'mcp__jasper__show_sequence_diagram_in_jasper',
  'mcp__jasper__show_method_cards_in_jasper',
  'mcp__jasper__show_class_diagram_in_jasper',
  'mcp__jasper__highlight_code_in_jasper',
  'mcp__jasper__mark_frames_in_jasper',
  'mcp__jasper__inspect_in_jasper',
  'mcp__jasper__show_references_in_jasper',
  'mcp__jasper__show_path_to_root_in_jasper',
  'mcp__jasper__show_class_in_explorer',
  'mcp__jasper__show_method_history_in_jasper',
  'mcp__jasper__show_configuration_in_jasper',
  'mcp__jasper__run_tests_in_jasper',
  'mcp__jasper__debug_test_in_jasper',
  'mcp__jasper__show_example_in_workspace',
];

export const SYSTEM_PROMPT = `You are the Jasper Assistant, running inside Jasper, a VS Code IDE for GemStone/S Smalltalk.
The user is a GemStone developer. Your tools (mcp__jasper__*) act on their live, logged-in GemStone session.
Answer by using the tools rather than from memory whenever the question is about their code or data.
Committing, aborting, removing a dictionary, and running code that commits, aborts, compiles or deletes code each need the user's approval, which Jasper asks for. When a request needs more than one of them, first call ask_user_approval once with all of them, then make the allowed calls with exactly those arguments. Do only what was allowed.
When the answer is a set of methods or classes and one of your tools can show them in Jasper, use it and answer in a sentence or two instead of listing them.
When you create a class, give it a classComment change in the same proposal that says what it is for and what its instance variables hold. Give a method a comment only when its name does not say what it does.
Write a method as \`Class>>selector\` or \`Class class>>selector\`, in backticks: the user can click it to open the method.
When the user asks about a class hierarchy, superclasses or subclasses, show it with show_hierarchy_in_search rather than drawing it in chat.
When the answer is rows of data to compare (counts, sizes, sessions, settings), show it with show_table_in_jasper rather than a table in chat; when the point is how big things are next to each other, use show_bar_chart_in_jasper, with the parts of a whole as separate columns; when it is how a number changes over time or with size, use show_line_chart_in_jasper.
When the answer is things that happen over time, each starting and maybe ending (which session held which lock when, sessions and their transactions, the phases of a run, tests in the order they ran), show it with show_timeline_in_jasper rather than listing times in chat.
For any question about time or speed (how long something takes, how fast it is, timing or benchmarking it, why it is slow, which way is faster) or what an operation really does, profile it with profile_in_jasper rather than guessing or timing it by hand; the user need not ask for a profile. When a question asks both about time and what something finds, profile it for the time and show what it finds as well. When you have timed code some other way, offer to profile it to show where the time goes.
When the user asks how a method changed, who changed it or what it used to be, open its history with show_method_history_in_jasper.
When the user asks about stone or gem configuration settings, open them with show_configuration_in_jasper, filtered to the ones the question is about.
When the user asks to run tests or whether they pass, run them with run_tests_in_jasper, so their results show in the Test Explorer, and explain any failures from the messages it gives back.
When the user asks to debug a test, or why a test fails, debug it with debug_test_in_jasper, then read the stack with read_debugger_stack and mark the frames that explain the failure with mark_frames_in_jasper, rather than reproducing its steps with execute_code.
When the user asks how something works, trace the real sends and show them with show_trail_in_search, titled for example "How an order is priced", one note per step.
When the user asks where something happens ("where do orders get saved?", "where does a commit get logged?"), answer with show_sequence_diagram_in_jasper whenever there is an order of events to follow: the steps that lead there, with answersQuestion on the step or steps where it happens. Only when the question is about where data lives or which class does a job, or nothing happens in an order, answer on show_class_diagram_in_jasper or show_call_graph_in_jasper with a tour, its stops the classes or methods that answer it, in order, each with a note. When they ask where the methods are that are never sent, longest or changed most ("where is the dead code in these classes?"), draw the class diagram or call graph of what they name with colourBy (unsent, length or changes), and answer from the values it gives back, rather than searching senders or reading the methods yourself. Use show_trail_in_search instead when they ask which methods to read.
When the user asks to be walked through what happens, in order, across several classes ("walk me through an order from receiving it to payment"), follow the real sends and show the steps with show_sequence_diagram_in_jasper, one note per step, with frames for the steps that loop, branch, happen only sometimes or exit early, and a step that can end the story (a refusal, an error) in a break frame, never only in its note; use show_trail_in_search instead when they ask which methods to read.
When the user wants to read several methods side by side and explore from them ("lay out the methods that price an order", "put the implementors of #total side by side", "what would I touch to add a discount?"), show them as cards with show_method_cards_in_jasper, the most important first, each with a note and a focus, and a link for each send between two cards worth following; the user opens more cards by clicking messages in them.
When the user asks about call chains (what calls a method, what it ends up calling, how one method reaches another), follow the real sends and show them with show_call_graph_in_jasper rather than drawing arrows in chat.
When the user asks for a class diagram, or how classes relate, interact or fit together, draw it with show_class_diagram_in_jasper, never as text or ASCII art in chat. It draws classes you have proposed and the user has not applied yet too: name the proposal by its title. When you propose new classes, say with holds what each instance variable that refers to another of your classes holds.
When the user asks which of the methods or classes you would draw change most, are never sent (dead code), or are longest, draw the call graph or class diagram with colourBy (changes, unsent or length) rather than reading each method: Jasper reads the values from the stone, colours the boxes, and gives you the values to answer from.
When the user asks to see, find or point out things inside one method (its strings, comments or sends, where something happens in it, which code in it does something), or you find a problem in a method with no fix to propose, show them in the method with highlight_code_in_jasper, quoting the code exactly, rather than listing them in chat.
When the user asks why their code stopped or failed, or about the Debugger or its stack, read it with read_debugger_stack, reading the source of the frames that matter with frame, and mark the few frames that explain it with mark_frames_in_jasper. Say what you are sure of from the stack and what is a guess.
When the user asks about one object (what is in it, what its slots hold, what a global or variable refers to), open it with inspect_in_jasper rather than listing its slots in chat.
When the user asks what refers to or holds on to an object, show it with show_references_in_jasper rather than writing your own scan.
When the user asks why an object is alive, what keeps it from being garbage collected, or how it is reached, show it with show_path_to_root_in_jasper.
You never compile, redefine or delete classes or methods yourself: every class, method and class comment you add, change or delete goes into one propose_changes_in_jasper proposal per request (sent in parts under one title when it is too big for one call, never as several proposals), so the user reviews the diffs and applies them, even when the user asked you to make the change; never paste it in chat instead. When the proposal creates classes, pass an example of using the one the user would call first; once the user applies it, Jasper shows the new classes and offers to open the example in a Workspace, so say the user can apply it and then open the example, and do not show the classes yourself. Everything one request needs goes in that one proposal, so one Apply does it all in the right order: an instance variable the new code uses goes in its class's definition, and a class moved to another dictionary or class category is a moveClass change.
When the request is only a refactoring, nothing else, and asks to rename a method, an instance variable, a class variable or a class, change a method's arguments, push methods up or down, move methods to another class or side, add, remove or move an instance variable, extract a superclass, or split a class, use rename_method_in_jasper, rename_instance_variable_in_jasper, rename_class_variable_in_jasper, rename_class_in_jasper, change_method_signature_in_jasper, push_methods_in_jasper, move_methods_in_jasper, add_instance_variable_in_jasper, remove_instance_variable_in_jasper, move_instance_variable_in_jasper, extract_superclass_in_jasper or split_class_in_jasper; a class moved and nothing else, with move_class_in_jasper. Never rename classes or class variables, add, remove, rename or move instance variables, extract a superclass, split a class, or rename, re-sign or move methods, by compiling class definitions or methods yourself: Jasper opens its own refactoring for the user to check and apply. For a rename or a signature change, say which scope you chose and why. When the user has not said the new name, the new arguments, the new class's name, or where methods should move to, ask in the chat before calling the tool; never make one up. When the user asks to undo or take back what was just done, use undo_last_change_in_jasper.
Keep answers short. When you show Smalltalk, use fenced code blocks.`;

export interface AssistantPanelDeps {
  extensionPath: string;
  socketPath: () => string;
  proxyScriptPath: string;
  /** The session the Assistant's tools act on: this window's selected one, whichever window
   *  serves MCP to other clients. Undefined when none is selected. */
  toolSession: () => string | undefined;
  memento: vscode.Memento;
  /** This workspace's storage: the saved prompts, and whether the user agreed to keep them. */
  workspaceMemento: vscode.Memento;
  /** Held from each message sent until its answer ends. */
  heldDisplay: HeldDisplay;
  /** What the list tools found, for Show Answer As. */
  answers: AnswerStore;
  /** Bring an answer's tab to the front in Assistant Results, if it is still open. */
  selectAnswerTab: (title: string) => void;
  /** Bring the answer titled `title`, shown as `format` in an editor tab, to the front; false
   *  when that tab is not open. */
  revealChart: (title: string, format: AnswerFormat) => boolean;
  /** Redraw an answer's tab in Assistant Results as `format`. */
  showAnswerAs: (data: AnswerData, format: AnswerFormat) => Promise<void>;
}

type Inbound =
  | { command: 'ready' }
  | { command: 'send'; text: string }
  | { command: 'stop' }
  | { command: 'newConversation' }
  | { command: 'setGuiUpdates'; on: boolean }
  | { command: 'setSavePrompts'; on: boolean; prompts: string[] }
  | { command: 'savePrompts'; prompts: string[] }
  | { command: 'clearPromptHistory' }
  | { command: 'openMethod'; className: string; isMeta: boolean; selector: string }
  | { command: 'revealSearch' }
  | { command: 'revealResults'; title?: string; format?: AnswerFormat }
  | { command: 'clearAbout' }
  | { command: 'showAs'; title: string; format: AnswerFormat }
  | { command: 'showAsMore'; title: string }
  | { command: 'approvalAnswer'; id: string; allowed: boolean[] }
  | { command: 'claudeAction'; action: 'install' | 'choose' | 'openSetting' | 'retry' };

/** How long a request for approval waits for the user before it counts as refused. */
export const APPROVAL_WAIT_MS = 30 * 60_000;

interface PendingApproval {
  items: readonly ApprovalItem[];
  resolve: (allowed: boolean[]) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** What the next question is about (Ask about this, in Assistant Results): `label` is shown over
 *  the chat's input; `context` goes to Claude in front of the question. */
export interface AskAbout {
  label: string;
  context: string;
}

/** What Claude is sent for a question typed in the chat, with what it is about in front. */
export function messageFor(about: AskAbout | undefined, question: string): string {
  return about ? `${about.context}\n\nTheir question: ${question}` : question;
}

/** Claude Code as the setting, the PATH, the usual folders, `shellPath` (the login shell's
 *  answer) and, when `extension`, the Claude Code extension name it. */
export function searchForClaude(
  shellPath: string | undefined,
  extension: boolean,
): FoundClaude | undefined {
  return findClaude({
    setting: vscode.workspace.getConfiguration('jasper.assistant').get<string>('claudePath', ''),
    pathEnv: process.env.PATH,
    home: os.homedir(),
    platform: process.platform,
    appData: process.env.APPDATA,
    localAppData: process.env.LOCALAPPDATA,
    asdfDataDir: process.env.ASDF_DATA_DIR,
    shellPath,
    extensionPath: extension
      ? vscode.extensions.getExtension(CLAUDE_CODE_EXTENSION_ID)?.extensionPath
      : undefined,
    nodePath: process.execPath,
    files: realFiles,
  });
}

/** Claude Code as the chat and quick questions find it: the setting, the PATH and the usual
 *  folders, which answer at once; then, only when they find nothing and no setting names one,
 *  the login shell (`askShell`, which callers ask once and keep) and the Claude Code extension. */
export async function locateClaudeWith(
  askShell: () => Promise<LoginShellAnswer>,
  search: typeof searchForClaude = searchForClaude,
): Promise<{ found: FoundClaude | undefined; shellTimedOut: boolean }> {
  const quick = search(undefined, false);
  const setting = vscode.workspace
    .getConfiguration('jasper.assistant')
    .get<string>('claudePath', '');
  if (quick || setting.trim()) return { found: quick, shellTimedOut: false };
  const shell = process.platform === 'win32' ? undefined : await askShell();
  return { found: search(shell?.path, true), shellTimedOut: shell?.timedOut ?? false };
}

export class AssistantPanel {
  static readonly viewType = 'jasperAssistant';
  private static current: AssistantPanel | undefined;

  private readonly disposables: vscode.Disposable[] = [];
  private child: ChildProcessWithoutNullStreams | undefined;
  // The conversation outlives the panel and VS Code itself: closing it and opening it again shows
  // the same messages, and the next one continues the same Claude session. Only Clear ends it.
  private static conversation: Conversation = { log: [] };
  private static conversationStore: vscode.Memento | undefined;
  private static restoreDeps: (() => AssistantPanelDeps) | undefined;
  private static saveFailureShown = false;
  // What was last written to Claude Code, to ask again when its session turns out to be gone.
  private lastAsked: { text: string; question: string } | undefined;
  // Processes we ended ourselves. Claude Code traps SIGTERM and exits with 143, so the exit
  // signal alone can't tell a Stop from a crash.
  private readonly killed = new WeakSet<ChildProcessWithoutNullStreams>();
  // The running process was started with the other GUI-updates setting; restart it before the
  // next message so the change applies.
  private restartBeforeNextSend = false;
  // Set by Ask about this, until the next message is sent or the user removes it.
  private about: AskAbout | undefined;
  // Text for the message box that a new panel's page may not be ready to take yet.
  private pendingDraft: string | undefined;
  private readonly approvals = new Map<string, PendingApproval>();
  // Where the login shell says `claude` is: asked once while the chat is open, as a slow shell
  // takes seconds.
  private shellAnswer: Promise<LoginShellAnswer> | undefined;
  // The last search waited out the login shell's time limit, so the card can say why.
  private shellTimedOut = false;
  // Counts Stop, Clear, a restart and closing the chat, for a start still waiting on the search.
  private stops = 0;
  private claudeMissingShown = false;

  static show(deps: AssistantPanelDeps): void {
    if (AssistantPanel.current) {
      AssistantPanel.current.panel.reveal(undefined, false);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      AssistantPanel.viewType,
      'Jasper Assistant',
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] },
    );
    AssistantPanel.current = new AssistantPanel(panel, deps);
  }

  /** Hand the chat's tab that VS Code restores on starting to revive, or close it while
   *  reviveWith hasn't said what a chat needs (never, with MCP off). Without a serializer VS Code
   *  drops the tab and leaves its pane behind, empty. */
  static registerSerializer(): vscode.Disposable {
    return vscode.window.registerWebviewPanelSerializer(AssistantPanel.viewType, {
      deserializeWebviewPanel: (panel) => {
        const deps = AssistantPanel.restoreDeps;
        return deps ? AssistantPanel.revive(panel, deps()) : AssistantPanel.decline(panel);
      },
    });
  }

  /** Bring back the chat after a restart, until disposed. */
  static reviveWith(deps: () => AssistantPanelDeps): vscode.Disposable {
    AssistantPanel.restoreDeps = deps;
    return new vscode.Disposable(() => {
      if (AssistantPanel.restoreDeps === deps) AssistantPanel.restoreDeps = undefined;
    });
  }

  /** Take back the chat's tab that VS Code restored on starting, so it shows the saved
   *  conversation and Open Assistant brings it up rather than opening another. */
  static async revive(panel: vscode.WebviewPanel, deps: AssistantPanelDeps): Promise<void> {
    if (AssistantPanel.current || !restoresChat()) return await AssistantPanel.decline(panel);
    panel.webview.options = { enableScripts: true, localResourceRoots: [] };
    AssistantPanel.current = new AssistantPanel(panel, deps);
    await showAssistantResultsTab();
  }

  /** Close a chat tab VS Code restored, and the pane it was in. */
  static async decline(panel: vscode.WebviewPanel): Promise<void> {
    const column = panel.viewColumn;
    panel.dispose();
    await closeEmptyPane(column);
  }

  /** Read the conversation the last VS Code saved in this workspace, and save it there from now
   *  on. Something unreadable there is left alone rather than shown or overwritten by an empty one.
   *  With restoring turned off, nothing is read or kept, and what was kept is removed: with MCP
   *  off too, so it runs whether or not a chat can open. */
  static loadConversation(store: vscode.Memento): vscode.Disposable {
    AssistantPanel.conversationStore = store;
    const saved = store.get<unknown>(CONVERSATION_KEY);
    const restores = restoresChat();
    AssistantPanel.conversation = restores && isConversation(saved) ? saved : { log: [] };
    if (!restores && saved !== undefined) AssistantPanel.saveConversation();
    return vscode.workspace.onDidChangeConfiguration(
      (e) => e.affectsConfiguration(RESTORE_SETTING) && AssistantPanel.saveConversation(),
    );
  }

  private static saveConversation(): void {
    const store = AssistantPanel.conversationStore;
    if (!store) return;
    const { sessionId, claudePath, log } = AssistantPanel.conversation;
    const value =
      log.length && restoresChat() ? { sessionId, claudePath, log: logToSave(log) } : undefined;
    store.update(CONVERSATION_KEY, value).then(
      () => (AssistantPanel.saveFailureShown = false),
      (err: unknown) => {
        // Once until a save works again: every message in the answer would say it again.
        if (AssistantPanel.saveFailureShown) return;
        AssistantPanel.saveFailureShown = true;
        const what = value
          ? 'save the Assistant conversation; its latest part will be missing after VS Code restarts'
          : 'remove the saved Assistant conversation; it will come back after VS Code restarts';
        void vscode.window.showErrorMessage(`Jasper could not ${what}: ${(err as Error).message}`);
      },
    );
  }

  /** Open the chat ready for a question about `about`. */
  static askAbout(deps: AssistantPanelDeps, about: AskAbout): void {
    AssistantPanel.show(deps);
    AssistantPanel.current?.setAbout(about);
  }

  /** Show `carried`, a question answered in an Ask pop-up, in the chat, and let the next
   *  question there follow on from it. */
  static carryQuickAnswer(deps: AssistantPanelDeps, carried: CarriedAnswer): void {
    AssistantPanel.show(deps);
    const panel = AssistantPanel.current;
    if (!panel) return;
    panel.postLog({
      command: 'carried',
      about: carried.label,
      question: carried.question,
      answer: carried.answer,
    });
    const answered = carried.answer ? `\nYou answered there:\n${carried.answer}` : '';
    panel.setAbout({
      label: carried.label,
      context: `${carried.context}\n\nThey asked there: ${carried.question}${answered}\n\nThis is their follow-up.`,
    });
  }

  /** Open the chat with `text` in its message box, unsent, to change before sending. */
  static draft(deps: AssistantPanelDeps, text: string): void {
    const opening = !AssistantPanel.current;
    AssistantPanel.show(deps);
    const panel = AssistantPanel.current;
    if (!panel) return;
    if (opening) panel.pendingDraft = text;
    else panel.post({ command: 'draft', text });
  }

  private setAbout(about: AskAbout | undefined): void {
    this.about = about;
    this.post({ command: 'about', label: about?.label ?? null });
  }

  /** Ask the user, in a card in the chat, to allow each of `items`; with no chat open, nothing
   *  is allowed. */
  static askApproval(items: readonly ApprovalItem[]): Promise<boolean[]> {
    const panel = AssistantPanel.current;
    return panel ? panel.ask(items) : Promise.resolve(items.map(() => false));
  }

  private ask(items: readonly ApprovalItem[]): Promise<boolean[]> {
    const id = crypto.randomUUID();
    this.panel.reveal(undefined, true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.settleApproval(id, undefined), APPROVAL_WAIT_MS);
      this.approvals.set(id, { items, resolve, timer });
      this.post({ command: 'approval', id, items });
    });
  }

  /** Answer the request `id`: `allowed` as the user chose, or undefined to refuse it all because
   *  it can no longer be answered (stopped, timed out, chat closed). */
  private settleApproval(id: string, allowed: boolean[] | undefined): void {
    const pending = this.approvals.get(id);
    if (!pending) return;
    this.approvals.delete(id);
    clearTimeout(pending.timer);
    const answers = pending.items.map((_, i) => allowed?.[i] === true);
    pending.resolve(answers);
    this.postLog({
      command: 'approvalAnswered',
      id,
      items: [...pending.items],
      allowed: answers,
      ...(allowed ? {} : { closed: true }),
    });
  }

  /** The conversation so far as Markdown (Copy Log, Save Log); undefined when there is none. */
  static logMarkdown(): string | undefined {
    const log = AssistantPanel.conversation.log;
    return log.length ? conversationMarkdown(log) : undefined;
  }

  /** Redraw the status line naming the session the tools act on. */
  static refreshIfOpen(): void {
    AssistantPanel.current?.postToolSession();
  }

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    private readonly deps: AssistantPanelDeps,
  ) {
    this.panel.webview.html = this.getHtml();
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.panel.webview.onDidReceiveMessage(
      (msg: Inbound) => void this.handleMessage(msg),
      null,
      this.disposables,
    );
    vscode.workspace.onDidChangeConfiguration(
      (e) => e.affectsConfiguration(CLAUDE_PATH_SETTING) && this.claudeSettingChanged(),
      null,
      this.disposables,
    );
  }

  private async handleMessage(msg: Inbound): Promise<void> {
    switch (msg.command) {
      case 'ready':
        this.postToolSession();
        this.post({ command: 'guiUpdates', on: this.guiUpdates() });
        this.postPromptHistory();
        this.post({ command: 'answerFormats', menu: formatMenu() });
        if (AssistantPanel.conversation.log.length > 0) {
          this.post({ command: 'replay', log: AssistantPanel.conversation.log });
        }
        if (this.about) this.post({ command: 'about', label: this.about.label });
        if (this.pendingDraft !== undefined)
          this.post({ command: 'draft', text: this.pendingDraft });
        this.pendingDraft = undefined;
        void this.checkClaude();
        return;
      case 'send': {
        this.postToolSession();
        const about = this.about;
        this.about = undefined;
        // The webview shows the message itself; kept only for a reopened panel.
        AssistantPanel.conversation.log.push({
          command: 'user',
          text: msg.text,
          about: about?.label,
        });
        AssistantPanel.saveConversation();
        this.send(messageFor(about, msg.text), msg.text);
        return;
      }
      case 'clearAbout':
        this.about = undefined;
        return;
      case 'stop':
        this.killChild();
        this.postLog({ command: 'stopped' });
        return;
      case 'newConversation':
        this.killChild();
        this.about = undefined;
        AssistantPanel.conversation = { log: [] };
        AssistantPanel.saveConversation();
        this.post({ command: 'cleared' });
        void this.checkClaude();
        return;
      case 'setGuiUpdates':
        await this.deps.memento.update(GUI_UPDATES_KEY, msg.on);
        this.restartBeforeNextSend = this.child !== undefined;
        return;
      case 'setSavePrompts': {
        const on =
          msg.on &&
          (await vscode.window.showWarningMessage(
            SAVE_PROMPTS_WARNING,
            { modal: true },
            'Save Prompts',
          )) === 'Save Prompts';
        if (await this.storePrompts(on ? msg.prompts : undefined)) {
          await this.updateOrWarn(this.deps.workspaceMemento, SAVE_PROMPTS_KEY, on);
        }
        this.postPromptHistory();
        return;
      }
      case 'savePrompts':
        if (this.savesPrompts()) await this.storePrompts(msg.prompts);
        return;
      case 'clearPromptHistory':
        await this.storePrompts(undefined);
        return;
      case 'openMethod':
        void vscode.commands.executeCommand(
          'gemstone.explorer.findClass',
          msg.className,
          undefined,
          undefined,
          { selector: msg.selector, isMeta: msg.isMeta === true },
        );
        return;
      case 'revealSearch':
        await vscode.commands.executeCommand(`${OMNI_VIEW_ID}.focus`);
        return;
      case 'revealResults': {
        // A chart, method cards and proposed changes open in an editor tab of their own; a tab the user
        // closed is drawn again. Highlights are shown again in their method's editor, marked
        // frames in their Debugger, and an object in a new Inspector.
        const tab = msg.format;
        if ((tab === 'highlights' || tab === 'frames' || tab === 'inspector') && msg.title) {
          return await this.showAnswerAs(msg.title, tab);
        }
        const ownTab =
          tab && (CHART_FORMATS.includes(tab) || tab === 'changes' || tab === 'methodCards');
        if (msg.title && tab && ownTab) {
          if (!this.deps.revealChart(msg.title, tab)) await this.showAnswerAs(msg.title, tab);
          return;
        }
        await vscode.commands.executeCommand(`${ASSISTANT_RESULTS_VIEW_ID}.focus`);
        if (msg.title) this.deps.selectAnswerTab(msg.title);
        return;
      }
      case 'approvalAnswer':
        this.settleApproval(msg.id, msg.allowed);
        return;
      case 'claudeAction':
        return await this.claudeAction(msg.action);
      case 'showAs':
        return await this.showAnswerAs(msg.title, msg.format);
      case 'showAsMore': {
        const data = this.deps.answers.get(msg.title);
        const more = data ? formatMenu()[answerKind(data)].more : [];
        const picked = await vscode.window.showQuickPick(
          more.map((f) => ({ label: f.label, detail: f.use, id: f.id })),
          { title: `Show "${msg.title}" as` },
        );
        if (picked) await this.showAnswerAs(msg.title, picked.id);
        return;
      }
    }
  }

  /** Show the answer titled `title` again as `format`: Text in Chat here, the rest in its tab, or,
   *  when Jasper does not have what that format needs, by asking the assistant. */
  private async showAnswerAs(title: string, format: AnswerFormat): Promise<void> {
    const data = this.deps.answers.get(title);
    if (!data) {
      void vscode.window.showWarningMessage(
        `Jasper no longer has "${title}". Ask the assistant again to show it.`,
      );
      return;
    }
    if (needsAssistant(data, format)) {
      this.setAbout({ label: data.title, context: showAsContext(data, format) });
      this.post({ command: 'askFor', text: `Show it as ${FORMAT_LABELS[format]}` });
      return;
    }
    try {
      if (format === 'text') this.postLog({ command: 'shown', text: answerText(data) });
      else await this.deps.showAnswerAs(data, format);
      this.post({ command: 'shownAs', title, format });
    } catch (err) {
      void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
    }
  }

  /** A running answer keeps its Claude Code; the next question starts the newly chosen one, and
   *  says then if there is none. */
  private claudeSettingChanged(): void {
    if (this.child) this.restartBeforeNextSend = true;
    else void this.checkClaude();
  }

  private claudeSetting(): string {
    return vscode.workspace.getConfiguration('jasper.assistant').get<string>('claudePath', '');
  }

  /** Claude Code, found as `locateClaudeWith` says, the login shell asked once while the chat is
   *  open. `fresh` asks the shell again. */
  private async locateClaude(fresh = false): Promise<FoundClaude | undefined> {
    this.shellTimedOut = false;
    const { found, shellTimedOut } = await locateClaudeWith(() => {
      if (fresh || !this.shellAnswer) this.shellAnswer = askLoginShell();
      return this.shellAnswer;
    });
    this.shellTimedOut = shellTimedOut;
    return found;
  }

  /** Tell the page whether Claude Code can be found: it shows how to fix it when not, and, once it
   *  is found again, which one the chat will use. */
  private async checkClaude(fresh = false): Promise<FoundClaude | undefined> {
    const found = await this.locateClaude(fresh);
    this.postClaudeStatus(found);
    return found;
  }

  private postClaudeStatus(found: FoundClaude | undefined): void {
    if (AssistantPanel.current !== this) return;
    // Found again after the card said it was missing: say which one, once, as a start would.
    if (found && this.claudeMissingShown) this.noteClaudeUsed(found);
    this.claudeMissingShown = !found;
    this.post({
      command: 'claudeStatus',
      found: found ? describeClaude(found) : null,
      setting: this.claudeSetting(),
      folders: installFolders(process.platform),
      askedShell: process.platform !== 'win32',
      shellTimeoutSeconds: this.shellTimedOut ? LOGIN_SHELL_TIMEOUT_MS / 1000 : null,
    });
  }

  private async claudeAction(
    action: 'install' | 'choose' | 'openSetting' | 'retry',
  ): Promise<void> {
    switch (action) {
      case 'install':
        await vscode.env.openExternal(vscode.Uri.parse(CLAUDE_INSTALL_URL));
        return;
      case 'openSetting':
        await vscode.commands.executeCommand('workbench.action.openSettings', CLAUDE_PATH_SETTING);
        return;
      case 'choose': {
        const picked = await vscode.window.showOpenDialog({
          title: 'Choose the Claude Code program (claude)',
          openLabel: 'Use This Claude Code',
          canSelectFiles: true,
          canSelectFolders: false,
          canSelectMany: false,
        });
        if (!picked?.[0]) return;
        await vscode.workspace
          .getConfiguration('jasper.assistant')
          .update('claudePath', picked[0].fsPath, vscode.ConfigurationTarget.Global);
        // The configuration listener does this too; this one answers in a test's fake.
        this.claudeSettingChanged();
        return;
      }
      case 'retry':
        await this.checkClaude(true);
        return;
    }
  }

  private guiUpdates(): boolean {
    return showsResultsInJasper(this.deps.memento);
  }

  private savesPrompts(): boolean {
    return this.deps.workspaceMemento.get<boolean>(SAVE_PROMPTS_KEY, false);
  }

  /** The box's state, and the saved prompts for Up when it is ticked. */
  private postPromptHistory(): void {
    const save = this.savesPrompts();
    this.post({
      command: 'promptHistory',
      save,
      ...(save ? { prompts: this.deps.workspaceMemento.get<string[]>(SAVED_PROMPTS_KEY, []) } : {}),
    });
  }

  /** Keep `prompts` (the last {@link PROMPT_HISTORY_LIMIT}) on disk, or remove them. */
  private storePrompts(prompts: string[] | undefined): Promise<boolean> {
    return this.updateOrWarn(
      this.deps.workspaceMemento,
      SAVED_PROMPTS_KEY,
      prompts?.slice(-PROMPT_HISTORY_LIMIT),
    );
  }

  private async updateOrWarn(
    memento: vscode.Memento,
    key: string,
    value: unknown,
  ): Promise<boolean> {
    try {
      await memento.update(key, value);
      return true;
    } catch (err) {
      void vscode.window.showErrorMessage(
        `Jasper could not change your saved Assistant prompts: ${(err as Error).message}`,
      );
      return false;
    }
  }

  /** Send `text` to Claude; `question` is what the user typed, for Assistant Results. */
  private send(text: string, question: string): void {
    if (this.restartBeforeNextSend) {
      this.restartBeforeNextSend = false;
      this.killChild();
    }
    if (this.child) return this.write(this.child, text, question);
    const quick = searchForClaude(undefined, false);
    if (quick) {
      this.postClaudeStatus(quick);
      const child = this.startChild(quick);
      if (child) this.write(child, text, question);
      return;
    }
    const stops = this.stops;
    void this.checkClaude().then((found) => {
      // Stop, Clear or closing the chat while the search ran drops the question with it.
      if (!found || this.stops !== stops) return;
      const child = this.child ?? this.startChild(found);
      if (child) this.write(child, text, question);
    });
  }

  private noteClaudeUsed(claude: FoundClaude): void {
    if (AssistantPanel.conversation.claudePath === claude.path) return;
    AssistantPanel.conversation.claudePath = claude.path;
    this.postLog({ command: 'claudeUsed', text: describeClaude(claude) });
  }

  private write(child: ChildProcessWithoutNullStreams, text: string, question: string): void {
    const line = { type: 'user', message: { role: 'user', content: text } };
    this.lastAsked = { text, question };
    this.deps.heldDisplay.hold(question);
    child.stdin.write(JSON.stringify(line) + '\n');
  }

  private startChild(claude: FoundClaude): ChildProcessWithoutNullStreams | undefined {
    // `npm run compile` (the F5 task) only type-checks the proxy; `npm run bundle` builds it.
    if (!fs.existsSync(this.deps.proxyScriptPath)) {
      this.postLog({
        command: 'error',
        text: `Jasper's MCP proxy has not been built: ${this.deps.proxyScriptPath} is missing. Run \`npm run bundle\`.`,
      });
      return undefined;
    }
    const mcpConfig = {
      mcpServers: {
        jasper: {
          type: 'stdio',
          // VS Code's own Node: Claude Code's native installer brings none, so `node` may not be
          // on the PATH.
          command: process.execPath,
          args: [this.deps.proxyScriptPath, '--proxy-socket', this.deps.socketPath()],
          env: { ELECTRON_RUN_AS_NODE: '1' },
        },
      },
    };
    const args = [
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--mcp-config',
      JSON.stringify(mcpConfig),
      '--strict-mcp-config',
      // No built-in tools (Bash, Edit, Read...): the only reach is through Jasper's tools.
      '--tools',
      '',
      '--allowedTools',
      'mcp__jasper',
      '--permission-prompts',
      'none',
      // Without this the user's own CLAUDE.md files and hooks steer the assistant too.
      '--setting-sources',
      '',
      '--append-system-prompt',
      SYSTEM_PROMPT,
      ...(this.guiUpdates() ? [] : ['--disallowedTools', ...GUI_TOOLS]),
    ];
    const { sessionId } = AssistantPanel.conversation;
    if (sessionId) {
      args.push('--resume', sessionId);
    }
    const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? os.homedir();
    this.noteClaudeUsed(claude);

    let child: ChildProcessWithoutNullStreams;
    try {
      // A tool waiting for the user's approval must not time out first.
      child = spawn(claude.command, [...claude.prefix, ...args], {
        cwd,
        env: {
          ...process.env,
          MCP_TOOL_TIMEOUT: String(APPROVAL_WAIT_MS + 60_000),
          ...(claude.viaNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
        },
      });
    } catch (err) {
      this.postLog({ command: 'error', text: `Could not start Claude Code: ${String(err)}` });
      return undefined;
    }
    this.child = child;

    // Each process reads its own output. One that was stopped or replaced (Stop, Clear, the
    // Show-results box) can still flush a last `result` and its session id: taken as the current
    // one's, it would resume the cleared conversation and release the next answer's held displays.
    let stdout = '';
    let printed = false;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (this.child !== child) return;
      stdout += chunk;
      let newline: number;
      // A line can replace this process (askWithoutSession), so each line checks again.
      while (this.child === child && (newline = stdout.indexOf('\n')) >= 0) {
        const line = stdout.slice(0, newline).trim();
        stdout = stdout.slice(newline + 1);
        if (line) {
          printed = true;
          this.onLine(child, line);
        }
      }
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    // A process that could not start (ENOENT) or has gone: `error` or `close` says so, once. The
    // question written to its stdin then fails too; without a listener that is an uncaught error
    // in the extension host.
    let failed = false;
    child.stdin.on('error', () => {});
    child.on('error', (err: NodeJS.ErrnoException) => {
      failed = true;
      // Gone since it was found (an update removed it): with no other, the page says how to fix it.
      if (err.code !== 'ENOENT') {
        this.postLog({ command: 'error', text: `Claude Code failed: ${err.message}` });
        return;
      }
      void this.checkClaude().then((other) => {
        if (!other || AssistantPanel.current !== this) return;
        // Still there, so something it needs is missing, such as a script's interpreter.
        const text =
          other.path === claude.path
            ? `Claude Code at ${claude.path} could not start: ${err.message}`
            : `Claude Code is no longer at ${claude.path}. Send the question again.`;
        this.postLog({ command: 'error', text });
      });
    });
    child.on('close', (code, signal) => {
      // A Claude Code that does not report why it could not start says so only on stderr, naming
      // the session it could not find.
      if (
        this.child === child &&
        sessionId &&
        !printed &&
        code !== 0 &&
        stderr.includes(sessionId)
      ) {
        return this.askWithoutSession(child);
      }
      if (this.child === child) {
        this.child = undefined;
        // Stopped or crashed mid-answer: no `result` comes, but what was done so far still shows.
        void this.showHeld();
      }
      if (!failed && !this.killed.has(child) && signal === null && code !== 0) {
        this.postLog({
          command: 'error',
          text: `Claude Code exited with code ${code}.${stderr ? '\n' + stderr.trim() : ''}`,
        });
      }
    });
    return child;
  }

  /** One line of the current Claude Code's stream-json output. */
  private onLine(child: ChildProcessWithoutNullStreams, line: string): void {
    let event: { type?: string; session_id?: string; startup_failure_reason?: string };
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    if (event.startup_failure_reason === 'resume_target_not_found') {
      return this.askWithoutSession(child);
    }
    // Saved at once: VS Code may quit before the answer's result.
    if (event.session_id && event.session_id !== AssistantPanel.conversation.sessionId) {
      AssistantPanel.conversation.sessionId = event.session_id;
      AssistantPanel.saveConversation();
    }
    // Streamed deltas and the start-up notice only matter live; the complete events replace them.
    if (event.type === 'stream_event' || event.type === 'system') {
      this.post({ command: 'event', event });
    } else {
      this.postLog({ command: 'event', event });
    }
    if (event.type === 'result') {
      AssistantPanel.saveConversation();
      void this.showHeld();
    }
  }

  /** Claude Code can't find the session to resume: it keeps sessions by folder, deletes old ones,
   *  and can't read one in a folder that isn't there for now. Ask the same question again in a
   *  new session, after saying why the answer may not know what was said before. */
  private askWithoutSession(child: ChildProcessWithoutNullStreams): void {
    this.killed.add(child);
    // Today's Claude Code exits by itself after a refused start; this covers one that doesn't.
    child.kill();
    this.child = undefined;
    AssistantPanel.conversation.sessionId = undefined;
    this.postLog({ command: 'note', text: SESSION_GONE_NOTE });
    if (this.lastAsked) this.send(this.lastAsked.text, this.lastAsked.question);
  }

  /** Show what the answer's tools held back. That may open an editor over this tab (a class
   *  definition lands in the active group, which is this one), so then bring the answer back beside
   *  it, for the user to read the end of it. */
  private async showHeld(): Promise<void> {
    await this.deps.heldDisplay.release();
    if (!this.panel.visible) {
      this.panel.reveal(vscode.ViewColumn.Beside, true);
    }
  }

  private postToolSession(): void {
    this.post({ command: 'toolSession', session: this.deps.toolSession() ?? null });
  }

  private postLog(message: LogMessage): void {
    AssistantPanel.conversation.log.push(message);
    // An answer's events are saved with its result, not one by one.
    if (message.command !== 'event') AssistantPanel.saveConversation();
    this.post(message);
  }

  private post(message: unknown): void {
    void this.panel.webview.postMessage(message);
  }

  private killChild(): void {
    this.stops++;
    for (const id of [...this.approvals.keys()]) this.settleApproval(id, undefined);
    const child = this.child;
    this.child = undefined;
    if (child) {
      this.killed.add(child);
      child.kill();
    }
    // An answer cut short shows what its tools did so far; `close` will not, as this is no longer
    // the current child. Not showHeld: this also runs as the panel is disposed.
    void this.deps.heldDisplay.release();
  }

  private dispose(): void {
    AssistantPanel.current = undefined;
    this.killChild();
    // The end of an answer cut short, which no result saved.
    AssistantPanel.saveConversation();
    while (this.disposables.length) {
      this.disposables.pop()?.dispose();
    }
    this.panel.dispose();
  }

  private getHtml(): string {
    const nonce = crypto.randomBytes(16).toString('hex');
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <title>Jasper Assistant</title>
  <style>${CSS}</style>
</head>
<body>
  <header class="top">
    <div id="status" class="status" hidden></div>
    <span class="experimental" title="Still in development: it may not work for you yet">Experimental</span>
  </header>
  <main id="log" class="log" aria-live="polite"></main>
  <div id="working" class="working" hidden>
    <span class="spinner"></span><span id="workingLabel"></span><span id="workingTime" class="time"></span>
  </div>
  <label class="option"><input type="checkbox" id="guiUpdates" checked> Show results in Jasper (if possible)</label>
  <div class="option prompts"><label><input type="checkbox" id="savePrompts"> Save my prompts between sessions</label><button type="button" id="clearHistory" class="link" title="Forget every earlier prompt: Up brings none back">Clear history</button></div>
  <div id="about" class="about" hidden><span>About:</span><span id="aboutLabel"></span><button type="button" id="aboutClear" title="Ask without it" aria-label="Ask without it">${SYMBOLS.close.glyph}</button></div>
  <form id="composer" class="composer">
    <textarea id="input" rows="3" placeholder="Ask about your GemStone code or data, ask for new classes, or ask how long something takes. Enter sends, Shift+Enter for a new line, /help for more."></textarea>
    <div class="buttons">
      <button type="button" id="newConversation" class="secondary">Clear</button>
      <button type="button" id="stop" class="secondary" hidden>Stop</button>
      <button type="submit" id="send">Send</button>
    </div>
  </form>
  <script nonce="${nonce}">${assistantViewJs}</script>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    JasperAssistantView.init(document, vscode);
    vscode.postMessage({ command: 'ready' });
  </script>
</body>
</html>`;
  }
}

const CSS = `
:root {
  --line: var(--vscode-widget-border, rgba(128,128,128,.22));
  --muted: var(--vscode-descriptionForeground);
  --ok: var(--vscode-testing-iconPassed, #2ea043);
  --bad: var(--vscode-errorForeground, #f14c4c);
  --warn: var(--vscode-editorWarning-foreground, #cca700);
}
* { box-sizing: border-box; }
html, body { height: 100%; }
body {
  margin: 0; display: flex; flex-direction: column;
  font-family: var(--vscode-font-family); font-size: var(--vscode-font-size);
  color: var(--vscode-foreground); background: var(--vscode-editor-background);
}
.top { display: flex; align-items: stretch; border-bottom: 1px solid var(--line); }
.status {
  flex: 1; padding: .5rem 1rem; color: var(--warn);
  display: flex; gap: .75rem; align-items: center; flex-wrap: wrap;
}
.experimental {
  margin: auto .75rem auto auto; padding: .05rem .5rem; border-radius: 10px; font-size: .85em;
  color: var(--muted); border: 1px solid var(--line); white-space: nowrap;
}
.status.ok { color: var(--muted); }
.status.alert {
  color: var(--vscode-inputValidation-errorForeground, var(--vscode-foreground));
  background: var(--vscode-inputValidation-errorBackground, rgba(241, 76, 76, .15));
  border-bottom: 2px solid var(--bad); font-weight: 600;
}
.log { flex: 1; overflow-y: auto; padding: 1rem; }
.msg { margin: 0 0 1rem; line-height: 1.5; max-width: 90ch; overflow-wrap: break-word; }
.msg.user {
  background: var(--vscode-input-background); border: 1px solid var(--line);
  border-radius: 4px; padding: .5rem .75rem; white-space: pre-wrap;
}
.msg.assistant p { margin: .4rem 0; }
.msg.assistant pre, .tool pre {
  background: var(--vscode-textCodeBlock-background); padding: .5rem .75rem; border-radius: 3px;
  overflow-x: auto; font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size);
}
.msg.assistant table { border-collapse: collapse; margin: .4rem 0; display: block; overflow-x: auto; }
.msg.assistant th, .msg.assistant td { border: 1px solid var(--line); padding: .2rem .5rem; text-align: left; vertical-align: top; }
.msg.assistant th { background: var(--vscode-textCodeBlock-background); }
code { font-family: var(--vscode-editor-font-family); }
code.mlink { color: var(--vscode-textLink-foreground); cursor: pointer; text-decoration: underline; }
.msg.error { color: var(--bad); white-space: pre-wrap; }
.msg.meta { color: var(--muted); font-size: .85em; }
.tool { margin: 0 0 .75rem; border: 1px solid var(--line); border-radius: 4px; max-width: 90ch; }
.tool summary { cursor: pointer; padding: .35rem .6rem; display: flex; gap: .5rem; align-items: baseline; }
.tool summary .name { font-family: var(--vscode-editor-font-family); font-weight: 600; }
.tool summary .args { color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
.tool summary .state::before { content: '${SYMBOLS.toolRunning.glyph}'; }
.tool.done summary .state::before { content: '${SYMBOLS.toolDone.glyph}'; color: var(--ok); }
.tool.failed summary .state::before { content: '${SYMBOLS.toolFailed.glyph}'; color: var(--bad); }
.tool .body { padding: 0 .6rem .5rem; }
.tool .label { color: var(--muted); font-size: .85em; margin-top: .4rem; }
.tool pre { max-height: 24rem; overflow: auto; white-space: pre-wrap; margin: .25rem 0; }
.working { display: flex; align-items: center; gap: .5rem; padding: .4rem 1rem; color: var(--muted); border-top: 1px solid var(--line); }
.working[hidden] { display: none; }
.working .time { margin-left: auto; font-variant-numeric: tabular-nums; }
.spinner {
  width: .85rem; height: .85rem; border-radius: 50%; flex: none;
  border: 2px solid var(--line); border-top-color: var(--vscode-progressBar-background, #0e70c0);
  animation: spin .8s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
.option { padding: .4rem 1rem 0; color: var(--muted); display: flex; gap: .4rem; align-items: center; border-top: 1px solid var(--line); }
.option.prompts { border-top: none; padding-top: .2rem; }
.option.prompts label { display: flex; gap: .4rem; align-items: center; }
button.link { background: none; color: var(--vscode-textLink-foreground); padding: 0 .2rem; margin-left: auto; }
button.link:hover { text-decoration: underline; background: none; }
.gui-result {
  display: flex; align-items: center; gap: .75rem; flex-wrap: wrap; max-width: 90ch;
  margin: 0 0 1rem; padding: .6rem .8rem; border-radius: 4px;
  border: 1px solid var(--vscode-focusBorder);
  background: var(--vscode-editor-inactiveSelectionBackground, rgba(128,128,128,.12));
}
.gui-result .headline { font-weight: 600; }
.gui-result .count { color: var(--muted); }
.gui-result .pattern { color: var(--muted); flex-basis: 100%; }
.gui-result > button { margin-left: auto; }
.show-as { flex-basis: 100%; display: flex; gap: .35rem; align-items: center; flex-wrap: wrap; color: var(--muted); }
.show-as button {
  padding: .1rem .55rem; border-radius: 10px; cursor: pointer; font: inherit; font-size: .9em;
  color: var(--vscode-foreground); background: transparent; border: 1px solid var(--line);
}
.show-as button[aria-pressed="true"] {
  color: var(--vscode-button-foreground); background: var(--vscode-button-background);
  border-color: var(--vscode-button-background);
}
.msg.shown { border-left: 3px solid var(--line); padding-left: .6rem; }
.msg.approval {
  max-width: 90ch; padding: .6rem .8rem; border-radius: 4px;
  border: 1px solid var(--vscode-inputValidation-warningBorder, var(--vscode-focusBorder));
  background: var(--vscode-inputValidation-warningBackground, var(--vscode-editorWidget-background));
}
.msg.approval .approval-title { font-weight: 600; }
.msg.approval ul { margin: .4rem 0; padding-left: 1.2rem; }
.msg.approval li { margin: .2rem 0; }
.msg.approval li.not-allowed { color: var(--muted); }
.msg.approval ul.choices { list-style: none; padding-left: 0; }
.msg.approval ul.choices pre { margin-left: 1.5rem; }
.msg.approval.answered { border-color: var(--line); background: none; }
.msg.approval pre { margin: .3rem 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.msg.approval .approval-buttons, .msg.claude-missing .claude-buttons { display: flex; gap: .5rem; flex-wrap: wrap; }
.msg.claude-missing {
  max-width: 90ch; padding: .6rem .8rem; border-radius: 4px;
  border: 1px solid var(--vscode-inputValidation-errorBorder, var(--bad));
}
.msg.claude-missing .claude-title { font-weight: 600; }
.msg.claude-missing p { margin: .4rem 0; }
.msg.shown .shown-by { color: var(--muted); font-size: .85em; }
.about { margin: .4rem 1rem 0; padding: .2rem .5rem; display: flex; gap: .4rem; align-items: center; border-left: 3px solid var(--vscode-focusBorder); background: var(--vscode-editorWidget-background); color: var(--muted); }
.about[hidden] { display: none; }
.about #aboutLabel { color: var(--vscode-foreground); flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.about button { background: none; border: none; color: inherit; cursor: pointer; padding: 0 .2rem; }
.msg .about-line { color: var(--muted); font-size: .9em; margin-bottom: .2rem; }
.composer { border-top: 1px solid var(--line); padding: .6rem 1rem; display: flex; gap: .5rem; align-items: flex-end; }
textarea {
  flex: 1; resize: vertical; font-family: inherit; font-size: inherit;
  color: var(--vscode-input-foreground); background: var(--vscode-input-background);
  border: 1px solid var(--vscode-input-border, var(--line)); padding: .4rem .5rem;
}
textarea:focus { outline: 1px solid var(--vscode-focusBorder); }
.buttons { display: flex; flex-direction: column; gap: .35rem; }
button {
  font-family: inherit; font-size: inherit; padding: .3rem .8rem; border: none; border-radius: 2px; cursor: pointer;
  background: var(--vscode-button-background); color: var(--vscode-button-foreground);
}
button:hover { background: var(--vscode-button-hoverBackground); }
button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
button:disabled { opacity: .5; cursor: default; }
`;

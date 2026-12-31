// A question asked from inside a diagram, answered in a pop-up there: a one-off Claude Code run,
// apart from the chat's conversation, that can read the stone through Jasper's tools but not
// change it or open a display.

import * as fs from 'fs';
import * as os from 'os';
import * as vscode from 'vscode';
import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import type { FoundClaude } from './findClaude';

/** The tools a quick answer may use: those that only read. Not the failing-test tools, which run
 *  the user's tests, and a test can change objects or commit. Any other is refused, since
 *  `--permission-prompts none` refuses what is not allowed. */
export const QUICK_ASK_TOOLS = [
  'describe_class',
  'export_class_source',
  'find_implementors',
  'find_references_to',
  'find_senders',
  'find_starting_points',
  'get_class_definition',
  'get_class_hierarchy',
  'get_method_source',
  'list_all_classes',
  'list_classes',
  'list_dictionaries',
  'list_dictionary_entries',
  'list_methods',
  'list_test_classes',
  'search_method_source',
  'status',
].map((t) => 'mcp__jasper__' + t);

export const QUICK_ASK_PROMPT = `You are the Jasper Assistant, inside Jasper, a VS Code IDE for GemStone/S Smalltalk. The user asked a quick question from a diagram they are looking at, and your answer shows in a small pop-up beside it, as plain text.
Answer in a few sentences, or a short numbered list: no headings, no tables. Plain words first. Put code names in backticks.
Use the Jasper tools to read the stone when the answer depends on its code, and say what you read. You cannot change anything, and you cannot open displays.`;

/** What a quick question is sent as: what the diagram shows, then the question. */
export function quickAskMessage(question: string, about: string): string {
  return about ? `${about}\n\nTheir question: ${question}` : question;
}

/** The arguments `claude` is started with to answer one quick question. The question goes on
 *  its input instead: a command line shows in `ps`, and Windows caps one near 32,000 characters. */
export function quickAskArgs(mcpConfig: object): string[] {
  return [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--no-session-persistence',
    '--mcp-config',
    JSON.stringify(mcpConfig),
    '--strict-mcp-config',
    '--tools',
    '',
    '--allowedTools',
    ...QUICK_ASK_TOOLS,
    '--permission-prompts',
    'none',
    '--setting-sources',
    '',
    '--append-system-prompt',
    QUICK_ASK_PROMPT,
  ];
}

/** What one line of Claude Code's stream-json output means for the pop-up. */
export type QuickEvent =
  | { kind: 'text'; text: string }
  | { kind: 'reading'; tool: string }
  | { kind: 'done'; text: string; error?: string };

export function quickEvent(line: string): QuickEvent | undefined {
  let e: Record<string, unknown>;
  try {
    e = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (e.type === 'stream_event') {
    const ev = e.event as Record<string, unknown> | undefined;
    const delta = ev?.delta as Record<string, unknown> | undefined;
    if (ev?.type === 'content_block_delta' && delta?.type === 'text_delta') {
      return { kind: 'text', text: String(delta.text ?? '') };
    }
    const block = ev?.content_block as Record<string, unknown> | undefined;
    if (ev?.type === 'content_block_start' && block?.type === 'tool_use') {
      return { kind: 'reading', tool: String(block.name ?? '').replace(/^mcp__jasper__/, '') };
    }
    return undefined;
  }
  if (e.type === 'result') {
    const text = typeof e.result === 'string' ? e.result : '';
    if (e.is_error || e.subtype !== 'success') {
      return { kind: 'done', text: '', error: text || String(e.subtype ?? 'error') };
    }
    return { kind: 'done', text };
  }
  return undefined;
}

/** What a page is told about its question `id`. */
export type QuickReply =
  | { command: 'quickText'; id: number; text: string }
  | { command: 'quickReading'; id: number; tool: string }
  | { command: 'quickDone'; id: number; text: string; error?: string };

export interface QuickAskDeps {
  findClaude(): FoundClaude | undefined | Promise<FoundClaude | undefined>;
  proxyScriptPath: string;
  socketPath(): string;
}

/**
 * Answers the diagrams' quick questions, each with a Claude Code process of its own that ends
 * with its answer; a page's next question, or closing it, stops the one before.
 */
export class QuickAsk {
  private readonly running = new Map<object, ChildProcessWithoutNullStreams>();
  /** Each page's latest question, so one asked again or stopped while Claude is looked for
   *  never starts. */
  private readonly latest = new Map<object, number>();
  private asked = 0;

  constructor(private readonly deps: QuickAskDeps) {}

  /** Answer `question`, asked from `page` about `about`, through `reply`. */
  async ask(
    page: object,
    id: number,
    question: string,
    about: string,
    reply: (r: QuickReply) => void,
  ): Promise<void> {
    this.stop(page);
    const asked = ++this.asked;
    this.latest.set(page, asked);
    const fail = (error: string) => reply({ command: 'quickDone', id, text: '', error });
    let claude: FoundClaude | undefined;
    try {
      claude = await this.deps.findClaude();
    } catch (err) {
      if (this.latest.get(page) !== asked) return;
      this.latest.delete(page);
      return fail(
        `Could not look for Claude Code: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (this.latest.get(page) !== asked) return;
    this.latest.delete(page);
    if (!claude) {
      return fail(
        'Claude Code was not found. Open the Jasper Assistant to see how to install it or say where it is.',
      );
    }
    if (!fs.existsSync(this.deps.proxyScriptPath)) {
      return fail(`Jasper's MCP proxy has not been built: run \`npm run bundle\`.`);
    }
    const mcpConfig = {
      mcpServers: {
        jasper: {
          type: 'stdio',
          command: process.execPath,
          args: [this.deps.proxyScriptPath, '--proxy-socket', this.deps.socketPath()],
          env: { ELECTRON_RUN_AS_NODE: '1' },
        },
      },
    };
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(claude.command, [...claude.prefix, ...quickAskArgs(mcpConfig)], {
        cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? os.homedir(),
        env: { ...process.env, ...(claude.viaNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
      });
    } catch (err) {
      return fail(`Could not start Claude Code: ${String(err)}`);
    }
    this.running.set(page, child);
    let done = false;
    let out = '';
    let stderr = '';
    const finish = (r: QuickReply) => {
      if (done) return;
      done = true;
      if (this.running.get(page) === child) this.running.delete(page);
      reply(r);
    };
    child.stdin.on('error', () => {});
    child.stdin.end(quickAskMessage(question, about));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      out += chunk;
      let nl: number;
      while ((nl = out.indexOf('\n')) >= 0) {
        const e = quickEvent(out.slice(0, nl).trim());
        out = out.slice(nl + 1);
        if (!e || done) continue;
        if (e.kind === 'text') reply({ command: 'quickText', id, text: e.text });
        else if (e.kind === 'reading') reply({ command: 'quickReading', id, tool: e.tool });
        else finish({ command: 'quickDone', id, text: e.text, error: e.error });
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', (err) => finish({ command: 'quickDone', id, text: '', error: err.message }));
    child.on('close', (code, signal) => {
      if (signal) return finish({ command: 'quickDone', id, text: '', error: 'Stopped.' });
      finish({
        command: 'quickDone',
        id,
        text: '',
        error: `Claude Code ended without an answer (code ${code}).${stderr ? ' ' + stderr.trim() : ''}`,
      });
    });
  }

  /** Stop `page`'s question, if one is being answered. */
  stop(page: object): void {
    this.latest.delete(page);
    this.running.get(page)?.kill();
    this.running.delete(page);
  }

  /** Stop every question still being answered, as the extension shuts down. */
  dispose(): void {
    for (const child of this.running.values()) child.kill();
    this.running.clear();
    this.latest.clear();
  }
}

/** Moves a quick question and its answer into the Jasper Assistant's chat, which a follow-up
 *  there then continues (registered in extension.ts). */
export const CARRY_QUICK_ANSWER_COMMAND = 'jasper.carryQuickAnswer';

/** A quick question and its answer, as moved into the chat: `label` names where it was asked,
 *  `context` is what Claude was told there. */
export interface CarriedAnswer {
  label: string;
  context: string;
  question: string;
  answer: string;
}

/** Move `carried` into the chat. */
export function carryToChat(carried: CarriedAnswer): void {
  void vscode.commands.executeCommand(CARRY_QUICK_ANSWER_COMMAND, carried);
}

/** What a diagram page sends about its quick questions. */
export type QuickMessage =
  | { command: 'quickAsk'; id: number; question: string; selection?: string }
  | { command: 'quickStop' }
  | { command: 'quickToChat'; question: string; answer: string; selection?: string };

export function isQuickMessage(m: { command: string }): m is QuickMessage {
  return m.command === 'quickAsk' || m.command === 'quickStop' || m.command === 'quickToChat';
}

/** `selection` as the line saying what the user selected, or nothing. */
export function selectedLine(selection: string | undefined): string {
  return selection ? `\nThey selected this text in it: "${selection}"` : '';
}

/**
 * Handle a page's quick-question message `m`. `about` says what the diagram shows, for Claude;
 * `title` names it in the chat. Without `quick` (no Jasper Assistant) the page is told why.
 */
export function onQuickMessage(
  quick: QuickAsk | undefined,
  page: object,
  m: QuickMessage,
  about: string,
  title: string,
  post: (r: QuickReply) => void,
): void {
  if (m.command === 'quickStop') return quick?.stop(page);
  if (m.command === 'quickToChat') {
    quick?.stop(page);
    return carryToChat({ label: title, context: about, question: m.question, answer: m.answer });
  }
  if (!quick) {
    post({
      command: 'quickDone',
      id: m.id,
      text: '',
      error: 'The Jasper Assistant is off: turn on jasper.mcp.enabled to ask it questions.',
    });
    return;
  }
  void quick.ask(page, m.id, m.question, about, post);
}

export { setQuickAsk, quickAskNow } from './quickAskHolder';

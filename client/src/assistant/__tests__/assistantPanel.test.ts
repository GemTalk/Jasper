import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('child_process', () => ({ spawn: vi.fn() }));
vi.mock('fs', async (original) => ({
  ...(await original<typeof import('fs')>()),
  // The MCP proxy the panel starts Claude Code with: built, as far as these tests are concerned.
  existsSync: vi.fn(() => true),
}));

import { spawn } from 'child_process';

import * as vscode from 'vscode';
import {
  APPROVAL_WAIT_MS,
  AssistantPanel,
  AssistantPanelDeps,
  SYSTEM_PROMPT,
} from '../assistantPanel';
import { AnswerData, AnswerStore } from '../answerFormats';
import { HeldDisplay } from '../heldDisplay';

const methods: AnswerData = {
  kind: 'methods',
  title: 'Lending',
  methods: [
    {
      dictName: 'UserGlobals',
      className: 'Library',
      isMeta: false,
      selector: 'lend:to:',
      category: 'x',
      environmentId: 0,
    },
  ],
};
const classesAlone: AnswerData = {
  kind: 'classes',
  title: 'Classes that implement add:',
  classes: [{ dictIndex: 1, dictName: 'Globals', className: 'Set' }],
};

const highlights: AnswerData = {
  kind: 'highlights',
  title: 'Where lend:to: checks',
  method: methods.methods[0],
  source: 'lend: b to: p\n\t^b',
  highlights: [{ code: '^b', lines: [[2, 2]] }],
};

const inspected: AnswerData = {
  kind: 'object',
  title: 'The Config global',
  sessionId: 1,
  oop: '123',
  className: 'Dictionary',
  printString: 'a Dictionary',
  slots: [],
  items: [],
  itemKind: 'entries',
  itemCount: 0,
};

type Msg = Record<string, unknown>;

/** The chat panel, opened on fake deps, with a way to play its page and see what it posted. The
 *  panel does not wait for its handler, so an effect after the handler's first wait is waited for. */
function open() {
  const answers = new AnswerStore();
  answers.remember(methods);
  answers.remember(classesAlone);
  answers.remember(highlights);
  answers.remember(inspected);
  const deps: AssistantPanelDeps = {
    extensionPath: '/ext',
    socketPath: () => '/sock',
    proxyScriptPath: '/proxy.js',
    toolSession: () => 'DataCurator on gs64stone (id 1)',
    memento: { get: (_k: string, d: unknown) => d, update: vi.fn() } as unknown as vscode.Memento,
    heldDisplay: new HeldDisplay(() => {}),
    answers,
    selectAnswerTab: vi.fn(),
    revealChart: vi.fn(() => true),
    showAnswerAs: vi.fn(async () => {}),
  };
  AssistantPanel.show(deps);
  const panel = vi.mocked(vscode.window.createWebviewPanel).mock.results.at(-1)!.value;
  const handler = vi.mocked(panel.webview.onDidReceiveMessage).mock.calls[0][0] as (
    m: Msg,
  ) => Promise<void>;
  const posted = (): Msg[] =>
    vi.mocked(panel.webview.postMessage).mock.calls.map((c: unknown[]) => c[0] as Msg);
  return { deps, panel, send: (m: Msg) => handler(m), posted };
}

describe('Show Answer As, in the chat panel', () => {
  let opened: ReturnType<typeof open>;

  beforeEach(() => {
    vi.clearAllMocks();
    opened = open();
  });

  afterEach(() => opened.panel.dispose());

  it('writes the answer into the chat for Text in Chat', async () => {
    await opened.send({ command: 'showAs', title: 'Lending', format: 'text' });

    expect(opened.posted()).toContainEqual(
      expect.objectContaining({ command: 'shown', text: expect.stringContaining('**Lending**') }),
    );
    expect(opened.deps.showAnswerAs).not.toHaveBeenCalled();
  });

  it("redraws the answer's tab in another format, and says which it shows", async () => {
    await opened.send({ command: 'showAs', title: 'Lending', format: 'byClass' });

    expect(opened.deps.showAnswerAs).toHaveBeenCalledWith(methods, 'byClass');
    await vi.waitFor(() =>
      expect(opened.posted()).toContainEqual({
        command: 'shownAs',
        title: 'Lending',
        format: 'byClass',
      }),
    );
  });

  it('asks the assistant for a format Jasper cannot make from what it has', async () => {
    await opened.send({ command: 'showAs', title: 'Classes that implement add:', format: 'trail' });

    expect(opened.deps.showAnswerAs).not.toHaveBeenCalled();
    expect(opened.posted()).toContainEqual({
      command: 'about',
      label: 'Classes that implement add:',
    });
    expect(opened.posted()).toContainEqual({ command: 'askFor', text: 'Show it as Steps' });
  });

  it('says when it no longer has the answer', async () => {
    await opened.send({ command: 'showAs', title: 'Long gone', format: 'list' });

    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining('"Long gone"'),
    );
  });

  it('offers the formats that fit less well under More…, and shows the one picked', async () => {
    vi.mocked(vscode.window.showQuickPick).mockImplementationOnce(async (items) => {
      const list = (await items) as { label: string; id: string }[];
      return list.find((i) => i.label === 'Steps');
    });

    await opened.send({ command: 'showAsMore', title: 'Lending' });

    await vi.waitFor(() => expect(opened.deps.showAnswerAs).toHaveBeenCalledWith(methods, 'trail'));
    const offered = (await vi.mocked(vscode.window.showQuickPick).mock.calls[0][0]) as {
      label: string;
      detail?: string;
    }[];
    expect(offered.find((i) => i.label === 'Steps')?.detail).toMatch(/^Steps in order/);
  });

  it("brings up an answer's chart tab from its card, leaving Assistant Results alone", async () => {
    await opened.send({ command: 'revealResults', title: 'Lending', format: 'barChart' });

    expect(opened.deps.revealChart).toHaveBeenCalledWith('Lending');
    expect(opened.deps.selectAnswerTab).not.toHaveBeenCalled();
  });

  it("draws an answer's chart tab again from its card when the user closed it", async () => {
    vi.mocked(opened.deps.revealChart).mockReturnValueOnce(false);

    await opened.send({ command: 'revealResults', title: 'Lending', format: 'barChart' });

    await vi.waitFor(() =>
      expect(opened.deps.showAnswerAs).toHaveBeenCalledWith(methods, 'barChart'),
    );
    expect(opened.deps.selectAnswerTab).not.toHaveBeenCalled();
  });

  it("highlights an answer's code again from its card, in the method's editor", async () => {
    await opened.send({
      command: 'revealResults',
      title: 'Where lend:to: checks',
      format: 'highlights',
    });

    await vi.waitFor(() =>
      expect(opened.deps.showAnswerAs).toHaveBeenCalledWith(highlights, 'highlights'),
    );
    expect(opened.deps.selectAnswerTab).not.toHaveBeenCalled();
  });

  it('opens an inspected object again from its card', async () => {
    await opened.send({
      command: 'revealResults',
      title: 'The Config global',
      format: 'inspector',
    });

    await vi.waitFor(() =>
      expect(opened.deps.showAnswerAs).toHaveBeenCalledWith(inspected, 'inspector'),
    );
    expect(opened.deps.selectAnswerTab).not.toHaveBeenCalled();
  });

  it("brings up an answer's tab from its card", async () => {
    await opened.send({ command: 'revealResults', title: 'Lending' });

    expect(opened.deps.selectAnswerTab).toHaveBeenCalledWith('Lending');
  });
});

describe('a prompt to change and send again', () => {
  afterEach(() => vi.mocked(vscode.window.createWebviewPanel).mock.results.at(-1)?.value.dispose());

  it('reaches the message box of a chat that opens for it, once its page is ready', async () => {
    vi.clearAllMocks();
    const { deps, send, posted } = open();

    AssistantPanel.draft(deps, 'Show the locks again, for a minute');
    await send({ command: 'ready' });

    const drafts = posted().filter((m) => m.command === 'draft');
    expect(drafts.at(-1)).toEqual({ command: 'draft', text: 'Show the locks again, for a minute' });
  });
});

describe("the assistant's instructions about history and settings", () => {
  it('send a question about how a method changed to its Method History', () => {
    const line = SYSTEM_PROMPT.split('\n').find((l) => l.includes('show_method_history_in_jasper'));

    expect(line).toMatch(/how a method changed, who changed it or what it used to be/);
  });

  it('send a question about stone or gem settings to the configuration, filtered', () => {
    const line = SYSTEM_PROMPT.split('\n').find((l) => l.includes('show_configuration_in_jasper'));

    expect(line).toMatch(/stone or gem configuration settings.*filtered/);
  });
});

describe("the assistant's instructions about speed", () => {
  it('send a question about how long something takes to the profiler, unasked', () => {
    const line = SYSTEM_PROMPT.split('\n').find((l) => l.includes('profile_in_jasper'));

    expect(line).toMatch(/any question about time or speed/);
    expect(line).toMatch(/timing or benchmarking it/);
    expect(line).toMatch(/need not ask for a profile/);
  });

  it('profile a question about time that also asks what something finds', () => {
    expect(SYSTEM_PROMPT).toMatch(/both about time and what something finds, profile it/);
  });

  it('offer a profile after timing code some other way', () => {
    expect(SYSTEM_PROMPT).toMatch(/timed code some other way, offer to profile it/);
  });
});

/** A Claude Code process that the test speaks for: what it prints, and how it ends. */
function fakeClaude() {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    kill: vi.fn(),
  });
  const say = (event: object) => child.stdout.write(JSON.stringify(event) + '\n');
  return { child, say };
}

describe('the Claude Code process behind the chat', () => {
  let opened: ReturnType<typeof open>;
  let processes: ReturnType<typeof fakeClaude>[];

  beforeEach(() => {
    vi.clearAllMocks();
    processes = [];
    vi.mocked(spawn).mockImplementation(() => {
      const fake = fakeClaude();
      processes.push(fake);
      return fake.child as unknown as ReturnType<typeof spawn>;
    });
    opened = open();
  });

  afterEach(() => {
    void opened.send({ command: 'newConversation' });
    opened.panel.dispose();
  });

  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const resumes = () =>
    vi.mocked(spawn).mock.calls.map((c) => (c[1] as string[]).includes('--resume'));

  it("lets nothing a cleared conversation's process still prints reach the new one", async () => {
    await opened.send({ command: 'send', text: 'first question' });
    await opened.send({ command: 'newConversation' });

    processes[0].say({ type: 'result', subtype: 'success', session_id: 'old-session' });
    await flush();
    await opened.send({ command: 'send', text: 'a fresh question' });

    expect(resumes()).toEqual([false, false]);
    expect(opened.posted().filter((m) => m.command === 'event')).toEqual([]);
  });

  it("does not let a stopped answer's last words release the next answer's held displays", async () => {
    const release = vi.spyOn(opened.deps.heldDisplay, 'release');
    await opened.send({ command: 'send', text: 'first question' });
    await opened.send({ command: 'stop' });
    await opened.send({ command: 'send', text: 'second question' });
    const releasedSoFar = release.mock.calls.length;

    processes[0].say({ type: 'result', subtype: 'success', session_id: 's1' });
    await flush();

    expect(release.mock.calls.length).toBe(releasedSoFar);
  });

  it('keeps the session of the process that is answering, to resume it next time', async () => {
    await opened.send({ command: 'send', text: 'a question' });

    processes[0].say({ type: 'system', subtype: 'init', session_id: 'live-session' });
    await flush();
    processes[0].child.emit('close', 0, null);
    await opened.send({ command: 'send', text: 'a follow-up' });

    const lastArgs = vi.mocked(spawn).mock.calls.at(-1)![1] as string[];
    expect(lastArgs.slice(lastArgs.indexOf('--resume'), lastArgs.indexOf('--resume') + 2)).toEqual([
      '--resume',
      'live-session',
    ]);
  });

  it('says once that Claude Code is missing, and survives the question it could not take', async () => {
    await opened.send({ command: 'send', text: 'a question' });
    const { child } = processes[0];

    child.emit('error', Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }));
    child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    child.emit('close', -2, null);

    const errors = opened.posted().filter((m) => m.command === 'error');
    expect(errors).toEqual([
      {
        command: 'error',
        text: 'Claude Code (`claude`) is not on the PATH VS Code was started with.',
      },
    ]);
  });
});

describe('asking the user to allow a change', () => {
  let opened: ReturnType<typeof open>;
  const items = [
    { summary: 'Delete class A from UserGlobals' },
    {
      summary: 'Run code that commits or aborts (it sends commitTransaction)',
      code: 'System commitTransaction',
    },
  ];
  const request = () => opened.posted().find((m) => m.command === 'approval')!;

  beforeEach(() => {
    vi.clearAllMocks();
    opened = open();
  });

  afterEach(() => opened.panel.dispose());

  it('asks in one card in the chat and answers what the user chose', async () => {
    const answer = AssistantPanel.askApproval(items);

    await opened.send({ command: 'approvalAnswer', id: request().id, allowed: [true, false] });

    expect(request().items).toEqual(items);
    expect(opened.panel.reveal).toHaveBeenCalledWith(undefined, true);
    await expect(answer).resolves.toEqual([true, false]);
    expect(opened.posted()).toContainEqual(
      expect.objectContaining({ command: 'approvalAnswered', allowed: [true, false] }),
    );
    expect(AssistantPanel.logMarkdown()).toContain('Not allowed: Run code that commits or aborts');
  });

  it('allows nothing when the answer is stopped before the user chooses', async () => {
    const answer = AssistantPanel.askApproval(items);

    await opened.send({ command: 'stop' });

    await expect(answer).resolves.toEqual([false, false]);
    expect(opened.posted()).toContainEqual(
      expect.objectContaining({ command: 'approvalAnswered', closed: true }),
    );
  });

  it('allows nothing when the user does not answer in time', async () => {
    vi.useFakeTimers();
    try {
      const answer = AssistantPanel.askApproval(items);

      vi.advanceTimersByTime(APPROVAL_WAIT_MS);

      await expect(answer).resolves.toEqual([false, false]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives Claude Code time to wait for the user', async () => {
    vi.mocked(spawn).mockImplementation(
      () => fakeClaude().child as unknown as ReturnType<typeof spawn>,
    );

    await opened.send({ command: 'send', text: 'a question' });

    const env = vi.mocked(spawn).mock.calls.at(-1)![2].env;
    expect(Number(env?.MCP_TOOL_TIMEOUT)).toBeGreaterThan(APPROVAL_WAIT_MS);
  });
});

describe('asking the user to allow a change with no chat open', () => {
  it('allows nothing', async () => {
    await expect(
      AssistantPanel.askApproval([{ summary: 'Commit the transaction' }]),
    ).resolves.toEqual([false]);
  });
});

describe("the chat's status line", () => {
  it("names this window's session, whichever window serves MCP to other clients", async () => {
    vi.clearAllMocks();
    const opened = open();

    await opened.send({ command: 'ready' });

    expect(opened.posted()).toContainEqual({
      command: 'toolSession',
      session: 'DataCurator on gs64stone (id 1)',
    });
    opened.panel.dispose();
  });
});

describe('the top of the chat', () => {
  it('says the assistant is experimental, in a word', () => {
    vi.clearAllMocks();
    const opened = open();

    const html = opened.panel.webview.html as string;

    expect(html).toContain('>Experimental</span>');
    opened.panel.dispose();
  });
});

describe('starting Claude Code for the chat', () => {
  it("runs Jasper's MCP proxy on VS Code's own Node, so none need be installed", async () => {
    vi.clearAllMocks();
    vi.mocked(spawn).mockImplementation(
      () => fakeClaude().child as unknown as ReturnType<typeof spawn>,
    );
    const opened = open();

    await opened.send({ command: 'send', text: 'a question' });

    const args = vi.mocked(spawn).mock.calls.at(-1)![1] as string[];
    const config = JSON.parse(args[args.indexOf('--mcp-config') + 1]) as {
      mcpServers: { jasper: { command: string; env: Record<string, string> } };
    };
    expect(config.mcpServers.jasper.command).toBe(process.execPath);
    expect(config.mcpServers.jasper.env).toEqual({ ELECTRON_RUN_AS_NODE: '1' });
    opened.panel.dispose();
  });
});

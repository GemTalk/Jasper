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

// Every place the search looks holds a native Claude Code, unless a test says otherwise, and the
// login shell knows none.
const disk = vi.hoisted(() => ({
  isProgram: vi.fn((_file: string) => true),
  realpath: vi.fn((file: string) => file),
}));
vi.mock('../findClaude', async (original) => ({
  ...(await original<typeof import('../findClaude')>()),
  realFiles: {
    isProgram: (file: string) => disk.isProgram(file),
    listDir: () => [],
    readText: () => undefined,
    realpath: (file: string) => disk.realpath(file),
  },
  askLoginShell: vi.fn(async () => ({ path: undefined, timedOut: false })),
}));

import { spawn } from 'child_process';
import * as path from 'path';
import { LoginShellAnswer, askLoginShell, installFolders } from '../findClaude';

import * as vscode from 'vscode';
import {
  __configUpdates,
  __resetConfig,
  __setConfig,
  window as mockWindow,
} from '../../__mocks__/vscode';
import {
  APPROVAL_WAIT_MS,
  AssistantPanel,
  AssistantPanelDeps,
  SYSTEM_PROMPT,
  showsResultsInJasper,
  SAVE_PROMPTS_WARNING,
  PROMPT_HISTORY_LIMIT,
  SESSION_GONE_NOTE,
  CONVERSATION_TRIMMED_NOTE,
  logToSave,
} from '../assistantPanel';
import type { LogMessage } from '../conversationMarkdown';
import { AnswerData, AnswerStore } from '../answerFormats';
import { HeldDisplay } from '../heldDisplay';

beforeEach(() => {
  __resetConfig();
  disk.isProgram.mockImplementation(() => true);
  disk.realpath.mockImplementation((file) => file);
  vi.mocked(askLoginShell).mockResolvedValue({ path: undefined, timedOut: false });
});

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
  sessionId: 1,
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
function fakeMemento(): vscode.Memento {
  const stored = new Map<string, unknown>();
  return {
    get: (k: string, d?: unknown) => (stored.has(k) ? stored.get(k) : d),
    update: vi.fn(async (k: string, v: unknown) => {
      if (v === undefined) stored.delete(k);
      else stored.set(k, v);
    }),
  } as unknown as vscode.Memento;
}

function open(stores: { memento?: vscode.Memento; workspaceMemento?: vscode.Memento } = {}) {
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
    memento: stores.memento ?? fakeMemento(),
    workspaceMemento: stores.workspaceMemento ?? fakeMemento(),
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

describe('Save my prompts between sessions', () => {
  const lastHistory = (posted: Msg[]) => posted.filter((m) => m.command === 'promptHistory').at(-1);

  // The panel does not wait for its handler; a macrotask lets the warning and storage settle.
  const settled = async (sending: unknown) => {
    await sending;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  };

  afterEach(() => vi.mocked(vscode.window.createWebviewPanel).mock.results.at(-1)?.value.dispose());

  it('saves nothing until the user agrees to the plain-text warning', async () => {
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce(undefined);
    const opened = open();

    await settled(opened.send({ command: 'setSavePrompts', on: true, prompts: ['first'] }));
    await settled(opened.send({ command: 'savePrompts', prompts: ['first', 'second'] }));

    expect(vi.mocked(vscode.window.showWarningMessage).mock.calls.at(-1)?.[0]).toBe(
      SAVE_PROMPTS_WARNING,
    );
    expect(SAVE_PROMPTS_WARNING).toContain('plain text');
    expect(lastHistory(opened.posted())).toEqual({ command: 'promptHistory', save: false });
    expect(opened.deps.workspaceMemento.get('jasper.assistant.prompts')).toBeUndefined();
  });

  it('keeps the prompts once agreed, and gives them back to the next panel', async () => {
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('Save Prompts' as never);
    const memento = fakeMemento();
    const workspaceMemento = fakeMemento();
    const first = open({ memento, workspaceMemento });

    await settled(first.send({ command: 'setSavePrompts', on: true, prompts: ['first'] }));
    await settled(first.send({ command: 'savePrompts', prompts: ['first', 'second'] }));
    first.panel.dispose();
    const next = open({ memento, workspaceMemento });
    await settled(next.send({ command: 'ready' }));

    expect(lastHistory(next.posted())).toEqual({
      command: 'promptHistory',
      save: true,
      prompts: ['first', 'second'],
    });
  });

  it('asks again in another workspace, where nothing is saved until the user agrees there', async () => {
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('Save Prompts' as never);
    const memento = fakeMemento();
    const here = open({ memento, workspaceMemento: fakeMemento() });
    await settled(here.send({ command: 'setSavePrompts', on: true, prompts: ['first'] }));
    here.panel.dispose();

    const elsewhere = open({ memento, workspaceMemento: fakeMemento() });
    await settled(elsewhere.send({ command: 'ready' }));
    await settled(elsewhere.send({ command: 'savePrompts', prompts: ['second'] }));

    expect(lastHistory(elsewhere.posted())).toEqual({ command: 'promptHistory', save: false });
    expect(elsewhere.deps.workspaceMemento.get('jasper.assistant.prompts')).toBeUndefined();
  });

  it('keeps only the last prompts, however many are sent', async () => {
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('Save Prompts' as never);
    const opened = open();
    const many = Array.from({ length: PROMPT_HISTORY_LIMIT + 5 }, (_, i) => `prompt ${i}`);

    await settled(opened.send({ command: 'setSavePrompts', on: true, prompts: [] }));
    await settled(opened.send({ command: 'savePrompts', prompts: many }));

    expect(opened.deps.workspaceMemento.get('jasper.assistant.prompts')).toEqual(many.slice(5));
  });

  it('removes the saved prompts on Clear history, and on unticking the box', async () => {
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValue('Save Prompts' as never);
    const opened = open();
    const saved = () => opened.deps.workspaceMemento.get('jasper.assistant.prompts');

    await settled(opened.send({ command: 'setSavePrompts', on: true, prompts: ['secret'] }));
    await settled(opened.send({ command: 'clearPromptHistory' }));
    const afterClear = saved();
    await settled(opened.send({ command: 'savePrompts', prompts: ['again'] }));
    await settled(opened.send({ command: 'setSavePrompts', on: false, prompts: ['again'] }));
    await settled(opened.send({ command: 'savePrompts', prompts: ['again', 'more'] }));

    expect(afterClear).toBeUndefined();
    expect(saved()).toBeUndefined();
    expect(lastHistory(opened.posted())).toEqual({ command: 'promptHistory', save: false });
    vi.mocked(vscode.window.showWarningMessage).mockReset();
  });

  it('tells the user, and leaves the box unticked, when the prompts cannot be stored', async () => {
    vi.mocked(vscode.window.showWarningMessage).mockResolvedValueOnce('Save Prompts' as never);
    const workspaceMemento = fakeMemento();
    vi.mocked(workspaceMemento.update).mockRejectedValueOnce(new Error('disk full'));
    const opened = open({ workspaceMemento });

    await settled(opened.send({ command: 'setSavePrompts', on: true, prompts: ['first'] }));

    expect(vi.mocked(vscode.window.showErrorMessage).mock.calls.at(-1)?.[0]).toContain('disk full');
    expect(lastHistory(opened.posted())).toEqual({ command: 'promptHistory', save: false });
  });
});

describe('Show results in Jasper', () => {
  it('is on until the user turns it off, and stays off once they have', () => {
    const stored = new Map<string, unknown>();
    const memento = { get: <T>(k: string, d: T) => (stored.has(k) ? stored.get(k) : d) as T };
    const before = showsResultsInJasper(memento);

    stored.set('jasper.assistant.guiUpdates', false);

    expect(before).toBe(true);
    expect(showsResultsInJasper(memento)).toBe(false);
  });
});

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

    expect(opened.deps.revealChart).toHaveBeenCalledWith('Lending', 'barChart');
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

  it('marks the frames of an answer in the Debugger again from its card', async () => {
    const frames: AnswerData = {
      kind: 'frames',
      title: 'Why nil',
      sessionId: 1,
      stopId: '7',
      frames: [{ frame: 1, note: 'here', label: 'Order>>#tax', position: '' }],
    };
    opened.deps.answers.remember(frames);

    await opened.send({ command: 'revealResults', title: 'Why nil', format: 'frames' });

    await vi.waitFor(() => expect(opened.deps.showAnswerAs).toHaveBeenCalledWith(frames, 'frames'));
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

describe('a question answered in an Ask pop-up, moved to the chat', () => {
  afterEach(() => vi.mocked(vscode.window.createWebviewPanel).mock.results.at(-1)?.value.dispose());

  it('shows the question and its answer, and lets the next question follow on from them', async () => {
    vi.clearAllMocks();
    const { deps, send, posted } = open();

    AssistantPanel.carryQuickAnswer(deps, {
      label: 'How System commits',
      context: 'Cards about commits.',
      question: 'Local commit versus commit?',
      answer: 'A local commit skips the coordinator.',
    });
    await send({ command: 'ready' });

    const replayed = posted().find((m) => m.command === 'replay') as { log: Msg[] };
    expect(replayed.log).toContainEqual({
      command: 'carried',
      about: 'How System commits',
      question: 'Local commit versus commit?',
      answer: 'A local commit skips the coordinator.',
    });
    expect(
      posted()
        .filter((m) => m.command === 'about')
        .at(-1),
    ).toEqual({
      command: 'about',
      label: 'How System commits',
    });
  });
});

describe("the assistant's instructions about walk-throughs", () => {
  it('draw a step that can end the story as a break frame', () => {
    const line = SYSTEM_PROMPT.split('\n').find((l) =>
      l.startsWith('When the user asks to be walked through'),
    );

    expect(line).toMatch(/a step that can end the story \(a refusal, an error\) in a break frame/);
  });
});

describe("the assistant's instructions about where something happens", () => {
  const line = () =>
    SYSTEM_PROMPT.split('\n').find((l) => l.startsWith('When the user asks where something'));

  it('answer with a sequence diagram opened on the step where it happens, when there is an order of events', () => {
    expect(line()).toMatch(
      /answer with show_sequence_diagram_in_jasper whenever there is an order of events/,
    );
    expect(line()).toMatch(/answersQuestion on the step or steps where it happens/);
  });

  it('keep the class diagram and call graph tours for where data lives or no order of events', () => {
    expect(line()).toMatch(
      /where data lives or which class does a job, or nothing happens in an order, answer on show_class_diagram_in_jasper or show_call_graph_in_jasper with a tour/,
    );
  });

  it('answer "where are the methods that…" on a coloured diagram, never by searching for them', () => {
    expect(line()).toMatch(
      /never sent, longest or changed most.*colourBy.*rather than searching senders or reading the methods yourself/,
    );
  });

  it('no longer send a "where" question to the trail of methods to read', () => {
    const trail = SYSTEM_PROMPT.split('\n').find((l) => l.includes('show_trail_in_search, titled'));

    expect(trail).not.toMatch(/where something happens/);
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

describe("the assistant's instructions about tests", () => {
  it('send a request to run tests to the Test Explorer, with the failures explained', () => {
    const line = SYSTEM_PROMPT.split('\n').find((l) => l.includes('run_tests_in_jasper'));

    expect(line).toMatch(/run tests or whether they pass.*Test Explorer.*explain any failures/);
  });

  it('send a request to debug a test to the Debugger, with its frames marked', () => {
    const line = SYSTEM_PROMPT.split('\n').find((l) => l.includes('debug_test_in_jasper'));

    expect(line).toMatch(
      /debug a test, or why a test fails.*read_debugger_stack.*mark_frames_in_jasper/,
    );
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

  it('says how to fix it once when Claude Code vanishes, and survives the question it could not take', async () => {
    await opened.send({ command: 'send', text: 'a question' });
    const { child } = processes[0];
    disk.isProgram.mockReturnValue(false);

    child.emit('error', Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }));
    child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    child.emit('close', -2, null);

    await vi.waitFor(() =>
      expect(
        opened
          .posted()
          .filter((m) => m.command === 'claudeStatus')
          .at(-1),
      ).toMatchObject({ found: null }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    const missing = opened.posted().filter((m) => m.command === 'claudeStatus' && m.found === null);
    expect(missing).toHaveLength(1);
    expect(opened.posted().filter((m) => m.command === 'error')).toEqual([]);
  });

  it('says why Claude Code could not start when it is still where it was found', async () => {
    await opened.send({ command: 'send', text: 'a question' });
    const first = vi.mocked(spawn).mock.calls[0][0];

    processes[0].child.emit(
      'error',
      Object.assign(new Error('spawn /usr/local/bin/node ENOENT'), { code: 'ENOENT' }),
    );

    await vi.waitFor(() =>
      expect(opened.posted().filter((m) => m.command === 'error')).toEqual([
        {
          command: 'error',
          text: `Claude Code at ${first} could not start: spawn /usr/local/bin/node ENOENT`,
        },
      ]),
    );
  });

  it('asks for the question again when Claude Code vanishes but another is found', async () => {
    await opened.send({ command: 'send', text: 'a question' });
    const first = vi.mocked(spawn).mock.calls[0][0];
    disk.isProgram.mockImplementation((file) => file !== first);

    processes[0].child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));

    await vi.waitFor(() =>
      expect(opened.posted().filter((m) => m.command === 'error')).toEqual([
        {
          command: 'error',
          text: `Claude Code is no longer at ${first}. Send the question again.`,
        },
      ]),
    );
  });
});

describe('the chat after VS Code restarts', () => {
  let processes: ReturnType<typeof fakeClaude>[];
  let store: vscode.Memento;
  let opened: vscode.WebviewPanel[];

  beforeEach(() => {
    vi.clearAllMocks();
    processes = [];
    opened = [];
    vi.mocked(spawn).mockImplementation(() => {
      const fake = fakeClaude();
      processes.push(fake);
      return fake.child as unknown as ReturnType<typeof spawn>;
    });
    store = fakeMemento();
    AssistantPanel.loadConversation(store);
  });

  afterEach(() => {
    for (const panel of opened) panel.dispose();
    AssistantPanel.loadConversation(fakeMemento());
  });

  /** A tab VS Code hands back on starting. */
  function restoredTab(): vscode.WebviewPanel {
    const panel = vscode.window.createWebviewPanel('jasperAssistant', 'Jasper Assistant', 1);
    opened.push(panel);
    return panel;
  }

  function openChat() {
    const chat = open({ workspaceMemento: store });
    opened.push(chat.panel);
    return chat;
  }

  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const posted = (panel: vscode.WebviewPanel): Msg[] =>
    vi.mocked(panel.webview.postMessage).mock.calls.map((c: unknown[]) => c[0] as Msg);
  const written = (i: number) => String(processes[i].child.stdin.read() ?? '');

  /** Ask one question and let Claude Code answer it in session `s1`. */
  async function answerOne(chat: ReturnType<typeof open>, question: string) {
    await chat.send({ command: 'send', text: question });
    const claude = processes.at(-1)!;
    claude.say({ type: 'system', subtype: 'init', session_id: 's1' });
    claude.say({ type: 'result', subtype: 'success', session_id: 's1', result: 'ok' });
    await flush();
  }

  /** Quit VS Code with the chat open, start it again, and let VS Code hand back the chat's tab. */
  function restart(chat: ReturnType<typeof open>) {
    chat.panel.dispose();
    AssistantPanel.loadConversation(fakeMemento());
    AssistantPanel.loadConversation(store);
    const panel = restoredTab();
    vi.mocked(vscode.window.createWebviewPanel).mockClear();
    void AssistantPanel.revive(panel, chat.deps);
    const handler = vi.mocked(panel.webview.onDidReceiveMessage).mock.calls[0][0] as (
      m: Msg,
    ) => Promise<void>;
    return { panel, send: (m: Msg) => handler(m) };
  }

  it('shows the conversation again in the restored tab, and continues the same session', async () => {
    const chat = openChat();
    await answerOne(chat, 'how many classes are there?');

    const restored = restart(chat);
    await restored.send({ command: 'ready' });
    await restored.send({ command: 'send', text: 'and methods?' });

    const replay = posted(restored.panel).find((m) => m.command === 'replay');
    expect(replay?.log).toContainEqual({
      command: 'user',
      text: 'how many classes are there?',
      about: undefined,
    });
    const args = vi.mocked(spawn).mock.calls.at(-1)![1] as string[];
    expect(args.slice(args.indexOf('--resume'), args.indexOf('--resume') + 2)).toEqual([
      '--resume',
      's1',
    ]);
  });

  it('brings up the restored tab for Open Assistant, rather than opening another', async () => {
    const chat = openChat();
    const restored = restart(chat);

    AssistantPanel.show(chat.deps);

    expect(vscode.window.createWebviewPanel).not.toHaveBeenCalled();
    expect(restored.panel.reveal).toHaveBeenCalled();
  });

  it('closes a second restored tab, so only one chat is open', async () => {
    const chat = openChat();
    const second = restoredTab();

    await AssistantPanel.revive(second, chat.deps);

    expect(second.dispose).toHaveBeenCalled();
    expect(chat.panel.dispose).not.toHaveBeenCalled();
  });

  it('asks again in a new session when Claude Code no longer has the old one, and says so', async () => {
    const chat = openChat();
    await answerOne(chat, 'how many classes are there?');
    const restored = restart(chat);

    await restored.send({ command: 'send', text: 'and methods?' });
    processes[1].say({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      session_id: 's1',
      startup_failure_reason: 'resume_target_not_found',
    });
    await flush();
    processes[1].child.emit('close', 1, null);

    const retry = vi.mocked(spawn).mock.calls[2][1] as string[];
    expect(retry).not.toContain('--resume');
    expect(processes[1].child.kill).toHaveBeenCalled();
    expect(written(2)).toContain('and methods?');
    const shown = posted(restored.panel);
    expect(shown).toContainEqual({ command: 'note', text: SESSION_GONE_NOTE });
    expect(shown.filter((m) => m.command === 'error')).toEqual([]);
    expect(shown.filter((m) => m.command === 'event')).toEqual([]);
  });

  it('asks again in a new session when an older Claude Code says only on stderr that it lost the conversation', async () => {
    const chat = openChat();
    await answerOne(chat, 'how many classes are there?');
    const restored = restart(chat);

    await restored.send({ command: 'send', text: 'and methods?' });
    processes[1].child.stderr.write('No conversation found with session ID: s1\n');
    await flush();
    processes[1].child.emit('close', 1, null);

    expect(vi.mocked(spawn).mock.calls[2][1]).not.toContain('--resume');
    expect(written(2)).toContain('and methods?');
    const shown = posted(restored.panel);
    expect(shown).toContainEqual({ command: 'note', text: SESSION_GONE_NOTE });
    expect(shown.filter((m) => m.command === 'error')).toEqual([]);
  });

  it('takes nothing more from a process once it could not find the conversation', async () => {
    const chat = openChat();
    await answerOne(chat, 'how many classes are there?');
    const restored = restart(chat);

    await restored.send({ command: 'send', text: 'and methods?' });
    processes[1].child.stdout.write(
      JSON.stringify({ type: 'result', startup_failure_reason: 'resume_target_not_found' }) +
        '\n' +
        JSON.stringify({ type: 'system', subtype: 'init', session_id: 'stale' }) +
        '\n',
    );
    await flush();

    expect(store.get<{ sessionId?: string }>('jasper.assistant.conversation')?.sessionId).toBe(
      undefined,
    );
  });

  it('saves the session as soon as Claude Code names it, before the answer ends', async () => {
    const chat = openChat();
    await chat.send({ command: 'send', text: 'how many classes are there?' });

    processes[0].say({ type: 'system', subtype: 'init', session_id: 's1' });
    await flush();

    expect(store.get<{ sessionId?: string }>('jasper.assistant.conversation')?.sessionId).toBe(
      's1',
    );
  });

  it('keeps nothing for the next VS Code after Clear', async () => {
    const chat = openChat();
    await answerOne(chat, 'how many classes are there?');

    await chat.send({ command: 'newConversation' });

    expect(store.get('jasper.assistant.conversation')).toBeUndefined();
  });

  it('tells the user once when the conversation cannot be saved, and keeps what was saved before', async () => {
    const chat = openChat();
    await answerOne(chat, 'first question');
    const before = store.get('jasper.assistant.conversation');
    vi.mocked(store.update).mockRejectedValue(new Error('disk full'));

    await answerOne(chat, 'second question');

    const errors = vi.mocked(vscode.window.showErrorMessage).mock.calls.map((c) => c[0]);
    expect(errors).toEqual([
      'Jasper could not save the Assistant conversation; its latest part will be missing after VS Code restarts: disk full',
    ]);
    expect(store.get('jasper.assistant.conversation')).toEqual(before);
  });

  it('closes the restored tab, and the pane it leaves, when restoring is turned off', async () => {
    __setConfig('jasper.assistant', 'restoreAfterRestart', false);
    const chat = openChat();
    chat.panel.dispose();
    const tab = restoredTab();
    const pane = { viewColumn: tab.viewColumn, tabs: [] };
    mockWindow.tabGroups.all = [pane];

    await AssistantPanel.revive(tab, chat.deps);

    expect(tab.dispose).toHaveBeenCalled();
    expect(vscode.window.tabGroups.close).toHaveBeenCalledWith(pane);
    mockWindow.tabGroups.all = [];
  });

  it("leaves the pane open when the user's own tabs are in it", async () => {
    const tab = restoredTab();
    const pane = { viewColumn: tab.viewColumn, tabs: [{ input: {} }] };
    mockWindow.tabGroups.all = [pane];

    await AssistantPanel.decline(tab);

    expect(vscode.window.tabGroups.close).not.toHaveBeenCalled();
    mockWindow.tabGroups.all = [];
  });

  it('keeps no conversation with restoring turned off, and removes what was kept', async () => {
    const chat = openChat();
    await answerOne(chat, 'how many classes are there?');
    __setConfig('jasper.assistant', 'restoreAfterRestart', false);

    AssistantPanel.loadConversation(store);
    await flush();
    const afterTurningOff = store.get('jasper.assistant.conversation');
    await answerOne(chat, 'and methods?');

    expect(afterTurningOff).toBeUndefined();
    expect(store.get('jasper.assistant.conversation')).toBeUndefined();
  });

  it('shows nothing, and leaves it alone, when what was saved cannot be read', async () => {
    await store.update('jasper.assistant.conversation', { log: 'not a log' });
    vi.mocked(store.update).mockClear();

    AssistantPanel.loadConversation(store);
    const chat = openChat();
    await chat.send({ command: 'ready' });

    expect(chat.posted().filter((m) => m.command === 'replay')).toEqual([]);
    expect(store.update).not.toHaveBeenCalled();
  });
});

describe("the chat's tab that VS Code restores on starting", () => {
  afterEach(() => {
    vi.mocked(vscode.window.createWebviewPanel).mock.results.forEach((r) => r.value.dispose());
    AssistantPanel.loadConversation(fakeMemento());
  });

  const restoreTab = () => {
    AssistantPanel.registerSerializer();
    const serializer = vi
      .mocked(vscode.window.registerWebviewPanelSerializer)
      .mock.calls.at(-1)![1];
    const tab = vscode.window.createWebviewPanel('jasperAssistant', 'Jasper Assistant', 1);
    return { tab, restored: serializer.deserializeWebviewPanel(tab, undefined) };
  };

  it('is the chat again once Jasper has what a chat needs', async () => {
    const chat = open();
    chat.panel.dispose();
    const restoring = AssistantPanel.reviveWith(() => chat.deps);

    const { tab, restored } = restoreTab();
    await restored;
    AssistantPanel.show(chat.deps);

    expect(tab.dispose).not.toHaveBeenCalled();
    expect(tab.reveal).toHaveBeenCalled();
    restoring.dispose();
  });

  it('is closed when the Assistant is not available, as with MCP turned off', async () => {
    const { tab, restored } = restoreTab();
    await restored;

    expect(tab.dispose).toHaveBeenCalled();
  });
});

describe('what of a long conversation is kept for the next VS Code', () => {
  const question = (n: number): LogMessage => ({ command: 'user', text: `question ${n}` });
  const answer = (n: number): LogMessage => ({ command: 'shown', text: `answer ${n} `.repeat(20) });
  const log = [question(1), answer(1), question(2), answer(2), question(3), answer(3)];
  const size = (messages: LogMessage[]) =>
    messages.reduce((n, m) => n + JSON.stringify(m).length + 1, 0);

  it('keeps all of a conversation that fits', () => {
    expect(logToSave(log, size(log))).toEqual(log);
  });

  it('keeps the last question, alone, when its answer is too long to keep', () => {
    const huge: LogMessage = { command: 'shown', text: 'x'.repeat(size(log)) };

    const kept = logToSave([...log, question(4), huge], size(log));

    expect(kept).toEqual([{ command: 'note', text: CONVERSATION_TRIMMED_NOTE }, question(4)]);
  });

  it('drops the oldest questions whole, with their answers, and says so', () => {
    const kept = logToSave(log, size(log) - 10);

    expect(kept).toEqual([
      { command: 'note', text: CONVERSATION_TRIMMED_NOTE },
      question(2),
      answer(2),
      question(3),
      answer(3),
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

describe('finding Claude Code for the chat', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(spawn).mockImplementation(
      () => fakeClaude().child as unknown as ReturnType<typeof spawn>,
    );
  });

  let opened: ReturnType<typeof open> | undefined;

  afterEach(() => {
    opened?.panel.dispose();
    opened = undefined;
  });

  const statuses = () => opened!.posted().filter((m) => m.command === 'claudeStatus');

  it('says how to fix it as soon as the chat opens, before anything is asked', async () => {
    disk.isProgram.mockReturnValue(false);
    opened = open();

    await opened.send({ command: 'ready' });

    await vi.waitFor(() =>
      expect(statuses()).toEqual([
        {
          command: 'claudeStatus',
          found: null,
          setting: '',
          folders: installFolders(process.platform),
          askedShell: process.platform !== 'win32',
          shellTimeoutSeconds: null,
        },
      ]),
    );
  });

  it('starts nothing for a question when there is no Claude Code', async () => {
    disk.isProgram.mockReturnValue(false);
    opened = open();

    await opened.send({ command: 'send', text: 'a question' });

    await vi.waitFor(() => expect(statuses().at(-1)).toMatchObject({ found: null }));
    expect(spawn).not.toHaveBeenCalled();
  });

  it('runs the Claude Code it found by its full path', async () => {
    const firstOnPath = path.join(
      (process.env.PATH ?? '').split(path.delimiter)[0],
      process.platform === 'win32' ? 'claude.exe' : 'claude',
    );
    opened = open();

    await opened.send({ command: 'send', text: 'a question' });

    expect(vi.mocked(spawn).mock.calls[0][0]).toBe(firstOnPath);
  });

  it('writes which Claude Code it runs into the conversation, once', async () => {
    opened = open();
    await opened.send({ command: 'newConversation' });

    await opened.send({ command: 'send', text: 'a question' });
    await opened.send({ command: 'stop' });
    await opened.send({ command: 'send', text: 'another' });

    const used = opened.posted().filter((m) => m.command === 'claudeUsed');
    expect(used).toHaveLength(1);
    expect(used[0].text).toMatch(/^Using Claude Code at .* \(from the PATH\)\.$/);
    expect(AssistantPanel.logMarkdown()).toContain(`*${used[0].text as string}*`);
    await opened.send({ command: 'newConversation' });
  });

  it('saves the program the user chooses in the setting, for every workspace', async () => {
    const chosen = vscode.Uri.file('/opt/x/claude').fsPath;
    vi.mocked(vscode.window.showOpenDialog).mockResolvedValue([vscode.Uri.file('/opt/x/claude')]);
    opened = open();

    await opened.send({ command: 'claudeAction', action: 'choose' });

    await vi.waitFor(() => expect(statuses().at(-1)?.setting).toBe(chosen));
    expect(__configUpdates).toEqual([
      {
        section: 'jasper.assistant',
        key: 'claudePath',
        value: chosen,
        target: vscode.ConfigurationTarget.Global,
      },
    ]);
    expect(statuses().at(-1)?.found).toBe(
      `Using Claude Code at ${chosen} (from the \`jasper.assistant.claudePath\` setting).`,
    );
  });

  it('changes nothing when the user cancels choosing a program', async () => {
    vi.mocked(vscode.window.showOpenDialog).mockResolvedValue(undefined);
    opened = open();

    await opened.send({ command: 'claudeAction', action: 'choose' });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(__configUpdates).toEqual([]);
  });

  it("opens Claude Code's install page and the setting", async () => {
    opened = open();

    await opened.send({ command: 'claudeAction', action: 'install' });
    await opened.send({ command: 'claudeAction', action: 'openSetting' });

    expect(vi.mocked(vscode.env.openExternal).mock.calls[0][0].toString()).toBe(
      'https://code.claude.com/docs/en/setup',
    );
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'workbench.action.openSettings',
      'jasper.assistant.claudePath',
    );
  });

  it('looks again when asked to try again', async () => {
    disk.isProgram.mockReturnValue(false);
    opened = open();
    await opened.send({ command: 'ready' });
    disk.isProgram.mockReturnValue(true);

    await opened.send({ command: 'claudeAction', action: 'retry' });

    await vi.waitFor(() => expect(statuses().at(-1)?.found).toMatch(/^Using Claude Code at /));
  });

  it('starts the Claude Code the login shell knows when no other place has one, and sends the question', async (ctx) => {
    if (process.platform === 'win32') ctx.skip('Windows asks no login shell');
    disk.isProgram.mockImplementation((file) => file === '/Users/ann/tools/claude');
    vi.mocked(askLoginShell).mockResolvedValue({
      path: '/Users/ann/tools/claude',
      timedOut: false,
    });
    const child = fakeClaude().child;
    vi.mocked(spawn).mockImplementation(() => child as unknown as ReturnType<typeof spawn>);
    const written: string[] = [];
    child.stdin.on('data', (chunk: Buffer) => written.push(chunk.toString()));
    opened = open();

    await opened.send({ command: 'send', text: 'a question' });

    await vi.waitFor(() => expect(written.join('')).toContain('a question'));
    expect(vi.mocked(spawn).mock.calls[0][0]).toBe('/Users/ann/tools/claude');
  });

  it('asks the login shell once while the chat is open, and again on Try Again', async (ctx) => {
    if (process.platform === 'win32') ctx.skip('Windows asks no login shell');
    disk.isProgram.mockReturnValue(false);
    opened = open();

    await opened.send({ command: 'ready' });
    await opened.send({ command: 'newConversation' });
    await vi.waitFor(() => expect(statuses()).toHaveLength(2));
    await opened.send({ command: 'claudeAction', action: 'retry' });

    await vi.waitFor(() => expect(statuses()).toHaveLength(3));
    expect(askLoginShell).toHaveBeenCalledTimes(2);
  });

  it.for<[string, Record<string, unknown>]>([
    ['Stop', { command: 'stop' }],
    ['Clear', { command: 'newConversation' }],
  ])(
    'drops a question when %s comes while the login shell is still answering',
    async ([, interruption], ctx) => {
      if (process.platform === 'win32') ctx.skip('Windows asks no login shell');
      disk.isProgram.mockImplementation((file) => file === '/Users/ann/tools/claude');
      let answer: (shell: LoginShellAnswer) => void = () => {};
      vi.mocked(askLoginShell).mockReturnValue(new Promise((resolve) => (answer = resolve)));
      opened = open();
      await opened.send({ command: 'send', text: 'a question' });

      await opened.send(interruption);
      answer({ path: '/Users/ann/tools/claude', timedOut: false });
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(spawn).not.toHaveBeenCalled();
    },
  );

  it('drops a question when the chat closes while the login shell is still answering', async (ctx) => {
    if (process.platform === 'win32') ctx.skip('Windows asks no login shell');
    disk.isProgram.mockImplementation((file) => file === '/Users/ann/tools/claude');
    let answer: (shell: LoginShellAnswer) => void = () => {};
    vi.mocked(askLoginShell).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const closing = open();
    await closing.send({ command: 'send', text: 'a question' });

    closing.panel.dispose();
    answer({ path: '/Users/ann/tools/claude', timedOut: false });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(spawn).not.toHaveBeenCalled();
  });

  it('keeps a running answer when the setting changes, and starts the new choice for the next question', async () => {
    const children = [fakeClaude().child, fakeClaude().child];
    vi.mocked(spawn).mockImplementation(
      () => children.shift() as unknown as ReturnType<typeof spawn>,
    );
    opened = open();
    await opened.send({ command: 'send', text: 'a question' });
    const statusesBefore = statuses().length;
    const settingChanged = vi
      .mocked(vscode.workspace.onDidChangeConfiguration)
      .mock.calls.at(-1)![0] as (e: { affectsConfiguration: (s: string) => boolean }) => void;

    disk.isProgram.mockReturnValue(false);
    settingChanged({ affectsConfiguration: (key) => key === 'jasper.assistant.claudePath' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const whileAnswering = statuses().slice(statusesBefore);
    disk.isProgram.mockReturnValue(true);
    await opened.send({ command: 'send', text: 'the next question' });

    expect(whileAnswering).toEqual([]);
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('checks again when the setting changes with no answer running', async () => {
    opened = open();
    const settingChanged = vi
      .mocked(vscode.workspace.onDidChangeConfiguration)
      .mock.calls.at(-1)![0] as (e: { affectsConfiguration: (s: string) => boolean }) => void;

    settingChanged({ affectsConfiguration: (key) => key === 'jasper.assistant.claudePath' });
    settingChanged({ affectsConfiguration: () => false });

    await vi.waitFor(() => expect(statuses()).toHaveLength(1));
  });

  it("starts an npm install's script on VS Code's own Node", async (ctx) => {
    if (process.platform === 'win32') ctx.skip('Windows npm installs are read from claude.cmd');
    disk.realpath.mockImplementation((file) =>
      file.endsWith('claude') ? '/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js' : file,
    );
    opened = open();

    await opened.send({ command: 'send', text: 'a question' });

    const [command, args, options] = vi.mocked(spawn).mock.calls[0];
    expect(command).toBe(process.execPath);
    expect((args as string[])[0]).toBe('/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js');
    expect((args as string[])[1]).toBe('-p');
    expect(options.env?.ELECTRON_RUN_AS_NODE).toBe('1');
  });

  it("runs a native Claude Code without telling it it's Node", async () => {
    opened = open();

    await opened.send({ command: 'send', text: 'a question' });

    expect(vi.mocked(spawn).mock.calls[0][2].env?.ELECTRON_RUN_AS_NODE).toBe(
      process.env.ELECTRON_RUN_AS_NODE,
    );
  });

  it('asks no shell while a quicker place has a Claude Code', async () => {
    opened = open();

    await opened.send({ command: 'ready' });

    await vi.waitFor(() => expect(statuses()).toHaveLength(1));
    expect(askLoginShell).not.toHaveBeenCalled();
  });
});

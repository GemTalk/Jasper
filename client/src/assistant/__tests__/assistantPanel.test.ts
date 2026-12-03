import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import * as vscode from 'vscode';
import { AssistantPanel, AssistantPanelDeps, SYSTEM_PROMPT } from '../assistantPanel';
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

type Msg = Record<string, unknown>;

/** The chat panel, opened on fake deps, with a way to play its page and see what it posted. The
 *  panel does not wait for its handler, so an effect after the handler's first wait is waited for. */
function open() {
  const answers = new AnswerStore();
  answers.remember(methods);
  answers.remember(classesAlone);
  const deps: AssistantPanelDeps = {
    extensionPath: '/ext',
    socketPath: () => '/sock',
    proxyScriptPath: '/proxy.js',
    mcpReport: () => ({ state: 'this' }) as ReturnType<AssistantPanelDeps['mcpReport']>,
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
  });

  it("brings up an answer's chart tab from its card, leaving Assistant Results alone", async () => {
    await opened.send({ command: 'revealResults', title: 'Lending', format: 'barChart' });

    expect(opened.deps.revealChart).toHaveBeenCalledWith('Lending');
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

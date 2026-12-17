// The chat as the user sees it: the panel and its page wired together, each one's messages
// delivered to the other. The page runs in a window of its own: under the jsdom test environment
// the `vscode` stand-in the panel needs doesn't load.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import * as fs from 'fs';
import * as path from 'path';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('child_process', () => ({ spawn: vi.fn() }));

const disk = vi.hoisted(() => ({ isProgram: vi.fn((_file: string) => false) }));
vi.mock('../findClaude', async (original) => ({
  ...(await original<typeof import('../findClaude')>()),
  realFiles: {
    isProgram: (file: string) => disk.isProgram(file),
    listDir: () => [],
    readText: () => undefined,
    realpath: (file: string) => file,
  },
  askLoginShell: vi.fn(async () => ({ path: undefined, timedOut: false })),
}));

import { spawn } from 'child_process';
import * as vscode from 'vscode';
import { __resetConfig } from '../../__mocks__/vscode';
import { AssistantPanel, AssistantPanelDeps } from '../assistantPanel';
import { askLoginShell } from '../findClaude';
import { AnswerStore } from '../answerFormats';
import { HeldDisplay } from '../heldDisplay';

const PAGE =
  '<div id="status" class="status" hidden></div><main id="log"></main>' +
  '<div id="about" hidden><span id="aboutLabel"></span><button id="aboutClear"></button></div>' +
  '<div id="working" hidden><span id="workingLabel"></span><span id="workingTime"></span></div>' +
  '<input type="checkbox" id="guiUpdates" checked>' +
  '<form id="composer"><textarea id="input"></textarea><button id="newConversation"></button>' +
  '<button id="stop" hidden></button><button id="send"></button></form>';

const viewScript = fs.readFileSync(path.resolve(__dirname, '../assistantView.js'), 'utf8');

/** Open the chat: the panel on fake deps, its page in this document, wired to each other. */
async function openChat(): Promise<{ page: Document; close: () => void }> {
  const dom = new JSDOM(`<!DOCTYPE html><body>${PAGE}</body>`, { runScripts: 'outside-only' });
  const { window } = dom;
  Object.assign(window, {
    JasperSymbols: (globalThis as Record<string, unknown>).JasperSymbols,
    JasperIcons: (globalThis as Record<string, unknown>).JasperIcons,
  });
  window.eval(viewScript);
  const deps: AssistantPanelDeps = {
    extensionPath: '/ext',
    socketPath: () => '/sock',
    proxyScriptPath: __filename,
    toolSession: () => 'DataCurator on gs64stone (id 1)',
    memento: { get: (_k: string, d: unknown) => d, update: vi.fn() } as unknown as vscode.Memento,
    workspaceMemento: {
      get: (_k: string, d: unknown) => d,
      update: vi.fn(),
    } as unknown as vscode.Memento,
    heldDisplay: new HeldDisplay(() => {}),
    answers: new AnswerStore(),
    selectAnswerTab: vi.fn(),
    revealChart: vi.fn(() => true),
    showAnswerAs: vi.fn(async () => {}),
  };
  AssistantPanel.show(deps);
  const panel = vi.mocked(vscode.window.createWebviewPanel).mock.results.at(-1)!.value;
  const toPanel = vi.mocked(panel.webview.onDidReceiveMessage).mock.calls[0][0] as (
    m: unknown,
  ) => Promise<void>;
  vi.mocked(panel.webview.postMessage).mockImplementation(async (data: unknown) => {
    window.dispatchEvent(new window.MessageEvent('message', { data }));
    return true;
  });
  const view = (
    window as unknown as { JasperAssistantView: { init: (d: Document, v: unknown) => void } }
  ).JasperAssistantView;
  view.init(window.document, {
    postMessage: (m: unknown) => void toPanel(m),
    getState: () => undefined,
    setState: () => {},
  });
  await toPanel({ command: 'ready' });
  return { page: window.document, close: () => panel.dispose() };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function fakeClaude() {
  return Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    kill: vi.fn(),
  });
}

describe('the chat, panel and page together', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetConfig();
    disk.isProgram.mockReturnValue(false);
    vi.mocked(askLoginShell).mockResolvedValue({ path: undefined, timedOut: false });
    vi.mocked(spawn).mockImplementation(() => fakeClaude() as unknown as ReturnType<typeof spawn>);
  });

  it('says once which Claude Code it uses after Try Again finds one and a question is sent', async () => {
    const { page, close } = await openChat();
    page.getElementById('newConversation')!.click();
    await vi.waitFor(() => expect(page.querySelector('.msg.claude-missing')).not.toBeNull());
    disk.isProgram.mockReturnValue(true);

    page
      .querySelector<HTMLButtonElement>('.msg.claude-missing button[data-action="retry"]')!
      .click();
    await vi.waitFor(() => expect(page.querySelector('.msg.claude-missing')).toBeNull());
    (page.getElementById('input') as HTMLTextAreaElement).value = 'a question';
    page.getElementById('composer')!.dispatchEvent(new page.defaultView!.Event('submit'));
    await settle();

    const said = page.getElementById('log')!.textContent.match(/Using Claude Code at/g) ?? [];
    expect(said).toHaveLength(1);
    close();
  });

  it("tells the user their shell's start-up files took too long, when nothing is found", async (ctx) => {
    if (process.platform === 'win32') ctx.skip('Windows asks no login shell');
    vi.mocked(askLoginShell).mockResolvedValue({ path: undefined, timedOut: true });

    const { page, close } = await openChat();

    await vi.waitFor(() => expect(page.querySelector('.msg.claude-missing')).not.toBeNull());
    const card = page.querySelector('.msg.claude-missing')!.textContent;
    expect(card).toMatch(/start-up files .* ran for more than 10 seconds/);
    close();
  });

  it("doesn't blame the shell when it answered in time", async () => {
    const { page, close } = await openChat();

    await vi.waitFor(() => expect(page.querySelector('.msg.claude-missing')).not.toBeNull());
    expect(page.querySelector('.msg.claude-missing')!.textContent).not.toMatch(/ran for more than/);
    close();
  });
});

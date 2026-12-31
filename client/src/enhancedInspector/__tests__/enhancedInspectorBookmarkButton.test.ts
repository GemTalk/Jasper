import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../../debugger/debugQueries', () => ({
  fetchPrintString: vi.fn(() => ({ value: 'an Object', truncated: false })),
  getObjectClassName: vi.fn(() => 'Object'),
  fetchFullPrintString: vi.fn(),
  FULL_PRINT_STRING_MAX_CHARS: 1_000_000,
  isSpecialOop: vi.fn(() => false),
  saveObjs: vi.fn(),
  releaseObjs: vi.fn(),
}));
vi.mock('../../browserQueries', () => ({ executeFetchString: vi.fn(() => '') }));
vi.mock('../queries/getEnhancedInspectorViewSpecs', async (orig) => ({
  ...(await orig<object>()),
  getEnhancedInspectorViewSpecs: vi.fn(() => []),
  fetchObjectMeta: vi.fn(() => '{}'),
}));

import * as vscode from 'vscode';
import { JSDOM } from 'jsdom';
import { EnhancedInspector } from '../enhancedInspector';
import { fakeActiveSession } from '../../__tests__/fakeActiveSession';

let posted: Record<string, unknown>[];

/** Load the page the panel serves into jsdom and run its scripts, as the webview does. */
function loadPage(): void {
  let html = '';
  const panel = {
    webview: {
      set html(v: string) {
        html = v;
      },
      get html() {
        return html;
      },
      postMessage: vi.fn(),
      onDidReceiveMessage: vi.fn(() => ({ dispose: vi.fn() })),
      asWebviewUri: (u: unknown) => u,
      cspSource: '',
    },
    title: '',
    onDidDispose: vi.fn(() => ({ dispose: vi.fn() })),
    dispose: vi.fn(),
    reveal: vi.fn(),
  };
  vi.mocked(vscode.window.createWebviewPanel).mockReturnValue(
    panel as unknown as vscode.WebviewPanel,
  );
  const session = fakeActiveSession({
    id: 1,
    handle: {},
    gci: {},
    login: { label: 'T' },
    stoneVersion: '3.7.5',
  });
  EnhancedInspector.create(session, 1000n, 'an Account');

  dom = new JSDOM(html, { runScripts: 'outside-only' });
  const scripts = [...dom.window.document.querySelectorAll('script')].map((s) => {
    s.remove();
    return s.textContent ?? '';
  });
  posted = [];
  const win = dom.window as unknown as Record<string, unknown> & { eval(code: string): void };
  win.acquireVsCodeApi = () => ({
    postMessage: (m: Record<string, unknown>) => posted.push(m),
    getState: () => undefined,
    setState: () => undefined,
  });
  (dom.window.Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView =
    () => {};
  for (const code of scripts) win.eval(code);
}

let dom: JSDOM;

const host = (msg: Record<string, unknown>) =>
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: msg }));
const buttons = () => [...dom.window.document.querySelectorAll<HTMLElement>('.col-bookmark')];

beforeEach(() => {
  loadPage();
});

const root = { columnId: 0, oop: '1000', label: 'an Account', className: 'Account', specs: [] };
const openRoot = () => host({ command: 'enhancedInspectorViewSpecs', ...root });
const iconOf = (b: HTMLElement) =>
  (b.querySelector('path')?.getAttribute('d') ?? '').split('M').length - 1;
const OUTLINE_SUBPATHS = 2;
const FILLED_SUBPATHS = 1;

describe('the bookmark button in an Enhanced Inspector column’s header', () => {
  it('is the outline bookmark, offering to bookmark, while the object is not bookmarked', () => {
    openRoot();

    expect(buttons().map((b) => [iconOf(b), b.title])).toEqual([[OUTLINE_SUBPATHS, 'Bookmark']]);
  });

  it('turns filled, offering removal, once the host says the object is bookmarked', () => {
    openRoot();

    host({ command: 'bookmarked', oops: ['1000'] });

    expect(buttons().map((b) => [iconOf(b), b.title])).toEqual([
      [FILLED_SUBPATHS, 'Remove Bookmark'],
    ]);
  });

  it('turns back to the outline once the bookmark is removed', () => {
    openRoot();
    host({ command: 'bookmarked', oops: ['1000'] });

    host({ command: 'bookmarked', oops: [] });

    expect(buttons().map((b) => b.title)).toEqual(['Bookmark']);
  });

  it('marks only the column whose object is bookmarked', () => {
    openRoot();
    host({
      command: 'addColumn',
      columnId: 1,
      sourceColumnId: 0,
      oop: '2000',
      label: 'items[3]',
      className: 'Order',
      specs: [],
    });

    host({ command: 'bookmarked', oops: ['2000'] });

    expect(buttons().map((b) => b.title)).toEqual(['Bookmark', 'Remove Bookmark']);
  });

  it('shows a column opened later as bookmarked if its object already is', () => {
    host({ command: 'bookmarked', oops: ['1000'] });

    openRoot();

    expect(buttons().map((b) => b.title)).toEqual(['Remove Bookmark']);
  });

  it('asks the host to toggle the bookmark of that column’s object', () => {
    openRoot();

    buttons()[0].click();

    expect(posted).toContainEqual({ command: 'toggleBookmark', oop: '1000', label: 'an Account' });
  });
});

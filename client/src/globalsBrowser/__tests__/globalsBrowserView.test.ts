// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import { globalsBrowserHtml } from '../globalsBrowserHtml';

/**
 * The Globals tab's page: the table, its sorting, and what a right-click or a
 * double-click on a row hands back to the extension. These run the page's own
 * script in jsdom against its real markup.
 */

interface Row {
  name: string;
  className: string;
  oop: string;
  value: string;
}

const ROWS: Row[] = [
  { name: 'Beta', className: 'String', oop: '10', value: "'b'" },
  { name: 'alpha', className: 'Array', oop: '9', value: 'anArray( 1)' },
  { name: 'Gamma', className: 'SmallInteger', oop: '1234', value: '42' },
];

let posted: unknown[];
let listeners: [string, EventListenerOrEventListenerObject][];

function loadPage(): void {
  const html = globalsBrowserHtml('test-nonce');
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  document.body.innerHTML = parsed.body.innerHTML;
  for (const attr of Array.from(parsed.body.attributes)) {
    document.body.setAttribute(attr.name, attr.value);
  }
  const script = parsed.querySelector('script')!.textContent;
  posted = [];
  (globalThis as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({
    postMessage: (m: unknown) => posted.push(m),
  });
  new Function(script)();
}

function send(data: unknown): void {
  window.dispatchEvent(new MessageEvent('message', { data }));
}

const rows = (): HTMLTableRowElement[] =>
  Array.from(document.querySelectorAll<HTMLTableRowElement>('#tbody tr'));
const column = (i: number): string[] => rows().map((r) => r.cells[i].textContent ?? '');
const names = (): string[] => column(0);
const header = (label: string): HTMLElement =>
  Array.from(document.querySelectorAll<HTMLElement>('thead th')).find((th) =>
    th.textContent.startsWith(label),
  )!;

beforeEach(() => {
  listeners = [];
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject, options?: unknown) => {
      listeners.push([type, listener]);
      add(type, listener, options as AddEventListenerOptions);
    },
  );
  loadPage();
});

afterEach(() => {
  for (const [type, listener] of listeners) window.removeEventListener(type, listener);
  vi.restoreAllMocks();
});

describe('the Globals tab page', () => {
  it('tells the extension it is ready as soon as it loads', () => {
    expect(posted).toEqual([{ command: 'ready' }]);
  });

  it('shows one row per global, with its name, class, OOP and value', () => {
    send({ command: 'loadGlobals', items: [ROWS[0]], tabId: 1 });

    expect(rows()).toHaveLength(1);
    expect(Array.from(rows()[0].cells).map((c) => c.textContent)).toEqual([
      'Beta',
      'String',
      '10',
      "'b'",
    ]);
  });

  it('puts the whole value in a tooltip, since a long one is cut off on screen', () => {
    send({ command: 'loadGlobals', items: [ROWS[1]], tabId: 1 });

    expect(rows()[0].cells[3].title).toBe('anArray( 1)');
  });

  it('shows a value as text, never as markup', () => {
    const value = '<img src=x onerror="alert(1)"> & "q"';
    send({ command: 'loadGlobals', items: [{ ...ROWS[0], value }], tabId: 1 });

    expect(rows()[0].cells[3].textContent).toBe(value);
    expect(document.querySelector('#tbody img')).toBeNull();
  });

  it('says so when the dictionary has no globals', () => {
    send({ command: 'loadGlobals', items: [], tabId: 1 });

    expect(rows()[0].textContent).toBe('No globals in this dictionary.');
  });

  it('shows a read error in place of the rows, and clears it on the next good read', () => {
    send({ command: 'loadGlobals', items: ROWS, tabId: 1 });
    send({ command: 'loadError', message: 'Could not read the globals of X: gone' });

    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toBe('Could not read the globals of X: gone');

    send({ command: 'loadGlobals', items: ROWS, tabId: 1 });
    expect(rows()).toHaveLength(3);
  });
});

describe('sorting the Globals tab', () => {
  beforeEach(() => send({ command: 'loadGlobals', items: ROWS, tabId: 1 }));

  it('starts sorted by name, A to Z, ignoring case', () => {
    expect(names()).toEqual(['alpha', 'Beta', 'Gamma']);
    expect(header('Name').querySelector('.sort-arrow')!.innerHTML).toBe('▲');
  });

  it('a click on the same header reverses the order', () => {
    header('Name').click();

    expect(names()).toEqual(['Gamma', 'Beta', 'alpha']);
    expect(header('Name').querySelector('.sort-arrow')!.innerHTML).toBe('▼');
  });

  it('a click on another header sorts by that column, ascending, and moves the arrow', () => {
    header('Class').click();

    expect(column(1)).toEqual(['Array', 'SmallInteger', 'String']);
    expect(header('Class').querySelector('.sort-arrow')!.innerHTML).toBe('▲');
    expect(header('Name').querySelector('.sort-arrow')!.innerHTML).toBe('');
  });

  it('sorts the OOP column by number, so 9 comes before 10', () => {
    header('OOP').click();

    expect(column(2)).toEqual(['9', '10', '1234']);
  });

  it('shows and sorts OOPs past 2^53 exactly, as a float global has', () => {
    send({
      command: 'loadGlobals',
      tabId: 1,
      items: [
        { name: 'b', className: 'SmallDouble', oop: '9151314442816847879', value: '1.5' },
        { name: 'a', className: 'SmallDouble', oop: '9151314442816847878', value: '1.0' },
        { name: 'c', className: 'String', oop: '110593', value: "'c'" },
      ],
    });

    header('OOP').click();

    expect(column(2)).toEqual(['110593', '9151314442816847878', '9151314442816847879']);
  });

  it('sorts by value', () => {
    header('Value').click();

    expect(column(3)).toEqual(["'b'", '42', 'anArray( 1)']);
  });

  it('keeps the chosen order when the globals are read again', () => {
    header('OOP').click();
    send({ command: 'loadGlobals', items: [...ROWS].reverse(), tabId: 1 });

    expect(column(2)).toEqual(['9', '10', '1234']);
  });
});

describe('acting on a global from the Globals tab', () => {
  beforeEach(() => send({ command: 'loadGlobals', items: ROWS, tabId: 7 }));

  it('a double-click on a row asks the extension to inspect that global', () => {
    rows()[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));

    expect(posted).toContainEqual({ command: 'inspectGlobal', name: 'Beta' });
  });

  it('a right-click on a row offers Inspect for that global in this tab', () => {
    const context = JSON.parse(rows()[0].dataset.vscodeContext!);

    expect(context).toEqual({ webviewSection: 'globalRow', tabId: 7, globalName: 'alpha' });
  });

  it('a right-click anywhere in the tab drops Cut, Copy and Paste', () => {
    const context = JSON.parse(document.body.dataset.vscodeContext!);

    expect(context).toEqual({ preventDefaultContextMenuItems: true });
  });

  it('carries a name with quotes and markup characters through to the menu intact', () => {
    const name = `it's <"odd"> & more`;
    send({ command: 'loadGlobals', items: [{ ...ROWS[0], name }], tabId: 7 });

    expect(JSON.parse(rows()[0].dataset.vscodeContext!).globalName).toBe(name);
    rows()[0].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(posted).toContainEqual({ command: 'inspectGlobal', name });
  });
});

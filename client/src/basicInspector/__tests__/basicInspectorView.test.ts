// @vitest-environment jsdom
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

/**
 * The basic inspector's webview rendering, driven the way the real webview does:
 * evaluatePane.js, millerColumns.js and basicInspectorView.js are evaluated in
 * jsdom so they register their globals, exactly as the three injected <script>
 * tags do.
 *
 * What is pinned here is what the user sees and what the panel is asked for — a
 * tab appears only when the object has that structure, a page is appended rather
 * than replacing what is already loaded, the column's Back/Forward walks its own
 * history, and an edit sends the typed expression rather than a value. The doits
 * themselves belong to the queries module and its own tests.
 */
beforeAll(() => {
  for (const file of [
    '../../webview/evaluatePane.js',
    '../../webview/millerColumns.js',
    '../../webview/columnBookmarks.js',
    '../basicInspectorView.js',
  ]) {
    new Function(fs.readFileSync(path.resolve(__dirname, file), 'utf8'))();
  }
});

interface Header {
  className: string;
  superclassName: string;
  namedSize: number;
  itemCount: number;
  entryCount: number;
  isBytes: boolean;
  byteSize: number;
  isDictionary: boolean;
  printString: string;
  sizeUnit: string;
  writable?: boolean;
  addKind?: '' | 'element' | 'entry';
  removeKind?: '' | 'index' | 'element' | 'key';
  committed?: boolean;
  dynamicCount?: number;
}

interface Tab {
  id: string;
  label: string;
}

interface Row {
  label: string;
  value: string;
  oop: string;
  className: string;
  index: number;
  keyOop?: string;
  revertible?: boolean;
  revertsAdd?: boolean;
  definingClass?: string;
  dynamic?: true;
  readExpression?: string;
}

interface Column {
  id: number;
  oop: string;
  history: { oop: string; label: string }[];
  historyIndex: number;
  activeTab: string;
  tabData: Record<string, unknown>;
  el: { root: HTMLElement; contentPane: HTMLElement; navBack: HTMLButtonElement };
}

interface View {
  columns: { get(id: number): Column | undefined; columns: Column[] };
  tabsFor(header: Header | null): Tab[];
  handleHostMessage(msg: Record<string, unknown>): void;
}

function api(): { init(opts: unknown): View; tabsFor(h: Header | null): Tab[] } {
  return (
    globalThis as unknown as {
      BasicInspectorView: { init(o: unknown): View; tabsFor(h: Header | null): Tab[] };
    }
  ).BasicInspectorView;
}

function header(over: Partial<Header> = {}): Header {
  return {
    className: 'Account',
    superclassName: 'Object',
    namedSize: 0,
    itemCount: 0,
    entryCount: 0,
    isBytes: false,
    byteSize: 0,
    isDictionary: false,
    printString: 'an Account',
    sizeUnit: '',
    ...over,
  };
}

function row(over: Partial<Row> = {}): Row {
  return {
    label: 'balance',
    value: '42',
    oop: '900',
    className: 'SmallInteger',
    index: 1,
    ...over,
  };
}

let posted: Record<string, unknown>[];
let view: View;

function setup() {
  document.body.innerHTML =
    '<div id="strip"></div>' +
    '<div id="ctx" class="ctx-menu"><div class="ctx-item" data-action="inspect"></div></div>' +
    // The Meta tab's selector rows have a menu of their own; the panel builds
    // both, so the harness does too.
    '<div id="methodCtx" class="ctx-menu">' +
    '<div class="ctx-item" data-action="browseMethod"></div>' +
    '</div>' +
    // The column header and the Meta tab's header are read-only labels: their
    // menu offers Copy, and the scans of the column's object.
    '<div id="headerCtx" class="ctx-menu"><div class="ctx-item" data-action="copy"></div>' +
    '<div class="ctx-item" data-action="references"></div>' +
    '<div class="ctx-item" data-action="rootPath"></div></div>' +
    '<div id="status"></div>';
  posted = [];
  // jsdom implements neither layout nor scrolling; the strip asks for both, and
  // the Meta tab's scroll preservation can only be observed if scrollTop is a
  // property that remembers what was written to it.
  Element.prototype.scrollIntoView = vi.fn();
  Object.defineProperty(Element.prototype, 'scrollTop', {
    configurable: true,
    get(this: { _top?: number }) {
      return this._top ?? 0;
    },
    set(this: { _top?: number }, top: number) {
      this._top = top;
    },
  });
  view = api().init({
    strip: document.getElementById('strip'),
    ctxMenu: document.getElementById('ctx'),
    methodCtxMenu: document.getElementById('methodCtx'),
    headerCtxMenu: document.getElementById('headerCtx'),
    statusLine: document.getElementById('status'),
    vscode: { postMessage: (m: Record<string, unknown>) => posted.push(m) },
    pageSize: 100,
    defaultColumnWidth: 340,
    minColumnWidth: 280,
    bookmarkIcons: { outline: '<svg class="outline"></svg>', filled: '<svg class="filled"></svg>' },
  });
}

/** Open a root column showing `header`, as the panel does on `ready`. */
function openRoot(over: Partial<Header> = {}, label = 'anAccount'): Column {
  view.handleHostMessage({
    command: 'addRoot',
    columnId: 0,
    oop: '100',
    label,
    header: header(over),
  });
  return view.columns.get(0)!;
}

/**
 * A tab reply from the host, for the object the column now shows unless the
 * message names another, as the host echoes the oop the fetch asked for.
 */
function tabReply(msg: Record<string, unknown> & { columnId: number }) {
  view.handleHostMessage({ oop: view.columns.get(msg.columnId)?.oop, ...msg });
}

function sendRows(columnId: number, tab: string, rows: Row[], from = 1) {
  tabReply({ command: 'tabData', columnId, tab, from, rows });
}

function sendBytes(columnId: number, bytes: number[], from = 1) {
  tabReply({ command: 'tabData', columnId, tab: 'bytes', from, bytes });
}

function sendMeta(columnId: number, over: Record<string, unknown> = {}) {
  tabReply({
    command: 'tabData',
    columnId,
    tab: 'meta',
    from: 1,
    meta: {
      className: 'Account',
      superclassName: 'Object',
      category: 'Kernel',
      comment: '',
      definition: 'Object subclass: #Account',
      instanceSelectors: ['balance', 'balance:', 'deposit:'],
      classSelectors: ['new'],
      ...over,
    },
  });
}

/** Open a tab by clicking it, the way the user does. */
function openTab(col: Column, tab: string) {
  (col.el.root.querySelector(`[data-tab="${tab}"]`) as HTMLElement).click();
}

const tabIds = (col: Column) =>
  Array.from(col.el.root.querySelectorAll('.tab')).map((t) => (t as HTMLElement).dataset.tab);
const sent = (command: string) => posted.filter((m) => m.command === command);

beforeEach(setup);

describe('which tabs an object gets', () => {
  const ids = (h: Header | null) =>
    api()
      .tabsFor(h)
      .map((t) => t.id);

  it('always offers to print an object and to evaluate against it', () => {
    expect(ids(header())).toEqual(['print', 'meta', 'eval']);
  });

  it('offers slots only when the object has named instance variables', () => {
    expect(ids(header({ namedSize: 3 }))).toContain('slots');
    expect(ids(header({ namedSize: 0 }))).not.toContain('slots');
  });

  it('offers slots for an object whose only instance variables are dynamic', () => {
    expect(ids(header({ namedSize: 0, dynamicCount: 2 }))).toContain('slots');
  });

  it('offers items only when the object holds elements', () => {
    expect(ids(header({ itemCount: 12 }))).toContain('items');
    expect(ids(header({ itemCount: 0 }))).not.toContain('items');
  });

  it('offers items on an empty collection that can grow, so there is somewhere to add', () => {
    expect(ids(header({ itemCount: 0, addKind: 'element' }))).toContain('items');
    expect(ids(header({ itemCount: 0, addKind: 'element', writable: false }))).not.toContain(
      'items',
    );
  });

  it('offers entries on an empty dictionary the user may change', () => {
    const dict = { isDictionary: true, entryCount: 0, addKind: 'entry' as const };

    expect(ids(header(dict))).toContain('entries');
    expect(ids(header({ ...dict, writable: false }))).not.toContain('entries');
  });

  it('offers entries rather than items for a dictionary', () => {
    const dict = header({ isDictionary: true, entryCount: 5, itemCount: 5 });

    expect(ids(dict)).toContain('entries');
    expect(ids(dict)).not.toContain('items');
  });

  it('offers bytes only for a byte-format object', () => {
    expect(ids(header({ isBytes: true }))).toContain('bytes');
    expect(ids(header({ isBytes: false }))).not.toContain('bytes');
  });

  it('falls back to printing an object the stone would not describe', () => {
    expect(ids(null)).toEqual(['print']);
  });
});

describe('opening a column', () => {
  it('shows the object class and label in the header', () => {
    const col = openRoot({ namedSize: 2 });

    expect(col.el.root.querySelector('.obj-class')!.textContent).toBe('Account');
    expect(col.el.root.querySelector('.obj-label')!.textContent).toBe('anAccount');
    expect(col.el.root.querySelector('.header-oop')!.textContent).toBe('oop 100');
  });

  it('builds the tab bar from the object structure and opens the first tab', () => {
    const col = openRoot({ namedSize: 2 });

    expect(tabIds(col)).toEqual(['slots', 'print', 'meta', 'eval']);
    expect(col.activeTab).toBe('slots');
  });

  it('asks the panel for the first tab as soon as the column opens', () => {
    openRoot({ namedSize: 2 });

    expect(sent('fetchTab')[0]).toMatchObject({ columnId: 0, oop: '100', tab: 'slots', from: 1 });
  });
});

describe('naming the editor tab', () => {
  const title = () => sent('setTitle').at(-1)?.title as string | undefined;

  /**
   * Jadeite captions its own inspector with the CLASS — `Jadeite Inspector on
   * Array` — plus a size for the two classes where the size is the headline
   * fact. A printString would be long, often identical between two objects of
   * the same class, and after an Inspect It in a workspace it is the least
   * recognisable thing that could be on the tab.
   */
  it('names the tab for the class, not for the expression that opened it', () => {
    openRoot({ className: 'Account', printString: 'an Account balance: 42' }, 'foo bar baz qux');

    expect(title()).toBe('Account');
  });

  it('counts the characters of a string, as Jadeite does', () => {
    openRoot({ className: 'String', itemCount: 17, sizeUnit: 'characters' });

    expect(title()).toBe('String (17 characters)');
  });

  it('counts the bytes of a byte array', () => {
    openRoot({ className: 'ByteArray', itemCount: 32, sizeUnit: 'bytes' });

    expect(title()).toBe('ByteArray (32 bytes)');
  });

  it('leaves every other class to stand on its name alone', () => {
    openRoot({ className: 'OrderedCollection', itemCount: 900, sizeUnit: '' });

    expect(title()).toBe('OrderedCollection');
  });

  /**
   * Enter, Dive Here and Back/Forward all replace a column's object in place
   * without changing which column has focus, so the title has to be re-posted
   * for the tab to stop naming the object that has just been navigated away
   * from.
   */
  it('renames the tab when a column dives in place', () => {
    const col = openRoot({ className: 'Account' });

    view.handleHostMessage({
      command: 'replaceColumn',
      columnId: col.id,
      oop: '200',
      label: 'balance',
      remember: true,
      header: header({ className: 'ScaledDecimal' }),
    });

    expect(title()).toBe('ScaledDecimal');
  });
});

describe('ordering the slots', () => {
  const names = (col: Column) =>
    Array.from(col.el.contentPane.querySelectorAll('tbody .cell-label')).map((c) => c.textContent);
  /** The Name column header is the sort control — there is no separate button. */
  const sortByName = (col: Column) =>
    (col.el.contentPane.querySelector('th[data-slot-sort]') as HTMLElement).click();

  /** Slots as the stone answers them: superclass-first, definition order. */
  function openSlots(): Column {
    const col = openRoot({ namedSize: 3 });
    sendRows(0, 'slots', [
      row({ label: 'owner', index: 1 }),
      row({ label: 'balance', index: 2 }),
      row({ label: 'accountNumber', index: 3 }),
    ]);
    return col;
  }

  it('lists instance variables alphabetically rather than as the class declares them', () => {
    const col = openSlots();

    expect(names(col)).toEqual(['accountNumber', 'balance', 'owner']);
  });

  it('offers definition order for when the class, not the value, is what you are reading', () => {
    const col = openSlots();

    sortByName(col);

    expect(names(col)).toEqual(['owner', 'balance', 'accountNumber']);
  });

  it('keeps each row pointing at the slot it was read from, so a sort cannot misdirect a write', () => {
    document
      .getElementById('ctx')!
      .insertAdjacentHTML('beforeend', '<div class="ctx-item" data-action="edit"></div>');
    const col = openSlots();

    col.el.contentPane
      .querySelector('tr[data-row="0"]')!
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    document.querySelector<HTMLElement>('[data-action="edit"]')!.click();
    const editor = col.el.contentPane.querySelector('.row-editor') as HTMLInputElement;
    editor.value = '99';
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    // Row 0 is accountNumber once sorted, which the stone answered at index 3.
    expect(sent('setSlot').at(-1)).toMatchObject({ kind: 'instvar', index: 3, expression: '99' });
  });

  it('holds the chosen order across columns, being a reading preference', () => {
    const first = openSlots();
    sortByName(first);

    view.handleHostMessage({
      command: 'addChild',
      columnId: 1,
      sourceColumnId: 0,
      oop: '200',
      label: 'other',
      header: header({ namedSize: 2 }),
    });
    sendRows(1, 'slots', [row({ label: 'zeta', index: 1 }), row({ label: 'alpha', index: 2 })]);

    expect(names(view.columns.get(1)!)).toEqual(['zeta', 'alpha']);
  });

  it('toggles back to alphabetical on a second click of the header', () => {
    const col = openSlots();

    sortByName(col);
    sortByName(col);

    expect(names(col)).toEqual(['accountNumber', 'balance', 'owner']);
  });

  it('puts the sort control on the column header rather than a row of its own', () => {
    const col = openSlots();

    expect(col.el.contentPane.querySelector('th[data-slot-sort]')).not.toBeNull();
    expect(col.el.contentPane.querySelector('.toolbar [data-slot-sort]')).toBeNull();
  });
});

describe('drawing a table', () => {
  it('shows a row per slot, with its value and class', () => {
    const col = openRoot({ namedSize: 2 });

    sendRows(0, 'slots', [row(), row({ label: 'owner', value: "'Fred'", className: 'String' })]);

    const cells = Array.from(col.el.contentPane.querySelectorAll('tbody tr')).map((tr) =>
      Array.from(tr.querySelectorAll('td')).map((td) => td.textContent.trim()),
    );
    expect(cells).toEqual([
      ['balance', '42', 'SmallInteger'],
      ['owner', "'Fred'", 'String'],
    ]);
  });

  it('escapes a value that looks like markup', () => {
    const col = openRoot({ namedSize: 1 });

    sendRows(0, 'slots', [row({ value: "'<img onerror=x>'" })]);

    expect(col.el.contentPane.querySelector('img')).toBeNull();
    expect(col.el.contentPane.querySelector('.cell-value')!.textContent).toContain('<img');
  });

  it('offers to load more only while rows are still unfetched', () => {
    const col = openRoot({ itemCount: 250 });

    sendRows(0, 'items', [row({ label: '[1]' })]);

    expect(col.el.contentPane.querySelector('.load-more-row')).not.toBeNull();
  });

  it('stops offering to load more once every row is showing', () => {
    const col = openRoot({ itemCount: 1 });

    sendRows(0, 'items', [row({ label: '[1]' })]);

    expect(col.el.contentPane.querySelector('.load-more-row')).toBeNull();
  });

  it('appends a later page instead of replacing what is already loaded', () => {
    const col = openRoot({ itemCount: 4 });

    sendRows(0, 'items', [row({ label: '[1]' }), row({ label: '[2]' })], 1);
    sendRows(0, 'items', [row({ label: '[3]' }), row({ label: '[4]' })], 3);

    expect(
      Array.from(col.el.contentPane.querySelectorAll('tbody .cell-label')).map(
        (c) => c.textContent,
      ),
    ).toEqual(['[1]', '[2]', '[3]', '[4]']);
  });

  it('asks for the next page starting after the rows already loaded', () => {
    const col = openRoot({ itemCount: 250 });
    sendRows(0, 'items', [row({ label: '[1]' }), row({ label: '[2]' })]);

    (col.el.contentPane.querySelector('.load-more-row td') as HTMLElement).click();

    expect(sent('fetchTab').at(-1)).toMatchObject({ tab: 'items', from: 3 });
  });

  it('marks an edited row so its original value can be restored', () => {
    const col = openRoot({ namedSize: 1 });

    sendRows(0, 'slots', [row({ revertible: true })]);

    expect(col.el.contentPane.querySelector('.revert-btn')).not.toBeNull();
  });
});

describe('the Print tab', () => {
  function showPrint(cutShortAt?: number) {
    const col = openRoot({ namedSize: 1 });
    (col.el.root.querySelector('[data-tab="print"]') as HTMLElement).click();
    tabReply({
      command: 'tabData',
      columnId: 0,
      tab: 'print',
      from: 1,
      text: '#( 1, 2...',
      ...(cutShortAt === undefined ? {} : { cutShortAt }),
    });
    return col;
  }

  it('shows the print', () => {
    const col = showPrint(0);

    expect(col.el.contentPane.querySelector('.detail-value')?.textContent).toBe('#( 1, 2...');
  });

  it('says where a print was cut short', () => {
    const col = showPrint(1_000_000);

    expect(col.el.contentPane.querySelector('.load-note')?.textContent).toBe(
      'Cut short at about 1,000,000 characters.',
    );
  });

  it('adds no note to a whole print', () => {
    const col = showPrint(0);

    expect(col.el.contentPane.querySelector('.load-note')).toBeNull();
  });

  it('adds no note when the host sends no cap', () => {
    const col = showPrint();

    expect(col.el.contentPane.querySelector('.load-note')).toBeNull();
  });

  it('drops the note when a later print of the tab is whole', () => {
    const col = showPrint(1_000_000);

    tabReply({
      command: 'tabData',
      columnId: 0,
      tab: 'print',
      from: 1,
      text: 'an Account',
      cutShortAt: 0,
    });

    expect(col.el.contentPane.querySelector('.load-note')).toBeNull();
  });
});

describe('a tab whose read failed', () => {
  function clickTab(col: Column, tab: string) {
    (col.el.root.querySelector(`[data-tab="${tab}"]`) as HTMLElement).click();
  }

  it('says so instead of showing Loading for good', () => {
    const col = openRoot({ namedSize: 1 });
    clickTab(col, 'print');

    tabReply({
      command: 'tabFailed',
      columnId: 0,
      tab: 'print',
      error: 'session busy',
    });

    expect(col.el.contentPane.querySelector('.tab-failed-reason')?.textContent).toBe(
      "Couldn't load this tab: session busy",
    );
  });

  it('fetches again when Try again is clicked', () => {
    const col = openRoot({ namedSize: 1 });
    clickTab(col, 'print');
    tabReply({
      command: 'tabFailed',
      columnId: 0,
      tab: 'print',
      error: 'session busy',
    });
    const before = posted.filter((m) => m.command === 'fetchTab' && m.tab === 'print').length;

    (col.el.contentPane.querySelector('[data-action="retryTab"]') as HTMLElement).click();

    expect(posted.filter((m) => m.command === 'fetchTab' && m.tab === 'print')).toHaveLength(
      before + 1,
    );
    expect(col.el.contentPane.textContent).toBe('Loading…');
  });

  it('fetches again when the tab is clicked again', () => {
    const col = openRoot({ namedSize: 1 });
    clickTab(col, 'print');
    tabReply({
      command: 'tabFailed',
      columnId: 0,
      tab: 'print',
      error: 'session busy',
    });
    const before = posted.filter((m) => m.command === 'fetchTab' && m.tab === 'print').length;

    clickTab(col, 'print');

    expect(posted.filter((m) => m.command === 'fetchTab' && m.tab === 'print')).toHaveLength(
      before + 1,
    );
  });

  it('leaves another tab the user has moved to alone', () => {
    const col = openRoot({ namedSize: 1 });
    clickTab(col, 'print');
    clickTab(col, 'meta');
    const shown = col.el.contentPane.innerHTML;

    tabReply({
      command: 'tabFailed',
      columnId: 0,
      tab: 'print',
      error: 'session busy',
    });

    expect(col.el.contentPane.innerHTML).toBe(shown);
  });
});

describe('a print that answers after the column moved on', () => {
  function clickTab(col: Column, tab: string) {
    (col.el.root.querySelector(`[data-tab="${tab}"]`) as HTMLElement).click();
  }

  /** Ask for the root's print, then move the column to another object before it answers. */
  function printThenMove(): Column {
    const col = openRoot({ namedSize: 1 });
    clickTab(col, 'print');
    view.handleHostMessage({
      command: 'replaceColumn',
      columnId: col.id,
      oop: '200',
      label: 'balance',
      remember: true,
      header: header({ namedSize: 1 }),
    });
    return col;
  }

  const printsAsked = () => sent('fetchTab').filter((m) => m.tab === 'print');

  it('is not kept as the print of the object the column now shows', () => {
    const col = printThenMove();

    tabReply({
      command: 'tabData',
      columnId: col.id,
      oop: '100',
      tab: 'print',
      from: 1,
      text: 'old',
    });
    clickTab(col, 'print');

    expect(printsAsked().at(-1)).toMatchObject({ oop: '200' });
    expect(col.el.contentPane.textContent).not.toContain('old');
  });

  it('does not report its failure against the object the column now shows', () => {
    const col = printThenMove();
    clickTab(col, 'print');

    tabReply({ command: 'tabFailed', columnId: col.id, oop: '100', tab: 'print', error: 'busy' });

    expect(col.el.contentPane.querySelector('.tab-failed')).toBeNull();
  });
});

describe('a print still running', () => {
  function clickTab(col: Column, tab: string) {
    (col.el.root.querySelector(`[data-tab="${tab}"]`) as HTMLElement).click();
  }

  const printsAsked = () => sent('fetchTab').filter((m) => m.tab === 'print');

  it('is not asked for again when the tab is clicked again', () => {
    const col = openRoot({ namedSize: 1 });
    clickTab(col, 'print');

    clickTab(col, 'print');

    expect(printsAsked()).toHaveLength(1);
    expect(col.el.contentPane.textContent).toContain('Loading');
  });

  it('is not asked for again after a visit to another tab', () => {
    const col = openRoot({ namedSize: 1 });
    clickTab(col, 'print');
    clickTab(col, 'meta');

    clickTab(col, 'print');

    expect(printsAsked()).toHaveLength(1);
  });

  it('fills the tab when it answers', () => {
    const col = openRoot({ namedSize: 1 });
    clickTab(col, 'print');
    clickTab(col, 'print');

    tabReply({ command: 'tabData', columnId: col.id, tab: 'print', from: 1, text: 'an Account' });

    expect(col.el.contentPane.querySelector('.detail-value')?.textContent).toBe('an Account');
  });
});

describe('switching tabs', () => {
  it('fetches a tab the first time it is opened', () => {
    const col = openRoot({ namedSize: 1 });

    (col.el.root.querySelector('[data-tab="print"]') as HTMLElement).click();

    expect(sent('fetchTab').at(-1)).toMatchObject({ tab: 'print' });
  });

  it('does not refetch a tab whose data it already holds', () => {
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row()]);
    (col.el.root.querySelector('[data-tab="print"]') as HTMLElement).click();
    tabReply({
      command: 'tabData',
      columnId: 0,
      tab: 'print',
      from: 1,
      text: 'an A',
    });
    const before = sent('fetchTab').length;

    (col.el.root.querySelector('[data-tab="slots"]') as HTMLElement).click();

    expect(sent('fetchTab')).toHaveLength(before);
  });

  it('never asks the panel for the evaluation pane — it needs no data', () => {
    const col = openRoot();

    (col.el.root.querySelector('[data-tab="eval"]') as HTMLElement).click();

    expect(sent('fetchTab').some((m) => m.tab === 'eval')).toBe(false);
    expect(col.el.contentPane.querySelector('.eval-input')).not.toBeNull();
  });
});

/** Click a row, which is what selects it — Enter acts on the selection. */
function selectRow(col: Column, index = 0) {
  col.el.contentPane
    .querySelector(`tr[data-row="${index}"]`)!
    .dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
}

/** Right-click a row, which is what opens the context menu on it. */
function openCtxMenu(col: Column, index = 0) {
  col.el.contentPane
    .querySelector(`tr[data-row="${index}"]`)!
    .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
}

describe('drilling in', () => {
  beforeEach(() => {
    document
      .getElementById('ctx')!
      .insertAdjacentHTML('beforeend', '<div class="ctx-item" data-action="dive"></div>');
  });

  it('opens a new column to the right when a row is double-clicked', () => {
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row({ oop: '900' })]);

    col.el.contentPane
      .querySelector('tr[data-row="0"]')!
      .dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));

    expect(sent('inspectRow').at(-1)).toMatchObject({
      sourceColumnId: 0,
      oop: '900',
      label: 'balance',
    });
  });

  it('opens a new column from the context menu’s Inspect', () => {
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row({ oop: '900' })]);

    openCtxMenu(col);
    (document.querySelector('[data-action="inspect"]') as HTMLElement).click();

    expect(sent('inspectRow').at(-1)).toMatchObject({ oop: '900' });
  });

  /**
   * Diving replaces the column in place and records where it was, which is the
   * Jadeite idiom kept distinct from the double-click that opens a new column.
   * Both gestures that reach it are here: the history tests below drive it by
   * feeding the panel's reply straight in, which never exercises either.
   */
  it('dives in place, remembering where it was, from the context menu', () => {
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row({ oop: '900' })]);

    openCtxMenu(col);
    (document.querySelector('[data-action="dive"]') as HTMLElement).click();

    expect(sent('diveHere').at(-1)).toMatchObject({
      columnId: 0,
      oop: '900',
      label: 'balance',
      remember: true,
    });
    expect(sent('inspectRow')).toHaveLength(0);
  });

  it('dives into the selected row on Enter', () => {
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row({ oop: '900' })]);
    selectRow(col);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    expect(sent('diveHere').at(-1)).toMatchObject({ oop: '900', remember: true });
  });

  it('has nothing to dive into until a row is selected', () => {
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row({ oop: '900' })]);
    void col;

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    expect(sent('diveHere')).toHaveLength(0);
  });
});

describe('a column’s own history', () => {
  /** Dive `col` to `oop`, letting the panel's reply land. */
  function dive(col: Column, oop: string, label: string) {
    view.handleHostMessage({
      command: 'replaceColumn',
      columnId: col.id,
      oop,
      label,
      remember: true,
      header: header(),
    });
  }

  it('cannot go back from the object a column opened on', () => {
    const col = openRoot();

    expect(col.historyIndex).toBe(0);
    expect(col.el.navBack.disabled).toBe(true);
  });

  it('records each dive so it can be stepped back through', () => {
    const col = openRoot();

    dive(col, '200', 'second');
    dive(col, '300', 'third');

    expect(col.history.map((h) => h.oop)).toEqual(['100', '200', '300']);
    expect(col.historyIndex).toBe(2);
    expect(col.el.navBack.disabled).toBe(false);
  });

  it('asks the panel for the previous object when going back', () => {
    const col = openRoot();
    dive(col, '200', 'second');

    col.el.navBack.click();

    expect(sent('diveHere').at(-1)).toMatchObject({ oop: '100', remember: false });
  });

  it('leaves the history unchanged when stepping through it', () => {
    const col = openRoot();
    dive(col, '200', 'second');

    col.el.navBack.click();
    view.handleHostMessage({
      command: 'replaceColumn',
      columnId: 0,
      oop: '100',
      label: 'anAccount',
      remember: false,
      header: header(),
    });

    expect(col.history.map((h) => h.oop)).toEqual(['100', '200']);
    expect(col.historyIndex).toBe(0);
  });

  it('discards the forward trail when a new dive branches off it', () => {
    const col = openRoot();
    dive(col, '200', 'second');
    dive(col, '300', 'third');
    col.historyIndex = 0;

    dive(col, '400', 'elsewhere');

    expect(col.history.map((h) => h.oop)).toEqual(['100', '400']);
  });
});

describe('editing a value', () => {
  function openEditorOn(col: Column, rowIndex: number) {
    col.el.contentPane
      .querySelector(`tr[data-row="${rowIndex}"]`)!
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    document.querySelector<HTMLElement>('[data-action="edit"]')?.click();
    return col.el.contentPane.querySelector<HTMLInputElement>('.row-editor');
  }

  const openEditor = (col: Column) => openEditorOn(col, 0);

  beforeEach(() => {
    document
      .getElementById('ctx')!
      .insertAdjacentHTML('beforeend', '<div class="ctx-item" data-action="edit"></div>');
  });

  it('sends the typed expression, not a value, so the stone evaluates it', () => {
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row()]);
    const input = openEditor(col)!;

    input.value = 'self balance * 2';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    expect(sent('setSlot').at(-1)).toMatchObject({
      oop: '100',
      kind: 'instvar',
      index: 1,
      expression: 'self balance * 2',
    });
  });

  /**
   * Committing clears `col.editing`, which is the guard the strip's own Enter
   * handler checks — so an Enter that was not stopped here would be read as
   * "dive into the selected row" straight after the write. Editing a Character
   * of a String showed it plainly: the write went through and the column was
   * then replaced by an inspector on the Character.
   */
  it('stays on the object being edited rather than diving into the row', () => {
    const col = openRoot({ itemCount: 3 });
    sendRows(0, 'items', [row({ label: '[1]', value: '$a', className: 'Character' })]);
    // Clicking the row selects it, which is what gives the strip's Enter
    // handler something to dive into. Editing always follows a click.
    col.el.contentPane
      .querySelector('tr[data-row="0"]')!
      .dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    const input = openEditor(col)!;

    input.value = '$b';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    expect(sent('setSlot')).toHaveLength(1);
    expect(sent('diveHere')).toHaveLength(0);
  });

  it('prints the object again after an edit, rather than show its print from before', () => {
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row()]);
    openTab(col, 'print');
    tabReply({ command: 'tabData', columnId: 0, tab: 'print', from: 1, text: 'an Account (42)' });
    openTab(col, 'slots');
    openEditor(col)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    view.handleHostMessage({
      command: 'setSlotResult',
      oop: '100',
      columnId: 0,
      ok: true,
      header: header({ namedSize: 1, printString: 'an Account (84)' }),
    });
    const printFetches = sent('fetchTab').filter((m) => m.tab === 'print').length;
    openTab(col, 'print');

    expect(sent('fetchTab').filter((m) => m.tab === 'print')).toHaveLength(printFetches + 1);
    expect(col.el.root.querySelector<HTMLElement>('.obj-label')!.title).toBe('an Account (84)');
  });

  it('shows the written value with a way back to the original', () => {
    const col = openRoot({ itemCount: 3 });
    sendRows(0, 'items', [row({ label: '[1]', value: '$a', className: 'Character' })]);
    col.el.contentPane
      .querySelector('tr[data-row="0"]')!
      .dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    openEditor(col)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    view.handleHostMessage({ command: 'setSlotResult', oop: '100', columnId: 0, ok: true });
    sendRows(0, 'items', [
      row({ label: '[1]', value: '$b', className: 'Character', revertible: true }),
    ]);

    expect(col.el.contentPane.querySelector('.revert-btn')).not.toBeNull();
    expect(sent('diveHere')).toHaveLength(0);
  });

  /**
   * The row worth looking at after a write is the one just written, and on a
   * paged tab it is routinely well down the table. A rebuilt table starts at
   * offset zero, which scrolled that row off screen.
   */
  it('comes back to the same place after a write, on the row that was edited', () => {
    const col = openRoot({ itemCount: 500 });
    const rows = Array.from({ length: 200 }, (_, i) => row({ label: `[${i + 1}]` }));
    sendRows(0, 'items', rows);
    (col.el.contentPane.querySelector('.table-wrap') as HTMLElement).scrollTop = 900;
    const input = openEditorOn(col, 5)!;
    input.value = '42';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    view.handleHostMessage({ command: 'setSlotResult', oop: '100', columnId: 0, ok: true });
    sendRows(0, 'items', rows);

    expect((col.el.contentPane.querySelector('.table-wrap') as HTMLElement).scrollTop).toBe(900);
    expect(col.el.contentPane.querySelector('tr.selected')!.getAttribute('data-row')).toBe('5');
  });

  it('holds its place when the write failed, too', () => {
    const col = openRoot({ itemCount: 500 });
    sendRows(
      0,
      'items',
      Array.from({ length: 200 }, (_, i) => row({ label: `[${i + 1}]` })),
    );
    (col.el.contentPane.querySelector('.table-wrap') as HTMLElement).scrollTop = 640;
    const input = openEditorOn(col, 5)!;
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    view.handleHostMessage({
      command: 'setSlotResult',
      oop: '100',
      columnId: 0,
      ok: false,
      error: 'doesNotUnderstand',
    });

    expect((col.el.contentPane.querySelector('.table-wrap') as HTMLElement).scrollTop).toBe(640);
  });

  it('starts an ordinary tab switch at the top, not where a write left off', () => {
    const col = openRoot({ namedSize: 2, itemCount: 500 });
    sendRows(0, 'slots', [row()]);
    openTab(col, 'items');
    sendRows(
      0,
      'items',
      Array.from({ length: 200 }, (_, i) => row({ label: `[${i + 1}]` })),
    );
    (col.el.contentPane.querySelector('.table-wrap') as HTMLElement).scrollTop = 900;

    openTab(col, 'slots');
    sendRows(0, 'slots', [row(), row({ label: 'owner', index: 2 })]);

    expect((col.el.contentPane.querySelector('.table-wrap') as HTMLElement).scrollTop).toBe(0);
    expect(col.el.contentPane.querySelector('tr.selected')).toBeNull();
  });

  it('abandons an edit on Escape without asking the stone for anything', () => {
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row()]);
    const input = openEditor(col)!;

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(sent('setSlot')).toHaveLength(0);
    expect(col.el.contentPane.querySelector('.row-editor')).toBeNull();
  });

  it('refuses to edit a slot the stone gave no write index for', () => {
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row({ index: 0 })]);

    expect(openEditor(col)).toBeNull();
  });

  it('refetches the tab after a write, since every value on it is now stale', () => {
    openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row()]);
    const before = sent('fetchTab').length;

    view.handleHostMessage({ command: 'setSlotResult', oop: '100', columnId: 0, ok: true });

    expect(sent('fetchTab').length).toBe(before + 1);
  });

  /**
   * A row past the first page is only reachable by having loaded more pages, so
   * a refetch that came back with page 1 alone would take the row just written
   * off the screen.
   */
  it('refetches a paged tab to the length the user had already loaded', () => {
    const col = openRoot({ itemCount: 500 });
    sendRows(0, 'items', [row({ label: '[1]' })]);
    (col.el.contentPane.querySelector('[data-more="all"]') as HTMLElement).click();
    // 'Load all' brought back rows 2..300, so the tab is 300 rows long.
    sendRows(
      0,
      'items',
      Array.from({ length: 299 }, (_, i) => row({ label: `[${i + 2}]` })),
      2,
    );

    view.handleHostMessage({ command: 'setSlotResult', oop: '100', columnId: 0, ok: true });

    expect(sent('fetchTab').at(-1)).toMatchObject({ tab: 'items', from: 1, through: 300 });
  });

  it('asks for one page when refetching a tab that only ever had one', () => {
    openRoot({ itemCount: 500 });
    sendRows(0, 'items', [row({ label: '[1]' })]);

    view.handleHostMessage({ command: 'setSlotResult', oop: '100', columnId: 0, ok: true });

    expect(sent('fetchTab').at(-1)).toMatchObject({ tab: 'items', from: 1, through: 1 });
  });

  it('shows why a write failed, and leaves the stone unread', () => {
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row()]);
    const before = sent('fetchTab').length;

    view.handleHostMessage({
      command: 'setSlotResult',
      oop: '100',
      columnId: 0,
      ok: false,
      error: 'doesNotUnderstand',
    });

    expect(col.el.contentPane.querySelector('.edit-error')!.textContent).toContain(
      'doesNotUnderstand',
    );
    expect(sent('fetchTab').length).toBe(before);
  });

  it('sends the element the user saw with an edit of a position, so a collection changed meanwhile refuses it', () => {
    const col = openRoot({ itemCount: 3 });
    sendRows(0, 'items', [row({ label: '[1]', oop: '901' })]);
    const input = openEditor(col)!;

    input.value = '7';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    expect(sent('setSlot').at(-1)).toMatchObject({ kind: 'indexed', index: 1, valueOop: '901' });
  });

  it('sends the element the user saw with a revert, so a collection changed meanwhile refuses it', () => {
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row({ revertible: true, oop: '902' })]);

    (col.el.contentPane.querySelector('.revert-btn') as HTMLElement).click();

    expect(sent('revertSlot').at(-1)).toMatchObject({ valueOop: '902' });
  });

  describe('a row whose change is still waiting', () => {
    const statusEvent = () => document.querySelector('#status .status-event')?.textContent ?? '';
    const ROW_BUSY = /still being changed/;

    /** Edit the first row to `expression`, answering the request the view sent. */
    function editFirstRow(col: Column, expression = '7') {
      const input = openEditor(col)!;
      input.value = expression;
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      return sent('setSlot').at(-1)!.requestId as number;
    }

    it('sends one change, however often Enter is pressed', () => {
      const col = openRoot({ itemCount: 3 });
      sendRows(0, 'items', [row({ label: '[1]', oop: '901' })]);
      const input = openEditor(col)!;
      input.value = '7';

      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

      expect(sent('setSlot')).toHaveLength(1);
    });

    it('cannot be edited again, and says why, until the Inspector has updated', () => {
      const col = openRoot({ itemCount: 3 });
      sendRows(0, 'items', [row({ label: '[1]', oop: '901' })]);
      editFirstRow(col);
      const sentInput = col.el.contentPane.querySelector('.row-editor');

      expect(openEditor(col)).toBe(sentInput);
      expect(statusEvent()).toMatch(ROW_BUSY);
      expect(sent('setSlot')).toHaveLength(1);
    });

    it('can be edited again once its rows are read again after the change', () => {
      const col = openRoot({ itemCount: 3 });
      sendRows(0, 'items', [row({ label: '[1]', oop: '901' })]);
      const requestId = editFirstRow(col);
      view.handleHostMessage({
        command: 'setSlotResult',
        oop: '100',
        columnId: 0,
        ok: true,
        requestId,
      });

      sendRows(0, 'items', [row({ label: '[1]', oop: '977', value: '7' })]);

      expect(openEditor(col)).not.toBeNull();
      expect(sent('setSlot')).toHaveLength(1);
    });

    it('can be edited again at once when its change was refused, which changed nothing', () => {
      const col = openRoot({ itemCount: 3 });
      sendRows(0, 'items', [row({ label: '[1]', oop: '901' })]);
      const requestId = editFirstRow(col);
      view.handleHostMessage({
        command: 'setSlotResult',
        oop: '100',
        columnId: 0,
        ok: false,
        error: 'The collection has changed since you looked at it',
        requestId,
      });

      expect(openEditor(col)).not.toBeNull();
    });

    it('leaves other rows free to edit', () => {
      const col = openRoot({ itemCount: 3 });
      sendRows(0, 'items', [
        row({ label: '[1]', oop: '901', index: 1 }),
        row({ label: '[2]', oop: '902', index: 2 }),
      ]);
      editFirstRow(col);

      expect(openEditorOn(col, 1)).not.toBeNull();
    });

    it('cannot be reverted while its change waits', () => {
      const col = openRoot({ namedSize: 1 });
      sendRows(0, 'slots', [row({ revertible: true, oop: '902' })]);
      editFirstRow(col);
      sendRows(0, 'slots', [row({ revertible: true, oop: '902' })]);

      (col.el.contentPane.querySelector('.revert-btn') as HTMLElement).click();

      expect(sent('revertSlot')).toHaveLength(0);
      expect(statusEvent()).toMatch(ROW_BUSY);
    });

    it('cannot be edited while its revert waits', () => {
      const col = openRoot({ namedSize: 1 });
      sendRows(0, 'slots', [row({ revertible: true, oop: '902' })]);
      (col.el.contentPane.querySelector('.revert-btn') as HTMLElement).click();

      expect(openEditor(col)).toBeNull();
      expect(statusEvent()).toMatch(ROW_BUSY);
    });
  });

  it('restores the original value when a revert is asked for', () => {
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row({ revertible: true })]);

    (col.el.contentPane.querySelector('.revert-btn') as HTMLElement).click();

    expect(sent('revertSlot').at(-1)).toMatchObject({ oop: '100', kind: 'instvar', index: 1 });
  });
});

describe('the evaluation pane', () => {
  function typeExpression(col: Column, text: string) {
    (col.el.root.querySelector('[data-tab="eval"]') as HTMLElement).click();
    const input = col.el.contentPane.querySelector('.eval-input') as HTMLTextAreaElement;
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input;
  }

  it('evaluates the typed expression against the inspected object', () => {
    const col = openRoot();
    typeExpression(col, 'self class name');

    (col.el.contentPane.querySelector('[data-eval="display"]') as HTMLElement).click();

    expect(sent('evaluate').at(-1)).toMatchObject({
      oop: '100',
      expression: 'self class name',
      mode: 'display',
    });
  });

  it('opens the result in a new column when asked to inspect it', () => {
    const col = openRoot();
    typeExpression(col, 'self class');

    (col.el.contentPane.querySelector('[data-eval="inspect"]') as HTMLElement).click();

    expect(sent('evaluate').at(-1)).toMatchObject({ mode: 'inspect' });
  });

  it('runs an expression without showing its result when asked to execute it', () => {
    const col = openRoot();
    typeExpression(col, 'self commit');

    (col.el.contentPane.querySelector('[data-eval="execute"]') as HTMLElement).click();

    expect(sent('evaluate').at(-1)).toMatchObject({ mode: 'execute' });
  });

  it('does not send an empty expression to the stone', () => {
    const col = openRoot();
    typeExpression(col, '   ');

    (col.el.contentPane.querySelector('[data-eval="display"]') as HTMLElement).click();

    expect(sent('evaluate')).toHaveLength(0);
  });

  it('shows the result of an evaluation', () => {
    const col = openRoot();
    typeExpression(col, 'self class name');

    view.handleHostMessage({ command: 'evalResult', columnId: 0, ok: true, text: "'Account'" });

    expect(col.el.contentPane.querySelector('.eval-out')!.textContent).toBe("'Account'");
  });

  describe('a run the session refused', () => {
    const refused = {
      command: 'evalResult',
      columnId: 0,
      ok: false,
      text: 'session busy',
      retry: { expression: 'self class name', mode: 'display' },
    };
    const retryButton = (col: Column) =>
      col.el.contentPane.querySelector<HTMLElement>('.eval-out [data-action="retryEval"]');

    it('offers Try again under the refusal', () => {
      const col = openRoot();
      typeExpression(col, 'self class name');

      view.handleHostMessage(refused);

      expect(retryButton(col)).not.toBeNull();
    });

    it('runs the same expression the same way again when Try again is clicked', () => {
      const col = openRoot();
      typeExpression(col, 'self class name');
      view.handleHostMessage(refused);
      typeExpression(col, 'something else');

      retryButton(col)!.click();

      expect(sent('evaluate').at(-1)).toMatchObject({
        oop: '100',
        expression: 'self class name',
        mode: 'display',
      });
    });

    it('still offers Try again when the tab is drawn again', () => {
      const col = openRoot();
      typeExpression(col, 'self class name');
      view.handleHostMessage(refused);

      (col.el.root.querySelector('[data-tab="eval"]') as HTMLElement).click();

      expect(retryButton(col)).not.toBeNull();
    });

    it('offers no Try again for an error the expression itself raised', () => {
      const col = openRoot();
      typeExpression(col, 'self nope');

      view.handleHostMessage({ command: 'evalResult', columnId: 0, ok: false, text: 'boom' });

      expect(retryButton(col)).toBeNull();
    });
  });

  it('clears the expression and the last result together', () => {
    const col = openRoot();
    typeExpression(col, 'self class name');
    view.handleHostMessage({ command: 'evalResult', columnId: 0, ok: false, text: 'boom' });

    (col.el.contentPane.querySelector('[data-eval-clear]') as HTMLElement).click();

    const input = col.el.contentPane.querySelector('.eval-input') as HTMLTextAreaElement;
    expect(input.value).toBe('');
    expect(col.el.contentPane.querySelector('.eval-out')!.textContent).toBe('');
    expect(col.el.contentPane.querySelector('.eval-out')!.classList).not.toContain('error');
  });

  it('offers the clear button only once there is something to clear', () => {
    const col = openRoot();
    (col.el.root.querySelector('[data-tab="eval"]') as HTMLElement).click();
    const wrap = () => col.el.contentPane.querySelector('.eval-input-wrap')!;
    expect(wrap().classList).not.toContain('has-text');

    typeExpression(col, 'self size');

    expect(wrap().classList).toContain('has-text');
  });

  it('sends nothing to the stone when Clear is used', () => {
    const col = openRoot();
    typeExpression(col, 'self foo');

    (col.el.contentPane.querySelector('[data-eval-clear]') as HTMLElement).click();

    expect(sent('evaluate')).toHaveLength(0);
  });

  it('marks a failed evaluation as an error rather than a result', () => {
    const col = openRoot();
    typeExpression(col, 'self nope');

    view.handleHostMessage({ command: 'evalResult', columnId: 0, ok: false, text: 'doesNotUnder' });

    expect(col.el.contentPane.querySelector('.eval-out')!.classList).toContain('error');
  });
});

/**
 * The space to the right of the expression used to be empty. It now lists the
 * names you can actually type here — the receiver and the object's instance
 * variables — because the pane binds `self` and those names, and nothing on
 * screen used to say so.
 */
describe('the evaluation pane’s variables list', () => {
  const varNames = (col: Column) =>
    Array.from(col.el.contentPane.querySelectorAll('.eval-var-name')).map((v) => v.textContent);
  const varClasses = (col: Column) =>
    Array.from(col.el.contentPane.querySelectorAll('.eval-var-class')).map((v) => v.textContent);
  const owners = (col: Column) =>
    Array.from(col.el.contentPane.querySelectorAll('.eval-var-owner')).map((v) => v.textContent);

  function openEval(over: Partial<Header> = { namedSize: 2 }): Column {
    const col = openRoot(over);
    openTab(col, 'eval');
    return col;
  }

  it('asks for the slot names once the pane is opened', () => {
    openEval();

    expect(sent('fetchTab').at(-1)).toMatchObject({ tab: 'slots', from: 1 });
  });

  it('lists the receiver and every instance variable, once they arrive', () => {
    const col = openEval();

    sendRows(0, 'slots', [row({ label: 'balance' }), row({ label: 'owner' })]);

    expect(varNames(col)).toEqual(['self', 'balance', 'owner']);
  });

  /**
   * `allInstVarNames` is the whole chain, so an inherited variable is already
   * in the list and is as writable as any other. Grouping under the declaring
   * class is what makes that visible instead of something you have to know.
   */
  it('groups the names under the class that declares them, superclass first', () => {
    const col = openEval();

    sendRows(0, 'slots', [
      row({ label: 'name', index: 1, definingClass: 'Object' }),
      row({ label: 'balance', index: 2, definingClass: 'Account' }),
      row({ label: 'owner', index: 3, definingClass: 'Account' }),
    ]);

    expect(owners(col)).toEqual(['Receiver', 'Object', 'Account']);
    expect(varNames(col)).toEqual(['self', 'name', 'balance', 'owner']);
  });

  it('groups by declaration order however the Slots table happens to be sorted', () => {
    const col = openRoot({ namedSize: 2 });
    sendRows(0, 'slots', [
      row({ label: 'zeta', index: 1, definingClass: 'Object' }),
      row({ label: 'alpha', index: 2, definingClass: 'Account' }),
    ]);
    // The Slots tab sorts alphabetically, which would otherwise interleave the
    // two classes and split a group in half.
    openTab(col, 'slots');

    openTab(col, 'eval');

    expect(owners(col)).toEqual(['Receiver', 'Object', 'Account']);
    expect(varNames(col)).toEqual(['self', 'zeta', 'alpha']);
  });

  /**
   * An Array or a String has no named instance variables, so without this the
   * list is one row reading `self` and nothing else. The size is what says
   * `self at: 12` is a question worth asking.
   */
  it.each([
    [{ className: 'Array', itemCount: 12 }, 'Array (12 items)'],
    [{ className: 'String', itemCount: 17, sizeUnit: 'characters' }, 'String (17 characters)'],
    [{ className: 'ByteArray', itemCount: 32, sizeUnit: 'bytes' }, 'ByteArray (32 bytes)'],
    [
      { className: 'SymbolDictionary', isDictionary: true, entryCount: 412 },
      'SymbolDictionary (412 entries)',
    ],
    [{ className: 'Account' }, 'Account'],
  ])('says how much of the receiver there is: %o', (over, expected) => {
    const col = openEval(over);

    expect(varClasses(col)[0]).toBe(expected);
  });

  it('counts one of something in the singular', () => {
    const col = openEval({ className: 'Array', itemCount: 1 });

    expect(varClasses(col)[0]).toBe('Array (1 item)');
  });

  it('shows what class each name currently holds, and what self is', () => {
    const col = openEval();

    sendRows(0, 'slots', [row({ label: 'balance', className: 'SmallInteger' })]);

    expect(varClasses(col)).toEqual(['Account', 'SmallInteger']);
  });

  it('says nothing about self in the hint, having named it in the list', () => {
    const col = openEval();

    expect(col.el.contentPane.querySelector('.eval-hint')!.textContent).not.toContain('self');
    expect(varNames(col)).toContain('self');
  });

  it('offers self alone for an object with no instance variables, and asks for nothing', () => {
    const col = openEval({ namedSize: 0 });

    expect(varNames(col)).toEqual(['self']);
    expect(sent('fetchTab').filter((m) => m.tab === 'slots')).toHaveLength(0);
  });

  it('reuses the slots it already holds rather than asking again', () => {
    const col = openRoot({ namedSize: 2 });
    sendRows(0, 'slots', [row({ label: 'balance' })]);
    const before = sent('fetchTab').length;

    openTab(col, 'eval');

    expect(sent('fetchTab')).toHaveLength(before);
    expect(varNames(col)).toEqual(['self', 'balance']);
  });

  it('types a name into the expression at the caret', () => {
    const col = openEval();
    sendRows(0, 'slots', [row({ label: 'balance' })]);
    const input = col.el.contentPane.querySelector('.eval-input') as HTMLTextAreaElement;
    input.value = 'self  + 1';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.setSelectionRange(5, 5);

    (col.el.contentPane.querySelector('[data-var="balance"]') as HTMLElement).click();

    expect(input.value).toBe('self balance + 1');
  });

  it('copies a name when the copy button is used instead', () => {
    const col = openEval();
    sendRows(0, 'slots', [row({ label: 'balance' })]);

    (col.el.contentPane.querySelector('[data-copy-var="balance"]') as HTMLElement).click();

    expect(sent('copyText').at(-1)).toMatchObject({ text: 'balance', what: 'Variable name' });
    expect((col.el.contentPane.querySelector('.eval-input') as HTMLTextAreaElement).value).toBe('');
  });

  it('does not rebuild the expression box when the names land', () => {
    const col = openEval();
    const before = col.el.contentPane.querySelector('.eval-input');

    sendRows(0, 'slots', [row({ label: 'balance' })]);

    expect(col.el.contentPane.querySelector('.eval-input')).toBe(before);
  });
});

/**
 * The pane answers to the editor's own bindings, so the keys that run an
 * expression are the same wherever it was typed. Nothing here can reach VS
 * Code's keybindings — they are all `when: editorTextFocus` — so the pane has
 * to recognise the two-key chord itself.
 */
describe('the evaluation pane’s hot keys', () => {
  function typeExpression(col: Column, text: string) {
    (col.el.root.querySelector('[data-tab="eval"]') as HTMLElement).click();
    const input = col.el.contentPane.querySelector('.eval-input') as HTMLTextAreaElement;
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input;
  }

  function press(input: HTMLElement, key: string, ctrl = false): KeyboardEvent {
    const ev = new KeyboardEvent('keydown', {
      key,
      ctrlKey: ctrl,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(ev);
    return ev;
  }

  const chord = (input: HTMLElement, key: string) => {
    press(input, 'k', true);
    return press(input, key);
  };

  it.each([
    ['d', 'display'],
    ['e', 'execute'],
    ['i', 'inspect'],
  ])('runs the editor’s Ctrl+K %s against this object', (key, mode) => {
    const col = openRoot();
    const input = typeExpression(col, 'self class name');

    chord(input, key);

    expect(sent('evaluate').at(-1)).toMatchObject({ mode, expression: 'self class name' });
  });

  it('takes the chord with the platform’s own modifier', () => {
    const col = openRoot();
    const input = typeExpression(col, 'self class name');

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
    press(input, 'd');

    expect(sent('evaluate').at(-1)).toMatchObject({ mode: 'display' });
  });

  it('swallows the closing key rather than typing it into the expression', () => {
    const col = openRoot();
    const input = typeExpression(col, 'self');

    expect(chord(input, 'd').defaultPrevented).toBe(true);
  });

  it('types a key that closes no chord it knows, and runs nothing', () => {
    const col = openRoot();
    const input = typeExpression(col, 'self');

    expect(chord(input, 'x').defaultPrevented).toBe(false);
    expect(sent('evaluate')).toHaveLength(0);
  });

  it('forgets a half-typed chord, so the next key is an ordinary one', () => {
    const col = openRoot();
    const input = typeExpression(col, 'self');
    chord(input, 'x');

    expect(press(input, 'd').defaultPrevented).toBe(false);
    expect(sent('evaluate')).toHaveLength(0);
  });

  it('still displays a result on Ctrl+Enter', () => {
    const col = openRoot();
    const input = typeExpression(col, 'self class name');

    press(input, 'Enter', true);

    expect(sent('evaluate').at(-1)).toMatchObject({ mode: 'display' });
  });

  it('says the chord is waiting for its second key', () => {
    const col = openRoot();
    const input = typeExpression(col, 'self');

    press(input, 'k', true);

    expect(col.el.contentPane.querySelector('.eval-hint')!.classList).toContain('armed');
  });
});

describe('reading the bytes of an object', () => {
  const dump = (col: Column) => col.el.contentPane.querySelector('.bytes')!.textContent;
  const openBytes = (bytes: number[], byteSize = bytes.length) => {
    const col = openRoot({ isBytes: true, byteSize });
    openTab(col, 'bytes');
    sendBytes(0, bytes);
    return col;
  };

  it('heads the dump with what each of its columns is', () => {
    const col = openBytes([98, 109]);

    const head = col.el.contentPane.querySelector('.bytes-head')!.textContent;
    expect(head).toContain('Index');
    expect(head).toContain('Text');
  });

  it('numbers each line with the index the object counts that byte at', () => {
    const col = openBytes(Array.from({ length: 20 }, () => 98));

    const indices = Array.from(col.el.contentPane.querySelectorAll('.bytes .off')).map((o) =>
      o.textContent.trim(),
    );
    expect(indices).toEqual(['1', '17']);
  });

  it('shows a byte in hex, and in decimal when decimal is asked for', () => {
    const col = openBytes([98, 109]);
    expect(dump(col)).toContain('62 6d');

    (col.el.contentPane.querySelector('[data-radix="10"]') as HTMLElement).click();

    expect(dump(col)).toContain('98 109');
  });

  it('zero-pads a hex byte and leaves a decimal one spaced', () => {
    // A wide String is every other byte a NUL, so ` 0` for zero cost the dump
    // its pairing: `61  0 61  0` where `61 00 61 00` shows two bytes to a
    // character at a glance. Decimal stays spaced — nobody writes `097`.
    const col = openBytes([97, 0, 97, 0]);
    expect(dump(col)).toContain('61 00 61 00');

    (col.el.contentPane.querySelector('[data-radix="10"]') as HTMLElement).click();

    expect(dump(col)).toContain('97   0  97   0');
  });

  it('heads each byte column the way the bytes under it are written', () => {
    const col = openBytes([97]);
    const head = () => col.el.contentPane.querySelector('.bytes-head')!.textContent;
    expect(head()).toContain('00 01 02');
    expect(head()).toContain('0e 0f');

    (col.el.contentPane.querySelector('[data-radix="10"]') as HTMLElement).click();

    expect(head()).toContain('  0   1   2');
  });

  it('leaves the cells past the end of a short line blank, not zeroed', () => {
    const col = openBytes([97, 98]);

    // The blank filler shares padStart with the byte cells; zero-filling it
    // would invent fourteen `00` bytes the object does not have, running them
    // together into `000000…`. A real byte cell and a real column header are
    // both at most two zeroes wide, so three in a row can only be the filler.
    expect(dump(col)).toContain('61 62');
    expect(dump(col)).not.toContain('000');
  });

  it('reads the printable bytes out as text, and the rest as dots', () => {
    const col = openBytes([98, 109, 0]);

    expect(dump(col)).toContain('bm.');
  });

  it('says how much of the object it is showing even when that is all of it', () => {
    const col = openBytes([98, 109]);

    expect(col.el.contentPane.querySelector('.toolbar-label')!.textContent).toBe(
      'Showing 2 of 2 bytes',
    );
  });

  it('offers to load more, and to load all, while bytes are unfetched', () => {
    const col = openBytes([98, 109], 500);

    expect(col.el.contentPane.querySelector('[data-more="page"]')).not.toBeNull();
    expect(col.el.contentPane.querySelector('[data-more="all"]')).not.toBeNull();
  });

  it('counts the object in bytes, not in the characters it holds', () => {
    // A QuadByteString of 300 characters is 1200 bytes. Counting the total in
    // characters made the toolbar say "300 of 300" once a single page of 300 had
    // arrived, and took Load more and Load all away with 900 bytes still
    // unread.
    const col = openRoot({
      className: 'QuadByteString',
      isBytes: true,
      itemCount: 300,
      byteSize: 1200,
    });
    openTab(col, 'bytes');
    sendBytes(
      0,
      Array.from({ length: 300 }, () => 98),
    );

    expect(col.el.contentPane.querySelector('.toolbar-label')!.textContent).toBe(
      'Showing 300 of 1200 bytes',
    );
    expect(col.el.contentPane.querySelector('[data-more="all"]')).not.toBeNull();
  });

  it('asks for the bytes after the ones it holds', () => {
    const col = openBytes([98, 109], 500);

    (col.el.contentPane.querySelector('[data-more="page"]') as HTMLElement).click();

    expect(sent('fetchTab').at(-1)).toMatchObject({ tab: 'bytes', from: 3, all: false });
  });
});

describe('loading the rest of a tab', () => {
  it('takes one page when Load more is clicked', () => {
    const col = openRoot({ itemCount: 250 });
    sendRows(0, 'items', [row({ label: '[1]' })]);

    (col.el.contentPane.querySelector('[data-more="page"]') as HTMLElement).click();

    expect(sent('fetchTab').at(-1)).toMatchObject({ tab: 'items', from: 2, all: false });
  });

  it('asks for every remaining page when Load all is clicked', () => {
    const col = openRoot({ itemCount: 250 });
    sendRows(0, 'items', [row({ label: '[1]' })]);

    (col.el.contentPane.querySelector('[data-more="all"]') as HTMLElement).click();

    expect(sent('fetchTab').at(-1)).toMatchObject({ tab: 'items', from: 2, all: true });
  });

  it('offers neither once the whole tab is loaded', () => {
    const col = openRoot({ itemCount: 1 });
    sendRows(0, 'items', [row({ label: '[1]' })]);

    expect(col.el.contentPane.querySelector('[data-more]')).toBeNull();
  });

  /**
   * A button labelled "Load all" that comes back with a fraction of the object
   * reads as broken. The tab has to say the ceiling stopped it, that clicking
   * again continues, and which setting raises it.
   */
  it('says so when a Load all stopped at the ceiling rather than at the end', () => {
    const col = openRoot({ itemCount: 50000 });

    tabReply({
      command: 'tabData',
      columnId: 0,
      tab: 'items',
      from: 1,
      rows: [row({ label: '[1]' })],
      stoppedAtLimit: true,
      loadAllRows: 5000,
    });

    const note = col.el.contentPane.querySelector('.load-note')!;
    expect(note.textContent).toContain('5000');
    expect(note.textContent).toContain('gemstone.inspector.loadAllPageLimit');
  });

  it('says nothing about a ceiling a read never reached', () => {
    const col = openRoot({ itemCount: 50000 });

    tabReply({
      command: 'tabData',
      columnId: 0,
      tab: 'items',
      from: 1,
      rows: [row({ label: '[1]' })],
      stoppedAtLimit: false,
      loadAllRows: 5000,
    });

    expect(col.el.contentPane.querySelector('.load-note')).toBeNull();
  });

  it('drops the notice once a later click reaches the end', () => {
    const col = openRoot({ itemCount: 50000 });
    tabReply({
      command: 'tabData',
      columnId: 0,
      tab: 'items',
      from: 1,
      rows: [row({ label: '[1]' })],
      stoppedAtLimit: true,
      loadAllRows: 5000,
    });

    tabReply({
      command: 'tabData',
      columnId: 0,
      tab: 'items',
      from: 2,
      rows: [row({ label: '[2]' })],
      stoppedAtLimit: false,
      loadAllRows: 5000,
    });

    expect(col.el.contentPane.querySelector('.load-note')).toBeNull();
  });

  it('keeps a ceiling against the tab that hit it, not against the column', () => {
    // Items stopped at its ceiling; Bytes then fetched and finished. Held on the
    // column, the Bytes reply cleared the notice Items had earned, and its own
    // 20000 overwrote the 5000 one Items click is worth — so switching back to
    // Items showed the Bytes tab's numbers, or none at all.
    const col = openRoot({ itemCount: 50000, isBytes: true, byteSize: 400 });
    tabReply({
      command: 'tabData',
      columnId: 0,
      tab: 'items',
      from: 1,
      rows: [row({ label: '[1]' })],
      stoppedAtLimit: true,
      loadAllRows: 5000,
    });

    openTab(col, 'bytes');
    tabReply({
      command: 'tabData',
      columnId: 0,
      tab: 'bytes',
      from: 1,
      bytes: Array.from({ length: 400 }, () => 98),
      stoppedAtLimit: false,
      loadAllRows: 20000,
    });
    expect(col.el.contentPane.querySelector('.load-note')).toBeNull();

    openTab(col, 'items');

    const note = col.el.contentPane.querySelector('.load-note')!;
    expect(note.textContent).toContain('5000');
    expect(note.textContent).not.toContain('20000');
    expect((col.el.contentPane.querySelector('[data-more="all"]') as HTMLElement).title).toContain(
      '5000',
    );
  });

  it('offers the setting it names as a link, and asks the host to open it', () => {
    const col = openRoot({ itemCount: 50000 });
    tabReply({
      command: 'tabData',
      columnId: 0,
      tab: 'items',
      from: 1,
      rows: [row({ label: '[1]' })],
      stoppedAtLimit: true,
      loadAllRows: 5000,
    });

    const link = col.el.contentPane.querySelector('.load-note a[data-setting]') as HTMLElement;
    expect(link.dataset.setting).toBe('gemstone.inspector.loadAllPageLimit');
    // A real anchor, so Tab reaches it and Enter activates it.
    expect(link.tagName).toBe('A');
    expect(link.textContent).toBe('gemstone.inspector.loadAllPageLimit');

    link.click();

    expect(sent('openSetting').at(-1)).toMatchObject({
      id: 'gemstone.inspector.loadAllPageLimit',
    });
  });

  it('does not dive into the selected row when Enter activates that link', () => {
    const col = openRoot({ itemCount: 50000 });
    tabReply({
      command: 'tabData',
      columnId: 0,
      tab: 'items',
      from: 1,
      rows: [row({ label: '[1]' })],
      stoppedAtLimit: true,
      loadAllRows: 5000,
    });
    const tr = col.el.contentPane.querySelector('tr[data-row="0"]') as HTMLElement;
    tr.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    const link = col.el.contentPane.querySelector('.load-note a[data-setting]') as HTMLElement;

    link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    // Enter on a focused link is the link's; without that guard the document
    // handler would read it as "dive into the selected row" and replace the
    // column's object.
    expect(sent('diveHere')).toHaveLength(0);
  });

  it('tells the Load all button how much one click is worth', () => {
    const col = openRoot({ itemCount: 50000 });
    tabReply({
      command: 'tabData',
      columnId: 0,
      tab: 'items',
      from: 1,
      rows: [row({ label: '[1]' })],
      stoppedAtLimit: true,
      loadAllRows: 5000,
    });

    const all = col.el.contentPane.querySelector('[data-more="all"]') as HTMLElement;
    expect(all.title).toContain('5000');
  });
});

describe('the Meta tab', () => {
  const items = (col: Column) => col.el.contentPane.querySelectorAll('.method-item');
  const scroller = (col: Column) =>
    col.el.contentPane.querySelector('.meta-sub-content') as HTMLElement;
  const subTabs = (col: Column) =>
    Array.from(col.el.contentPane.querySelectorAll('[data-metatab]')).map(
      (t) => (t as HTMLElement).dataset.metatab,
    );

  function openMeta(): Column {
    const col = openRoot();
    openTab(col, 'meta');
    sendMeta(0);
    return col;
  }

  it('opens on the instance methods, under the class it is describing', () => {
    const col = openMeta();

    expect(col.el.contentPane.querySelector('.meta-class-name')!.textContent).toBe('Account');
    expect(subTabs(col)).toEqual(['instanceMethods', 'classMethods', 'definition', 'comment']);
  });

  it('puts superclass, class category and oop in the info bar, as the enhanced one does', () => {
    const col = openMeta();

    const bar = col.el.contentPane.querySelector('.meta-info-bar')!.textContent;
    expect(bar).toContain('Superclass: Object');
    // The value is `cls category`, which the Explorer calls a class category;
    // labelling it "Package" named a Rowan concept this field has nothing to do with.
    expect(bar).toContain('Class Category: Kernel');
    expect(bar).not.toContain('Package');
    expect(bar).toContain('OOP: 100');
  });

  it('counts the selectors on each side without being opened', () => {
    const col = openMeta();

    const labels = Array.from(col.el.contentPane.querySelectorAll('[data-metatab]')).map(
      (t) => t.textContent,
    );
    expect(labels[0]).toBe('Instance Methods (3)');
    expect(labels[1]).toBe('Class Methods (1)');
  });

  it('shows the definition on its own sub-tab rather than above the selectors', () => {
    const col = openMeta();

    (col.el.contentPane.querySelector('[data-metatab="definition"]') as HTMLElement).click();

    expect(col.el.contentPane.querySelector('.meta-pre')!.textContent).toBe(
      'Object subclass: #Account',
    );
    expect(col.el.contentPane.querySelector('.method-item')).toBeNull();
  });

  it('shows the comment on its own sub-tab, and says when there is none', () => {
    const col = openMeta();
    (col.el.contentPane.querySelector('[data-metatab="comment"]') as HTMLElement).click();
    expect(col.el.contentPane.querySelector('.placeholder')!.textContent).toBe('No comment.');

    sendMeta(0, { comment: 'Holds a balance.' });

    expect(col.el.contentPane.querySelector('.meta-comment')!.textContent).toBe('Holds a balance.');
  });

  it('lists the class-side selectors when that sub-tab is chosen', () => {
    const col = openMeta();

    (col.el.contentPane.querySelector('[data-metatab="classMethods"]') as HTMLElement).click();

    expect(Array.from(items(col)).map((i) => i.textContent)).toEqual(['new']);
  });

  it('asks for the source of the side whose list is showing', () => {
    const col = openMeta();
    (col.el.contentPane.querySelector('[data-metatab="classMethods"]') as HTMLElement).click();

    (items(col)[0] as HTMLElement).click();

    expect(sent('fetchMethodSource').at(-1)).toMatchObject({
      selector: 'new',
      isClassSide: true,
    });
  });

  describe('a source read that was refused', () => {
    const sourceRequests = () => sent('fetchMethodSource').filter((m) => m.selector === 'balance');

    function openSourceThatFails(): Column {
      const col = openMeta();
      (items(col)[0] as HTMLElement).click();
      view.handleHostMessage({
        command: 'methodSourceFailed',
        columnId: 0,
        selector: 'balance',
        isClassSide: false,
        error: 'session busy',
      });
      return col;
    }

    it('says the read failed and how to try again', () => {
      const col = openSourceThatFails();

      expect(col.el.contentPane.querySelector('.method-source-box')!.textContent).toBe(
        "Couldn't load the source: session busyTry again",
      );
    });

    it('asks the stone again when Try again is clicked', () => {
      const col = openSourceThatFails();
      const before = sourceRequests().length;

      (col.el.contentPane.querySelector('[data-action="retrySource"]') as HTMLElement).click();

      expect(sourceRequests()).toHaveLength(before + 1);
      expect(col.el.contentPane.querySelector('.method-source-box')!.textContent).toBe('Loading…');
    });

    it('asks the stone again when the selector is opened again', () => {
      const col = openSourceThatFails();
      const before = sourceRequests().length;

      (items(col)[0] as HTMLElement).click();
      (items(col)[0] as HTMLElement).click();

      expect(sourceRequests()).toHaveLength(before + 1);
    });

    it('shows the source once a later read answers', () => {
      const col = openSourceThatFails();
      (items(col)[0] as HTMLElement).click();
      (items(col)[0] as HTMLElement).click();

      view.handleHostMessage({
        command: 'methodSource',
        columnId: 0,
        selector: 'balance',
        isClassSide: false,
        source: 'balance\n  ^balance',
      });

      expect(col.el.contentPane.querySelector('.method-source-box')!.textContent).toBe(
        'balance\n  ^balance',
      );
    });
  });

  it('lists the selectors of the side being shown', () => {
    const col = openMeta();

    expect(Array.from(items(col)).map((i) => i.textContent)).toEqual([
      'balance',
      'balance:',
      'deposit:',
    ]);
  });

  it('marks the selector whose source is open, so the list does not run together', () => {
    const col = openMeta();

    (items(col)[1] as HTMLElement).click();

    expect(items(col)[1].classList).toContain('open');
    expect(items(col)[0].classList).not.toContain('open');
  });

  it('leaves the reader where they were when a selector is opened', () => {
    const col = openMeta();
    scroller(col).scrollTop = 120;

    (items(col)[1] as HTMLElement).click();

    expect(scroller(col).scrollTop).toBe(120);
  });

  it('holds that position when the source itself arrives', () => {
    const col = openMeta();
    (items(col)[1] as HTMLElement).click();
    scroller(col).scrollTop = 120;

    view.handleHostMessage({
      command: 'methodSource',
      columnId: 0,
      selector: 'balance:',
      isClassSide: false,
      source: 'balance: aNumber\n  balance := aNumber',
    });

    expect(scroller(col).scrollTop).toBe(120);
  });

  it('starts at the top when another sub-tab is chosen', () => {
    const col = openMeta();
    scroller(col).scrollTop = 120;

    (col.el.contentPane.querySelector('[data-metatab="classMethods"]') as HTMLElement).click();

    expect(scroller(col).scrollTop).toBe(0);
  });

  // Right-clicking a selector used to fall through to VS Code's own webview menu
  // — Cut / Copy / Paste, none of which means anything over a selector and none
  // of which takes you to the method.
  describe('right-clicking a selector', () => {
    const methodMenu = () => document.getElementById('methodCtx')!;

    function rightClickMethod(col: Column, index = 0) {
      const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      items(col)[index].dispatchEvent(ev);
      return ev;
    }

    it('takes the menu over from the host', () => {
      const col = openMeta();

      const ev = rightClickMethod(col);

      // preventDefault is what stops Cut/Copy/Paste appearing.
      expect(ev.defaultPrevented).toBe(true);
      expect(methodMenu().style.display).toBe('block');
    });

    it('offers to browse the method, and browses the one clicked', () => {
      const col = openMeta();
      rightClickMethod(col, 2); // 'deposit:'

      (methodMenu().querySelector('[data-action="browseMethod"]') as HTMLElement).click();

      expect(sent('browseMethod').at(-1)).toMatchObject({
        oop: '100',
        selector: 'deposit:',
        isMeta: false,
      });
    });

    it('browses the class side when the Class Methods sub-tab is showing', () => {
      const col = openMeta();
      (col.el.contentPane.querySelector('[data-metatab="classMethods"]') as HTMLElement).click();
      rightClickMethod(col); // 'new', which exists only on the class side

      (methodMenu().querySelector('[data-action="browseMethod"]') as HTMLElement).click();

      expect(sent('browseMethod').at(-1)).toMatchObject({ selector: 'new', isMeta: true });
    });

    it('closes the menu once it has acted', () => {
      const col = openMeta();
      rightClickMethod(col);

      (methodMenu().querySelector('[data-action="browseMethod"]') as HTMLElement).click();

      expect(methodMenu().style.display).toBe('none');
    });

    // Both menus are dismissible the same way, or one can be left stranded on
    // screen over a column the user has moved on from.
    it('closes on Escape', () => {
      const col = openMeta();
      rightClickMethod(col);
      expect(methodMenu().style.display).toBe('block');

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

      expect(methodMenu().style.display).toBe('none');
    });

    it('closes on a click elsewhere', () => {
      const col = openMeta();
      rightClickMethod(col);
      expect(methodMenu().style.display).toBe('block');

      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));

      expect(methodMenu().style.display).toBe('none');
    });

    // The two menus are separate elements; opening one must not leave the other up.
    it('replaces the row menu rather than showing both', () => {
      const col = openRoot({ namedSize: 1 });
      sendRows(0, 'slots', [row()]);
      col.el.contentPane
        .querySelector('tr[data-row="0"]')!
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
      expect(document.getElementById('ctx')!.style.display).toBe('block');

      openTab(col, 'meta');
      sendMeta(0);
      rightClickMethod(col);

      expect(methodMenu().style.display).toBe('block');
      expect(document.getElementById('ctx')!.style.display).toBe('none');
    });

    // Copy is the point of those two sub-tabs, so the host menu has to survive there.
    it('leaves the host menu alone over the Definition text', () => {
      const col = openMeta();
      (col.el.contentPane.querySelector('[data-metatab="definition"]') as HTMLElement).click();

      const pre = col.el.contentPane.querySelector('.meta-pre')!;
      const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      pre.dispatchEvent(ev);

      expect(ev.defaultPrevented).toBe(false);
      expect(methodMenu().style.display).not.toBe('block');
    });
  });

  // The column header and the Meta tab's header are read-only text. Falling
  // through to the host menu offered Cut and Paste over them, which do nothing;
  // Copy and the column object's scans are what mean anything there.
  describe('right-clicking a header row', () => {
    const headerMenu = () => document.getElementById('headerCtx')!;

    function rightClick(el: Element) {
      const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      el.dispatchEvent(ev);
      return ev;
    }

    function copy() {
      (headerMenu().querySelector('[data-action="copy"]') as HTMLElement).click();
      return sent('copyText').at(-1);
    }

    const inHeader = (col: Column, sel: string) => col.el.root.querySelector(`.header ${sel}`)!;
    const inMeta = (col: Column, sel: string) => col.el.contentPane.querySelector(sel)!;
    const fact = (col: Column, label: string) =>
      Array.from(col.el.contentPane.querySelectorAll('.meta-info-bar span')).find((el) =>
        el.textContent.startsWith(`${label}:`),
      )!;

    it("shows the references and the path to a root of the column's own object", () => {
      const col = openRoot();
      rightClick(inHeader(col, '.obj-class'));

      (headerMenu().querySelector('[data-action="references"]') as HTMLElement).click();
      rightClick(inHeader(col, '.obj-class'));
      (headerMenu().querySelector('[data-action="rootPath"]') as HTMLElement).click();

      expect(sent('referenceScan')).toEqual([
        { command: 'referenceScan', scan: 'references', oop: String(col.oop), label: 'anAccount' },
        { command: 'referenceScan', scan: 'rootPath', oop: String(col.oop), label: 'anAccount' },
      ]);
    });

    it('takes the menu over from the host on the class name', () => {
      const col = openRoot();

      const ev = rightClick(inHeader(col, '.obj-class'));

      expect(ev.defaultPrevented).toBe(true);
      expect(headerMenu().style.display).toBe('block');
    });

    it('takes the menu over on the object label and the oop', () => {
      const col = openRoot();

      expect(rightClick(inHeader(col, '.obj-label')).defaultPrevented).toBe(true);
      expect(rightClick(inHeader(col, '.header-oop')).defaultPrevented).toBe(true);
    });

    it('takes the menu over on the blank part of the header', () => {
      const col = openRoot();

      expect(rightClick(col.el.root.querySelector('.header')!).defaultPrevented).toBe(true);
      expect(headerMenu().style.display).toBe('block');
    });

    it('copies the class name from the column header', () => {
      const col = openRoot();
      rightClick(inHeader(col, '.obj-class'));

      expect(copy()).toMatchObject({ command: 'copyText', text: 'Account' });
    });

    it('copies the bare oop, not the "oop " prefix', () => {
      const col = openRoot();
      rightClick(inHeader(col, '.header-oop'));

      expect(copy()).toMatchObject({ command: 'copyText', text: '100' });
    });

    it('takes the menu over on the Meta tab header and copies the class name', () => {
      const col = openMeta();

      const ev = rightClick(inMeta(col, '.meta-class-name'));

      expect(ev.defaultPrevented).toBe(true);
      expect(headerMenu().style.display).toBe('block');
      expect(copy()).toMatchObject({ command: 'copyText', text: 'Account' });
    });

    it('takes the menu over on the "Class" label beside it', () => {
      const col = openMeta();

      expect(rightClick(inMeta(col, '.meta-head-label')).defaultPrevented).toBe(true);
    });

    it('copies the value of the info-bar fact that was right-clicked', () => {
      const col = openMeta();

      rightClick(fact(col, 'Superclass'));
      expect(copy()).toMatchObject({ command: 'copyText', text: 'Object' });

      rightClick(fact(col, 'Class Category').querySelector('strong')!);
      expect(copy()).toMatchObject({ command: 'copyText', text: 'Kernel' });

      rightClick(fact(col, 'OOP'));
      expect(copy()).toMatchObject({ command: 'copyText', text: '100' });
    });

    it('closes once it has copied', () => {
      const col = openRoot();
      rightClick(inHeader(col, '.obj-class'));

      copy();

      expect(headerMenu().style.display).toBe('none');
    });

    it('closes on Escape and on a click elsewhere', () => {
      const col = openRoot();
      rightClick(inHeader(col, '.obj-class'));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(headerMenu().style.display).toBe('none');

      rightClick(inHeader(col, '.obj-class'));
      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(headerMenu().style.display).toBe('none');
    });

    it('is the only menu showing', () => {
      const col = openMeta();
      rightClick(items(col)[0]);
      expect(document.getElementById('methodCtx')!.style.display).toBe('block');

      rightClick(inMeta(col, '.meta-class-name'));

      expect(headerMenu().style.display).toBe('block');
      expect(document.getElementById('methodCtx')!.style.display).toBe('none');
      expect(document.getElementById('ctx')!.style.display).not.toBe('block');
    });

    it('is closed by opening a row menu', () => {
      const col = openRoot({ namedSize: 1 });
      sendRows(0, 'slots', [row()]);
      rightClick(inHeader(col, '.obj-class'));

      rightClick(col.el.contentPane.querySelector('tr[data-row="0"]')!);

      expect(document.getElementById('ctx')!.style.display).toBe('block');
      expect(headerMenu().style.display).toBe('none');
    });

    it('leaves the host menu alone over the Comment text', () => {
      const col = openRoot();
      openTab(col, 'meta');
      sendMeta(0, { comment: 'An account.' });
      (col.el.contentPane.querySelector('[data-metatab="comment"]') as HTMLElement).click();

      const ev = rightClick(col.el.contentPane.querySelector('.meta-pre')!);

      expect(ev.defaultPrevented).toBe(false);
      expect(headerMenu().style.display).not.toBe('block');
    });
  });
});

describe('acting on a row', () => {
  function openMenuOnFirstRow(col: Column) {
    col.el.contentPane
      .querySelector('tr[data-row="0"]')!
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
  }

  beforeEach(() => {
    document
      .getElementById('ctx')!
      .insertAdjacentHTML(
        'beforeend',
        '<div class="ctx-item" data-action="copyValue"></div>' +
          '<div class="ctx-item" data-action="copyOop"></div>' +
          '<div class="ctx-item" data-action="browse"></div>' +
          '<div class="ctx-item" data-action="references"></div>' +
          '<div class="ctx-item" data-action="rootPath"></div>',
      );
  });

  it('shows the references and the path to a root of the value a row points at', () => {
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row({ oop: '900', value: 'an Order' })]);
    openMenuOnFirstRow(col);

    (document.querySelector('[data-action="references"]') as HTMLElement).click();
    openMenuOnFirstRow(col);
    (document.querySelector('[data-action="rootPath"]') as HTMLElement).click();

    expect(sent('referenceScan')).toEqual([
      { command: 'referenceScan', scan: 'references', oop: '900', label: 'an Order' },
      { command: 'referenceScan', scan: 'rootPath', oop: '900', label: 'an Order' },
    ]);
  });

  it('copies the value a row is showing', () => {
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row({ value: "'Fred'" })]);
    openMenuOnFirstRow(col);

    (document.querySelector('[data-action="copyValue"]') as HTMLElement).click();

    expect(sent('copyText').at(-1)).toMatchObject({ text: "'Fred'" });
  });

  it('copies the oop of the object a row points at', () => {
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row({ oop: '900' })]);
    openMenuOnFirstRow(col);

    (document.querySelector('[data-action="copyOop"]') as HTMLElement).click();

    expect(sent('copyText').at(-1)).toMatchObject({ text: '900' });
  });

  it('browses the class of the value, not of the inspected object', () => {
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row({ oop: '900' })]);
    openMenuOnFirstRow(col);

    (document.querySelector('[data-action="browse"]') as HTMLElement).click();

    expect(sent('browseClass').at(-1)).toMatchObject({ oop: '900' });
  });

  it('keeps a measured menu inside the window when the row is near an edge', () => {
    // jsdom lays nothing out, so the menu has to be given a size for the real
    // measured path to run at all — without this the clamp only ever exercises
    // its 80x30 fallback, which is not the arithmetic a webview does.
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row()]);
    const menu = document.getElementById('ctx')!;
    Object.defineProperty(menu, 'offsetWidth', { configurable: true, value: 200 });
    Object.defineProperty(menu, 'offsetHeight', { configurable: true, value: 120 });

    col.el.contentPane.querySelector('tr[data-row="0"]')!.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        clientX: window.innerWidth - 2,
        clientY: window.innerHeight - 2,
      }),
    );

    expect(parseInt(menu.style.left, 10)).toBe(window.innerWidth - 204);
    expect(parseInt(menu.style.top, 10)).toBe(window.innerHeight - 124);
  });

  it('never places the menu off the top-left, however big it measures', () => {
    // A menu taller than the window would clamp to a negative top and lose its
    // first items past the edge, unreachable.
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row()]);
    const menu = document.getElementById('ctx')!;
    Object.defineProperty(menu, 'offsetWidth', { configurable: true, value: 5000 });
    Object.defineProperty(menu, 'offsetHeight', { configurable: true, value: 5000 });

    col.el.contentPane
      .querySelector('tr[data-row="0"]')!
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 40, clientY: 40 }));

    expect(menu.style.left).toBe('0px');
    expect(menu.style.top).toBe('0px');
  });

  it('keeps the menu inside the window when the row is near an edge', () => {
    // jsdom lays nothing out, so offsetWidth/offsetHeight are 0 and the clamp
    // falls back to the 80x30 the Enhanced Inspector's menu assumes — which is
    // exactly the path a webview takes on the first right-click, before the
    // menu has ever been shown.
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row()]);
    const menu = document.getElementById('ctx')!;

    col.el.contentPane.querySelector('tr[data-row="0"]')!.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        clientX: window.innerWidth - 2,
        clientY: window.innerHeight - 2,
      }),
    );

    expect(parseInt(menu.style.left, 10)).toBe(window.innerWidth - 84);
    expect(parseInt(menu.style.top, 10)).toBe(window.innerHeight - 34);
  });

  it('closes the menu on Escape, so it can be dismissed from the keyboard', () => {
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row()]);
    openMenuOnFirstRow(col);
    const menu = document.getElementById('ctx')!;
    expect(menu.style.display).toBe('block');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(menu.style.display).toBe('none');
  });
});

describe('closing a column', () => {
  it('asks the panel to close when the last column goes', () => {
    const col = openRoot();

    (col.el.root.querySelector('.col-close') as HTMLElement).click();

    expect(sent('closePanel')).toHaveLength(1);
  });

  it('leaves the panel open while another column remains', () => {
    const root = openRoot();
    view.handleHostMessage({
      command: 'addChild',
      columnId: 1,
      sourceColumnId: 0,
      oop: '900',
      label: 'balance',
      header: header(),
    });

    (root.el.root.querySelector('.col-close') as HTMLElement).click();

    expect(sent('closePanel')).toHaveLength(0);
    expect(view.columns.columns.map((c) => c.id)).toEqual([1]);
  });
});

describe('changing what a collection holds', () => {
  const COLLECTION: Partial<Header> = {
    className: 'OrderedCollection',
    itemCount: 2,
    addKind: 'element',
    removeKind: 'index',
    writable: true,
  };
  const DICTIONARY: Partial<Header> = {
    className: 'Dictionary',
    isDictionary: true,
    entryCount: 1,
    addKind: 'entry',
    removeKind: 'key',
    writable: true,
  };
  const items = [
    row({ label: '[1]', value: '10', oop: '901', index: 1 }),
    row({ label: '[2]', value: '20', oop: '902', index: 2 }),
  ];

  beforeEach(() => {
    document
      .getElementById('ctx')!
      .insertAdjacentHTML(
        'beforeend',
        '<div class="ctx-item" data-action="edit"></div>' +
          '<div class="ctx-item" data-action="remove"></div>',
      );
  });

  function clickAdd(col: Column) {
    col.el.contentPane.querySelector<HTMLElement>('[data-add]')!.click();
  }

  const valueBox = (col: Column) =>
    col.el.contentPane.querySelector<HTMLTextAreaElement>('.add-value');
  const keyBox = (col: Column) => col.el.contentPane.querySelector<HTMLInputElement>('.add-key');
  const press = (el: HTMLElement, key: string, shiftKey = false) =>
    el.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true }));

  function rightClickRow(col: Column, index: number) {
    col.el.contentPane
      .querySelector(`tr[data-row="${index}"]`)!
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
  }

  const menuItem = (action: string) =>
    document.querySelector<HTMLElement>(`#ctx [data-action="${action}"]`)!;

  it('offers Add on a collection that can grow', () => {
    const col = openRoot(COLLECTION);
    sendRows(0, 'items', items);

    expect(col.el.contentPane.querySelector('[data-add]')).not.toBeNull();
  });

  it('offers Add on an empty collection, which has no rows to right-click', () => {
    const col = openRoot({ ...COLLECTION, itemCount: 0 });
    sendRows(0, 'items', []);

    expect(col.el.contentPane.querySelector('[data-add]')).not.toBeNull();
  });

  it('sends the typed expression for the stone to evaluate and add', () => {
    const col = openRoot(COLLECTION);
    sendRows(0, 'items', items);
    clickAdd(col);

    valueBox(col)!.value = 'self size + 1';
    press(valueBox(col)!, 'Enter');

    expect(sent('addElement').at(-1)).toMatchObject({
      columnId: 0,
      oop: '100',
      expression: 'self size + 1',
    });
  });

  it('adds once, however often Enter is pressed while the add waits its turn', () => {
    const col = openRoot(COLLECTION);
    sendRows(0, 'items', items);
    clickAdd(col);
    valueBox(col)!.value = '1';

    press(valueBox(col)!, 'Enter');
    press(valueBox(col)!, 'Enter');

    expect(sent('addElement')).toHaveLength(1);
  });

  it('lets an add the stone refused be sent again', () => {
    const col = openRoot(COLLECTION);
    sendRows(0, 'items', items);
    clickAdd(col);
    valueBox(col)!.value = '1';
    press(valueBox(col)!, 'Enter');
    view.handleHostMessage({
      command: 'structureResult',
      oop: '100',
      columnId: 0,
      ok: false,
      error: 'Session is busy',
    });

    press(valueBox(col)!, 'Enter');

    expect(sent('addElement')).toHaveLength(2);
  });

  it('ignores a change that lands after the column moved on to another object', () => {
    const col = openRoot(COLLECTION);
    sendRows(0, 'items', items);
    view.handleHostMessage({
      command: 'replaceColumn',
      columnId: 0,
      oop: '200',
      label: 'anAccount',
      remember: true,
      header: header(),
    });

    view.handleHostMessage({
      command: 'structureResult',
      oop: '100',
      columnId: 0,
      ok: true,
      header: header({ ...COLLECTION, itemCount: 9 }),
    });
    view.handleHostMessage({
      command: 'setSlotResult',
      oop: '100',
      columnId: 0,
      ok: true,
      header: header({ ...COLLECTION, itemCount: 9 }),
    });

    expect(col.oop).toBe('200');
    expect((col as unknown as { header: Header }).header.className).toBe('Account');
  });

  it('stays at the same place in the table once a Remove lands', () => {
    const col = openRoot({ ...COLLECTION, itemCount: 500 });
    const rows = Array.from({ length: 200 }, (_, i) => row({ label: `[${i + 1}]`, index: i + 1 }));
    sendRows(0, 'items', rows);
    (col.el.contentPane.querySelector('.table-wrap') as HTMLElement).scrollTop = 900;
    rightClickRow(col, 5);
    menuItem('remove').click();

    view.handleHostMessage({
      command: 'structureResult',
      oop: '100',
      columnId: 0,
      ok: true,
      header: header({ ...COLLECTION, itemCount: 499 }),
    });
    sendRows(0, 'items', rows.slice(1));

    expect((col.el.contentPane.querySelector('.table-wrap') as HTMLElement).scrollTop).toBe(900);
    expect(col.el.contentPane.querySelector('tr.selected')).toBeNull();
  });

  it('starts a later tab switch at the top when a Remove was cancelled', () => {
    const col = openRoot({ ...COLLECTION, namedSize: 2, itemCount: 500 });
    sendRows(0, 'slots', [row()]);
    openTab(col, 'items');
    sendRows(
      0,
      'items',
      Array.from({ length: 200 }, (_, i) => row({ label: `[${i + 1}]`, index: i + 1 })),
    );
    (col.el.contentPane.querySelector('.table-wrap') as HTMLElement).scrollTop = 900;
    rightClickRow(col, 5);
    menuItem('remove').click();

    // The Slots rows are already read, so the switch draws them straight away.
    openTab(col, 'slots');

    expect(sent('removeRow')).toHaveLength(1);
    expect((col.el.contentPane.querySelector('.table-wrap') as HTMLElement).scrollTop).toBe(0);
  });

  it('starts a new line on Shift+Enter, so an expression can run over several lines', () => {
    const col = openRoot(COLLECTION);
    sendRows(0, 'items', items);
    clickAdd(col);
    valueBox(col)!.value = '| a |';
    valueBox(col)!.dispatchEvent(new Event('input'));

    press(valueBox(col)!, 'Enter', true);

    expect(sent('addElement')).toHaveLength(0);
    expect(valueBox(col)).not.toBeNull();
  });

  it('keeps the typed expression, and says why, when the stone rejects it', () => {
    const col = openRoot(COLLECTION);
    sendRows(0, 'items', items);
    clickAdd(col);
    valueBox(col)!.value = 'self +';
    press(valueBox(col)!, 'Enter');

    view.handleHostMessage({
      command: 'structureResult',
      oop: '100',
      columnId: 0,
      ok: false,
      error: 'expected an expression',
    });

    expect(valueBox(col)!.value).toBe('self +');
    expect(col.el.contentPane.querySelector('.edit-error')!.textContent).toContain(
      'expected an expression',
    );
  });

  it('closes the editor on Escape without adding anything', () => {
    const col = openRoot(COLLECTION);
    sendRows(0, 'items', items);
    clickAdd(col);

    press(valueBox(col)!, 'Escape');

    expect(valueBox(col)).toBeNull();
    expect(sent('addElement')).toHaveLength(0);
  });

  it('asks for a key and a value on a dictionary, and sends both', () => {
    const col = openRoot(DICTIONARY);
    sendRows(0, 'entries', [row({ label: '#a', keyOop: '4242', index: 0 })]);
    clickAdd(col);

    keyBox(col)!.value = '#rate';
    valueBox(col)!.value = '0.5';
    press(keyBox(col)!, 'Enter');

    expect(sent('addEntry').at(-1)).toMatchObject({
      oop: '100',
      keyExpression: '#rate',
      valueExpression: '0.5',
    });
  });

  it('shows the new count and re-reads the tab once a change lands', () => {
    const col = openRoot(COLLECTION);
    sendRows(0, 'items', items);
    clickAdd(col);
    valueBox(col)!.value = '30';
    press(valueBox(col)!, 'Enter');
    const fetchesBefore = sent('fetchTab').length;

    view.handleHostMessage({
      command: 'structureResult',
      oop: '100',
      columnId: 0,
      ok: true,
      header: header({ ...COLLECTION, itemCount: 3 }),
    });

    expect(valueBox(col)).toBeNull();
    expect(sent('fetchTab').slice(fetchesBefore)).toEqual([
      expect.objectContaining({ tab: 'items', through: 2 }),
    ]);
  });

  it("shows the object's new print in the header's hover once a change lands", () => {
    const col = openRoot(COLLECTION);
    sendRows(0, 'items', items);

    view.handleHostMessage({
      command: 'structureResult',
      oop: '100',
      columnId: 0,
      ok: true,
      header: header({
        ...COLLECTION,
        itemCount: 3,
        printString: 'anOrderedCollection( 10, 20, 30)',
      }),
    });

    expect(col.el.root.querySelector<HTMLElement>('.obj-label')!.title).toBe(
      'anOrderedCollection( 10, 20, 30)',
    );
  });

  it('shows the new count in the editor tab title once a change lands', () => {
    openRoot({ ...COLLECTION, className: 'String', sizeUnit: 'characters', itemCount: 3 });
    sendRows(0, 'items', items);
    const titles = () => sent('setTitle').map((m) => m.title);

    view.handleHostMessage({
      command: 'structureResult',
      oop: '100',
      columnId: 0,
      ok: true,
      header: header({ ...COLLECTION, className: 'String', sizeUnit: 'characters', itemCount: 2 }),
    });

    expect(titles().at(-1)).toBe('String (2 characters)');
  });

  it('keeps the tab it was on when the change adds the first entry', () => {
    const col = openRoot({ ...DICTIONARY, entryCount: 0 });
    sendRows(0, 'entries', []);

    view.handleHostMessage({
      command: 'structureResult',
      oop: '100',
      columnId: 0,
      ok: true,
      header: header({ ...DICTIONARY, entryCount: 1 }),
    });

    expect(col.activeTab).toBe('entries');
  });

  it('removes a row by position from an ordered collection, describing it for the confirmation', () => {
    const col = openRoot(COLLECTION);
    sendRows(0, 'items', items);
    rightClickRow(col, 1);

    menuItem('remove').click();

    expect(sent('removeRow').at(-1)).toMatchObject({
      oop: '100',
      by: 'index',
      rows: [{ index: 2, rowOop: '902', description: 'element 2 (20)' }],
      from: 'OrderedCollection',
    });
  });

  it('refuses to remove a row whose change is still waiting, and says why', () => {
    const col = openRoot(COLLECTION);
    sendRows(0, 'items', items);
    rightClickRow(col, 1);
    menuItem('edit').click();
    const input = col.el.contentPane.querySelector<HTMLInputElement>('.row-editor')!;
    input.value = '7';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    rightClickRow(col, 1);

    menuItem('remove').click();

    expect(sent('removeRow')).toHaveLength(0);
    expect(document.querySelector('#status .status-event')?.textContent).toMatch(
      /still being changed/,
    );
  });

  it('removes a row beside one whose change is still waiting', () => {
    const col = openRoot(COLLECTION);
    sendRows(0, 'items', items);
    rightClickRow(col, 1);
    menuItem('edit').click();
    const input = col.el.contentPane.querySelector<HTMLInputElement>('.row-editor')!;
    input.value = '7';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    rightClickRow(col, 0);

    menuItem('remove').click();

    expect(sent('removeRow')).toHaveLength(1);
  });

  it('says whether the collection is committed, so the confirmation can say what undoes it', () => {
    const col = openRoot({ ...COLLECTION, committed: false });
    sendRows(0, 'items', items);
    rightClickRow(col, 0);

    menuItem('remove').click();

    expect(sent('removeRow').at(-1)).toMatchObject({ committed: false });
  });

  it('removes the element itself from an unordered collection', () => {
    const col = openRoot({ ...COLLECTION, className: 'Set', removeKind: 'element' });
    sendRows(0, 'items', [row({ label: '[1]', value: '10', oop: '901', index: 0 })]);
    rightClickRow(col, 0);

    menuItem('remove').click();

    expect(sent('removeRow').at(-1)).toMatchObject({
      by: 'element',
      rows: [{ rowOop: '901', description: '10' }],
    });
  });

  it('removes a dictionary entry by its key', () => {
    const col = openRoot(DICTIONARY);
    sendRows(0, 'entries', [row({ label: '#rate', keyOop: '4242', index: 0 })]);
    rightClickRow(col, 0);

    menuItem('remove').click();

    expect(sent('removeRow').at(-1)).toMatchObject({
      by: 'key',
      rows: [{ keyOop: '4242', description: 'key #rate' }],
    });
  });

  it('offers no Remove on an object with no elements to remove', () => {
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row()]);
    rightClickRow(col, 0);

    expect(menuItem('remove').style.display).toBe('none');
  });

  it('offers no Add, Edit or Remove on an object the user may not change, and says so', () => {
    const col = openRoot({ ...COLLECTION, writable: false });
    sendRows(0, 'items', items);
    rightClickRow(col, 0);

    expect(col.el.contentPane.querySelector('[data-add]')).toBeNull();
    expect(menuItem('edit').style.display).toBe('none');
    expect(menuItem('remove').style.display).toBe('none');
    expect(col.el.contentPane.querySelector('.read-only-note')!.textContent).toMatch(
      /can't change this object/,
    );
  });

  it('offers to take back an add on the row it added', () => {
    const col = openRoot(COLLECTION);
    sendRows(0, 'items', [items[0], { ...items[1], revertsAdd: true }]);

    (col.el.contentPane.querySelector('[data-revert="1"]') as HTMLElement).click();

    expect(sent('revertAdd').at(-1)).toMatchObject({ columnId: 0, oop: '100', rowOop: '902' });
    expect(sent('revertSlot')).toHaveLength(0);
  });

  it('leaves nothing selected once an add is taken back', () => {
    const third = row({ label: '[3]', value: '30', oop: '903', index: 3 });
    const col = openRoot(COLLECTION);
    sendRows(0, 'items', [items[0], { ...items[1], revertsAdd: true }, third]);

    (col.el.contentPane.querySelector('[data-revert="1"]') as HTMLElement).click();
    view.handleHostMessage({
      command: 'structureResult',
      oop: '100',
      columnId: 0,
      ok: true,
      header: header({ ...COLLECTION, itemCount: 2 }),
    });
    sendRows(0, 'items', [items[0], { ...third, label: '[2]', index: 2 }]);

    expect(col.el.contentPane.querySelector('tr.selected')).toBeNull();
  });

  it('offers to take back a new key on the entry it added', () => {
    const col = openRoot(DICTIONARY);
    sendRows(0, 'entries', [row({ label: '#rate', keyOop: '4242', index: 0, revertsAdd: true })]);

    (col.el.contentPane.querySelector('[data-revert="0"]') as HTMLElement).click();

    expect(sent('revertAdd').at(-1)).toMatchObject({ keyOop: '4242' });
  });

  it('reverts an edited value first when a row was both added and then edited', () => {
    const col = openRoot(COLLECTION);
    sendRows(0, 'items', [{ ...items[0], revertible: true, revertsAdd: true }]);

    (col.el.contentPane.querySelector('[data-revert="0"]') as HTMLElement).click();

    expect(sent('revertSlot')).toHaveLength(1);
    expect(sent('revertAdd')).toHaveLength(0);
  });
});

describe('reading every column again after an abort', () => {
  it('lists each column with the tab it shows and the rows it has loaded', () => {
    openRoot({ itemCount: 300 });
    sendRows(
      0,
      'items',
      Array.from({ length: 150 }, (_, i) => row({ label: `[${i + 1}]` })),
    );

    view.handleHostMessage({ command: 'rereadAll' });

    expect(sent('rereadColumns').at(-1)).toEqual({
      command: 'rereadColumns',
      columns: [{ columnId: 0, oop: '100', tab: 'items', through: 150 }],
    });
  });

  it("takes the column's new header and forgets every tab's old contents", () => {
    const col = openRoot({ itemCount: 2, namedSize: 1 });
    sendRows(0, 'items', [row()]);
    openTab(col, 'print');
    tabReply({ command: 'tabData', columnId: 0, tab: 'print', from: 1, text: 'old' });
    openTab(col, 'items');

    view.handleHostMessage({
      command: 'columnReread',
      columnId: 0,
      oop: '100',
      header: header({ itemCount: 1, namedSize: 1, printString: 'after the abort' }),
    });

    expect(col.el.root.querySelector<HTMLElement>('.obj-label')!.title).toBe('after the abort');
    expect(col.tabData.print).toBeUndefined();
    expect(col.tabData.items).toBeUndefined();
  });

  it('ignores a re-read for an object the column has since moved off', () => {
    const col = openRoot({ itemCount: 2 });
    sendRows(0, 'items', [row()]);

    view.handleHostMessage({
      command: 'columnReread',
      columnId: 0,
      oop: '555',
      header: header({ printString: 'something else' }),
    });

    expect(col.tabData.items).toBeDefined();
  });
});

describe('filtering a tab', () => {
  const people = [
    row({ label: '[1]', value: 'a Person (Smith)', oop: '901', index: 1 }),
    row({ label: '[2]', value: 'a Person (Jones)', oop: '902', index: 2 }),
    row({ label: '[3]', value: 'a Person (Smithers)', oop: '903', index: 3 }),
  ];
  const ITEMS: Partial<Header> = { className: 'Array', itemCount: 3 };

  /** The host's answer to a keystroke in the filter box: the pattern, and the match it compiled. */
  function setFilter(filter: string | undefined, tab = 'items', source = filter && filter) {
    view.handleHostMessage({ command: 'setFilter', columnId: 0, tab, filter, source });
  }

  const shownLabels = (col: Column) =>
    Array.from(col.el.contentPane.querySelectorAll('tr[data-row] .cell-label')).map(
      (td) => td.textContent,
    );
  const note = (col: Column) => col.el.contentPane.querySelector('.filter-note')?.textContent;
  const click = (col: Column, selector: string) =>
    col.el.contentPane.querySelector<HTMLElement>(selector)!.click();

  it('offers Filter on a tab with rows, which asks for the filter box for that tab', () => {
    const col = openRoot(ITEMS);
    sendRows(0, 'items', people);

    click(col, '[data-filter]');

    expect(sent('openFilter').at(-1)).toEqual({
      command: 'openFilter',
      columnId: 0,
      tab: 'items',
      filter: undefined,
    });
  });

  it('shows only the rows whose shown value or label matches', () => {
    const col = openRoot(ITEMS);
    sendRows(0, 'items', people);

    setFilter('smith');

    expect(shownLabels(col)).toEqual(['[1]', '[3]']);
  });

  it('matches the label as well as the value', () => {
    const col = openRoot(ITEMS);
    sendRows(0, 'items', people);

    setFilter('\\[2');

    expect(shownLabels(col)).toEqual(['[2]']);
  });

  it('keeps each row pointing at its own element, so acting on a match acts on that element', () => {
    const col = openRoot(ITEMS);
    sendRows(0, 'items', people);
    setFilter('jones');

    col.el.contentPane
      .querySelector('tr[data-row]')!
      .dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));

    expect(sent('inspectRow').at(-1)).toMatchObject({ oop: '902' });
  });

  it('says how many loaded rows match, and that only loaded rows were searched', () => {
    const col = openRoot({ ...ITEMS, itemCount: 250 });
    sendRows(0, 'items', people);

    setFilter('smith');

    expect(note(col)).toContain('smith');
    expect(note(col)).toContain('2 of 3 loaded rows');
    expect(note(col)).toMatch(/Load more to search further/);
  });

  it('says so when no loaded row matches', () => {
    const col = openRoot(ITEMS);
    sendRows(0, 'items', people);

    setFilter('brown');

    expect(shownLabels(col)).toEqual([]);
    expect(col.el.contentPane.textContent).toContain('No loaded rows match.');
  });

  it('filters the rows a Load more brings in too', () => {
    const col = openRoot({ ...ITEMS, itemCount: 4 });
    sendRows(0, 'items', people);
    setFilter('smith');

    sendRows(
      0,
      'items',
      [row({ label: '[4]', value: 'a Person (Smithson)', oop: '904', index: 4 })],
      4,
    );

    expect(shownLabels(col)).toEqual(['[1]', '[3]', '[4]']);
  });

  it('clears the filter from its ×, and tells the host so the box starts empty next time', () => {
    const col = openRoot(ITEMS);
    sendRows(0, 'items', people);
    setFilter('smith');

    click(col, '[data-clear-filter]');

    expect(shownLabels(col)).toEqual(['[1]', '[2]', '[3]']);
    expect(sent('filterCleared').at(-1)).toEqual({
      command: 'filterCleared',
      columnId: 0,
      tab: 'items',
    });
  });

  it('opens the box on the filter in force, to edit it', () => {
    const col = openRoot(ITEMS);
    sendRows(0, 'items', people);
    setFilter('smith');

    click(col, '[data-filter]');

    expect(sent('openFilter').at(-1)).toMatchObject({ filter: 'smith' });
  });

  it('keeps a filter per tab', () => {
    const col = openRoot({ ...ITEMS, namedSize: 1 });
    sendRows(0, 'items', people);
    setFilter('smith');

    openTab(col, 'slots');
    sendRows(0, 'slots', [row({ label: 'tally', value: '3' })]);

    expect(shownLabels(col)).toEqual(['tally']);
    expect(note(col)).toBeUndefined();
  });

  it('tells the host a row was clicked while filtered, so the open box keeps the filter', () => {
    const col = openRoot(ITEMS);
    sendRows(0, 'items', people);
    setFilter('smith');

    col.el.contentPane.querySelector<HTMLElement>('tr[data-row] .cell-value')!.click();

    expect(sent('keepFilter')).toHaveLength(1);
  });

  it('drops the filter when the column dives to another object', () => {
    const col = openRoot(ITEMS);
    sendRows(0, 'items', people);
    setFilter('smith');

    view.handleHostMessage({
      command: 'replaceColumn',
      columnId: 0,
      oop: '200',
      label: 'other',
      header: header(ITEMS),
    });
    sendRows(0, 'items', people);

    expect(shownLabels(col)).toEqual(['[1]', '[2]', '[3]']);
  });

  const valueCell = (col: Column, index: number) =>
    col.el.contentPane.querySelector(`tr[data-row="${index}"] .cell-value`)!;

  it('shows the text around a match far into the value, so the row says why it matched', () => {
    const long = 'anArray( ' + '1, '.repeat(60) + "'needle7')";
    const col = openRoot(ITEMS);
    sendRows(0, 'items', [row({ label: '[1]', value: long, oop: '901', index: 1 })]);

    setFilter('needle7');

    const cell = valueCell(col, 0);
    expect(cell.textContent).toMatch(/^…/);
    expect(cell.textContent).toContain("1, 1, 'needle7')");
    expect(cell.querySelector('b')!.textContent).toBe('needle7');
  });

  it('shows a value from its start when the match is near the start, with the match in bold', () => {
    const col = openRoot(ITEMS);
    sendRows(0, 'items', people);

    setFilter('person');

    expect(valueCell(col, 0).textContent).toBe('a Person (Smith)');
    expect(valueCell(col, 0).querySelector('b')!.textContent).toBe('Person');
  });

  it('bolds a match in the label', () => {
    const col = openRoot(ITEMS);
    sendRows(0, 'items', people);

    setFilter('\\[2');

    const label = col.el.contentPane.querySelector('tr[data-row="1"] .cell-label')!;
    expect(label.querySelector('b')!.textContent).toBe('[2');
  });

  it('keeps the whole value in the hover while it shows a part of it', () => {
    const long = 'x'.repeat(100) + 'needle';
    const col = openRoot(ITEMS);
    sendRows(0, 'items', [row({ label: '[1]', value: long, oop: '901', index: 1 })]);

    setFilter('needle');

    expect(valueCell(col, 0).getAttribute('title')).toBe(long);
  });

  it('marks nothing in bold with no filter on', () => {
    const col = openRoot(ITEMS);
    sendRows(0, 'items', people);

    expect(col.el.contentPane.querySelector('tbody b')).toBeNull();
  });

  it('ignores a filter for a column that has gone', () => {
    openRoot(ITEMS);
    sendRows(0, 'items', people);

    expect(() =>
      view.handleHostMessage({
        command: 'setFilter',
        columnId: 9,
        tab: 'items',
        filter: 'x',
        source: 'x',
      }),
    ).not.toThrow();
  });
});

describe('selecting several rows', () => {
  const COLLECTION: Partial<Header> = {
    className: 'OrderedCollection',
    itemCount: 5,
    addKind: 'element',
    removeKind: 'index',
    writable: true,
  };
  const items = [1, 2, 3, 4, 5].map((i) =>
    row({
      label: `[${i}]`,
      value: String(i * 10),
      oop: String(900 + i),
      index: i,
      className: i === 5 ? 'String' : 'SmallInteger',
    }),
  );

  beforeEach(() => {
    document
      .getElementById('ctx')!
      .insertAdjacentHTML(
        'beforeend',
        ['dive', 'edit', 'remove', 'copyValue', 'copyOop', 'browse']
          .map((a) => `<div class="ctx-item" data-action="${a}"></div>`)
          .join(''),
      );
  });

  const tr = (col: Column, i: number) =>
    col.el.contentPane.querySelector<HTMLElement>(`tr[data-row="${i}"]`)!;
  /** Press a mouse button on a row, as a click or the start of a right-click does. */
  const press = (col: Column, i: number, opts: MouseEventInit = {}) =>
    tr(col, i).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, ...opts }));
  const rightClick = (col: Column, i: number) => {
    press(col, i, { button: 2 });
    tr(col, i).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
  };
  const selected = (col: Column) =>
    Array.from(col.el.contentPane.querySelectorAll('tr.selected[data-row]')).map((t) =>
      Number((t as HTMLElement).dataset.row),
    );
  const menuItem = (action: string) =>
    document.querySelector<HTMLElement>(`#ctx [data-action="${action}"]`)!;
  const shown = (action: string) => menuItem(action).style.display !== 'none';

  function openItems() {
    const col = openRoot(COLLECTION);
    sendRows(0, 'items', items);
    return col;
  }

  it('selects only the row clicked', () => {
    const col = openItems();

    press(col, 0);
    press(col, 2);

    expect(selected(col)).toEqual([2]);
  });

  it('adds a row to the selection with Ctrl, and takes it out again', () => {
    const col = openItems();

    press(col, 0);
    press(col, 2, { ctrlKey: true });
    press(col, 3, { ctrlKey: true });
    press(col, 2, { ctrlKey: true });

    expect(selected(col)).toEqual([0, 3]);
  });

  it('treats Cmd as Ctrl, as macOS does', () => {
    const col = openItems();

    press(col, 0);
    press(col, 2, { metaKey: true });

    expect(selected(col)).toEqual([0, 2]);
  });

  it('selects the run of rows from the last one clicked with Shift', () => {
    const col = openItems();

    press(col, 1);
    press(col, 3, { shiftKey: true });

    expect(selected(col)).toEqual([1, 2, 3]);
  });

  it('runs a Shift selection from the row last Ctrl+clicked', () => {
    const col = openItems();

    press(col, 0);
    press(col, 3, { ctrlKey: true });
    press(col, 4, { shiftKey: true });

    expect(selected(col)).toEqual([3, 4]);
  });

  it('selects only the rows a filter shows, with Shift', () => {
    const col = openItems();
    view.handleHostMessage({
      command: 'setFilter',
      columnId: 0,
      tab: 'items',
      filter: '0',
      source: '^[135]0$',
    });

    press(col, 0);
    press(col, 4, { shiftKey: true });

    expect(selected(col)).toEqual([0, 2, 4]);
  });

  it('keeps the selection when a selected row is right-clicked', () => {
    const col = openItems();
    press(col, 0);
    press(col, 2, { ctrlKey: true });

    rightClick(col, 2);

    expect(selected(col)).toEqual([0, 2]);
  });

  it('selects only the row right-clicked when it was not selected', () => {
    const col = openItems();
    press(col, 0);
    press(col, 2, { ctrlKey: true });

    rightClick(col, 3);

    expect(selected(col)).toEqual([3]);
  });

  it('offers only what can act on several rows when several are selected', () => {
    const col = openItems();
    press(col, 0);
    press(col, 1, { ctrlKey: true });

    rightClick(col, 1);

    expect(shown('inspect')).toBe(false);
    expect(shown('dive')).toBe(false);
    expect(shown('edit')).toBe(false);
    expect(shown('remove')).toBe(true);
    expect(shown('copyValue')).toBe(true);
    expect(shown('copyOop')).toBe(true);
  });

  it('offers everything again on a single row', () => {
    const col = openItems();
    press(col, 0);
    press(col, 1, { ctrlKey: true });
    rightClick(col, 1);
    menuItem('copyOop').click();

    rightClick(col, 3);

    expect(shown('inspect')).toBe(true);
    expect(shown('dive')).toBe(true);
    expect(shown('edit')).toBe(true);
  });

  it('removes every selected row, in one request, in row order', () => {
    const col = openItems();
    press(col, 3);
    press(col, 0, { ctrlKey: true });

    rightClick(col, 0);
    menuItem('remove').click();

    expect(sent('removeRow')).toHaveLength(1);
    expect(sent('removeRow')[0]).toMatchObject({
      by: 'index',
      rows: [
        { index: 1, rowOop: '901', description: 'element 1 (10)' },
        { index: 4, rowOop: '904', description: 'element 4 (40)' },
      ],
    });
  });

  it('leaves nothing selected after a remove, though the rows below move up', () => {
    const col = openItems();
    press(col, 1);
    press(col, 2, { shiftKey: true });
    rightClick(col, 1);
    menuItem('remove').click();

    view.handleHostMessage({
      command: 'structureResult',
      oop: '100',
      columnId: 0,
      ok: true,
      header: header({ ...COLLECTION, itemCount: 3 }),
    });
    sendRows(0, 'items', [items[0], items[3], items[4]]);

    expect(selected(col)).toEqual([]);
  });

  it('shows why a removal stopped partway, once the collection is read again', () => {
    const col = openItems();

    view.handleHostMessage({
      command: 'structureResult',
      oop: '100',
      columnId: 0,
      ok: true,
      header: header({ ...COLLECTION, itemCount: 4 }),
      note: '1 of the 2 were removed before GemStone refused the rest: no.',
    });
    sendRows(0, 'items', items.slice(1));

    expect(col.el.contentPane.querySelector('.edit-error')!.textContent).toBe(
      '1 of the 2 were removed before GemStone refused the rest: no.',
    );
  });

  it("copies every selected row's value, one per line", () => {
    const col = openItems();
    press(col, 0);
    press(col, 2, { shiftKey: true });

    rightClick(col, 1);
    menuItem('copyValue').click();

    expect(sent('copyText').at(-1)).toMatchObject({ text: '10\n20\n30', what: '3 printStrings' });
  });

  it("copies every selected row's OOP, one per line", () => {
    const col = openItems();
    press(col, 0);
    press(col, 1, { ctrlKey: true });

    rightClick(col, 1);
    menuItem('copyOop').click();

    expect(sent('copyText').at(-1)).toMatchObject({ text: '901\n902', what: '2 OOPs' });
  });

  it('offers Browse Class on several rows only when they share one class', () => {
    const col = openItems();
    press(col, 0);
    press(col, 1, { ctrlKey: true });
    rightClick(col, 1);
    expect(shown('browse')).toBe(true);

    press(col, 4, { ctrlKey: true });
    rightClick(col, 4);

    expect(shown('browse')).toBe(false);
  });
});

describe('dynamic instance variables on the Slots tab', () => {
  const names = (col: Column) =>
    Array.from(col.el.contentPane.querySelectorAll('tbody tr[data-row] .cell-label')).map(
      (c) => c.textContent,
    );
  const heading = (col: Column) => col.el.contentPane.querySelector('tbody .dynamic-heading');
  const sortByName = (col: Column) =>
    (col.el.contentPane.querySelector('th[data-slot-sort]') as HTMLElement).click();
  const dyn = (label: string, over: Partial<Row> = {}) =>
    row({
      label,
      index: 0,
      definingClass: '',
      dynamic: true,
      readExpression: `(self dynamicInstVarAt: #${label})`,
      ...over,
    });

  beforeEach(() => {
    document
      .getElementById('ctx')!
      .insertAdjacentHTML(
        'beforeend',
        '<div class="ctx-item" data-action="edit"></div>' +
          '<div class="ctx-item" data-action="remove"></div>',
      );
  });

  /** An Association with a dynamic `key` beside its declared one, and a dynamic `color`. */
  function openAssociation(over: Partial<Header> = {}): Column {
    const col = openRoot({ className: 'Association', namedSize: 2, dynamicCount: 2, ...over });
    sendRows(0, 'slots', [
      row({ label: 'key', index: 1, definingClass: 'Association' }),
      row({ label: 'value', index: 2, definingClass: 'Association' }),
      dyn('key'),
      dyn('color'),
    ]);
    return col;
  }

  function rightClickRowLabelled(col: Column, label: string, dynamic: boolean) {
    const rows = Array.from(col.el.contentPane.querySelectorAll('tbody tr[data-row]'));
    const tr = rows.find(
      (r) =>
        r.querySelector('.cell-label')!.textContent === label &&
        r.classList.contains('dynamic-row') === dynamic,
    )!;
    tr.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
  }
  const menuItem = (action: string) =>
    document.querySelector<HTMLElement>(`#ctx [data-action="${action}"]`)!;

  it('lists dynamic variables under their own heading, after the declared ones', () => {
    const col = openAssociation();

    expect(heading(col)!.textContent).toBe('Dynamic instance variables');
    expect(names(col)).toEqual(['key', 'value', 'color', 'key']);
  });

  it('keeps the dynamic variables below the heading in either sort order', () => {
    const col = openAssociation();

    sortByName(col);

    // Definition order: the class's slots as declared, then the dynamic ones as added.
    expect(names(col)).toEqual(['key', 'value', 'key', 'color']);
  });

  it('shows no dynamic heading on an object without dynamic variables', () => {
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row()]);

    expect(heading(col)).toBeNull();
  });

  it('shows the heading for an object whose only instance variables are dynamic', () => {
    const col = openRoot({ namedSize: 0, dynamicCount: 1 });
    sendRows(0, 'slots', [dyn('color')]);

    expect(heading(col)).not.toBeNull();
    expect(names(col)).toEqual(['color']);
  });

  it('hides the heading while a filter matches none of the dynamic variables', () => {
    const col = openAssociation();

    view.handleHostMessage({
      command: 'setFilter',
      columnId: 0,
      tab: 'slots',
      filter: 'value',
      source: 'value',
    });

    expect(heading(col)).toBeNull();
  });

  it('keeps the heading above the dynamic variables a filter matches', () => {
    const col = openAssociation();

    view.handleHostMessage({
      command: 'setFilter',
      columnId: 0,
      tab: 'slots',
      filter: 'key',
      source: 'key',
    });

    expect(heading(col)).not.toBeNull();
    expect(names(col)).toEqual(['key', 'key']);
  });

  it('edits a dynamic variable by its name, not the declared slot of the same name', () => {
    const col = openAssociation();
    rightClickRowLabelled(col, 'key', true);
    menuItem('edit').click();
    const editor = col.el.contentPane.querySelector('.row-editor') as HTMLInputElement;
    editor.value = '99';
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    expect(sent('setSlot').at(-1)).toMatchObject({
      kind: 'dynamic',
      name: 'key',
      expression: '99',
    });
  });

  it('restores a dynamic variable by its name', () => {
    const col = openRoot({ namedSize: 0, dynamicCount: 1 });
    sendRows(0, 'slots', [dyn('color', { revertible: true })]);

    (col.el.contentPane.querySelector('.revert-btn') as HTMLElement).click();

    expect(sent('revertSlot').at(-1)).toMatchObject({ kind: 'dynamic', name: 'color' });
  });

  it('removes a dynamic variable by name, describing it for the confirmation', () => {
    const col = openAssociation();
    rightClickRowLabelled(col, 'color', true);

    menuItem('remove').click();

    expect(sent('removeRow').at(-1)).toMatchObject({
      by: 'dynamic',
      rows: [{ name: 'color', description: 'dynamic instance variable color' }],
      from: 'Association',
    });
  });

  it('offers no Remove on a declared slot', () => {
    const col = openAssociation();
    rightClickRowLabelled(col, 'value', false);

    expect(menuItem('remove').style.display).toBe('none');
  });

  it('offers no Remove on an object the user may not change', () => {
    const col = openAssociation({ writable: false });
    rightClickRowLabelled(col, 'color', true);

    expect(menuItem('remove').style.display).toBe('none');
  });

  it('leaves the Slots tab once its last dynamic variable is removed from an object with no declared slots', () => {
    const col = openRoot({ className: 'Array', itemCount: 2, dynamicCount: 1 });
    sendRows(0, 'slots', [dyn('note')]);

    view.handleHostMessage({
      command: 'structureResult',
      oop: '100',
      columnId: 0,
      ok: true,
      header: header({ className: 'Array', itemCount: 2, dynamicCount: 0 }),
    });

    expect(tabIds(col)).not.toContain('slots');
    expect(col.activeTab).toBe('items');
  });

  describe('selecting across the heading', () => {
    const press = (col: Column, i: number, opts: MouseEventInit = {}) =>
      col.el.contentPane
        .querySelector(`tr[data-row="${i}"]`)!
        .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, ...opts }));
    const rightClick = (col: Column, i: number) => {
      press(col, i, { button: 2 });
      col.el.contentPane
        .querySelector(`tr[data-row="${i}"]`)!
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    };
    const selectedLabels = (col: Column) =>
      Array.from(col.el.contentPane.querySelectorAll('tr.selected')).map((t) =>
        t.classList.contains('dynamic-heading')
          ? 'heading'
          : t.querySelector('.cell-label')!.textContent,
      );

    // Sorted by name, the rows are: key, value, the heading, color, key.
    it('never selects the heading, and offers no Remove for a declared slot and a dynamic one together', () => {
      const col = openAssociation();

      press(col, 1);
      press(col, 2, { shiftKey: true });
      rightClick(col, 2);

      expect(selectedLabels(col)).toEqual(['value', 'color']);
      expect(menuItem('remove').style.display).toBe('none');
    });

    it('offers no Remove for a Ctrl+click selection of a declared slot and a dynamic one', () => {
      const col = openAssociation();

      press(col, 0);
      press(col, 3, { ctrlKey: true });
      rightClick(col, 3);

      expect(menuItem('remove').style.display).toBe('none');
    });

    it('removes several dynamic variables by name in one step', () => {
      const col = openAssociation();

      press(col, 2);
      press(col, 3, { shiftKey: true });
      rightClick(col, 3);
      menuItem('remove').click();

      expect(sent('removeRow').at(-1)).toMatchObject({
        by: 'dynamic',
        rows: [{ name: 'color' }, { name: 'key' }],
      });
    });
  });

  it('lists each dynamic variable in the evaluation pane as the expression the panel sent', () => {
    const col = openRoot({ namedSize: 0, dynamicCount: 2 });
    openTab(col, 'eval');
    sendRows(0, 'slots', [
      dyn('color'),
      dyn('caf\u00e9', { readExpression: '(self dynamicInstVarAt: (codePoints asSymbol))' }),
    ]);

    const owners = Array.from(col.el.contentPane.querySelectorAll('.eval-var-owner')).map(
      (v) => v.textContent,
    );
    const vars = Array.from(col.el.contentPane.querySelectorAll('.eval-var-name')).map(
      (v) => v.textContent,
    );
    expect(owners).toEqual(['Receiver', 'Dynamic instance variables']);
    expect(vars).toEqual([
      'self',
      '(self dynamicInstVarAt: #color)',
      '(self dynamicInstVarAt: (codePoints asSymbol))',
    ]);
  });

  it('offers to copy a dynamic variable as an expression, and a declared one as a name', () => {
    const col = openRoot({ namedSize: 1, dynamicCount: 1 });
    openTab(col, 'eval');
    sendRows(0, 'slots', [row({ label: 'balance' }), dyn('color')]);

    const titles = Array.from(
      col.el.contentPane.querySelectorAll<HTMLElement>('.eval-var-copy'),
      (b) => `${b.dataset.copyVar}: ${b.title}`,
    );
    expect(titles).toEqual([
      'self: Copy this name',
      'balance: Copy this name',
      '(self dynamicInstVarAt: #color): Copy this expression',
    ]);
  });

  it('says it copied an expression, not a name, for a dynamic variable', () => {
    const col = openRoot({ namedSize: 0, dynamicCount: 1 });
    openTab(col, 'eval');
    sendRows(0, 'slots', [dyn('color')]);

    col.el.contentPane
      .querySelector<HTMLElement>('.eval-var-copy[data-copy-var^="(self"]')!
      .click();

    expect(sent('copyText').at(-1)).toMatchObject({
      text: '(self dynamicInstVarAt: #color)',
      what: 'Expression',
    });
  });

  it('reads the variables again for the Evaluate tab after a change elsewhere threw them away', () => {
    const COLL: Partial<Header> = {
      namedSize: 1,
      itemCount: 1,
      className: 'OrderedCollection',
      addKind: 'element',
      removeKind: 'index',
      writable: true,
    };
    const col = openRoot(COLL);
    openTab(col, 'eval');
    sendRows(0, 'slots', [row({ label: 'tally' })]);
    openTab(col, 'items');
    sendRows(0, 'items', [row({ label: '[1]', index: 1 })]);
    view.handleHostMessage({
      command: 'structureResult',
      columnId: 0,
      oop: '100',
      ok: true,
      header: header({ ...COLL, itemCount: 2 }),
    });
    const before = sent('fetchTab').filter((m) => m.tab === 'slots').length;

    openTab(col, 'eval');

    expect(sent('fetchTab').filter((m) => m.tab === 'slots')).toHaveLength(before + 1);
  });

  it('tries again to read the variables for the Evaluate tab after a read of them failed', () => {
    const col = openRoot({ namedSize: 1 });
    openTab(col, 'eval');
    view.handleHostMessage({
      command: 'tabFailed',
      columnId: 0,
      oop: '100',
      tab: 'slots',
      error: 'busy',
    });
    const before = sent('fetchTab').filter((m) => m.tab === 'slots').length;

    openTab(col, 'print');
    openTab(col, 'eval');

    expect(sent('fetchTab').filter((m) => m.tab === 'slots')).toHaveLength(before + 1);
  });

  it('reads the variables again for the Evaluate tab after an abort', () => {
    const col = openRoot({ namedSize: 1 });
    openTab(col, 'eval');
    sendRows(0, 'slots', [row({ label: 'tally' })]);
    view.handleHostMessage({
      command: 'columnReread',
      columnId: 0,
      oop: '100',
      header: header({ namedSize: 1 }),
    });
    const before = sent('fetchTab').filter((m) => m.tab === 'slots').length;

    openTab(col, 'print');
    openTab(col, 'eval');

    expect(sent('fetchTab').filter((m) => m.tab === 'slots')).toHaveLength(before + 1);
  });

  it('lists dynamic variables in the evaluation pane in the order they were added, however Slots is sorted', () => {
    const col = openRoot({ namedSize: 0, dynamicCount: 2 });
    sendRows(0, 'slots', [dyn('zeta'), dyn('alpha')]);

    openTab(col, 'eval');

    const vars = Array.from(col.el.contentPane.querySelectorAll('.eval-var-name')).map(
      (v) => v.textContent,
    );
    expect(vars).toEqual([
      'self',
      '(self dynamicInstVarAt: #zeta)',
      '(self dynamicInstVarAt: #alpha)',
    ]);
  });
});

describe('inspecting a dictionary key', () => {
  const DICTIONARY: Partial<Header> = {
    className: 'Dictionary',
    isDictionary: true,
    entryCount: 2,
    addKind: 'entry',
    removeKind: 'key',
    writable: true,
  };
  const entries = [
    row({ label: '#apple', value: '3', oop: '901', keyOop: '801', className: 'SmallInteger' }),
    row({ label: '#pear', value: '5', oop: '902', keyOop: '802', className: 'SmallInteger' }),
  ];

  beforeEach(() => {
    document
      .getElementById('ctx')!
      .insertAdjacentHTML(
        'beforeend',
        '<div class="ctx-item" data-action="dive"></div>' +
          '<div class="ctx-item" data-action="inspectKey"></div>' +
          '<div class="ctx-item" data-action="diveKey"></div>',
      );
  });

  const menuItem = (action: string) =>
    document.querySelector<HTMLElement>(`#ctx [data-action="${action}"]`)!;
  const shown = (action: string) => menuItem(action).style.display !== 'none';

  function openEntries(over: Partial<Header> = {}): Column {
    const col = openRoot({ ...DICTIONARY, ...over });
    sendRows(0, 'entries', entries);
    return col;
  }

  function ctrlClickRow(col: Column, index: number) {
    col.el.contentPane
      .querySelector(`tr[data-row="${index}"]`)!
      .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, ctrlKey: true }));
  }

  it('opens the key, not its value, in a new column from Inspect Key', () => {
    const col = openEntries();

    openCtxMenu(col, 1);
    menuItem('inspectKey').click();

    expect(sent('inspectRow').at(-1)).toEqual({
      command: 'inspectRow',
      sourceColumnId: 0,
      oop: '802',
      label: 'key #pear',
    });
  });

  it('replaces the column with the key, remembering where it was, from Dive into Key', () => {
    const col = openEntries();

    openCtxMenu(col, 0);
    menuItem('diveKey').click();

    expect(sent('diveHere').at(-1)).toEqual({
      command: 'diveHere',
      columnId: 0,
      oop: '801',
      label: 'key #apple',
      remember: true,
    });
    expect(sent('inspectRow')).toHaveLength(0);
  });

  it('still opens the value from the plain Inspect and Dive Here', () => {
    const col = openEntries();

    openCtxMenu(col, 0);
    menuItem('inspect').click();
    openCtxMenu(col, 0);
    menuItem('dive').click();

    expect(sent('inspectRow').at(-1)).toMatchObject({ oop: '901', label: '#apple' });
    expect(sent('diveHere').at(-1)).toMatchObject({ oop: '901', label: '#apple' });
  });

  it('offers the key items on an entry, even on a dictionary you may not change', () => {
    const col = openEntries({ writable: false });

    openCtxMenu(col, 0);

    expect(shown('inspectKey')).toBe(true);
    expect(shown('diveKey')).toBe(true);
  });

  it('offers no key items on a row that has no key', () => {
    const col = openRoot({ namedSize: 1 });
    sendRows(0, 'slots', [row({ oop: '900' })]);

    openCtxMenu(col, 0);

    expect(shown('inspect')).toBe(true);
    expect(shown('inspectKey')).toBe(false);
    expect(shown('diveKey')).toBe(false);
  });

  it('offers no key items when several entries are selected', () => {
    const col = openEntries();
    selectRow(col, 0);
    ctrlClickRow(col, 1);

    openCtxMenu(col, 1);

    expect(shown('inspectKey')).toBe(false);
    expect(shown('diveKey')).toBe(false);
  });

  it('offers the key items again once the selection is back to one entry', () => {
    const col = openEntries();
    selectRow(col, 0);
    ctrlClickRow(col, 1);
    openCtxMenu(col, 1);

    selectRow(col, 0);
    openCtxMenu(col, 0);

    expect(shown('inspectKey')).toBe(true);
    expect(shown('diveKey')).toBe(true);
  });

  it('opens the key of the row that was right-clicked when the tab is filtered', () => {
    const col = openEntries();
    view.handleHostMessage({
      command: 'setFilter',
      columnId: 0,
      tab: 'entries',
      filter: 'pear',
      source: 'pear',
    });
    const shownRows = col.el.contentPane.querySelectorAll('tr[data-row]');
    expect(shownRows).toHaveLength(1);

    shownRows[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    menuItem('inspectKey').click();

    expect(sent('inspectRow').at(-1)).toMatchObject({ oop: '802', label: 'key #pear' });
  });
});

describe('the status line', () => {
  const selection = () => document.querySelector('#status .status-selection')!.textContent;
  const event = () => document.querySelector('#status .status-event')!.textContent;
  const isError = () =>
    document.querySelector('#status .status-event')!.classList.contains('error');
  const menuItem = (action: string) =>
    document.querySelector<HTMLElement>(`#ctx [data-action="${action}"]`)!;

  const DICTIONARY: Partial<Header> = {
    className: 'Dictionary',
    isDictionary: true,
    entryCount: 2,
    addKind: 'entry',
    removeKind: 'key',
    writable: true,
  };
  const COLLECTION: Partial<Header> = {
    className: 'OrderedCollection',
    itemCount: 250,
    addKind: 'element',
    removeKind: 'index',
    writable: true,
  };

  beforeEach(() => {
    document
      .getElementById('ctx')!
      .insertAdjacentHTML(
        'beforeend',
        '<div class="ctx-item" data-action="edit"></div>' +
          '<div class="ctx-item" data-action="remove"></div>',
      );
  });

  function slotsColumn(): Column {
    const col = openRoot({ namedSize: 2 });
    sendRows(0, 'slots', [
      row({ label: 'balance', value: '42', index: 1 }),
      row({ label: 'owner', value: "'Ann'", oop: '901', index: 2 }),
    ]);
    return col;
  }

  function clickRow(col: Column, index: number, mods: MouseEventInit = {}) {
    col.el.contentPane
      .querySelector(`tr[data-row="${index}"]`)!
      .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, ...mods }));
  }

  function editRow(col: Column, index: number, expression: string) {
    openCtxMenu(col, index);
    menuItem('edit').click();
    const input = col.el.contentPane.querySelector<HTMLInputElement>('.row-editor')!;
    input.value = expression;
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  }

  /** The id the page gave the last write it sent, which the panel echoes with the answer. */
  const lastRequestId = () =>
    [...posted].reverse().find((m) => m.requestId !== undefined)?.requestId;
  const slotResult = (over: Record<string, unknown>) =>
    view.handleHostMessage({
      command: 'setSlotResult',
      columnId: 0,
      oop: '100',
      requestId: lastRequestId(),
      ...over,
    });
  const structureResult = (over: Record<string, unknown>) =>
    view.handleHostMessage({
      command: 'structureResult',
      columnId: 0,
      oop: '100',
      requestId: lastRequestId(),
      ...over,
    });

  describe('what is selected', () => {
    it('is empty until a row is selected', () => {
      slotsColumn();

      expect(selection()).toBe('');
    });

    it('names the selected row and its value', () => {
      const col = slotsColumn();

      clickRow(col, 1);

      expect(selection()).toBe("Selected owner \u2014 'Ann'");
    });

    it('counts the rows when several are selected', () => {
      const col = slotsColumn();
      clickRow(col, 0);
      clickRow(col, 1, { ctrlKey: true });

      expect(selection()).toBe('2 rows selected');
    });

    it('goes back to one row when the others are taken out of the selection', () => {
      const col = slotsColumn();
      clickRow(col, 0);
      clickRow(col, 1, { ctrlKey: true });

      clickRow(col, 1, { ctrlKey: true });

      expect(selection()).toBe('Selected balance \u2014 42');
    });

    it.each(['print', 'eval'])(
      'is empty again when the column switches to the %s tab, which has no rows',
      (tab) => {
        const col = slotsColumn();
        clickRow(col, 0);

        openTab(col, tab);

        expect(selection()).toBe('');
      },
    );

    it('shows the new value of a row that stays selected after its edit is read again', () => {
      const col = slotsColumn();
      clickRow(col, 0);
      editRow(col, 0, '5');
      slotResult({ ok: true, header: header({ namedSize: 2 }), commit: 'committed' });

      sendRows(0, 'slots', [
        row({ label: 'balance', value: '5', index: 1 }),
        row({ label: 'owner', value: "'Ann'", oop: '901', index: 2 }),
      ]);

      expect(selection()).toBe('Selected balance \u2014 5');
    });

    it('follows the column you are working in', () => {
      const col = slotsColumn();
      clickRow(col, 0);
      view.handleHostMessage({
        command: 'addChild',
        columnId: 1,
        sourceColumnId: 0,
        oop: '200',
        label: 'other',
        header: header({ namedSize: 1 }),
      });
      sendRows(1, 'slots', [row({ label: 'zeta', value: '7' })]);
      const second = view.columns.get(1)!;

      second.el.contentPane.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(selection()).toBe('');

      col.el.contentPane.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(selection()).toBe('Selected balance \u2014 42');
    });
  });

  describe('what just happened', () => {
    it('is empty when the Inspector opens, and is announced to screen readers as a status', () => {
      slotsColumn();

      expect(event()).toBe('');
      expect(document.getElementById('status')!.getAttribute('role')).toBe('status');
    });

    it.each([
      ['committed', 'Changed balance. Committed.'],
      ['skipped', 'Changed balance. Not committed yet.'],
      ['deferred', 'Changed balance. It commits when the running code finishes.'],
    ])('says a value changed, and whether it was committed (%s)', (commit, text) => {
      const col = slotsColumn();
      editRow(col, 0, '5');

      slotResult({ ok: true, header: header({ namedSize: 2 }), commit });

      expect(event()).toBe(text);
      expect(isError()).toBe(false);
    });

    it('marks a change whose auto-commit failed as an error', () => {
      const col = slotsColumn();
      editRow(col, 0, '5');

      slotResult({ ok: true, header: header({ namedSize: 2 }), commit: 'failed' });

      expect(event()).toBe('Changed balance. Auto-commit failed.');
      expect(isError()).toBe(true);
    });

    it("says why a value couldn't be changed, as an error", () => {
      const col = slotsColumn();
      editRow(col, 1, 'self bogus');

      slotResult({ ok: false, error: 'a MessageNotUnderstood' });

      expect(event()).toBe("Couldn't change owner: a MessageNotUnderstood");
      expect(isError()).toBe(true);
    });

    it('says an edited value was reverted', () => {
      const col = slotsColumn();
      sendRows(0, 'slots', [row({ label: 'balance', revertible: true })]);

      col.el.contentPane.querySelector<HTMLElement>('[data-revert="0"]')!.click();
      slotResult({ ok: true, header: header({ namedSize: 2 }), commit: 'skipped' });

      expect(event()).toBe('Reverted balance. Not committed yet.');
    });

    it('says an added row was taken back', () => {
      const col = openRoot(COLLECTION);
      sendRows(0, 'items', [row({ label: '[1]', value: '10', index: 1, revertsAdd: true })]);

      col.el.contentPane.querySelector<HTMLElement>('[data-revert="0"]')!.click();
      structureResult({ ok: true, header: header(COLLECTION), commit: 'committed' });

      expect(event()).toBe('Took back the added [1]. Committed.');
    });

    it('says what was added to a collection', () => {
      const col = openRoot(COLLECTION);
      sendRows(0, 'items', [row({ label: '[1]', value: '10', index: 1 })]);
      col.el.contentPane.querySelector<HTMLElement>('[data-add]')!.click();
      const box = col.el.contentPane.querySelector<HTMLTextAreaElement>('.add-value')!;
      box.value = '3 + 4';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(sent('addElement')).toHaveLength(1);

      structureResult({ ok: true, header: header(COLLECTION), commit: 'skipped' });

      expect(event()).toBe('Added 3 + 4. Not committed yet.');
    });

    it('says what was added to a dictionary, by its key', () => {
      const col = openRoot(DICTIONARY);
      sendRows(0, 'entries', [row({ label: '#a', keyOop: '801' })]);
      col.el.contentPane.querySelector<HTMLElement>('[data-add]')!.click();
      const key = col.el.contentPane.querySelector<HTMLInputElement>('.add-key')!;
      const value = col.el.contentPane.querySelector<HTMLTextAreaElement>('.add-value')!;
      key.value = '#b';
      key.dispatchEvent(new Event('input', { bubbles: true }));
      value.value = '2';
      value.dispatchEvent(new Event('input', { bubbles: true }));
      value.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(sent('addEntry')).toHaveLength(1);

      structureResult({ ok: true, header: header(DICTIONARY), commit: 'committed' });

      expect(event()).toBe('Added key #b. Committed.');
    });

    it("says why something couldn't be added, as an error", () => {
      const col = openRoot(COLLECTION);
      sendRows(0, 'items', [row({ label: '[1]', value: '10', index: 1 })]);
      col.el.contentPane.querySelector<HTMLElement>('[data-add]')!.click();
      const box = col.el.contentPane.querySelector<HTMLTextAreaElement>('.add-value')!;
      box.value = 'nope';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

      structureResult({ ok: false, error: 'undefined symbol nope' });

      expect(event()).toBe("Couldn't add: undefined symbol nope");
      expect(isError()).toBe(true);
    });

    it('names the one row that was removed', () => {
      const col = openRoot(DICTIONARY);
      sendRows(0, 'entries', [row({ label: '#a', keyOop: '801' })]);
      openCtxMenu(col, 0);
      menuItem('remove').click();

      structureResult({ ok: true, header: header(DICTIONARY), commit: 'committed' });

      expect(event()).toBe('Removed key #a. Committed.');
    });

    it('counts the rows when several were removed', () => {
      const col = openRoot(DICTIONARY);
      sendRows(0, 'entries', [
        row({ label: '#a', keyOop: '801' }),
        row({ label: '#b', oop: '902', keyOop: '802' }),
      ]);
      clickRow(col, 0);
      clickRow(col, 1, { ctrlKey: true });
      openCtxMenu(col, 1);
      menuItem('remove').click();

      structureResult({ ok: true, header: header(DICTIONARY), commit: 'skipped' });

      expect(event()).toBe('Removed 2 rows. Not committed yet.');
    });

    it('says a removal stopped partway, as an error', () => {
      const col = openRoot(DICTIONARY);
      sendRows(0, 'entries', [
        row({ label: '#a', keyOop: '801' }),
        row({ label: '#b', oop: '902', keyOop: '802' }),
      ]);
      clickRow(col, 0);
      clickRow(col, 1, { ctrlKey: true });
      openCtxMenu(col, 1);
      menuItem('remove').click();

      structureResult({
        ok: true,
        header: header(DICTIONARY),
        commit: 'committed',
        note: 'Removed 1 of 2: key not found',
      });

      expect(event()).toBe('Removal stopped partway. Committed. Removed 1 of 2: key not found');
      expect(isError()).toBe(true);
    });

    it('gives every write its own id, so each answer can be matched to it', () => {
      const col = slotsColumn();
      editRow(col, 0, '5');
      editRow(col, 1, '6');

      const ids = sent('setSlot').map((m) => m.requestId);
      expect(ids).toHaveLength(2);
      expect(typeof ids[0]).toBe('number');
      expect(ids[0]).not.toBe(ids[1]);
    });

    it('reports each answer as the action it belongs to when two writes are in flight', () => {
      const col = openRoot(DICTIONARY);
      sendRows(0, 'entries', [
        row({ label: '#a', value: '1', keyOop: '801' }),
        row({ label: '#b', value: '2', oop: '902', keyOop: '802' }),
      ]);
      editRow(col, 0, '5');
      const edit = sent('setSlot').at(-1)!.requestId;
      openCtxMenu(col, 1);
      menuItem('remove').click();
      const removal = sent('removeRow').at(-1)!.requestId;

      slotResult({ ok: true, header: header(DICTIONARY), commit: 'committed', requestId: edit });
      expect(event()).toBe('Changed #a. Committed.');

      structureResult({
        ok: true,
        header: header(DICTIONARY),
        commit: 'skipped',
        requestId: removal,
      });
      expect(event()).toBe('Removed key #b. Not committed yet.');
    });

    it('still reports a late answer once the column has had a newer one', () => {
      const col = slotsColumn();
      editRow(col, 0, '5');
      const first = sent('setSlot').at(-1)!.requestId;
      editRow(col, 1, '6');

      slotResult({ ok: true, header: header({ namedSize: 2 }), commit: 'committed' });
      slotResult({ ok: false, error: 'late', requestId: first });

      expect(event()).toBe("Couldn't change balance: late");
    });

    it('says why nothing was removed, as an error', () => {
      const col = openRoot(DICTIONARY);
      sendRows(0, 'entries', [row({ label: '#a', keyOop: '801' })]);
      openCtxMenu(col, 0);
      menuItem('remove').click();

      structureResult({ ok: false, error: 'object is invariant' });

      expect(event()).toBe("Couldn't remove: object is invariant");
      expect(isError()).toBe(true);
    });

    it('says how much of a paged tab is loaded', () => {
      const col = openRoot(COLLECTION);
      openTab(col, 'items');
      sendRows(
        0,
        'items',
        Array.from({ length: 100 }, (_, i) => row({ label: `[${i + 1}]`, index: i + 1 })),
      );

      expect(event()).toBe('Loaded 100 of 250 items.');

      sendRows(
        0,
        'items',
        Array.from({ length: 100 }, (_, i) => row({ label: `[${i + 101}]`, index: i + 101 })),
        101,
      );

      expect(event()).toBe('Loaded 200 of 250 items.');
    });

    it('counts loaded bytes and entries in their own words, with thousands separated', () => {
      openRoot({ isBytes: true, byteSize: 5000, className: 'ByteArray' });
      sendBytes(
        0,
        Array.from({ length: 1600 }, () => 1),
      );
      expect(event()).toBe('Loaded 1,600 of 5,000 bytes.');

      view.handleHostMessage({
        command: 'addChild',
        columnId: 1,
        sourceColumnId: 0,
        oop: '200',
        label: 'd',
        header: header(DICTIONARY),
      });
      sendRows(1, 'entries', [row({ label: '#a', keyOop: '801' })]);
      expect(event()).toBe('Loaded 1 of 2 entries.');
    });

    it("leaves what just happened alone when a tab that doesn't page is read", () => {
      const col = slotsColumn();
      editRow(col, 0, '5');
      slotResult({ ok: true, header: header({ namedSize: 2 }), commit: 'committed' });

      sendRows(0, 'slots', [row()]);

      expect(event()).toBe('Changed balance. Committed.');
    });

    it('keeps saying what changed when a paged tab is read again after the change', () => {
      const col = openRoot(COLLECTION);
      openTab(col, 'items');
      sendRows(0, 'items', [row({ label: '[1]', value: '10', index: 1 })]);
      editRow(col, 0, '11');
      slotResult({ ok: true, header: header(COLLECTION), commit: 'committed' });
      expect(sent('fetchTab').at(-1)).toMatchObject({ tab: 'items', through: 1 });

      sendRows(0, 'items', [row({ label: '[1]', value: '11', index: 1 })]);

      expect(event()).toBe('Changed [1]. Committed.');
    });

    it('keeps saying what was removed when the tab set changes and the new first tab is read', () => {
      const ARRAY: Partial<Header> = {
        className: 'Array',
        namedSize: 0,
        dynamicCount: 1,
        itemCount: 3,
        writable: true,
      };
      const col = openRoot(ARRAY);
      sendRows(0, 'slots', [
        row({ label: 'note', index: 0, definingClass: '', dynamic: true, readExpression: 'x' }),
      ]);
      openCtxMenu(col, 0);
      menuItem('remove').click();
      expect(sent('removeRow')).toHaveLength(1);

      structureResult({
        ok: true,
        header: header({ ...ARRAY, dynamicCount: 0 }),
        commit: 'committed',
      });
      expect(sent('fetchTab').at(-1)).toMatchObject({ tab: 'items' });
      sendRows(0, 'items', [row({ label: '[1]', index: 1 })]);

      expect(event()).toBe('Removed dynamic instance variable note. Committed.');
    });

    it('keeps saying the columns were read again while their rows arrive', () => {
      const col = openRoot(COLLECTION);
      openTab(col, 'items');
      sendRows(0, 'items', [row({ label: '[1]', value: '10', index: 1 })]);
      view.handleHostMessage({ command: 'rereadAll' });

      view.handleHostMessage({
        command: 'columnReread',
        columnId: 0,
        oop: '100',
        header: header(COLLECTION),
      });
      sendRows(0, 'items', [row({ label: '[1]', value: '10', index: 1 })]);

      expect(event()).toBe('Read every column again: the transaction changed.');
    });

    it('reports the next load you ask for after a re-read failed', () => {
      const col = openRoot(COLLECTION);
      openTab(col, 'items');
      sendRows(0, 'items', [row({ label: '[1]', value: '10', index: 1 })]);
      editRow(col, 0, '11');
      slotResult({ ok: true, header: header(COLLECTION), commit: 'committed' });
      view.handleHostMessage({
        command: 'tabFailed',
        columnId: 0,
        oop: '100',
        tab: 'items',
        error: 'busy',
      });

      sendRows(0, 'items', [row({ label: '[1]', value: '11', index: 1 })]);

      expect(event()).toBe('Loaded 1 of 250 items.');
    });

    it('reports a later page again once a re-read has landed', () => {
      const col = openRoot(COLLECTION);
      openTab(col, 'items');
      sendRows(0, 'items', [row({ label: '[1]', value: '10', index: 1 })]);
      editRow(col, 0, '11');
      slotResult({ ok: true, header: header(COLLECTION), commit: 'committed' });
      sendRows(0, 'items', [row({ label: '[1]', value: '11', index: 1 })]);

      sendRows(0, 'items', [row({ label: '[2]', value: '12', index: 2 })], 2);

      expect(event()).toBe('Loaded 2 of 250 items.');
    });

    it("says a tab couldn't be read, as an error", () => {
      const col = openRoot(COLLECTION);
      openTab(col, 'items');

      view.handleHostMessage({
        command: 'tabFailed',
        columnId: 0,
        oop: '100',
        tab: 'items',
        error: 'the session is busy',
      });

      expect(event()).toBe("Couldn't read the Items tab: the session is busy");
      expect(isError()).toBe(true);
    });

    it('says an evaluation ran, or why it failed', () => {
      slotsColumn();

      view.handleHostMessage({ command: 'evalResult', columnId: 0, ok: true, text: '3' });
      expect(event()).toBe('Evaluated.');
      expect(isError()).toBe(false);

      view.handleHostMessage({
        command: 'evalResult',
        columnId: 0,
        ok: false,
        text: 'a ZeroDivide',
      });
      expect(event()).toBe('Evaluation failed: a ZeroDivide');
      expect(isError()).toBe(true);
    });

    it('says every column is read again after the transaction changed', () => {
      slotsColumn();

      view.handleHostMessage({ command: 'rereadAll' });

      expect(event()).toBe('Read every column again: the transaction changed.');
    });

    it('stops showing an error once the next thing succeeds', () => {
      slotsColumn();
      view.handleHostMessage({ command: 'evalResult', columnId: 0, ok: false, text: 'boom' });

      view.handleHostMessage({ command: 'evalResult', columnId: 0, ok: true, text: '3' });

      expect(isError()).toBe(false);
    });

    it('ignores a result for a column that has moved on to another object', () => {
      const col = slotsColumn();
      editRow(col, 0, '5');

      view.handleHostMessage({
        command: 'setSlotResult',
        columnId: 0,
        oop: '999',
        ok: false,
        error: 'stale',
      });

      expect(event()).toBe('');
    });
  });
});

describe('a column whose object a run kept from being read', () => {
  function openFailedRoot(): Column {
    view.handleHostMessage({
      command: 'addRoot',
      columnId: 0,
      oop: '100',
      label: 'anAccount',
      failed: 'session busy',
    });
    return view.columns.get(0)!;
  }

  it('says so, with no tabs, rather than showing an unreadable object', () => {
    const col = openFailedRoot();

    expect(col.el.contentPane.querySelector('.tab-failed-reason')!.textContent).toBe(
      "Couldn't read this object: session busy",
    );
    expect(col.el.root.querySelectorAll('.tab-bar .tab')).toHaveLength(0);
  });

  it('reads the object again in the same column when Try again is clicked', () => {
    const col = openFailedRoot();

    (col.el.contentPane.querySelector('[data-action="retryColumn"]') as HTMLElement).click();

    expect(sent('diveHere').at(-1)).toEqual({
      command: 'diveHere',
      columnId: 0,
      oop: '100',
      label: 'anAccount',
      remember: false,
    });
  });
});

describe('a page asked for with Load more or Load all, refused', () => {
  function refused(which: 'page' | 'all'): Column {
    const col = openRoot({ itemCount: 500 });
    sendRows(0, 'items', [row({ label: '[1]' })]);
    (col.el.contentPane.querySelector(`[data-more="${which}"]`) as HTMLElement).click();
    tabReply({ command: 'tabFailed', columnId: 0, tab: 'items', error: 'session busy' });
    return col;
  }
  const retry = (col: Column) =>
    col.el.contentPane.querySelector<HTMLElement>('[data-action="retryMore"]');

  it('says it failed and offers Try again, keeping the rows already read', () => {
    const col = refused('page');

    expect(col.el.contentPane.querySelector('.more-failed')!.textContent).toBe(
      "Couldn't load more: session busyTry again",
    );
    expect(col.el.contentPane.querySelectorAll('tr[data-row]')).toHaveLength(1);
  });

  it.each([
    ['Load more', 'page' as const, false],
    ['Load all', 'all' as const, true],
  ])('asks again for what %s asked for when Try again is clicked', (_what, which, all) => {
    const col = refused(which);

    retry(col)!.click();

    expect(sent('fetchTab').at(-1)).toMatchObject({ tab: 'items', from: 2, all });
  });

  it('stops offering Try again once the page arrives', () => {
    const col = refused('page');
    retry(col)!.click();

    sendRows(0, 'items', [row({ label: '[2]' })], 2);

    expect(retry(col)).toBeNull();
  });

  it('offers no Try again when a re-read after a change is refused', () => {
    const col = openRoot({ itemCount: 500 });
    sendRows(0, 'items', [row({ label: '[1]' })]);

    tabReply({ command: 'tabFailed', columnId: 0, tab: 'items', error: 'session busy' });

    expect(retry(col)).toBeNull();
  });
});

describe('the bookmark button in a column’s header', () => {
  beforeEach(setup);

  const button = (col: Column) =>
    (col as unknown as { el: { root: HTMLElement } }).el.root.querySelector<HTMLElement>(
      '.col-bookmark',
    )!;

  it('is the outline bookmark, offering to bookmark, while the object is not bookmarked', () => {
    const col = openRoot();

    expect(button(col).querySelector('svg')?.getAttribute('class')).toBe('outline');
    expect(button(col).title).toBe('Bookmark');
  });

  it('turns filled, offering removal, once the host says the object is bookmarked', () => {
    const col = openRoot();

    view.handleHostMessage({ command: 'bookmarked', oops: ['100'] });

    expect(button(col).querySelector('svg')?.getAttribute('class')).toBe('filled');
    expect(button(col).title).toBe('Remove Bookmark');
  });

  it('turns back to the outline once the bookmark is removed', () => {
    const col = openRoot();
    view.handleHostMessage({ command: 'bookmarked', oops: ['100'] });

    view.handleHostMessage({ command: 'bookmarked', oops: [] });

    expect(button(col).title).toBe('Bookmark');
  });

  it('marks only the column whose object is bookmarked', () => {
    openRoot();
    view.handleHostMessage({
      command: 'addChild',
      columnId: 1,
      sourceColumnId: 0,
      oop: '200',
      label: 'balance',
      header: header({ className: 'SmallInteger' }),
    });

    view.handleHostMessage({ command: 'bookmarked', oops: ['200'] });

    expect([0, 1].map((id) => button(view.columns.get(id)!).title)).toEqual([
      'Bookmark',
      'Remove Bookmark',
    ]);
  });

  it('shows a column opened later as bookmarked if its object already is', () => {
    view.handleHostMessage({ command: 'bookmarked', oops: ['100'] });

    const col = openRoot();

    expect(button(col).title).toBe('Remove Bookmark');
  });

  it('asks the host to toggle the bookmark of that column’s object', () => {
    const col = openRoot({}, 'anAccount');

    button(col).click();

    expect(posted).toContainEqual({ command: 'toggleBookmark', oop: '100', label: 'anAccount' });
  });
});

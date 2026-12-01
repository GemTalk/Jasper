import { describe, expect, it } from 'vitest';
import {
  AnswerData,
  AnswerStore,
  answerClasses,
  answerSteps,
  answerTable,
  answerText,
  defaultFormat,
  formatMenu,
  needsAssistant,
  TEXT_TABLE_ROWS,
} from '../answerFormats';
import type { MethodSearchResult } from '../../queries/methodSearch';

function method(className: string, selector: string, isMeta = false): MethodSearchResult {
  return { dictName: 'UserGlobals', className, isMeta, selector, category: 'x', environmentId: 0 };
}

const methods: AnswerData = {
  kind: 'methods',
  title: 'Lending',
  methods: [
    method('Library', 'lend:to:'),
    method('Book', 'isOnLoan'),
    method('Library', 'new', true),
  ],
  notes: new Map([['Library>>lend:to:', { text: 'no senders in Library', tip: 'tip' }]]),
};
const trail: AnswerData = {
  kind: 'trail',
  title: 'How lending works',
  steps: [
    { method: method('Library', 'lend:to:'), note: 'checks the book is in' },
    { method: method('Book', 'isOnLoan'), note: 'asks the book', depth: 1 },
  ],
};

describe('the formats an answer is offered in', () => {
  it('shows each kind of answer first in the format that fits it best', () => {
    const classes: AnswerData = { kind: 'classes', title: 'C', classes: [] };

    const firsts = [methods, trail, classes, { ...classes, methods: [] }].map(defaultFormat);

    expect(firsts).toEqual(['list', 'trail', 'list', 'byClass']);
  });

  it('offers every format for every kind of answer, between its buttons and More…', () => {
    const menu = formatMenu();

    const counts = Object.values(menu).map((m) => m.suggested.length + m.more.length);

    expect(new Set(counts)).toEqual(new Set([6]));
    expect(menu.methods.more.map((f) => f.label)).toEqual(['Steps', 'Table']);
  });
});

describe('an answer shown another way', () => {
  it('groups methods under the classes they are in, in the order first met', () => {
    const classes = answerClasses(methods);

    expect(classes.map((c) => c.className)).toEqual(['Library', 'Book']);
  });

  it('turns a list into steps, keeping each method’s note', () => {
    const steps = answerSteps(methods);

    expect(steps.map((s) => s.note)).toEqual(['no senders in Library', '', '']);
  });

  it('writes a trail out with its notes, each method a link, a sent method indented', () => {
    const text = answerText(trail);

    expect(text).toBe(
      '**How lending works**\n\n' +
        '1. `Library>>lend:to:` — checks the book is in\n' +
        '   2. `Book>>isOnLoan` — asks the book',
    );
  });

  it('writes class-side methods as the chat links them', () => {
    const text = answerText(methods);

    expect(text).toContain('3. `Library class>>new`');
  });
});

describe('the answers kept for Show Answer As', () => {
  it('finds the newest answer with a title', () => {
    const store = new AnswerStore();
    store.remember(methods);
    store.remember({ ...trail, title: 'Lending' });

    const found = store.get('Lending');

    expect(found?.kind).toBe('trail');
  });

  it('forgets the oldest answers past its limit', () => {
    const store = new AnswerStore(2);

    for (const title of ['a', 'b', 'c']) store.remember({ ...methods, title });

    expect(['a', 'b', 'c'].map((t) => store.get(t) !== undefined)).toEqual([false, true, true]);
  });
});

describe('a hierarchy the assistant showed', () => {
  const g = (className: string) => ({ dictIndex: 2, dictName: 'Globals', className });
  const hierarchy: AnswerData = {
    kind: 'classes',
    title: 'Hierarchy of Dictionary',
    classes: [g('Dictionary')],
    chains: [[g('Object'), g('Collection'), g('Dictionary')]],
  };

  it('shows first as a hierarchy', () => {
    expect(defaultFormat(hierarchy)).toBe('hierarchy');
  });

  it('writes out as an indented tree from Object, the classes asked about in bold', () => {
    const text = answerText(hierarchy);

    expect(text).toContain('- Object\n   - Collection\n      - **Dictionary**');
  });
});

describe('a table', () => {
  const sizes: AnswerData = {
    kind: 'table',
    title: 'Method sizes',
    columns: ['Method', 'Bytes'],
    rows: [
      {
        cells: ['Library>>lend:to:', '120'],
        opens: { kind: 'method', method: method('Library', 'lend:to:') },
      },
      { cells: ['a | b', '7'] },
    ],
  };

  it('shows first as a table', () => {
    expect(defaultFormat(sizes)).toBe('table');
  });

  it('is made from a list of methods, a row each, with their notes', () => {
    const { columns, rows } = answerTable(methods);

    expect(columns).toEqual(['Class', 'Selector', 'Category', 'Dictionary', 'Note']);
    expect(rows.map((r) => r.cells[0])).toEqual(['Library', 'Book', 'Library class']);
    expect(rows[0].cells[4]).toBe('no senders in Library');
    expect(rows.every((r) => r.opens?.kind === 'method')).toBe(true);
  });

  it('is made from a hierarchy with each class’s superclass', () => {
    const hierarchy: AnswerData = {
      kind: 'classes',
      title: 'H',
      classes: [{ dictIndex: 1, dictName: 'Globals', className: 'Set' }],
      chains: [
        [
          { dictIndex: 1, dictName: 'Globals', className: 'Collection' },
          { dictIndex: 1, dictName: 'Globals', className: 'Set' },
        ],
      ],
    };

    const { columns, rows } = answerTable(hierarchy);

    expect(columns).toEqual(['Class', 'Dictionary', 'Superclass']);
    expect(rows[0].cells).toEqual(['Set', 'Globals', 'Collection']);
  });

  it('is made from steps, numbered, each with its note', () => {
    expect(answerTable(trail).rows.map((r) => r.cells)).toEqual([
      ['1', 'Library>>lend:to:', 'checks the book is in'],
      ['2', 'Book>>isOnLoan', 'asks the book'],
    ]);
  });

  it('shows as a list from the methods its rows open, and asks the assistant when they open none', () => {
    const opensNothing: AnswerData = { ...sizes, rows: [{ cells: ['x'] }] };

    expect(needsAssistant(sizes, 'list')).toBe(false);
    expect(needsAssistant(sizes, 'trail')).toBe(false);
    expect(needsAssistant(opensNothing, 'list')).toBe(true);
    expect(needsAssistant(opensNothing, 'trail')).toBe(true);
    expect(needsAssistant(opensNothing, 'text')).toBe(false);
  });

  it('writes out as a Markdown table, a bar in a cell kept from ending it', () => {
    expect(answerText(sizes).split('\n')).toEqual([
      '**Method sizes**',
      '',
      '| Method | Bytes |',
      '| --- | --- |',
      '| Library>>lend:to: | 120 |',
      '| a \\| b | 7 |',
    ]);
  });

  it('writes out only so many rows in the chat, and says how many more there are', () => {
    const long: AnswerData = {
      ...sizes,
      rows: Array.from({ length: TEXT_TABLE_ROWS + 5 }, (_, i) => ({ cells: [String(i), ''] })),
    };

    expect(answerText(long)).toMatch(/…and 5 more rows\.$/);
  });
});

import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import {
  answerResults,
  classListResults,
  hierarchyResults,
  tableResults,
  trailResults,
} from '../omniSearchViewProvider';
import type { MethodSearchResult } from '../../queries/methodSearch';
import { methodNoteKey } from '../../assistant/queries/startingPoints';

function method(className: string, selector: string, isMeta = false): MethodSearchResult {
  return { dictName: 'UserGlobals', className, isMeta, selector, category: 'x', environmentId: 0 };
}

const classes = [
  { dictIndex: 1, dictName: 'UserGlobals', className: 'Library' },
  { dictIndex: 1, dictName: 'UserGlobals', className: 'Book' },
];

describe('a list of classes with their methods', () => {
  it('follows each class with its own methods, indented and named by selector', () => {
    const methods = [
      method('Book', 'isOnLoan'),
      method('Library', 'addBook:'),
      method('Library', 'new', true),
    ];

    const rows = classListResults(classes, methods, 7);

    expect(rows.map((r) => [r.label, r.nested ?? false])).toEqual([
      ['Library', false],
      ['addBook:', true],
      ['class new', true],
      ['Book', false],
      ['isOnLoan', true],
    ]);
  });

  it('opens a method row as its method, on its class side', () => {
    const rows = classListResults(classes.slice(0, 1), [method('Library', 'new', true)], 7);

    expect(rows[1].action).toMatchObject({
      kind: 'openMethod',
      sessionId: 7,
      className: 'Library',
      isMeta: true,
      selector: 'new',
    });
  });

  it('does not list a method under a same-named class from another dictionary', () => {
    const elsewhere = { ...method('Library', 'stray'), dictName: 'Published' };

    const rows = classListResults(classes.slice(0, 1), [elsewhere], 7);

    expect(rows.map((r) => r.label)).toEqual(['Library']);
  });

  it('marks a method where reading its class starts, with the reason on hover', () => {
    const notes = new Map([
      [methodNoteKey('Library', false, 'addBook:'), { text: 'no senders in Library', tip: 'why' }],
    ]);

    const rows = classListResults(
      classes.slice(0, 1),
      [method('Library', 'addBook:'), method('Library', 'books')],
      7,
      notes,
    );

    expect(rows.slice(1).map((r) => [r.label, r.description, r.detail])).toEqual([
      ['addBook:', 'no senders in Library', 'why'],
      ['books', undefined, undefined],
    ]);
  });
});

describe('a trail of methods to read', () => {
  it('numbers each step in order, with its note in the row and in its card', () => {
    const steps = [
      { method: method('Library', 'lend:to:'), note: 'checks the book is in' },
      { method: method('Book', 'isOnLoan'), note: 'asks the borrower' },
    ];

    const rows = trailResults(steps, 7);

    expect(rows.map((r) => [r.label, r.description, r.coach])).toEqual([
      ['1. Library>>lend:to:', 'checks the book is in', 'checks the book is in'],
      ['2. Book>>isOnLoan', 'asks the borrower', 'asks the borrower'],
    ]);
    expect(rows[1].action).toMatchObject({
      kind: 'openMethod',
      className: 'Book',
      selector: 'isOnLoan',
    });
  });

  it('numbers the methods a step dives into under it, as an outline, and indents them', () => {
    const steps = [
      { method: method('Library', 'lend:to:'), note: 'a', depth: 0 },
      { method: method('Book', 'isOnLoan'), note: 'b', depth: 1 },
      { method: method('Book', 'borrower'), note: 'c', depth: 2 },
      { method: method('Member', 'canBorrow'), note: 'd', depth: 1 },
      { method: method('Library', 'return:'), note: 'e', depth: 0 },
    ];

    const rows = trailResults(steps, 7);

    expect(rows.map((r) => [r.label, r.depth])).toEqual([
      ['1. Library>>lend:to:', 0],
      ['1.1. Book>>isOnLoan', 1],
      ['1.1.1. Book>>borrower', 2],
      ['1.2. Member>>canBorrow', 1],
      ['2. Library>>return:', 0],
    ]);
  });

  it('never indents a step more than one deeper than the step above it', () => {
    const steps = [
      { method: method('Library', 'lend:to:'), note: 'a', depth: 0 },
      { method: method('Book', 'borrower'), note: 'c', depth: 3 },
    ];

    const rows = trailResults(steps, 7);

    expect(rows.map((r) => [r.label, r.depth])).toEqual([
      ['1. Library>>lend:to:', 0],
      ['1.1. Book>>borrower', 1],
    ]);
  });

  it("marks in each step's source where the steps under it are sent", () => {
    const steps = [
      { method: method('Library', 'lend:to:'), note: 'a', depth: 0 },
      { method: method('Book', 'isOnLoan'), note: 'b', depth: 1 },
      { method: method('Book', 'borrower'), note: 'c', depth: 2 },
      { method: method('Member', 'canBorrow'), note: 'd', depth: 1 },
      { method: method('Library', 'return:'), note: 'e', depth: 0 },
    ];

    const rows = trailResults(steps, 7);

    expect(rows.map((r) => r.highlight)).toEqual([
      'isOnLoan canBorrow',
      'borrower',
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('marks the next step in a trail of main steps only', () => {
    const steps = [
      { method: method('Library', 'lend:to:'), note: 'a' },
      { method: method('Book', 'isOnLoan'), note: 'b' },
    ];

    const rows = trailResults(steps, 7);

    expect(rows.map((r) => r.highlight)).toEqual(['isOnLoan', undefined]);
  });
});

describe('an answer shown in another format', () => {
  const trail = {
    kind: 'trail' as const,
    title: 'How lending works',
    steps: [
      { method: method('Library', 'lend:to:'), note: 'checks the book is in' },
      { method: method('Book', 'isOnLoan'), note: 'asks the book', depth: 1 },
    ],
  };

  it('shows a trail as a plain list, unnumbered, each note after its dictionary', () => {
    const rows = answerResults(trail, 'list', 7);

    expect(rows.map((r) => [r.label, r.coach])).toEqual([
      ['Library>>lend:to:', undefined],
      ['Book>>isOnLoan', undefined],
    ]);
    expect(rows[0].description).toContain('checks the book is in');
  });

  it('shows a trail by class, each step under its class', () => {
    const rows = answerResults(trail, 'byClass', 7);

    expect(rows.map((r) => r.label)).toEqual(['Library', 'lend:to:', 'Book', 'isOnLoan']);
  });

  it('shows a method list as steps, even though it was not one', () => {
    const list = { kind: 'methods' as const, title: 'T', methods: [method('Book', 'isOnLoan')] };

    const rows = answerResults(list, 'trail', 7);

    expect(rows.map((r) => r.label)).toEqual(['1. Book>>isOnLoan']);
  });
});

describe('an answer shown as a hierarchy', () => {
  const entry = (className: string) => ({ dictIndex: 1, dictName: 'UserGlobals', className });

  it('indents each class under its superclass, its own methods one deeper', () => {
    const tree = [
      { entry: entry('Library'), depth: 0, listed: false },
      { entry: entry('Branch'), depth: 1, listed: true },
    ];

    const rows = hierarchyResults(tree, [method('Branch', 'open')], 7);

    expect(rows.map((r) => [r.label, r.depth])).toEqual([
      ['Library', 0],
      ['Branch', 1],
      ['open', 2],
    ]);
  });

  it('says which classes are there only to connect the others', () => {
    const tree = [
      { entry: entry('Library'), depth: 0, listed: false },
      { entry: entry('Branch'), depth: 1, listed: true },
    ];

    const rows = hierarchyResults(tree, [], 7);

    expect(rows.map((r) => r.description)).toEqual([
      'superclass, not in the answer',
      'UserGlobals',
    ]);
  });

  it('draws a hierarchy the assistant showed from Object down', () => {
    const g = (className: string) => ({ dictIndex: 2, dictName: 'Globals', className });
    const shown = {
      kind: 'classes' as const,
      title: 'Hierarchy of Set',
      classes: [g('Set')],
      chains: [[g('Object'), g('Collection'), g('Set')]],
    };

    const rows = answerResults(shown, 'hierarchy', 7);

    expect(rows.map((r) => [r.label, r.depth])).toEqual([
      ['Object', 0],
      ['Collection', 1],
      ['Set', 2],
    ]);
  });

  it('groups by class when the superclasses could not be read', () => {
    const list = { kind: 'methods' as const, title: 'T', methods: [method('Book', 'isOnLoan')] };

    const rows = answerResults(list, 'hierarchy', 7);

    expect(rows.map((r) => r.label)).toEqual(['Book', 'isOnLoan']);
  });
});

describe('a table', () => {
  it('opens the method or class each row stands for, and nothing for a row of plain data', () => {
    const rows = tableResults(
      [
        {
          cells: ['lend:to:', '120'],
          opens: { kind: 'method', method: method('Library', 'lend:to:') },
        },
        { cells: ['Book', '3'], opens: { kind: 'class', entry: classes[1] } },
        { cells: ['gem 4', 'idle'] },
      ],
      7,
    );

    expect(rows.map((r) => r.action.kind)).toEqual(['openMethod', 'openClass', 'none']);
    expect(rows.map((r) => r.label)).toEqual(['lend:to: · 120', 'Book · 3', 'gem 4 · idle']);
    expect(rows[2].cells).toEqual(['gem 4', 'idle']);
  });

  it("opens a row's method at the code it names, when it names some", () => {
    const rows = tableResults(
      [
        {
          cells: ['rebuild'],
          opens: { kind: 'method', method: method('Dictionary', 'rebuild'), focus: 'tally > 3' },
        },
        { cells: ['add:'], opens: { kind: 'method', method: method('Dictionary', 'add:') } },
      ],
      7,
    );

    expect(rows.map((r) => r.focus)).toEqual(['tally > 3', undefined]);
  });

  it('shows a list of methods as a table, a row each', () => {
    const rows = answerResults(
      { kind: 'methods', title: 'M', methods: [method('Library', 'lend:to:')] },
      'table',
      7,
    );

    expect(rows.map((r) => r.cells)).toEqual([['Library', 'lend:to:', 'x', 'UserGlobals']]);
  });
});

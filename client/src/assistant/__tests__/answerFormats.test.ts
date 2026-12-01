import { describe, expect, it } from 'vitest';
import {
  AnswerData,
  AnswerStore,
  answerClasses,
  answerSteps,
  answerText,
  defaultFormat,
  formatMenu,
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

    expect(new Set(counts)).toEqual(new Set([5]));
    expect(menu.methods.more.map((f) => f.label)).toEqual(['Steps']);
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

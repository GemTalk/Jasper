import { describe, expect, it } from 'vitest';
import {
  AnswerData,
  AnswerStore,
  answerClasses,
  answerSteps,
  answerBars,
  answerChart,
  answerLine,
  answerTimeline,
  answerMethods,
  hotMethods,
  answerTable,
  CHART_SERIES_LIMIT,
  answerText,
  defaultFormat,
  formatMenu,
  needsAssistant,
  showAsContext,
  TEXT_TABLE_ROWS,
  REFERENCE_GRAPH_LIMIT,
  ROOT_PATH_FOLD_AT,
  type CallGraphChart,
  type Chart,
  type SequenceChart,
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

  it('says what every format is good for, in a line', () => {
    const entries = Object.values(formatMenu()).flatMap((m) => [...m.suggested, ...m.more]);

    expect(entries.every((f) => f.use.length > 0 && !f.use.includes('\n'))).toBe(true);
  });

  it('offers every format for every kind of answer, between its buttons and More…', () => {
    const { methodHistory, configuration, testExplorer, ...ordinary } = formatMenu();

    const counts = Object.values(ordinary).map((m) => m.suggested.length + m.more.length);
    const menu = formatMenu();

    expect(new Set(counts)).toEqual(new Set([20]));
    expect(
      [methodHistory, configuration, testExplorer].map((m) => m.suggested.length + m.more.length),
    ).toEqual([21, 21, 21]);
    expect(menu.methods.more.map((f) => f.label)).toEqual([
      'Bar Chart',
      'Call Graph',
      'Class Diagram',
      'Debugger Frames',
      'Flame Graph',
      'Highlights',
      'Inspector',
      'Line Chart',
      'Method Cards',
      'Path to Root',
      'Proposed Changes',
      'Reference Graph',
      'Sequence Diagram',
      'Steps',
      'Table',
      'Timeline',
    ]);
  });
});

describe('the formats under More…', () => {
  it('are listed alphabetically for every kind of answer', () => {
    const labels = Object.values(formatMenu()).map((m) => m.more.map((f) => f.label));

    expect(labels).toEqual(labels.map((l) => [...l].sort((a, b) => a.localeCompare(b))));
  });
});

describe('an answer read from a Jasper panel', () => {
  const history: AnswerData = {
    kind: 'table',
    title: 'History of OrderLine>>total',
    columns: ['Version', 'When', 'By', 'Category', 'Current'],
    rows: [
      { cells: ['2', '2026-12-02T10:11:12', 'Ann', 'accessing', 'yes'] },
      { cells: ['1', '2026-11-30T09:00:00', 'Bo', 'accessing', ''] },
    ],
    panel: {
      kind: 'methodHistory',
      className: 'OrderLine',
      selector: 'total',
      isMeta: false,
      sources: ['total\n  ^ 2', 'total\n  ^ 1'],
    },
  };
  const settings: AnswerData = {
    kind: 'table',
    title: 'Configuration: Cache',
    columns: ['Scope', 'Parameter', 'Value'],
    rows: [{ cells: ['Stone', 'SHR_PAGE_CACHE_SIZE_KB', '75000'] }],
    panel: { kind: 'configuration', filter: 'Cache' },
  };

  it('opens in its panel first, with Text in Chat and Table beside it', () => {
    const menu = formatMenu();

    expect([defaultFormat(history), defaultFormat(settings)]).toEqual([
      'historyPanel',
      'configPanel',
    ]);
    expect(menu.methodHistory.suggested.map((f) => f.label)).toEqual([
      'Method History',
      'Text in Chat',
      'Table',
    ]);
    expect(menu.configuration.suggested.map((f) => f.label)).toEqual([
      'Configuration',
      'Table',
      'Text in Chat',
    ]);
  });

  it('offers a panel only to an answer read from it', () => {
    const offered = Object.values(formatMenu()).flatMap((m) =>
      [...m.suggested, ...m.more].map((f) => f.id),
    );

    expect(offered.filter((f) => f === 'historyPanel')).toHaveLength(1);
    expect(needsAssistant(history, 'historyPanel')).toBe(false);
    expect(needsAssistant(history, 'configPanel')).toBe(true);
    expect(needsAssistant(settings, 'configPanel')).toBe(false);
  });

  it('a test run opens in the Test Explorer first, with Table and Text in Chat beside it', () => {
    const tests: AnswerData = {
      kind: 'table',
      title: 'Order tests',
      columns: ['Test', 'Result', 'Time', 'Message'],
      rows: [{ cells: ['OrderTest>>testTotal', 'failed', '3 ms', 'Assertion failed'] }],
      panel: { kind: 'testExplorer', reveal: { dictName: 'UserGlobals', className: 'OrderTest' } },
    };

    const menu = formatMenu();

    expect(defaultFormat(tests)).toBe('testPanel');
    expect(menu.testExplorer.suggested.map((f) => f.label)).toEqual([
      'Test Explorer',
      'Table',
      'Text in Chat',
    ]);
    expect(needsAssistant(tests, 'testPanel')).toBe(false);
    expect(needsAssistant(settings, 'testPanel')).toBe(true);
    expect(needsAssistant(tests, 'configPanel')).toBe(true);
  });

  it("writes a method's versions into the chat, each with its source", () => {
    const text = answerText(history);

    expect(text).toContain(
      '**Version: 2 · When: 2026-12-02T10:11:12 · By: Ann · Category: accessing · Current: yes**\n' +
        '```smalltalk\ntotal\n  ^ 2\n```',
    );
    expect(text).toContain('```smalltalk\ntotal\n  ^ 1\n```');
  });

  it('writes settings into the chat as a table', () => {
    expect(answerText(settings)).toContain('| Stone | SHR_PAGE_CACHE_SIZE_KB | 75000 |');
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

  it('keeps the prompt each answer answered, for showing it again', () => {
    const store = new AnswerStore();
    store.remember(methods, 'Which methods lend a book?');
    store.remember({ ...trail, title: 'Returning' });

    const prompts = ['Lending', 'Returning'].map((t) => store.promptFor(t));

    expect(prompts).toEqual(['Which methods lend a book?', undefined]);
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

  it('keeps a cell that holds line breaks on its row', () => {
    const printed: AnswerData = {
      ...sizes,
      rows: [{ cells: ['an Order\n  total: 3\r\n  lines: 2', '9'] }],
    };

    expect(answerText(printed).split('\n').at(-1)).toBe('| an Order   total: 3   lines: 2 | 9 |');
  });

  it('writes out only so many rows in the chat, and says how many more there are', () => {
    const long: AnswerData = {
      ...sizes,
      rows: Array.from({ length: TEXT_TABLE_ROWS + 5 }, (_, i) => ({ cells: [String(i), ''] })),
    };

    expect(answerText(long)).toMatch(/…and 5 more rows\.$/);
  });
});

describe('a bar chart', () => {
  it('names the bars by the first column when every column holds numbers', () => {
    const locks: AnswerData = {
      kind: 'table',
      title: 'Locks per session',
      columns: ['Session', 'Locks'],
      rows: [{ cells: ['3', '12'] }, { cells: ['7', '4'] }],
    };

    const chart = answerBars(locks)!;

    expect(chart.labelColumn).toBe('Session');
    expect(chart.series).toEqual(['Locks']);
    expect(chart.rows.map((r) => [r.label, r.values])).toEqual([
      ['3', [12]],
      ['7', [4]],
    ]);
  });

  const sides: AnswerData = {
    kind: 'table',
    title: 'Methods per class',
    columns: ['Class', 'Instance side', 'Class side', 'Total'],
    rows: [{ cells: ['Set', '30', '2', '32'] }, { cells: ['Bag', '1,200', '5', '1,205'] }],
    chart: 'bar',
    subtitle: 'Methods each class defines',
    orientation: 'horizontal',
  };

  it('shows first as a bar chart when the assistant asked for one', () => {
    expect(defaultFormat(sides)).toBe('barChart');
    expect(defaultFormat({ ...sides, chart: undefined })).toBe('table');
  });

  it('stacks each column of numbers in a bar labelled by the first column of text, leaving out the total', () => {
    const chart = answerBars(sides)!;

    expect([chart.labelColumn, chart.series]).toEqual(['Class', ['Instance side', 'Class side']]);
    expect(chart.rows.map((r) => [r.label, r.values])).toEqual([
      ['Set', [30, 2]],
      ['Bag', [1200, 5]],
    ]);
    expect([chart.subtitle, chart.orientation]).toEqual([
      'Methods each class defines',
      'horizontal',
    ]);
  });

  it('knows a column is a total by its numbers, whatever it is called', () => {
    const renamed: AnswerData = {
      ...sides,
      columns: ['Class', 'Instance side', 'Class side', 'All of them'],
    };
    const sumless: AnswerData = {
      ...sides,
      columns: ['Class', 'A', 'B', 'C'],
      rows: [{ cells: ['Set', '1', '2', '4'] }],
    };

    expect(answerBars(renamed)!.series).toEqual(['Instance side', 'Class side']);
    expect(answerBars(sumless)!.series).toEqual(['A', 'B', 'C']);
  });

  it(`adds the series past ${CHART_SERIES_LIMIT} together as Other`, () => {
    const names = Array.from({ length: 10 }, (_, i) => `S${i + 1}`);
    const wide: AnswerData = {
      kind: 'table',
      title: 'W',
      columns: ['Name', ...names],
      rows: [{ cells: ['x', ...names.map((_, i) => String(i + 1))] }],
    };

    const chart = answerBars(wide)!;

    expect(chart.series).toHaveLength(CHART_SERIES_LIMIT);
    expect(chart.series.at(-1)).toBe('Other');
    expect(chart.rows[0].values.at(-1)).toBe(8 + 9 + 10);
  });

  it('counts an answer’s methods by class, a segment for each side, largest first', () => {
    const chart = answerBars(methods)!;

    expect(chart.series).toEqual(['Instance side', 'Class side']);
    expect(chart.rows.map((r) => [r.label, r.values])).toEqual([
      ['Library', [1, 1]],
      ['Book', [1, 0]],
    ]);
    expect(chart.rows[0].opens).toMatchObject({ kind: 'class' });
  });

  it('asks the assistant when there is nothing to count', () => {
    const words: AnswerData = { ...sides, rows: [{ cells: ['Set', 'many', 'lots', 'all'] }] };
    const classesAlone: AnswerData = { kind: 'classes', title: 'C', classes: [] };

    expect(needsAssistant(sides, 'barChart')).toBe(false);
    expect(needsAssistant(words, 'barChart')).toBe(true);
    expect(needsAssistant(classesAlone, 'barChart')).toBe(true);
  });
});

describe('a line chart', () => {
  const timings: AnswerData = {
    kind: 'table',
    title: 'Time to add',
    columns: ['Elements', 'Set', 'Bag'],
    rows: [
      { cells: ['10,000', '12', '7'] },
      { cells: ['1,000', '1', ''] },
      { cells: ['5,000', '6', '3'] },
    ],
    chart: 'line',
  };

  it('shows first as a line chart when the assistant asked for one', () => {
    expect(defaultFormat(timings)).toBe('lineChart');
  });

  it('draws a line for each column of numbers across the first column, in order of its numbers', () => {
    const chart = answerLine(timings)!;

    expect([chart.xColumn, chart.xKind, chart.series]).toEqual([
      'Elements',
      'number',
      ['Set', 'Bag'],
    ]);
    expect(chart.rows.map((r) => [r.x, r.values])).toEqual([
      [1000, [1, null]],
      [5000, [6, 3]],
      [10000, [12, 7]],
    ]);
  });

  it('reads times as a stone prints them, microseconds and all', () => {
    const sampled: AnswerData = {
      ...timings,
      columns: ['Time', 'Sessions'],
      rows: [
        { cells: ['2026-12-01T15:10:01.000123-08:00', '4'] },
        { cells: ['2026-12-01T15:10:00.000123-08:00', '3'] },
      ],
    };

    const chart = answerLine(sampled)!;

    expect(chart.xKind).toBe('time');
    expect(chart.rows.map((r) => r.values[0])).toEqual([3, 4]);
    expect(chart.rows[1].x! - chart.rows[0].x!).toBe(1000);
  });

  it('keeps labels on the x axis in the order given', () => {
    const steps: AnswerData = {
      ...timings,
      rows: [
        { cells: ['small', '1', '1'] },
        { cells: ['large', '9', '5'] },
        { cells: ['medium', '4', '2'] },
      ],
    };

    const chart = answerLine(steps)!;

    expect([chart.xKind, chart.rows.map((r) => r.label)]).toEqual([
      'label',
      ['small', 'large', 'medium'],
    ]);
  });

  it('asks the assistant for anything but a table of numbers', () => {
    const words: AnswerData = { ...timings, rows: [{ cells: ['x', 'many', 'few'] }] };

    expect(needsAssistant(timings, 'lineChart')).toBe(false);
    expect(needsAssistant(words, 'lineChart')).toBe(true);
    expect(needsAssistant(methods, 'lineChart')).toBe(true);
  });
});

describe('a profile', () => {
  const node = (
    depth: number,
    total: number,
    self: number,
    className: string,
    selector: string,
  ) => ({
    depth,
    total,
    self,
    className,
    isMeta: false,
    selector,
    block: false,
    receiver: '',
    method: {
      dictName: 'Globals',
      className,
      isMeta: false,
      selector,
      category: 'x',
      environmentId: 0,
    },
  });
  const profile: AnswerData = {
    kind: 'profile',
    title: 'Filling a Set',
    samples: 100,
    ms: 50,
    nodes: [
      { ...node(0, 100, 10, '', ''), method: undefined },
      node(1, 60, 20, 'Set', 'add:'),
      node(2, 40, 15, 'Set', 'rehash'),
      node(3, 25, 25, 'Set', 'add:'),
      node(1, 30, 30, 'SmallInteger', 'printString'),
    ],
  };

  it('shows first as a flame graph, and only a profile can be one', () => {
    expect(defaultFormat(profile)).toBe('flameGraph');
    expect(needsAssistant(profile, 'flameGraph')).toBe(false);
    expect(needsAssistant(methods, 'flameGraph')).toBe(true);
  });

  it('adds up each method’s own time on every path, counting a recursive call once in its total', () => {
    const add = hotMethods(profile).find((h) => h.name === 'Set>>add:')!;

    expect([add.self, add.total]).toEqual([45, 60]);
    expect(hotMethods(profile)[0].name).toBe('Set>>add:');
  });

  it('lists its methods busiest first, each with its share of the time as a note', () => {
    const { methods: found, notes } = answerMethods(profile);

    expect(found.map((m) => m.selector)).toEqual(['add:', 'printString', 'rehash']);
    expect(notes?.get('Set>>add:')?.text).toBe('45.0% self, 60.0% total');
  });

  it('is a table of methods with their shares, each opening its method', () => {
    const { columns, rows } = answerTable(profile);

    expect(columns).toEqual(['Method', 'Self %', 'Total %']);
    expect(rows[0].cells).toEqual(['Set>>add:', '45.0', '60.0']);
    expect(rows[0].opens).toMatchObject({ kind: 'method' });
  });

  it('draws its tree as a flame graph, naming each frame', () => {
    const chart = answerChart(profile, 'flameGraph');

    expect(chart?.type).toBe('flame');
    expect(chart?.type === 'flame' && chart.nodes.map((n) => n.name)).toEqual([
      'the profiled code',
      'Set>>add:',
      'Set>>rehash',
      'Set>>add:',
      'SmallInteger>>printString',
    ]);
  });
});

describe('a timeline', () => {
  const locks: AnswerData = {
    kind: 'table',
    title: 'Who held which lock',
    columns: ['Session', 'Event', 'Start', 'End', 'Object'],
    rows: [
      {
        cells: [
          'Session 4',
          'write lock',
          '2026-12-02T16:20:00.000000-08:00',
          '2026-12-02T16:20:06.500000-08:00',
          'anOrder',
        ],
      },
      {
        cells: [
          'Session 7',
          'waiting',
          '2026-12-02T16:20:02.000000-08:00',
          '2026-12-02T16:20:06.500000-08:00',
          'anOrder',
        ],
      },
      { cells: ['Session 7', 'failed commit', '2026-12-02T16:20:12.400000-08:00', '', ''] },
      {
        cells: [
          'Session 4',
          'waiting',
          '2026-12-02T16:20:08.000000-08:00',
          '2026-12-02T16:20:07.000000-08:00',
          '',
        ],
      },
    ],
    chart: 'timeline',
  };

  it('shows first as a timeline when the assistant asked for one, then as a table', () => {
    expect(defaultFormat(locks)).toBe('timeline');
    expect(formatMenu().timeline.suggested.map((f) => f.id)).toEqual(['timeline', 'table', 'text']);
  });

  it('puts each row in its lane, in the order the lanes first appear, coloured by its kind', () => {
    const chart = answerTimeline(locks)!;

    expect([chart.laneColumn, chart.timeKind, chart.lanes]).toEqual([
      'Session',
      'time',
      ['Session 4', 'Session 7'],
    ]);
    expect(chart.series).toEqual(['write lock', 'waiting', 'failed commit']);
    expect(chart.events.map((e) => [e.lane, e.series])).toEqual([
      [0, 0],
      [1, 1],
      [1, 2],
      [0, 1],
    ]);
  });

  it('spans an event from its start to its end, and keeps its other cells for the tooltip', () => {
    const [lock] = answerTimeline(locks)!.events;

    expect(lock.end! - lock.start).toBe(6500);
    expect(lock.details).toEqual([['Object', 'anOrder']]);
  });

  it('makes a moment of a row with no end, or an end before its start', () => {
    const events = answerTimeline(locks)!.events;

    expect([events[2].end, events[3].end]).toEqual([undefined, undefined]);
  });

  it('makes a moment of a row whose end is its start, not a span of no time', () => {
    const same: AnswerData = {
      kind: 'table',
      title: 'Sessions',
      columns: ['Session', 'User', 'Logged in', 'Last commit'],
      rows: [
        {
          cells: [
            '5',
            'DataCurator',
            '2026-12-01T15:23:19.000000-08:00',
            '2026-12-01T15:23:19.000000-08:00',
          ],
        },
      ],
    };

    expect(answerTimeline(same)!.events[0].end).toBeUndefined();
  });

  it('places plain numbers in the unit their heading names', () => {
    const run: AnswerData = {
      kind: 'table',
      title: 'Phases',
      columns: ['Phase', 'Step', 'Start (ms)', 'End (ms)'],
      rows: [{ cells: ['load', 'read', '0', '1,200'] }],
    };

    const chart = answerTimeline(run)!;

    expect([chart.timeKind, chart.unit, chart.events[0].end]).toEqual(['number', 'ms', 1200]);
  });

  it('finds the times in any table, with its first other columns as lane and label', () => {
    const sessions: AnswerData = {
      kind: 'table',
      title: 'Sessions',
      columns: ['Login', 'User', 'Last commit', 'Host'],
      rows: [
        {
          cells: ['2026-12-02T09:00:00-08:00', 'DataCurator', '2026-12-02T10:00:00-08:00', 'thor'],
        },
      ],
    };

    const chart = answerTimeline(sessions)!;

    expect([
      chart.lanes,
      chart.events[0].label,
      chart.events[0].end! - chart.events[0].start,
    ]).toEqual([['DataCurator'], 'thor', 3600000]);
  });

  it('colours by lane when there are too many kinds of event to tell apart', () => {
    const tests: AnswerData = {
      kind: 'table',
      title: 'Tests',
      columns: ['Class', 'Test', 'Start (ms)', 'End (ms)'],
      rows: Array.from({ length: CHART_SERIES_LIMIT + 1 }, (_, i) => ({
        cells: [i % 2 ? 'SetTest' : 'BagTest', `test${i}`, String(i * 10), String(i * 10 + 5)],
      })),
    };

    const chart = answerTimeline(tests)!;

    expect(chart.series).toEqual(['BagTest', 'SetTest']);
    expect(chart.events[1].series).toBe(1);
  });

  it('is not offered for a table with no times, and asks the assistant instead', () => {
    const counts: AnswerData = {
      kind: 'table',
      title: 'Counts',
      columns: ['Class', 'Instances'],
      rows: [{ cells: ['Set', '12'] }],
    };

    expect(answerTimeline(counts)).toBeUndefined();
    expect(needsAssistant(counts, 'timeline')).toBe(true);
    expect(needsAssistant(locks, 'timeline')).toBe(false);
  });
});

describe('a sequence of steps', () => {
  const story: AnswerData = {
    kind: 'sequence',
    title: 'From an order to its truck',
    startedBy: 'Customer',
    methods: [
      { method: method('Order', 'receive') },
      { method: method('Order', 'check') },
      { method: method('Truck', 'load:') },
      { method: method('Order', 'new', true) },
    ],
    steps: [
      { to: 3, note: 'makes the order', found: true },
      { from: 3, to: 0, found: true },
      { from: 0, to: 1, found: true },
      { from: 0, to: 2, waits: 'until a truck is free', note: 'loads it', found: false },
    ],
  };

  it('opens as a sequence diagram first, then as steps, a table or text', () => {
    expect(formatMenu().sequence.suggested.map((f) => f.id)).toEqual([
      'sequenceDiagram',
      'trail',
      'table',
      'text',
    ]);
    expect(defaultFormat(story)).toBe('sequenceDiagram');
  });

  it('is drawn by Jasper from steps it was given, and asked of the assistant from a trail', () => {
    expect(needsAssistant(story, 'sequenceDiagram')).toBe(false);
    expect(needsAssistant(methods, 'sequenceDiagram')).toBe(true);
    expect(formatMenu().trail.suggested.map((f) => f.id)).toContain('sequenceDiagram');
  });

  it("draws a column per class, a class's two sides in one, after whatever starts it", () => {
    const chart = answerChart(story, 'sequenceDiagram');

    expect(chart?.type).toBe('sequence');
    if (chart?.type !== 'sequence') return;
    expect(chart.lanes).toEqual([
      { name: 'Customer', outside: true },
      { name: 'Order', group: 'UserGlobals' },
      { name: 'Truck', group: 'UserGlobals' },
    ]);
    expect(chart.steps.map((st) => [st.from, st.to, st.selector, st.found])).toEqual([
      [0, 1, 'class new', true],
      [1, 1, 'receive', true],
      [1, 1, 'check', true],
      [1, 2, 'load:', false],
    ]);
    expect(chart.steps[3].waits).toBe('until a truck is free');
  });

  it('puts the classes of one dictionary side by side, in the order the story meets them', () => {
    const inDict = (className: string, selector: string, dictName: string) => ({
      method: { ...method(className, selector), dictName },
    });
    const crossing: AnswerData = {
      kind: 'sequence',
      title: 'Across dictionaries',
      methods: [
        inDict('Order', 'a', 'Freight'),
        inDict('Dictionary', 'at:', 'Globals'),
        inDict('Truck', 'b', 'Freight'),
      ],
      steps: [
        { to: 0, found: true },
        { from: 0, to: 1, found: true },
        { from: 0, to: 2, found: true },
      ],
    };

    const chart = answerChart(crossing, 'sequenceDiagram');

    expect(chart?.type === 'sequence' && chart.lanes.map((l) => [l.name, l.group])).toEqual([
      ['Start', undefined],
      ['Order', 'Freight'],
      ['Truck', 'Freight'],
      ['Dictionary', 'Globals'],
    ]);
    expect(chart?.type === 'sequence' && chart.steps.map((st) => [st.from, st.to])).toEqual([
      [0, 1],
      [1, 3],
      [1, 2],
    ]);
  });

  it('puts the exception classes of a dictionary to the right of its other classes', () => {
    const inDict = (className: string, selector: string, dictName: string) => ({
      method: { ...method(className, selector), dictName },
    });
    const refusing: AnswerData = {
      kind: 'sequence',
      title: 'A refused booking',
      methods: [
        inDict('FreightRoot', 'book:', 'Freight'),
        inDict('CreditLimitExceeded', 'signal', 'Freight'),
        inDict('Customer', 'canBook:', 'Freight'),
        inDict('Error', 'signal:', 'Globals'),
        inDict('Dictionary', 'at:', 'Globals'),
      ],
      steps: [
        { to: 0, found: true },
        { from: 0, to: 1, found: true },
        { from: 0, to: 2, found: true },
        { from: 0, to: 3, found: true },
        { from: 0, to: 4, found: true },
      ],
      exceptions: [
        { className: 'CreditLimitExceeded', dictName: 'Freight' },
        { className: 'Error', dictName: 'Globals' },
      ],
    };

    const chart = answerChart(refusing, 'sequenceDiagram');

    expect(chart?.type === 'sequence' && chart.lanes.map((l) => l.name)).toEqual([
      'Start',
      'FreightRoot',
      'Customer',
      'CreditLimitExceeded',
      'Dictionary',
      'Error',
    ]);
  });

  it('gives classes of the same name in different dictionaries a column each', () => {
    const inDict = (className: string, selector: string, dictName: string) => ({
      method: { ...method(className, selector), dictName },
    });
    const twins: AnswerData = {
      kind: 'sequence',
      title: 'Two of a name',
      methods: [
        inDict('Order', 'a', 'Freight'),
        inDict('Order', 'b', 'Archive'),
        inDict('Order', 'c', 'Freight'),
      ],
      steps: [
        { to: 0, found: true },
        { from: 0, to: 1, found: true },
        { from: 1, to: 2, found: true },
      ],
      exceptions: [{ className: 'Order', dictName: 'Archive' }],
    };

    const chart = answerChart(twins, 'sequenceDiagram');

    expect(chart?.type === 'sequence' && chart.lanes.map((l) => [l.name, l.group])).toEqual([
      ['Start', undefined],
      ['Order', 'Freight'],
      ['Order', 'Archive'],
    ]);
    expect(chart?.type === 'sequence' && chart.steps.map((st) => [st.from, st.to])).toEqual([
      [0, 1],
      [1, 2],
      [2, 1],
    ]);
  });

  it('lists a row per step, in order, each opening the method that runs', () => {
    const { columns, rows } = answerTable(story);

    expect(columns).toEqual(['Step', 'From', 'Runs', 'Note', 'Inside', 'In its code']);
    expect(rows.map((r) => r.cells)).toEqual([
      ['1', 'Customer', 'Order class>>new', 'makes the order', '', ''],
      ['2', 'Order class>>new', 'Order>>receive', '', '', 'Yes'],
      ['3', 'Order>>receive', 'Order>>check', '', '', 'Yes'],
      [
        '4',
        'Order>>receive',
        'Truck>>load:',
        'after waiting until a truck is free; loads it',
        '',
        'Not found',
      ],
    ]);
    expect(rows[3].opens).toEqual({ kind: 'method', method: method('Truck', 'load:') });
  });

  it('opens each step at the lines its note is about', () => {
    const steps = story.kind === 'sequence' ? story.steps : [];
    const focused: AnswerData = {
      ...story,
      steps: steps.map((st, i) => (i === 1 ? { ...st, focus: 'self check' } : st)),
    };

    expect(answerSteps(focused).map((st) => st.focus)).toEqual([
      undefined,
      'self check',
      undefined,
      undefined,
    ]);
  });

  it('reads as the methods that run, in order, as steps', () => {
    expect(answerSteps(story).map((st) => [st.method.selector, st.note])).toEqual([
      ['new', 'makes the order'],
      ['receive', ''],
      ['check', ''],
      ['load:', 'loads it'],
    ]);
  });

  describe('with loops, branches and answers', () => {
    const framed: AnswerData = {
      ...story,
      steps: story.steps.map((st, i) => (i === 2 ? { ...st, answers: 'whether it is valid' } : st)),
      frames: [
        {
          kind: 'alt',
          sections: [
            { condition: 'valid', first: 2, last: 2 },
            { condition: 'else', first: 3, last: 3 },
          ],
        },
        { kind: 'loop', sections: [{ condition: 'each line', first: 1, last: 3 }] },
      ],
    };

    it('says in the table which frames each step is inside, outermost first, and what it answers', () => {
      const { rows } = answerTable(framed);

      expect(rows.map((r) => r.cells[4])).toEqual([
        '',
        'loop [each line]',
        'loop [each line], alt [valid]',
        'loop [each line], alt [else]',
      ]);
      expect(rows[2].cells[3]).toBe('answers whether it is valid');
    });

    it('marks in the text where each frame and branch starts and ends', () => {
      expect(answerText(framed).split('\n').slice(2)).toEqual([
        '1. Customer -> `Order class>>new` — makes the order',
        '   _loop [each line]:_',
        '2. `Order class>>new` -> `Order>>receive`',
        '   _alt [valid]:_',
        '3. `Order>>receive` -> `Order>>check`, answering whether it is valid',
        '   _else:_',
        '   _Then, until a truck is free:_',
        "4. `Order>>receive` -> `Truck>>load:` — loads it (not found in its caller's code)",
        '   _end of alt_',
        '   _end of loop_',
      ]);
    });

    it('draws the frames with the diagram', () => {
      const chart = answerChart(framed, 'sequenceDiagram');

      expect(chart?.type === 'sequence' && chart.frames?.map((f) => f.kind)).toEqual([
        'alt',
        'loop',
      ]);
      expect(chart?.type === 'sequence' && chart.steps[2].answers).toBe('whether it is valid');
    });

    describe('naming the method that holds each loop or choice', () => {
      const held: AnswerData = {
        ...framed,
        frames: [
          {
            kind: 'alt',
            sections: [
              { condition: 'valid', first: 2, last: 2, holder: 0, code: 'self isValid' },
              { condition: 'else', first: 3, last: 3, holder: 0 },
            ],
          },
          { kind: 'loop', sections: [{ condition: 'each line', first: 1, last: 3, holder: 3 }] },
        ],
      };

      it('gives the diagram the method that holds each frame, and the code of its condition', () => {
        const chart = answerChart(held, 'sequenceDiagram');
        const sections = chart?.type === 'sequence' ? chart.frames![0].sections : [];

        expect(sections.map((sec) => [sec.in, sec.code])).toEqual([
          ['Order>>receive', 'self isValid'],
          ['Order>>receive', undefined],
        ]);
      });

      it('says in the text where each frame is', () => {
        const text = answerText(held).split('\n');

        expect(text).toContain('   _loop [each line] in `Order class>>new`:_');
        expect(text).toContain('   _alt [valid] in `Order>>receive`:_');
      });
    });
  });

  it('writes a numbered line per step, with the waits between them', () => {
    expect(answerText(story).split('\n').slice(2)).toEqual([
      '1. Customer -> `Order class>>new` — makes the order',
      '2. `Order class>>new` -> `Order>>receive`',
      '3. `Order>>receive` -> `Order>>check`',
      '   _Then, until a truck is free:_',
      "4. `Order>>receive` -> `Truck>>load:` — loads it (not found in its caller's code)",
    ]);
  });
});

describe('a call graph', () => {
  const graph: AnswerData = {
    kind: 'callGraph',
    title: 'How an order is totalled',
    methods: [
      { method: method('Order', 'total'), note: 'sums the lines' },
      { method: method('OrderLine', 'price') },
      { method: method('Money', '*') },
    ],
    calls: [
      { from: 0, to: 1, note: 'each line', found: true },
      { from: 1, to: 2, found: false },
      { from: 0, to: 2, found: true },
    ],
  };

  it('opens as a graph first, then as steps, a table or text', () => {
    expect(formatMenu().callGraph.suggested.map((f) => f.id)).toEqual([
      'callGraph',
      'trail',
      'table',
      'text',
    ]);
    expect(defaultFormat(graph)).toBe('callGraph');
  });

  it('is drawn by Jasper from a call graph only, and asked of the assistant otherwise', () => {
    expect(needsAssistant(graph, 'callGraph')).toBe(false);
    expect(needsAssistant(methods, 'callGraph')).toBe(true);
    expect(answerChart(methods, 'callGraph')).toBeUndefined();
  });

  it('draws a box per method, named in full, and keeps which calls were not found', () => {
    const chart = answerChart(graph, 'callGraph');

    expect(chart?.type).toBe('callGraph');
    if (chart?.type !== 'callGraph') return;
    expect(chart.nodes.map((n) => [n.name, n.note])).toEqual([
      ['Order>>total', 'sums the lines'],
      ['OrderLine>>price', undefined],
      ['Money>>*', undefined],
    ]);
    expect(chart.calls.map((c) => c.found)).toEqual([true, false, true]);
  });

  it('lists a row per call as a table, saying which calls were not found in the code', () => {
    const { columns, rows } = answerTable(graph);

    expect(columns).toEqual(['Caller', 'Calls', 'Note', 'In its code']);
    expect(rows.map((r) => r.cells)).toEqual([
      ['Order>>total', 'OrderLine>>price', 'each line', 'Yes'],
      ['OrderLine>>price', 'Money>>*', '', 'Not found'],
      ['Order>>total', 'Money>>*', '', 'Yes'],
    ]);
  });

  it('reads as steps from where its chains start, each method once, a callee one deeper', () => {
    expect(answerSteps(graph).map((s) => [s.method.selector, s.depth, s.note])).toEqual([
      ['total', 0, 'sums the lines'],
      ['price', 1, ''],
      ['*', 2, ''],
    ]);
  });

  it('writes the chains as indented lines, a method met again only by name', () => {
    expect(answerText(graph).split('\n').slice(2)).toEqual([
      '- `Order>>total` — sums the lines',
      '   - `OrderLine>>price`',
      "      - `Money>>*` (not found in its caller's code)",
      '   - `Money>>*` (see above)',
    ]);
  });

  it('says a call was not found in the code where its method is met again too', () => {
    const calls = graph.kind === 'callGraph' ? graph.calls : [];

    const text = answerText({
      ...graph,
      calls: calls.map((c) => ({ ...c, found: c.from !== 0 || c.to !== 2 })),
    });

    expect(text).toContain("   - `Money>>*` (see above) (not found in its caller's code)");
  });

  it('offers its methods, with their notes, to the other formats', () => {
    const { methods: found, notes } = answerMethods(graph);

    expect(found.map((m) => m.selector)).toEqual(['total', 'price', '*']);
    expect(notes?.get('Order>>total')?.text).toBe('sums the lines');
  });
});

describe('proposed changes', () => {
  const changes: AnswerData = {
    kind: 'changes',
    sessionId: 1,
    title: 'Fix rounding',
    reason: 'Totals were cut, not rounded.',
    changes: [
      {
        kind: 'method',
        className: 'Order',
        isMeta: false,
        dictName: 'UserGlobals',
        selector: 'total',
        category: 'accessing',
        oldSource: 'total\n\t^x',
        newSource: 'total\n\t^x rounded',
        why: 'rounds',
      },
      {
        kind: 'deleteMethod',
        className: 'Order',
        isMeta: true,
        dictName: 'UserGlobals',
        selector: 'old',
        category: 'deprecated',
        oldSource: 'old',
      },
    ],
  };

  it('open as their tab first, then as a class diagram, table or text, and only Jasper draws the tab', () => {
    expect(formatMenu().changes.suggested.map((f) => f.id)).toEqual([
      'changes',
      'classDiagram',
      'table',
      'text',
    ]);
    expect(needsAssistant(changes, 'changes')).toBe(false);
    expect(needsAssistant(methods, 'changes')).toBe(true);
  });

  it('list a row per change saying what it does, opening each method that is there now', () => {
    const { rows } = answerTable(changes);

    expect(rows.map((r) => r.cells)).toEqual([
      ['Order>>total', 'changed', 'rounds'],
      ['Order class>>old', 'delete', ''],
    ]);
    expect(
      rows.map(
        (r) =>
          r.opens?.kind === 'method' &&
          `${r.opens.method.isMeta ? 'class ' : ''}${r.opens.method.category}/${r.opens.method.selector}`,
      ),
    ).toEqual(['accessing/total', 'class deprecated/old']);
  });

  it('write each change in chat with its new source, after the reason', () => {
    expect(answerText(changes).split('\n').slice(2)).toEqual([
      'Totals were cut, not rounded.',
      '',
      '**changed:** `Order>>total` — rounds',
      '```smalltalk',
      'total',
      '\t^x rounded',
      '```',
      '',
      '**delete:** `Order class>>old`',
      '',
    ]);
  });
});

describe('code highlighted in a method', () => {
  const source =
    'total: items\n\t| sum |\n\tsum := 0.\n\titems do: [:each | sum := sum + each].\n\t^sum';
  const highlights: AnswerData = {
    kind: 'highlights',
    title: 'Where total: adds up',
    sessionId: 1,
    method: method('Order', 'total:'),
    source,
    highlights: [
      { code: 'sum := sum + each', note: 'adds each item', lines: [[4, 4]] },
      { code: '^sum', note: 'never rounded', problem: true, lines: [[5, 5]] },
    ],
  };

  it('shows first as highlights, then offers Text in Chat and Table', () => {
    const offered = formatMenu().highlights.suggested.map((f) => f.label);

    expect(defaultFormat(highlights)).toBe('highlights');
    expect(offered).toEqual(['Highlights', 'Text in Chat', 'Table']);
  });

  it('needs the assistant to show anything else as highlights', () => {
    expect(needsAssistant(highlights, 'highlights')).toBe(false);
    expect(needsAssistant(methods, 'highlights')).toBe(true);
  });

  it('is a table of the lines, code, note and whether each is a problem, each row opening the method', () => {
    const { columns, rows } = answerTable(highlights);

    expect(columns).toEqual(['Lines', 'Code', 'Note', 'Problem']);
    expect(rows.map((r) => r.cells)).toEqual([
      ['line 4', 'sum := sum + each', 'adds each item', ''],
      ['line 5', '^sum', 'never rounded', 'Yes'],
    ]);
    expect(rows.every((r) => r.opens?.kind === 'method')).toBe(true);
  });

  it('is written in the chat as the method, then each highlight with its lines, note and code', () => {
    const text = answerText(highlights);

    expect(text).toContain('In `Order>>total:`:');
    expect(text).toContain('**Highlight, line 4:** adds each item');
    expect(text).toContain('**Problem, line 5:** never rounded');
    expect(text).toContain('```smalltalk\n\titems do: [:each | sum := sum + each].\n```');
  });

  it('quotes each place a highlight is, under its lines, when there are several', () => {
    const twice: AnswerData = {
      ...highlights,
      highlights: [
        {
          code: 'sum',
          note: 'the running total',
          lines: [
            [2, 2],
            [5, 5],
          ],
        },
      ],
    };

    const text = answerText(twice);

    expect(text).toContain('**Highlight, line 2, line 5:** the running total');
    expect(text).toContain('Line 2:\n```smalltalk\n\t| sum |\n```');
    expect(text).toContain('Line 5:\n```smalltalk\n\t^sum\n```');
  });

  it('is about its one method', () => {
    expect(answerMethods(highlights).methods).toEqual([method('Order', 'total:')]);
  });
});

describe('an object the assistant inspected', () => {
  const object: AnswerData = {
    kind: 'object',
    title: 'The Config global',
    sessionId: 1,
    oop: '123',
    className: 'Dictionary',
    printString: 'a Dictionary( #port->8080)',
    slots: [{ label: 'tally', value: '1', className: 'SmallInteger', oop: '1', index: 1 }],
    items: [{ label: '#port', value: '8080', className: 'SmallInteger', oop: '2', index: 0 }],
    itemKind: 'entries',
    itemCount: 1,
  };

  it('shows first in the Inspector, then offers Text in Chat and Table', () => {
    expect(defaultFormat(object)).toBe('inspector');
    expect(formatMenu().object.suggested.map((f) => f.label)).toEqual([
      'Inspector',
      'Text in Chat',
      'Table',
    ]);
  });

  it('needs the assistant to open anything else in the Inspector', () => {
    expect(needsAssistant(object, 'inspector')).toBe(false);
    expect(needsAssistant(methods, 'inspector')).toBe(true);
  });

  it('is a table of its instance variables, then its elements or entries', () => {
    const { columns, rows } = answerTable(object);

    expect(columns).toEqual(['Part', 'Name', 'Value', 'Class']);
    expect(rows.map((r) => r.cells)).toEqual([
      ['Instance variable', 'tally', '1', 'SmallInteger'],
      ['Entry', '#port', '8080', 'SmallInteger'],
    ]);
  });

  it('is written in the chat as its class, how it prints, and what it holds', () => {
    const text = answerText(object);

    expect(text).toContain('A Dictionary, which prints as:\n```\na Dictionary( #port->8080)\n```');
    expect(text).toContain('Instance variables:\n- **tally:** 1 (SmallInteger)');
    expect(text).toContain('Entries, 1:\n- **#port:** 8080 (SmallInteger)');
  });
});

describe('what points at an object', () => {
  const group = (referrerClass: string, count: number, dictName = 'UserGlobals') => ({
    referrerClass,
    referrerClassOop: '1',
    dictName,
    count,
  });
  const references: AnswerData = {
    kind: 'references',
    title: 'What points at Config',
    sessionId: 3,
    target: { oop: '77', className: 'Dictionary', printString: 'a Dictionary' },
    groups: [
      group('Order', 12),
      {
        ...group('Association', 1, 'Globals'),
        soleOop: '9',
        solePrintString: '#Config->a Dictionary',
      },
      group('Config class', 2),
      group('Hidden', 3, ''),
    ],
    scanMillis: 20,
  };
  const graph = () =>
    answerChart(references, 'referenceGraph') as Extract<Chart, { type: 'callGraph' }>;

  it('shows first as a reference graph, then offers Table, Bar Chart and Text in Chat', () => {
    expect(defaultFormat(references)).toBe('referenceGraph');
    expect(formatMenu().references.suggested.map((f) => f.label)).toEqual([
      'Reference Graph',
      'Table',
      'Bar Chart',
      'Text in Chat',
    ]);
    expect(needsAssistant(references, 'referenceGraph')).toBe(false);
    expect(needsAssistant(methods, 'referenceGraph')).toBe(true);
  });

  it('draws a box per class of referrer, in alphabetical order, and one for the object, each class pointing at it', () => {
    const chart = graph();

    expect(chart.nodes.map((n) => n.lines)).toEqual([
      ['Association', '#Config->a Dictionary'],
      ['2 objects', 'Config class'],
      ['3 objects', 'Hidden'],
      ['12 objects', 'Order'],
      ['Dictionary', 'a Dictionary'],
    ]);
    expect(chart.calls).toEqual([0, 1, 2, 3].map((from) => ({ from, to: 4, found: true })));
    expect([chart.edgeWord, chart.counts]).toEqual(['points at', '4 classes point at it']);
  });

  it("opens a referring class from its box, the class itself for a class-side reference, and nothing where the user's dictionaries do not hold it", () => {
    const opens = graph().nodes.map((n) => n.opens);

    expect(opens[3]).toEqual({
      kind: 'class',
      entry: { dictIndex: 0, dictName: 'UserGlobals', className: 'Order' },
    });
    expect(opens[1]).toEqual({
      kind: 'class',
      entry: { dictIndex: 0, dictName: 'UserGlobals', className: 'Config' },
    });
    expect([opens[2], opens[4]]).toEqual([undefined, undefined]);
  });

  it("inspects a box's one object, a class's referring objects, or the object itself, in the scan's session", () => {
    const chart = graph();

    expect(chart.nodes.map((n) => n.inspects)).toEqual([
      { oop: '9' },
      { classOop: '1', targetOop: '77' },
      { classOop: '1', targetOop: '77' },
      { classOop: '1', targetOop: '77' },
      { oop: '77' },
    ]);
    expect(chart.sessionId).toBe(3);
  });

  it('orders the boxes alphabetically, ignoring case, whatever their counts', () => {
    const mixed: AnswerData = {
      ...references,
      groups: [group('Zebra', 9), group('apple', 5), group('Mango', 3), group('banana', 1)],
    };

    const chart = answerChart(mixed, 'referenceGraph') as Extract<Chart, { type: 'callGraph' }>;

    expect(chart.nodes.slice(0, -1).map((n) => n.name)).toEqual([
      'apple',
      'banana',
      'Mango',
      'Zebra',
    ]);
  });

  it("lets each referrer's box inspect its class, and not the object asked about", () => {
    expect(graph().nodes.map((n) => n.inspectsClass?.name)).toEqual([
      'Association',
      'Config class',
      'Hidden',
      'Order',
      undefined,
    ]);
  });

  it('draws only the classes with the most objects when there are too many, and says so', () => {
    const many: AnswerData = {
      ...references,
      // The stone lists the most objects first; here those are the classes last in the alphabet.
      groups: Array.from({ length: REFERENCE_GRAPH_LIMIT + 5 }, (_, i) =>
        group(`C${REFERENCE_GRAPH_LIMIT + 4 - i}`, 100 - i),
      ),
    };

    const chart = answerChart(many, 'referenceGraph') as Extract<Chart, { type: 'callGraph' }>;

    const drawn = chart.nodes.slice(0, -1).map((n) => n.name);
    expect(drawn).toEqual(Array.from({ length: REFERENCE_GRAPH_LIMIT }, (_, i) => `C${i + 5}`));
    expect(chart.counts).toBe(
      `${REFERENCE_GRAPH_LIMIT + 5} classes point at it; the ${REFERENCE_GRAPH_LIMIT} with the most objects shown`,
    );
  });

  it('is a table and a bar chart of every class and its count', () => {
    const { columns, rows } = answerTable(references);

    expect(columns).toEqual(['Class', 'Objects', 'Dictionary', 'The one object']);
    expect(rows[1].cells).toEqual(['Association', '1', 'Globals', '#Config->a Dictionary']);
    expect(answerBars(references)?.rows.map((r) => [r.label, r.values[0]])).toEqual([
      ['Order', 12],
      ['Association', 1],
      ['Config class', 2],
      ['Hidden', 3],
    ]);
  });

  it('is written in the chat as the object, then each class with its count or its one object', () => {
    const text = answerText(references);

    expect(text).toContain('What points at a Dictionary, a Dictionary:');
    expect(text).toContain('- **Order:** 12 objects');
    expect(text).toContain('- **Association:** the one object, #Config->a Dictionary');
  });

  it("lists the referring classes the user's dictionaries hold, for a list or a hierarchy", () => {
    expect(answerClasses(references).map((c) => c.className)).toEqual([
      'Order',
      'Association',
      'Config',
    ]);
  });
});

describe('why an object is alive', () => {
  const step = (className: string, via: string, oop: string) => ({
    oop,
    className,
    via,
    printString: `a ${className}`,
  });
  const path = (steps: ReturnType<typeof step>[]): AnswerData => ({
    kind: 'rootPath',
    title: 'Why Config is alive',
    sessionId: 3,
    steps,
  });
  const short = path([
    step('SymbolDictionary', 'value', '1'),
    step('Association', '[2]', '2'),
    step('Set', '(element)', '3'),
    step('Order', '', '4'),
  ]);
  const long = path(
    ['Root', 'B', 'C', 'D', 'E', 'F', 'Target'].map((c, i) => step(c, i < 6 ? 'x' : '', `${i}`)),
  );
  const graph = (data: AnswerData) =>
    answerChart(data, 'rootPath') as Extract<Chart, { type: 'callGraph' }>;

  it('shows first as a path to a root, then offers Table and Text in Chat', () => {
    expect(defaultFormat(short)).toBe('rootPath');
    expect(formatMenu().rootPath.suggested.map((f) => f.label)).toEqual([
      'Path to Root',
      'Table',
      'Text in Chat',
    ]);
    expect(needsAssistant(short, 'rootPath')).toBe(false);
    expect(needsAssistant(methods, 'rootPath')).toBe(true);
  });

  it('draws a box per step, root first, naming where each holds the next, with an arrow to it', () => {
    const chart = graph(short);

    expect(chart.nodes.map((n) => n.lines)).toEqual([
      ['SymbolDictionary in value', 'a SymbolDictionary'],
      ['Association at [2]', 'a Association'],
      ['Set as an element', 'a Set'],
      ['Order', 'a Order'],
    ]);
    expect(chart.calls).toEqual([0, 1, 2].map((from) => ({ from, to: from + 1, found: true })));
    expect([chart.edgeWord, chart.counts]).toEqual(['holds', '4 steps from a root']);
  });

  it("tips each box with the class it holds and where, rather than an abstract 'next step'", () => {
    const chart = graph(short);

    expect(chart.nodes.map((n) => n.note)).toEqual([
      'The root. Holds Association in value',
      'Holds Set at [2]',
      'Holds Order as an element',
      'The object asked about',
    ]);
  });

  it("inspects each step's object in the scan's session", () => {
    const chart = graph(short);

    expect(chart.nodes.map((n) => n.inspects)).toEqual(
      ['1', '2', '3', '4'].map((oop) => ({ oop })),
    );
    expect(chart.sessionId).toBe(3);
  });

  it('folds the middle of a long path at first, keeping two steps at each end, each named by its class', () => {
    const chart = graph(long);

    expect(chart.foldable).toEqual({ folded: [2, 3, 4] });
    expect(chart.nodes.map((n) => n.foldName)).toEqual(['Root', 'B', 'C', 'D', 'E', 'F', 'Target']);
    expect(chart.counts).toBe('7 steps from a root; click the folded box to show the middle');
  });

  it('folds nothing at first in a path one step shorter than the fold point', () => {
    const steps = Array.from({ length: ROOT_PATH_FOLD_AT - 1 }, (_, i) =>
      step(`C${i}`, 'x', `${i}`),
    );

    expect(graph(path(steps)).foldable).toEqual({ folded: [] });
    expect(graph(path([...steps, step('T', '', '9')])).foldable?.folded).toHaveLength(2);
  });

  it('shows a root as its one box, saying it is a root rather than counting steps', () => {
    const root = path([step('UserProfile', '', '7')]);

    const chart = graph(root);

    expect(chart.counts).toBe('It is itself a root');
    expect(chart.nodes.map((n) => n.note)).toEqual(['The object asked about, itself a root']);
    expect(chart.calls).toEqual([]);
    expect(answerText(root)).toContain('It is itself a root, so nothing needs to hold it:');
  });

  it('is a table and a numbered list of every step, folded or not', () => {
    const { columns, rows } = answerTable(long);
    const text = answerText(short);

    expect(columns).toEqual(['Step', 'Class', 'Holds', 'Prints as']);
    expect(rows).toHaveLength(7);
    expect(answerTable(short).rows.map((r) => r.cells[2])).toEqual([
      'Association in value',
      'Set at [2]',
      'Order as an element',
      '',
    ]);
    expect(text).toContain(
      '1. **SymbolDictionary:** a SymbolDictionary, which holds Association in value',
    );
    expect(text).toContain('3. **Set:** a Set, which holds Order as an element');
    expect(text).toContain('4. **Order:** a Order');
  });
});

describe('frames marked in the Debugger', () => {
  const frames: AnswerData = {
    kind: 'frames',
    title: 'Why the total is nil',
    sessionId: 1,
    stopId: '7',
    frames: [
      { frame: 1, note: 'the error appears here', label: 'Order>>#tax', position: '@2 line 3' },
      { frame: 4, note: 'total was never set', label: 'Executed Code', position: '' },
    ],
  };

  it('show first in the Debugger, then offer Text in Chat and Table', () => {
    const offered = formatMenu().frames.suggested.map((f) => f.label);

    expect(defaultFormat(frames)).toBe('frames');
    expect(offered).toEqual(['Debugger Frames', 'Text in Chat', 'Table']);
  });

  it('are written in the chat and in a table with their numbers and notes', () => {
    expect(answerText(frames)).toContain('- **Frame 4**, Executed Code: total was never set');
    expect(answerTable(frames).rows[0].cells).toEqual([
      '1',
      'Order>>#tax',
      '@2 line 3',
      'the error appears here',
    ]);
  });

  it('need the assistant for any other format, which is told their methods', () => {
    expect(needsAssistant(frames, 'text')).toBe(false);
    expect(needsAssistant(frames, 'list')).toBe(true);
    expect(needsAssistant(methods, 'frames')).toBe(true);
    expect(showAsContext(frames, 'callGraph')).toContain('Order>>#tax, Executed Code');
  });
});

describe('a class diagram', () => {
  const diagram: AnswerData = {
    kind: 'classDiagram',
    title: 'Orders',
    classes: [
      {
        className: 'Order',
        dictName: 'UserGlobals',
        state: 'changed',
        superclassName: 'Object',
        instVars: ['lines', 'number'],
        methods: ['add:', 'rush'],
        isTest: false,
        proposalTitle: 'Rush orders',
      },
      {
        className: 'RushOrder',
        dictName: 'UserGlobals',
        state: 'new',
        superclassName: 'Order',
        instVars: [],
        methods: [],
        isTest: false,
        proposalTitle: 'Rush orders',
      },
      {
        className: 'Line',
        dictName: 'UserGlobals',
        state: 'existing',
        superclassName: 'Object',
        instVars: [],
        methods: [],
        isTest: false,
        note: 'one product',
      },
    ],
    links: [
      { kind: 'holds', from: 0, to: 2, variable: 'lines', many: true },
      { kind: 'uses', from: 0, to: 2, methods: ['add:'] },
      { kind: 'uses', from: 0, to: 1, methods: ['rush'] },
      { kind: 'inherits', from: 1, to: 0 },
    ],
  };
  const chart = () => answerChart(diagram, 'classDiagram') as Extract<Chart, { type: 'callGraph' }>;

  it('draws one line for everything that runs the same way between two classes, saying it all', () => {
    expect(chart().calls.map((c) => c.many)).toEqual([true, undefined]);
    expect(chart().calls.map((c) => [c.from, c.to, c.link, c.says])).toEqual([
      [0, 2, 'holds', ['Order holds many Line in lines', 'Order uses Line in add:']],
      [0, 1, 'inherits', ['Order uses RushOrder in rush', 'RushOrder inherits from Order']],
    ]);
  });

  it('opens a class in the stone, and the changes of one a proposal touches', () => {
    const [order, rush, line] = chart().nodes;

    expect(order.proposal).toEqual({ title: 'Rush orders', className: 'Order' });
    expect(order.opens).toBeDefined();
    expect(rush.opens).toBeUndefined();
    expect([line.proposal, line.opens]).toEqual([
      undefined,
      { kind: 'class', entry: { dictIndex: 0, dictName: 'UserGlobals', className: 'Line' } },
    ]);
  });

  it('says what each variable holds, and how many classes have changes not applied', () => {
    expect(chart().nodes[0].box?.vars).toEqual(['lines: Line (many)', 'number']);
    expect(chart().counts).toBe('3 classes, 2 with changes not applied yet');
  });

  it('reads as a table and as text too', () => {
    expect(answerTable(diagram).rows.map((r) => r.cells)).toContainEqual([
      'Order',
      'holds',
      'Line',
      'lines',
    ]);
    expect(answerText(diagram).split('\n')).toEqual([
      '**Orders**',
      '',
      '- **Order** — changed',
      '   - holds many Line in lines',
      '   - uses Line in add:',
      '   - uses RushOrder in rush',
      '- **RushOrder** — new',
      '   - inherits from Order',
      '- **Line** — one product',
    ]);
  });

  it('is drawn by Jasper from proposed changes, and by the assistant from other answers', () => {
    expect(needsAssistant(diagram, 'classDiagram')).toBe(false);
    expect(needsAssistant(changesOf(), 'classDiagram')).toBe(false);
    expect(needsAssistant(methods, 'classDiagram')).toBe(true);
    expect(showAsContext(methods, 'classDiagram')).toContain('show_class_diagram_in_jasper');
  });

  function changesOf(): AnswerData {
    return { kind: 'changes', title: 'Rush orders', sessionId: 1, changes: [] };
  }

  it('finds the proposals made from one session, oldest first', () => {
    const answers = new AnswerStore();
    answers.remember({ kind: 'changes', title: 'A', sessionId: 1, changes: [] });
    answers.remember({ kind: 'changes', title: 'Other', sessionId: 2, changes: [] });
    answers.remember(diagram);
    answers.remember({ kind: 'changes', title: 'B', sessionId: 1, changes: [] });

    expect(answers.proposals(1).map((p) => p.title)).toEqual(['A', 'B']);
  });
});

describe('a diagram answering where something happens', () => {
  const graph: AnswerData = {
    kind: 'callGraph',
    title: 'Where an order is totalled',
    methods: [
      { method: method('Order', 'total') },
      { method: method('OrderLine', 'price') },
      { method: method('Money', '*') },
    ],
    calls: [
      { from: 0, to: 1, found: true },
      { from: 1, to: 2, found: true },
    ],
    tour: [
      { at: 'OrderLine>>price', note: 'each line works out its price' },
      { at: 'Ghost>>boo', note: 'not drawn' },
      { at: 'Order>>total', note: 'the order adds them up' },
    ],
  };

  it('carries its tour to the call graph, each stop lighting its box, a stop not drawn left out', () => {
    const chart = answerChart(graph, 'callGraph') as CallGraphChart;

    expect(chart.tour).toEqual([
      { at: 'OrderLine>>price', note: 'each line works out its price', lit: [1] },
      { at: 'Order>>total', note: 'the order adds them up', lit: [0] },
    ]);
  });

  describe('a "where" answer drawn as a sequence diagram', () => {
    const story = (answersQuestion?: boolean): AnswerData => ({
      kind: 'sequence',
      title: 'Where an order is loaded',
      methods: [{ method: method('Order', 'receive') }, { method: method('Truck', 'load:') }],
      steps: [
        { to: 0, note: 'an order comes in', found: true },
        { from: 0, to: 1, note: 'the truck takes it', found: true, answersQuestion },
        { from: 0, to: 1, found: true },
      ],
    });

    it('makes every step a stop, so the tour and the list of steps count alike', () => {
      const chart = answerChart(story(true), 'sequenceDiagram') as SequenceChart;

      expect(chart.tour).toEqual([
        { at: 'Order>>receive', note: 'an order comes in', lit: [0] },
        { at: 'Truck>>load:', note: 'the truck takes it', lit: [1], answer: true },
        { at: 'Truck>>load:', note: '', lit: [2] },
      ]);
      expect(chart.tour).toHaveLength(answerSteps(story(true)).length);
    });

    it('opens on the step where it happens', () => {
      expect((answerChart(story(true), 'sequenceDiagram') as SequenceChart).tourStart).toBe(1);
    });

    it('draws a walk-through with no step marked as the answer without a tour', () => {
      const chart = answerChart(story(), 'sequenceDiagram') as SequenceChart;

      expect(chart.tour).toBeUndefined();
      expect(chart.tourStart).toBeUndefined();
    });

    it('marks in Text in Chat the step where it happens', () => {
      const text = answerText(story(true));

      expect(text).toContain(
        '2. `Order>>receive` -> `Truck>>load:` — the truck takes it **(where it happens)**',
      );
      expect(text).not.toContain('stop by stop');
    });
  });

  it('carries its tour to a class diagram, a method lighting its class', () => {
    const diagram: AnswerData = {
      kind: 'classDiagram',
      title: 'Where orders live',
      classes: ['Order', 'OrderRepository'].map((className) => ({
        className,
        dictName: 'UserGlobals',
        state: 'existing' as const,
        superclassName: 'Object',
        instVars: [],
        methods: [],
        isTest: false,
      })),
      links: [],
      tour: [{ at: 'OrderRepository>>store:', note: 'keeps every order' }],
    };

    const chart = answerChart(diagram, 'classDiagram') as CallGraphChart;

    expect(chart.tour).toEqual([
      { at: 'OrderRepository>>store:', note: 'keeps every order', lit: [1] },
    ]);
  });

  it('draws no tour when it has none', () => {
    const { tour: _tour, ...untoured } = graph;

    expect((answerChart(untoured, 'callGraph') as CallGraphChart).tour).toBeUndefined();
  });

  it('lists the stops drawn in order, with their notes, before the diagram, in Text in Chat', () => {
    const text = answerText(graph);

    expect(text).toContain(
      [
        'Where it happens, stop by stop:',
        '',
        '1. `OrderLine>>price` — each line works out its price',
        '2. `Order>>total` — the order adds them up',
        '',
        'The whole diagram:',
      ].join('\n'),
    );
    expect(text.indexOf('stop by stop')).toBeLessThan(text.indexOf('- `Order>>total`'));
  });
});

describe('a call graph or class diagram coloured by what the stone says', () => {
  const graph: AnswerData = {
    kind: 'callGraph',
    title: 'How an order is totalled',
    methods: [
      { method: method('Order', 'total') },
      { method: method('OrderLine', 'price') },
      { method: method('Money', '*') },
    ],
    calls: [
      { from: 0, to: 1, found: true },
      { from: 1, to: 2, found: true },
    ],
    colourBy: 'changes',
    measures: {
      'Order>>total': { lines: 12, senders: 3, versions: 2 },
      'OrderLine>>price': { lines: 4, senders: 0, versions: 7 },
      'Money>>*': { lines: 3, senders: 40, versions: 1 },
    },
  };
  const classes = (over: object = {}): AnswerData => ({
    kind: 'classDiagram',
    title: 'Orders',
    classes: [
      {
        className: 'Order',
        dictName: 'UserGlobals',
        state: 'existing',
        superclassName: 'Object',
        instVars: [],
        methods: ['total', 'class example'],
        isTest: false,
      },
      {
        className: 'RushOrder',
        dictName: 'UserGlobals',
        state: 'new',
        superclassName: 'Order',
        instVars: [],
        methods: ['rush'],
        isTest: false,
      },
    ],
    links: [],
    ...over,
  });
  const graphChart = (data: AnswerData, format: 'callGraph' | 'classDiagram') =>
    answerChart(data, format) as Extract<Chart, { type: 'callGraph' }>;

  it("ties each box to the methods in the stone its colour comes from, not a class's yet to be made", () => {
    const drawn = graphChart(classes(), 'classDiagram');

    expect(drawn.nodes[0].measured).toEqual([
      { className: 'Order', dictName: 'UserGlobals', isMeta: false, selector: 'total' },
      { className: 'Order', dictName: 'UserGlobals', isMeta: true, selector: 'example' },
    ]);
    expect(drawn.nodes[1].measured).toBeUndefined();
    expect(graphChart(graph, 'callGraph').nodes[1].measured).toEqual([
      { className: 'OrderLine', dictName: 'UserGlobals', isMeta: false, selector: 'price' },
    ]);
  });

  it('opens coloured as asked, with what was read', () => {
    const drawn = graphChart(graph, 'callGraph');

    expect(drawn.colourBy).toBe('changes');
    expect(drawn.measures?.['Money>>*']).toEqual({ lines: 3, senders: 40, versions: 1 });
    expect(graphChart(classes(), 'classDiagram').colourBy).toBeUndefined();
  });

  it('lists in words the methods changed most, those never changed left out', () => {
    expect(answerText(graph)).toContain(
      [
        'Coloured by times changed:',
        '- `OrderLine>>price`: 7 versions',
        '- `Order>>total`: 2 versions',
        '- `Money>>*`: not changed since it was first recorded',
      ].join('\n'),
    );
  });

  it('lists only the methods with no senders when coloured by that', () => {
    const unsent = { ...graph, colourBy: 'unsent' as const };

    expect(answerText(unsent)).toContain(
      ['Coloured by no senders:', '- `OrderLine>>price`: no senders found'].join('\n'),
    );
    expect(answerText(unsent)).not.toContain('Order>>total`: ');
  });

  it('says so when every method has a sender', () => {
    const data = classes({
      colourBy: 'unsent',
      measures: { 'Order>>total': { lines: 2, senders: 1 } },
    });

    expect(answerText(data)).toContain('Coloured by no senders:\n- every method has a sender');
  });

  it('writes nothing about colouring for a graph not coloured', () => {
    expect(answerText(classes())).not.toContain('Coloured by');
  });

  it('keeps the session a graph was read from, for a colouring picked later', () => {
    expect(graphChart({ ...graph, sessionId: 4 }, 'callGraph').sessionId).toBe(4);
    expect(graphChart(classes({ sessionId: 4 }), 'classDiagram').sessionId).toBe(4);
  });

  it('says nothing was read, not that every method has a sender, when no method was measured', () => {
    const data = classes({ colourBy: 'unsent', measures: {} });

    expect(answerText(data)).toContain('Coloured by no senders:\n- nothing was read');
  });

  it('says the method history could not be read when no method has a count of versions', () => {
    const data = classes({
      colourBy: 'changes',
      measures: { 'Order>>total': { lines: 2, senders: 1 } },
    });

    expect(answerText(data)).toContain(
      'Coloured by times changed:\n- the method history could not be read',
    );
  });

  it('lists at most twenty methods, saying how many more there are', () => {
    const names = Array.from({ length: 25 }, (_, i) => `m${String(i).padStart(2, '0')}`);
    const data = classes({
      classes: [{ ...(classes() as { classes: object[] }).classes[0], methods: names }],
      colourBy: 'length',
      measures: Object.fromEntries(
        names.map((n, i) => [`Order>>${n}`, { lines: 100 - i, senders: 1 }]),
      ),
    });

    const text = answerText(data);

    expect(text).toContain('- `Order>>m19`: 81 lines\n- and 5 more');
    expect(text).not.toContain('Order>>m20`');
  });
});

describe('method cards as an answer', () => {
  const cards: AnswerData = {
    kind: 'cards',
    title: 'Receiving an order',
    sessionId: 7,
    cards: [
      { method: method('Order', 'receive'), source: 'receive', sends: [], note: 'takes it in' },
      { method: method('Order', 'check'), source: 'check', sends: [] },
    ],
    links: [
      { from: 0, to: 1, note: 'checks it first', found: true },
      { from: 1, to: 0, found: false },
    ],
  };

  it('opens as method cards first, which Jasper draws without the Assistant', () => {
    expect(defaultFormat(cards)).toBe('methodCards');
    expect(needsAssistant(cards, 'methodCards')).toBe(false);
    expect(needsAssistant(methods, 'methodCards')).toBe(true);
  });

  it('lists the methods as steps, each with its note', () => {
    expect(answerSteps(cards).map((s) => [s.method.selector, s.note])).toEqual([
      ['receive', 'takes it in'],
      ['check', ''],
    ]);
  });

  it('tables each method with its note and the cards it sends to, each row opening its method', () => {
    const { columns, rows } = answerTable(cards);

    expect(columns).toEqual(['Method', 'Note', 'Sends to']);
    expect(rows.map((r) => r.cells)).toEqual([
      ['Order>>receive', 'takes it in', 'Order>>check'],
      ['Order>>check', '', 'Order>>receive (not found)'],
    ]);
    expect(rows[1].opens).toEqual({ kind: 'method', method: method('Order', 'check') });
  });

  it('writes the methods and the sends between them in the chat', () => {
    expect(answerText(cards)).toContain(
      [
        '1. `Order>>receive` — takes it in',
        '2. `Order>>check`',
        '',
        'The sends between them:',
        '',
        '- `Order>>receive` -> `Order>>check`: checks it first',
        "- `Order>>check` -> `Order>>receive` (not found in its sender's code)",
      ].join('\n'),
    );
  });
});

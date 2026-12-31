import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { ChartPanels } from '../chartPanel';
import { LAST_DIRECTORY_KEY } from '../../fileTransfer/directory';
import { __setWorkspaceFolders } from '../../__mocks__/vscode';
import type { BarChart, Chart, TableRow, TimelineChart } from '../answerFormats';

const chart: BarChart = {
  title: 'Methods per class',
  labelColumn: 'Class',
  series: ['Methods'],
  rows: [
    {
      label: 'Bag',
      values: [3],
      opens: { kind: 'class', entry: { dictIndex: 1, dictName: 'Globals', className: 'Bag' } },
    },
    { label: 'Set', values: [2] },
  ],
};

function lastPanel() {
  const panel = vi.mocked(vscode.window.createWebviewPanel).mock.results.at(-1)!.value;
  const handler = vi.mocked(panel.webview.onDidReceiveMessage).mock.calls[0][0] as (
    m: Record<string, unknown>,
  ) => Promise<void>;
  return { panel, send: handler };
}

describe('the chart tabs', () => {
  let openRow: ReturnType<typeof vi.fn<(row: TableRow) => Promise<void>>>;
  let charts: ChartPanels;
  let openWorkspace: ReturnType<
    typeof vi.fn<(name: string, code: string, prompt?: string) => Promise<void>>
  >;
  let editPrompt: ReturnType<typeof vi.fn<(prompt: string) => void>>;

  beforeEach(() => {
    vi.clearAllMocks();
    openRow = vi.fn(async () => {});
    openWorkspace = vi.fn(async () => {});
    editPrompt = vi.fn();
    charts = new ChartPanels({ openRow, openWorkspace, editPrompt });
  });

  it('opens a chart in an editor tab named by its title, and sends it once the page is ready', async () => {
    charts.show(chart, 'DataCurator on gs64stone');
    const { panel, send } = lastPanel();

    await send({ command: 'ready' });

    expect(vscode.window.createWebviewPanel).toHaveBeenCalledWith(
      'jasperChart',
      'Methods per class',
      expect.anything(),
      expect.anything(),
    );
    expect(panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'chart', chart, source: 'DataCurator on gs64stone' }),
    );
  });

  it('tells the page whether the Jasper Assistant is there to ask about a mark', async () => {
    const without = new ChartPanels({ openRow, openWorkspace, editPrompt, canAsk: () => false });

    without.show(chart, 'DataCurator on gs64stone');
    await lastPanel().send({ command: 'ready' });

    expect(lastPanel().panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'chart', canAsk: false }),
    );
  });

  it('sends the prompt the chart answers, and passes it on to the profiled code', async () => {
    const flame: Chart = {
      type: 'flame',
      title: 'Filling a Set',
      samples: 1,
      ms: 1,
      code: 'x',
      nodes: [],
    };
    charts.show(flame, 's', 'How fast is adding to a Set?');

    await lastPanel().send({ command: 'ready' });
    await lastPanel().send({ command: 'openCode' });

    expect(lastPanel().panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: 'How fast is adding to a Set?' }),
    );
    expect(openWorkspace).toHaveBeenCalledWith(
      'Filling a Set',
      'x',
      'How fast is adding to a Set?',
    );
  });

  it('copies the prompt, or hands it to the assistant to change', async () => {
    charts.show(chart, 's', 'How many methods has each class?');

    await lastPanel().send({ command: 'copyPrompt' });
    await lastPanel().send({ command: 'editPrompt' });

    expect(vscode.env.clipboard.writeText).toHaveBeenCalledWith('How many methods has each class?');
    expect(editPrompt).toHaveBeenCalledWith('How many methods has each class?');
  });

  it('redraws the tab already showing a chart of the same title', () => {
    charts.show(chart, 's');

    charts.show({ ...chart, series: ['Other'] }, 's');

    expect(vscode.window.createWebviewPanel).toHaveBeenCalledTimes(1);
    expect(lastPanel().panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ chart: expect.objectContaining({ series: ['Other'] }) }),
    );
  });

  it('opens a tab of its own for a chart of the same title about something else, numbered', () => {
    charts.show(chart, 's', undefined, 'order 1');
    charts.show(chart, 's', undefined, 'order 2');
    charts.show(chart, 's', undefined, 'order 3');

    const titles = vi.mocked(vscode.window.createWebviewPanel).mock.calls.map(([, t]) => t);
    expect(titles).toEqual(['Methods per class', 'Methods per class (2)', 'Methods per class (3)']);
  });

  it('redraws the tab about the same thing, however many share its title', () => {
    charts.show(chart, 's', undefined, 'order 1');
    charts.show(chart, 's', undefined, 'order 2');

    charts.show({ ...chart, series: ['Other'] }, 's', undefined, 'order 2');

    expect(vscode.window.createWebviewPanel).toHaveBeenCalledTimes(2);
    expect(lastPanel().panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ chart: expect.objectContaining({ series: ['Other'] }) }),
    );
  });

  it('reuses a number once the tab that had it is closed', () => {
    charts.show(chart, 's', undefined, 'order 1');
    charts.show(chart, 's', undefined, 'order 2');
    const second = lastPanel().panel;
    vi.mocked(second.onDidDispose).mock.calls[0][0]();

    charts.show(chart, 's', undefined, 'order 3');

    expect(lastPanel().panel.title).toBe('Methods per class (2)');
  });

  it('opens the class a clicked bar stands for', async () => {
    charts.show(chart, 's');

    await lastPanel().send({ command: 'open', index: 0 });
    await lastPanel().send({ command: 'open', index: 1 });

    expect(openRow).toHaveBeenCalledTimes(1);
    expect(openRow.mock.calls[0][0]).toMatchObject({ opens: { kind: 'class' } });
  });

  it('brings an open chart to the front by its title, and says when none is open', () => {
    charts.show(chart, 's');

    expect(charts.reveal('Methods per class')).toBe(true);
    expect(charts.reveal('Something else')).toBe(false);
  });

  it('opens the method a double-clicked frame of a flame graph stands for', async () => {
    const method = {
      dictName: 'Globals',
      className: 'Set',
      isMeta: false,
      selector: 'add:',
      category: 'x',
      environmentId: 0,
    };
    charts.show(
      {
        type: 'flame',
        title: 'Profile',
        samples: 10,
        ms: 5,
        nodes: [
          { depth: 0, total: 10, self: 2, receiver: '', name: 'the profiled code' },
          { depth: 1, total: 8, self: 8, receiver: '', name: 'Set>>add:', method },
        ],
      },
      's',
    );

    await lastPanel().send({ command: 'open', index: 0 });
    await lastPanel().send({ command: 'open', index: 1 });

    expect(openRow).toHaveBeenCalledTimes(1);
    expect(openRow.mock.calls[0][0]).toMatchObject({ opens: { kind: 'method', method } });
  });

  it('opens the profiled code in a Workspace, or copies it', async () => {
    charts.show(
      {
        type: 'flame',
        title: 'Filling a Set',
        samples: 1,
        ms: 1,
        code: 'Set new add: 3',
        nodes: [],
      },
      's',
    );

    await lastPanel().send({ command: 'openCode' });
    await lastPanel().send({ command: 'copyCode' });

    expect(openWorkspace).toHaveBeenCalledWith('Filling a Set', 'Set new add: 3', undefined);
    expect(vscode.env.clipboard.writeText).toHaveBeenCalledWith('Set new add: 3');
  });

  describe('a sequence diagram beside its steps', () => {
    const m = (selector: string) => ({
      dictName: 'UserGlobals',
      className: 'Order',
      isMeta: false,
      selector,
      category: 'x',
      environmentId: 0,
    });
    const story: Chart = {
      type: 'sequence',
      title: 'An order',
      lanes: [{ name: 'Order' }],
      steps: [
        { from: 0, to: 0, name: 'Order>>a', selector: 'a', found: true, method: m('a') },
        { from: 0, to: 0, name: 'Order>>b', selector: 'b', found: true, method: m('b') },
      ],
    };

    it('takes a click on an arrow to its step in the list of steps', async () => {
      const showStep = vi.fn(async () => true);
      charts = new ChartPanels({ openRow, openWorkspace, editPrompt, showStep });
      charts.show(story, 'DataCurator on gs64stone');

      await lastPanel().send({ command: 'open', index: 1 });

      expect(showStep).toHaveBeenCalledWith('An order', 1);
      expect(openRow).not.toHaveBeenCalled();
    });

    it("opens the step's method itself once its list of steps is closed", async () => {
      charts = new ChartPanels({ openRow, openWorkspace, editPrompt, showStep: async () => false });
      charts.show(story, 'DataCurator on gs64stone');

      await lastPanel().send({ command: 'open', index: 1 });

      expect(openRow).toHaveBeenCalledWith({
        cells: [],
        opens: { kind: 'method', method: m('b') },
      });
    });

    it('opens the class a column stands for, in its dictionary, but nothing for what starts the story', async () => {
      charts = new ChartPanels({ openRow, openWorkspace, editPrompt });
      charts.show(
        {
          ...story,
          lanes: [
            { name: 'Seeding', outside: true },
            { name: 'Order', group: 'Freight' },
          ],
        },
        'DataCurator on gs64stone',
      );

      await lastPanel().send({ command: 'openLane', index: 0 });
      await lastPanel().send({ command: 'openLane', index: 1 });

      expect(openRow.mock.calls).toEqual([
        [
          {
            cells: [],
            opens: {
              kind: 'class',
              entry: { dictIndex: 0, dictName: 'Freight', className: 'Order' },
            },
          },
        ],
      ]);
    });

    it('lights the arrow of the step picked in its list, and leaves other charts alone', () => {
      charts.show(chart, 'DataCurator on gs64stone');
      const bars = lastPanel().panel;
      charts.show(story, 'DataCurator on gs64stone');
      const diagram = lastPanel().panel;

      charts.lightStep('An order', 1);
      charts.lightStep('Methods per class', 0);

      expect(diagram.webview.postMessage).toHaveBeenCalledWith({ command: 'lightStep', index: 1 });
      expect(bars.webview.postMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ command: 'lightStep' }),
      );
    });
  });
});

describe('a timeline tab', () => {
  it('opens the class or method a clicked event names', async () => {
    const openRow = vi.fn<(row: TableRow) => Promise<void>>(async () => {});
    const charts = new ChartPanels({
      openRow,
      openWorkspace: vi.fn(async () => {}),
      editPrompt: vi.fn(),
    });
    const opens = {
      kind: 'class' as const,
      entry: { dictIndex: 1, dictName: 'Globals', className: 'Set' },
    };
    charts.show(
      {
        type: 'timeline',
        title: 'Locks',
        laneColumn: 'Session',
        timeKind: 'number',
        unit: 'ms',
        lanes: ['Session 4'],
        series: [],
        events: [
          { lane: 0, label: 'write lock', start: 0, end: 5, series: 0, details: [], opens },
          { lane: 0, label: 'waiting', start: 5, series: 0, details: [] },
        ],
      },
      's',
    );

    await lastPanel().send({ command: 'open', index: 1 });
    await lastPanel().send({ command: 'open', index: 0 });

    expect(openRow).toHaveBeenCalledTimes(1);
    expect(openRow.mock.calls[0][0]).toMatchObject({ opens });
  });
});

describe('the menu on a right-clicked bar, frame or event', () => {
  const method = {
    dictName: 'Globals',
    className: 'Behavior',
    isMeta: false,
    selector: 'compileMethod:dictionaries:category:environmentId:',
    category: 'compiling',
    environmentId: 0,
  };
  const senders: BarChart = {
    title: 'Methods by number of senders',
    labelColumn: 'Selector',
    series: ['Senders'],
    rows: [
      { label: 'compileMethod:dictionaries:…', values: [19], opens: { kind: 'method', method } },
    ],
  };
  let charts: ChartPanels;

  beforeEach(() => {
    vi.clearAllMocks();
    charts = new ChartPanels({ openRow: vi.fn(), openWorkspace: vi.fn(), editPrompt: vi.fn() });
  });

  it('copies a method by its class and whole selector, however the chart shortens it', async () => {
    charts.show(senders, 's');

    await lastPanel().send({ command: 'markMenu', action: 'copy', kind: 'row', index: 0 });

    expect(vscode.env.clipboard.writeText).toHaveBeenCalledWith(
      'Behavior>>compileMethod:dictionaries:category:environmentId:',
    );
  });

  it('opens the chat to ask about it, telling the assistant the chart, its prompt and its numbers', async () => {
    charts.show(senders, 's', 'Which methods change the environment?');

    await lastPanel().send({ command: 'markMenu', action: 'ask', kind: 'row', index: 0 });

    const [command, about] = vi.mocked(vscode.commands.executeCommand).mock.calls[0] as [
      string,
      { label: string; context: string },
    ];
    expect(command).toBe('jasper.askAbout');
    expect(about.label).toBe(
      'Methods by number of senders: Behavior>>compileMethod:dictionaries:category:environmentId:',
    );
    expect(about.context).toContain(
      'made for their prompt "Which methods change the environment?"',
    );
    expect(about.context).toContain('Senders: 19');
  });

  it("copies a timeline lane's or a flame graph frame's name", async () => {
    const timeline: TimelineChart = {
      type: 'timeline',
      title: 'Steps',
      laneColumn: 'Step',
      timeKind: 'number',
      unit: 'ms',
      lanes: ['1 make an Array of 300,000 random integers'],
      series: [],
      events: [{ lane: 0, label: 'step', start: 0, end: 5, series: 0, details: [] }],
    };
    const flame: Chart = {
      type: 'flame',
      title: 'Sorting',
      samples: 4,
      ms: 4,
      nodes: [{ depth: 0, total: 4, self: 1, receiver: '', name: 'SortedCollection>>add:' }],
    };
    charts.show(timeline, 's');
    await lastPanel().send({ command: 'markMenu', action: 'copy', kind: 'lane', index: 0 });
    charts.show(flame, 's');
    await lastPanel().send({ command: 'markMenu', action: 'copy', kind: 'node', index: 0 });

    expect(vi.mocked(vscode.env.clipboard.writeText).mock.calls.map((c) => c[0])).toEqual([
      '1 make an Array of 300,000 random integers',
      'SortedCollection>>add:',
    ]);
  });

  it("inspects a reference graph's box on a click, opens its class from the menu, and tells the assistant what points at what", async () => {
    const entry = { dictIndex: 0, dictName: 'UserGlobals', className: 'Order' };
    const group = { classOop: '5', targetOop: '77' };
    const graph: Chart = {
      type: 'callGraph',
      title: 'What points at Config',
      nodes: [
        {
          name: 'Order',
          lines: ['12 objects', 'Order'],
          opens: { kind: 'class', entry },
          inspects: group,
          inspectsClass: { oop: '5', name: 'Order' },
        },
        {
          name: 'Dictionary: a Dictionary',
          lines: ['Dictionary', 'a Dictionary'],
          inspects: { oop: '77' },
        },
      ],
      calls: [{ from: 0, to: 1, found: true }],
      edgeWord: 'points at',
      sessionId: 3,
    };
    const openRow = vi.fn();
    const inspect = vi.fn(async () => {});
    charts = new ChartPanels({ openRow, openWorkspace: vi.fn(), editPrompt: vi.fn(), inspect });
    charts.show(graph, 's');

    await lastPanel().send({ command: 'open', index: 0 });
    await lastPanel().send({ command: 'open', index: 1 });
    await lastPanel().send({ command: 'markMenu', action: 'openClass', kind: 'node', index: 0 });
    await lastPanel().send({ command: 'markMenu', action: 'inspectClass', kind: 'node', index: 0 });
    await lastPanel().send({ command: 'markMenu', action: 'ask', kind: 'node', index: 1 });

    expect(inspect.mock.calls).toEqual([
      [3, group, 'Order'],
      [3, { oop: '77' }, 'Dictionary: a Dictionary'],
      [3, { oop: '5' }, 'Order'],
    ]);
    expect(openRow.mock.calls).toEqual([[{ cells: [], opens: { kind: 'class', entry } }]]);
    const [, about] = vi.mocked(vscode.commands.executeCommand).mock.calls[0] as [
      string,
      { context: string },
    ];
    expect(about.context).toContain('Order points at it');
  });

  it("shows a proposed class's changes on a click, and tells the assistant how it relates", async () => {
    const openRow = vi.fn();
    const openProposal = vi.fn(async () => {});
    const entry = { dictIndex: 0, dictName: 'UserGlobals', className: 'Line' };
    const graph: Chart = {
      type: 'callGraph',
      classes: true,
      title: 'Orders',
      nodes: [
        {
          name: 'Order',
          box: { vars: [], methods: [], state: 'new' },
          proposal: { title: 'Add orders', className: 'Order' },
        },
        { name: 'Line', opens: { kind: 'class', entry } },
      ],
      calls: [{ from: 0, to: 1, found: true, link: 'uses', says: ['Order uses Line in add:'] }],
    };
    charts = new ChartPanels({
      openRow,
      openWorkspace: vi.fn(),
      editPrompt: vi.fn(),
      openProposal,
    });
    charts.show(graph, 's');

    await lastPanel().send({ command: 'open', index: 0 });
    await lastPanel().send({ command: 'open', index: 1 });
    await lastPanel().send({ command: 'markMenu', action: 'ask', kind: 'node', index: 0 });

    expect(openProposal.mock.calls).toEqual([['Add orders', 'Order']]);
    expect(openRow.mock.calls).toEqual([[{ cells: [], opens: { kind: 'class', entry } }]]);
    const [, about] = vi.mocked(vscode.commands.executeCommand).mock.calls[0] as [
      string,
      { context: string },
    ];
    expect(about.context).toContain('it is new by changes proposed and not applied yet');
    expect(about.context).toContain('Order uses Line in add:');
  });

  it("opens, copies or asks about a call graph's method, telling the assistant its calls", async () => {
    const m = (className: string, selector: string) => ({
      name: `${className}>>${selector}`,
      method: { ...method, className, selector },
    });
    const graph: Chart = {
      type: 'callGraph',
      title: 'How an order is totalled',
      nodes: [
        m('Order', 'total'),
        { ...m('OrderLine', 'price'), note: 'each line' },
        m('Money', '*'),
      ],
      calls: [
        { from: 0, to: 1, found: true },
        { from: 1, to: 2, found: true },
      ],
    };
    const openRow = vi.fn();
    charts = new ChartPanels({ openRow, openWorkspace: vi.fn(), editPrompt: vi.fn() });
    charts.show(graph, 's');

    await lastPanel().send({ command: 'open', index: 1 });
    await lastPanel().send({ command: 'markMenu', action: 'copy', kind: 'node', index: 1 });
    await lastPanel().send({ command: 'markMenu', action: 'ask', kind: 'node', index: 1 });

    expect(openRow).toHaveBeenCalledWith({
      cells: [],
      opens: { kind: 'method', method: graph.nodes[1].method },
    });
    expect(vscode.env.clipboard.writeText).toHaveBeenCalledWith('OrderLine>>price');
    const [, about] = vi.mocked(vscode.commands.executeCommand).mock.calls[0] as [
      string,
      { context: string },
    ];
    expect(about.context).toContain('the note "each line"');
    expect(about.context).toContain('it is called by Order>>total');
    expect(about.context).toContain('it calls Money>>*');
  });
});

describe('colouring a graph by what the stone says', () => {
  const noHost = () => ({ openRow: vi.fn(), openWorkspace: vi.fn(), editPrompt: vi.fn() });

  beforeEach(() => vi.clearAllMocks());

  const graph: Chart = {
    type: 'callGraph',
    title: 'How an order is totalled',
    sessionId: 7,
    nodes: [
      {
        name: 'Order>>total',
        measured: [
          { className: 'Order', dictName: 'UserGlobals', isMeta: false, selector: 'total' },
        ],
      },
      {
        name: 'Invoice>>total',
        measured: [
          { className: 'Invoice', dictName: 'UserGlobals', isMeta: false, selector: 'total' },
        ],
      },
    ],
    calls: [{ from: 0, to: 1, found: true }],
  };
  const measures = { 'Order>>total': { lines: 3, senders: 1 } };
  const sentMeasures = (panel: { webview: { postMessage: unknown } }) =>
    vi
      .mocked(panel.webview.postMessage as (m: unknown) => Promise<boolean>)
      .mock.calls.map(([m]) => m as Record<string, unknown>)
      .filter((m) => m.command === 'measures');

  it('reads the measures of every method in the graph once, however often the tab asks', async () => {
    const measure = vi.fn(async () => measures);
    const panels = new ChartPanels({ ...noHost(), measure });
    panels.show({ ...graph }, 'DataCurator on gs64stone');
    const { panel, send } = lastPanel();

    await send({ command: 'measure' });
    await send({ command: 'measure' });

    expect(measure).toHaveBeenCalledTimes(1);
    expect(vi.mocked(measure).mock.calls[0]).toEqual([
      7,
      [
        { className: 'Order', dictName: 'UserGlobals', isMeta: false, selector: 'total' },
        { className: 'Invoice', dictName: 'UserGlobals', isMeta: false, selector: 'total' },
      ],
    ]);
    expect(sentMeasures(panel)).toEqual([
      { command: 'measures', measures },
      { command: 'measures', measures },
    ]);
  });

  it('tells the tab why the measures could not be read', async () => {
    const measure = vi.fn(async () => {
      throw new Error('the session is busy');
    });
    const panels = new ChartPanels({ ...noHost(), measure });
    panels.show({ ...graph }, 'DataCurator on gs64stone');
    const { panel, send } = lastPanel();

    await send({ command: 'measure' });

    expect(sentMeasures(panel)).toEqual([{ command: 'measures', error: 'the session is busy' }]);
  });

  it('reads the measures from the session the graph was drawn from', async () => {
    const measure = vi.fn(async () => measures);
    const panels = new ChartPanels({ ...noHost(), measure });
    panels.show({ ...graph, sessionId: 3 }, 'DataCurator on gs64stone');
    const { send } = lastPanel();

    await send({ command: 'measure' });

    expect(measure).toHaveBeenCalledWith(3, expect.anything());
  });

  it('reads nothing, and says why, for a graph that names no session', async () => {
    const measure = vi.fn(async () => measures);
    const panels = new ChartPanels({ ...noHost(), measure });
    panels.show({ ...graph, sessionId: undefined }, 'DataCurator on gs64stone');
    const { panel, send } = lastPanel();

    await send({ command: 'measure' });

    expect(measure).not.toHaveBeenCalled();
    expect(sentMeasures(panel)).toEqual([
      { command: 'measures', error: 'there is no session to read them from' },
    ]);
  });

  it('says why, when Jasper has no way to read measures at all', async () => {
    const panels = new ChartPanels(noHost());
    panels.show({ ...graph }, 'DataCurator on gs64stone');
    const { panel, send } = lastPanel();

    await send({ command: 'measure' });

    expect(sentMeasures(panel)).toEqual([
      { command: 'measures', error: 'there is no session to read them from' },
    ]);
  });

  it('drops measures that arrive after the tab was redrawn with another graph', async () => {
    let finish: (m: typeof measures) => void = () => {};
    const measure = vi.fn(() => new Promise<typeof measures>((done) => (finish = done)));
    const panels = new ChartPanels({ ...noHost(), measure });
    panels.show({ ...graph }, 'DataCurator on gs64stone');
    const { panel, send } = lastPanel();

    const reading = send({ command: 'measure' });
    panels.show({ ...graph, nodes: graph.nodes.slice(0, 1) }, 'DataCurator on gs64stone');
    finish(measures);
    await reading;

    expect(sentMeasures(panel)).toEqual([]);
  });
});

describe('stepping through a sequence diagram from its tab', () => {
  const sequence: Chart = {
    type: 'sequence',
    title: 'Where an order is saved',
    lanes: [{ name: 'Order' }, { name: 'OrderStore' }],
    steps: [
      { from: 0, to: 1, name: 'save', found: true },
      { from: 1, to: 1, name: 'write', found: true },
    ],
  } as Chart;

  it('moves the list of steps to the step the tab picked', async () => {
    const showStep = vi.fn(async () => true);
    const panels = new ChartPanels({
      openRow: vi.fn(),
      openWorkspace: vi.fn(),
      editPrompt: vi.fn(),
      showStep,
    });
    panels.show(sequence, 'DataCurator on gs64stone');
    const { send } = lastPanel();

    await send({ command: 'stepPicked', index: 1 });

    expect(showStep).toHaveBeenCalledWith('Where an order is saved', 1);
  });

  it('moves no list for a graph that is not a sequence', async () => {
    const showStep = vi.fn(async () => true);
    const panels = new ChartPanels({
      openRow: vi.fn(),
      openWorkspace: vi.fn(),
      editPrompt: vi.fn(),
      showStep,
    });
    panels.show(
      { type: 'callGraph', title: 'G', nodes: [{ name: 'A>>a' }], calls: [] },
      'DataCurator on gs64stone',
    );
    const { send } = lastPanel();

    await send({ command: 'stepPicked', index: 0 });

    expect(showStep).not.toHaveBeenCalled();
  });
});

describe('saving a chart as a picture', () => {
  const writeFile = vi.fn<(uri: vscode.Uri, bytes: Uint8Array) => Promise<void>>();
  const store = {
    get: vi.fn(),
    update: vi.fn().mockResolvedValue(undefined),
    keys: vi.fn(),
  } as unknown as vscode.Memento;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(store.get).mockReturnValue(undefined);
    writeFile.mockReset().mockResolvedValue(undefined);
    (vscode.workspace as unknown as { fs: unknown }).fs = { writeFile };
    __setWorkspaceFolders(['/work/project']);
  });

  async function saveAs(format: 'svg' | 'png'): Promise<void> {
    const charts = new ChartPanels({
      openRow: vi.fn(),
      openWorkspace: vi.fn(),
      editPrompt: vi.fn(),
      store,
    });
    charts.show(chart, 'DataCurator on gs64stone');
    await lastPanel().send({ command: 'save', format, data: 'PHN2Zy8+' });
    // The panel fires its handler without awaiting it.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  function suggested(): string {
    const [options] = vi.mocked(vscode.window.showSaveDialog).mock.calls[0];
    return options!.defaultUri!.fsPath;
  }

  // As VS Code spells it: a Windows drive letter in lower case.
  function asUri(file: string): string {
    return vscode.Uri.file(file).fsPath;
  }

  it('suggests the workspace folder, never the root of the disk', async () => {
    await saveAs('svg');

    expect(suggested()).toBe(asUri(path.join('/work/project', 'Methods per class.svg')));
  });

  it('suggests the home folder when no folder is open', async () => {
    __setWorkspaceFolders(undefined);
    await saveAs('png');

    expect(suggested()).toBe(asUri(path.join(os.homedir(), 'Methods per class.png')));
  });

  it('suggests the folder the last chart, file-in or file-out used', async () => {
    const last = os.tmpdir();
    vi.mocked(store.get).mockImplementation((key: string) =>
      key === LAST_DIRECTORY_KEY ? last : undefined,
    );

    await saveAs('svg');

    expect(suggested()).toBe(asUri(path.join(last, 'Methods per class.svg')));
  });

  // A real read-only folder: Windows ignores a folder's read-only bit, and root writes anywhere.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'still suggests a remembered folder it cannot write to, such as one a file was only read from',
    async () => {
      const readOnly = fs.mkdtempSync(path.join(os.tmpdir(), 'chart-read-only-'));
      fs.chmodSync(readOnly, 0o555);
      try {
        vi.mocked(store.get).mockImplementation((key: string) =>
          key === LAST_DIRECTORY_KEY ? readOnly : undefined,
        );

        await saveAs('svg');

        expect(suggested()).toBe(asUri(path.join(readOnly, 'Methods per class.svg')));
      } finally {
        fs.chmodSync(readOnly, 0o755);
        fs.rmdirSync(readOnly);
      }
    },
  );

  it('remembers the folder a chart is saved to, for the next chart, file-in or file-out', async () => {
    vi.mocked(vscode.window.showSaveDialog).mockResolvedValue(
      vscode.Uri.file('/pictures/charts/Methods per class.svg'),
    );

    await saveAs('svg');

    expect(writeFile).toHaveBeenCalled();
    expect(store.update).toHaveBeenCalledWith(
      LAST_DIRECTORY_KEY,
      path.normalize('/pictures/charts'),
    );
  });

  it('writes nothing and remembers nothing when the dialog is cancelled', async () => {
    vi.mocked(vscode.window.showSaveDialog).mockResolvedValue(undefined);

    await saveAs('png');

    expect(writeFile).not.toHaveBeenCalled();
    expect(store.update).not.toHaveBeenCalled();
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it('says why a save failed even when the failure is not an Error', async () => {
    vi.mocked(vscode.window.showSaveDialog).mockResolvedValue(
      vscode.Uri.file('/full/Methods per class.png'),
    );
    writeFile.mockRejectedValue('disk full');

    await saveAs('png');

    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      `Could not save the chart to ${path.normalize('/full/Methods per class.png')}: disk full`,
    );
  });

  it('says where it could not save the chart, and why, and does not remember that folder', async () => {
    vi.mocked(vscode.window.showSaveDialog).mockResolvedValue(
      vscode.Uri.file('/Methods per class.svg'),
    );
    // How VS Code's file system words it on macOS: its message starts with "Error: ".
    writeFile.mockRejectedValue(
      new Error("Error: EROFS: read-only file system, open '/Methods per class.svg'"),
    );

    await saveAs('svg');

    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      `Could not save the chart to ${path.normalize('/Methods per class.svg')}: EROFS: read-only file system, open '/Methods per class.svg'`,
    );
    expect(store.update).not.toHaveBeenCalled();
  });
});

// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { chartHtml } from '../chartPage';
import type { BarChart, Chart, TimelineChart } from '../answerFormats';

interface ChartApi {
  onMessage(event: { data: unknown }): void;
  render(): void;
  state(): {
    orientation: string;
    mode: string;
    sort: string;
    hidden: number[];
    logScale: boolean;
    steps: boolean;
    flameRoot: number;
    flameDown: boolean;
    flameView: string;
    graphDir: string | null;
  };
}
interface ChartGlobal {
  wire(doc: Document, vscode: { postMessage(m: unknown): void }): ChartApi;
  niceTicks(max: number): number[];
}
const chartView = () => (globalThis as unknown as { JasperChartView: ChartGlobal }).JasperChartView;

beforeAll(() => {
  new Function(fs.readFileSync(path.resolve(__dirname, '../chartView.js'), 'utf8'))();
});

let posted: Array<Record<string, unknown>>;
let api: ChartApi;

/** The chart tab's page, as chartPanel.ts serves it, without its inlined script. */
function mount(chart: Chart): void {
  const html = chartHtml();
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('<script'));
  posted = [];
  api = chartView().wire(document, {
    postMessage: (m) => posted.push(m as Record<string, unknown>),
  });
  api.onMessage({
    data: { command: 'chart', chart, source: 'DataCurator on gs64stone', when: 'today' },
  });
}

const methods: BarChart = {
  title: 'Methods per class',
  subtitle: 'Methods each class defines',
  labelColumn: 'Class',
  series: ['Instance side', 'Class side'],
  rows: [
    {
      label: 'Bag',
      values: [40, 10],
      opens: { kind: 'class', entry: { dictIndex: 1, dictName: 'Globals', className: 'Bag' } },
    },
    { label: 'Set', values: [20, 5] },
    { label: 'Array', values: [60, 0] },
  ],
};

const texts = () => [...document.querySelectorAll('#plot svg text')].map((t) => t.textContent);
const legend = () =>
  [...document.querySelectorAll('#plot .legend-item text')].map((t) => t.textContent);
const segments = () => document.querySelectorAll('#plot svg path').length;
const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!;

describe('a bar chart in its own tab', () => {
  beforeEach(() => mount(methods));

  it('names the chart, what it counts and where the numbers came from', () => {
    expect(texts()).toEqual(
      expect.arrayContaining([
        'Methods per class',
        'Methods each class defines',
        'Source: DataCurator on gs64stone',
        'Jasper Assistant · today',
      ]),
    );
  });

  it('stacks a segment for each part of each bar, leaving out a part that is zero', () => {
    expect(segments()).toBe(5);
  });

  it('lists the parts in the legend as they stack, the top one first', () => {
    expect(legend()).toEqual(['Class side', 'Instance side']);
  });

  it('draws upright columns for a few rows, and the bars lying flat from its toggle', () => {
    const upright = api.state().orientation;

    button('[data-orientation="horizontal"]').click();

    expect(upright).toBe('vertical');
    expect(api.state().orientation).toBe('horizontal');
    expect(legend()).toEqual(['Instance side', 'Class side']);
    expect(button('[data-orientation="horizontal"]').getAttribute('aria-pressed')).toBe('true');
  });

  it('hides a part from its legend entry, and shows it again', () => {
    const item = () => document.querySelector<SVGGElement>('.legend-item[data-series="1"]')!;

    item().dispatchEvent(new MouseEvent('click'));
    const hiding = segments();
    item().dispatchEvent(new MouseEvent('click'));

    expect(hiding).toBe(3);
    expect(segments()).toBe(5);
  });

  it('shows a bar’s parts and total on hover', () => {
    document
      .querySelector('#plot rect[data-row="0"]')!
      .dispatchEvent(new MouseEvent('mousemove', { clientX: 10, clientY: 10 }));

    const tip = document.getElementById('tip')!;
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toContain('Bag');
    expect(tip.textContent).toContain('Instance side40');
    expect(tip.textContent).toContain('Total50');
    expect(tip.textContent).toContain('Click to open');
  });

  it('opens what a bar stands for, and nothing for a bar that stands for nothing', () => {
    document.querySelector('#plot rect[data-row="0"]')!.dispatchEvent(new MouseEvent('click'));
    document.querySelector('#plot rect[data-row="1"]')!.dispatchEvent(new MouseEvent('click'));

    expect(posted.filter((m) => m.command === 'open')).toEqual([{ command: 'open', index: 0 }]);
  });

  it('draws each bar as shares of 100% from its toggle', () => {
    button('[data-mode="percent"]').click();

    expect(texts()).toContain('100%');
  });

  it('sorts the bars largest first, or by one part, from its menu', () => {
    const order = () =>
      [...document.querySelectorAll('#plot rect[data-row]')].map((r) => r.getAttribute('data-row'));
    const sort = document.querySelector<HTMLSelectElement>('#sort')!;

    sort.value = 'total';
    sort.dispatchEvent(new Event('change'));
    const largest = order();
    sort.value = 'series:1';
    sort.dispatchEvent(new Event('change'));

    expect(largest).toEqual(['2', '0', '1']);
    expect(order()).toEqual(['0', '1', '2']);
  });

  it('saves the chart as an SVG image holding its title', () => {
    button('#saveSvg').click();

    const save = posted.find((m) => m.command === 'save')!;
    expect(save.format).toBe('svg');
    expect(save.data).toContain('Methods per class');
  });
});

describe('a bar chart of many rows', () => {
  it('lays its bars flat, so every label has room', () => {
    mount({
      ...methods,
      rows: Array.from({ length: 31 }, (_, i) => ({ label: `C${i}`, values: [i, 1] })),
    });

    expect(api.state().orientation).toBe('horizontal');
  });

  it('keeps the layout the assistant asked for', () => {
    mount({ ...methods, orientation: 'horizontal' });

    expect(api.state().orientation).toBe('horizontal');
  });

  it('needs no legend for one series, and offers no stacking for it', () => {
    mount({ ...methods, series: ['Methods'], rows: [{ label: 'Bag', values: [3] }] });

    expect(legend()).toEqual([]);
    expect(document.getElementById('modes')!.hidden).toBe(true);
  });
});

describe('the axis', () => {
  it('ends on a round number at or past the largest bar', () => {
    expect(chartView().niceTicks(1205)).toEqual([0, 250, 500, 750, 1000, 1250]);
    expect(chartView().niceTicks(48)).toEqual([0, 10, 20, 30, 40, 50]);
  });
});

describe('a line chart in its own tab', () => {
  const timings: Chart = {
    type: 'line',
    title: 'Time to add',
    subtitle: 'Milliseconds',
    xColumn: 'Elements',
    xKind: 'number',
    series: ['Set', 'Bag'],
    rows: [
      { label: '1000', x: 1000, values: [1, 2] },
      { label: '5000', x: 5000, values: [6, null] },
      { label: '10000', x: 10000, values: [120, 7] },
    ],
  };
  const lines = () => document.querySelectorAll('#plot .series-line');

  beforeEach(() => mount(timings));

  it('draws a line per series with a marker at each value, and offers no bar controls', () => {
    expect(lines()).toHaveLength(2);
    expect(document.querySelectorAll('#plot circle')).toHaveLength(5);
    expect(document.getElementById('barTools')!.hidden).toBe(true);
    expect(document.getElementById('lineTools')!.hidden).toBe(false);
  });

  it('breaks a line where a value is missing', () => {
    const bag = document.querySelector('#plot .series-line[data-series="1"]')!.getAttribute('d')!;

    expect(bag.match(/M/g)).toHaveLength(2);
  });

  it('names a few lines at their ends, and in a legend in their own order', () => {
    expect(
      [...document.querySelectorAll('#plot .end-label')].map((t) => t.textContent).sort(),
    ).toEqual(['Bag', 'Set']);
    expect(legend()).toEqual(['Set', 'Bag']);
  });

  it('puts the legend under the chart in a narrow tab', () => {
    Object.defineProperty(document.getElementById('plot')!, 'clientWidth', { value: 400 });

    api.render();

    const first = document.querySelector('.legend-item rect')!;
    expect(first.getAttribute('x')).toBe('0');
    expect(document.querySelector('#plot svg')!.getAttribute('width')).toBe('400');
  });

  it('hides a line from its legend entry', () => {
    document.querySelector('.legend-item[data-series="0"]')!.dispatchEvent(new MouseEvent('click'));

    expect(lines()).toHaveLength(1);
  });

  it('spaces the values by powers of ten from Log scale', () => {
    button('#logScale').click();

    expect(api.state().logScale).toBe(true);
    expect(texts()).toEqual(expect.arrayContaining(['1', '10', '100', '1,000']));
  });

  it('names every line’s value at the point nearest the pointer', () => {
    document
      .querySelector('#plot .crosshair')!
      .dispatchEvent(new MouseEvent('mousemove', { clientX: 0, clientY: 10 }));

    const tip = document.getElementById('tip')!;
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toContain('Elements 1,000');
    expect(tip.textContent).toContain('Set1');
    expect(tip.textContent).toContain('Bag2');
  });
});

describe('a count sampled over time', () => {
  const t0 = Date.parse('2026-12-01T15:10:00');
  const sessions: Chart = {
    type: 'line',
    title: 'Sessions',
    xColumn: 'Time',
    xKind: 'time',
    series: ['Sessions'],
    rows: Array.from({ length: 20 }, (_, i) => ({
      label: String(i),
      x: t0 + i * 1000,
      values: [i % 7 === 0 ? 3 : 4],
    })),
  };
  const path = () => document.querySelector('#plot .series-line')!.getAttribute('d')!;

  beforeEach(() => mount(sessions));

  it('steps from one value to the next, as a count does, and draws straight lines from Steps', () => {
    const stepped = path();

    button('#steps').click();

    expect(stepped).toContain('H');
    expect(path()).not.toContain('H');
    expect(api.state().steps).toBe(false);
  });

  it('leaves the markers off a dense line, and marks the value at the pointer', () => {
    const markers = document.querySelectorAll('#plot circle').length;

    document
      .querySelector('#plot .crosshair')!
      .dispatchEvent(new MouseEvent('mousemove', { clientX: 0, clientY: 10 }));

    expect(markers).toBe(0);
    expect(document.querySelectorAll('#plot .focus-dot')).toHaveLength(1);
  });
});

describe('a flame graph', () => {
  const frame = (depth: number, total: number, self: number, name: string, opens = true) => ({
    depth,
    total,
    self,
    receiver: '',
    name,
    ...(opens
      ? {
          method: {
            dictName: 'Globals',
            className: 'Set',
            isMeta: false,
            selector: 'add:',
            category: 'x',
            environmentId: 0,
          },
        }
      : {}),
  });
  const profile: Chart = {
    type: 'flame',
    title: 'Filling a Set',
    samples: 100,
    ms: 50,
    report: 'STATISTICAL SAMPLING RESULTS\n  60   60.00   Set >> add:',
    code: '| s | s := Set new. 1 to: 100 do: [:i | s add: i]',
    nodes: [
      frame(0, 100, 10, 'the profiled code', false),
      frame(1, 60, 20, 'Set>>add:'),
      frame(2, 40, 40, 'Set>>rehash'),
      frame(1, 30, 30, 'SmallInteger>>printString'),
    ],
  };
  const frames = () => [...document.querySelectorAll<SVGGElement>('#plot .frame')];
  const frameNamed = (name: string) =>
    frames().find((f) => f.textContent?.startsWith(name.slice(0, 6)))!;
  const y = (f: SVGGElement) => Number(f.querySelector('rect')!.getAttribute('y'));

  beforeEach(() => mount(profile));

  it('draws a frame per method, each as wide as its share of the samples', () => {
    const widths = frames().map((f) => Number(f.querySelector('rect')!.getAttribute('width')));

    expect(frames()).toHaveLength(4);
    expect(widths[1] / (widths[0] + 2)).toBeCloseTo(0.6, 1);
    expect(document.getElementById('flameTools')!.hidden).toBe(false);
  });

  it('hangs what a method calls under it, and stacks it on top from Bottom up', () => {
    const down = y(frames()[1]) > y(frames()[0]);

    button('[data-grow="up"]').click();

    expect(down).toBe(true);
    expect(y(frames()[1])).toBeLessThan(y(frames()[0]));
  });

  it('zooms into a method on a click, and back out from the path above the graph', () => {
    frameNamed('Set>>add:').dispatchEvent(new MouseEvent('click'));
    const zoomed = frames().length;

    document.querySelector<SVGTextElement>('#plot .crumb')!.dispatchEvent(new MouseEvent('click'));

    expect(zoomed).toBe(2);
    expect(api.state().flameRoot).toBe(0);
    expect(frames()).toHaveLength(4);
  });

  it('puts each frame’s share of the run after its name, when both fit', () => {
    const label = (i: number) => frames()[i].querySelector('text')?.textContent;

    expect(label(0)).toBe('the profiled code  100%');
    expect(label(1)).toBe('Set>>add:  60%');
  });

  it('cuts the share before it cuts a name', () => {
    Object.defineProperty(document.getElementById('plot')!, 'clientWidth', { value: 320 });

    api.render();

    const printString = frames().find((f) => f.textContent?.startsWith('SmallI'))!;
    expect(printString.textContent).not.toContain('%');
  });

  it('opens a method on a double-click, and nothing for the profiled code', () => {
    frames()[0].dispatchEvent(new MouseEvent('dblclick'));
    frames()[1].dispatchEvent(new MouseEvent('dblclick'));

    expect(posted.filter((m) => m.command === 'open')).toEqual([{ command: 'open', index: 1 }]);
  });

  it('gives a method’s share of the whole run, with what it calls and by itself', () => {
    frames()[1].dispatchEvent(new MouseEvent('mousemove', { clientX: 5, clientY: 5 }));

    const tip = document.getElementById('tip')!.textContent;
    expect(tip).toContain('With what it calls60 (60%)');
    expect(tip).toContain('In the method itself20 (20%)');
  });
});

describe('the profiled code', () => {
  const box = () => document.querySelector<HTMLDetailsElement>('#codeBox')!;
  const profile: Chart = {
    type: 'flame',
    title: 'P',
    samples: 10,
    ms: 1,
    code: 'Set new add: 3',
    nodes: [{ depth: 0, total: 10, self: 10, receiver: '', name: 'the profiled code' }],
  };

  beforeEach(() => mount(profile));

  it('shows above the graph, open, ready to open in a Workspace or copy', () => {
    button('#openCode').click();
    button('#copyCode').click();

    expect([box().hidden, box().open]).toEqual([false, true]);
    expect(document.getElementById('codeText')!.textContent).toBe('Set new add: 3');
    expect(posted.map((m) => m.command)).toEqual(expect.arrayContaining(['openCode', 'copyCode']));
  });

  it('stays open when one of its buttons is pressed', () => {
    button('#copyCode').click();

    expect(box().open).toBe(true);
  });

  it('opens again on a double-click of the frame that stands for it', () => {
    box().open = false;

    document.querySelector('#plot .frame')!.dispatchEvent(new MouseEvent('dblclick'));

    expect(box().open).toBe(true);
  });

  it('stays above the report too, and is not there for other charts', () => {
    button('[data-view="report"]').click();
    const beside = box().hidden;

    mount(methods);

    expect(beside).toBe(false);
    expect(box().hidden).toBe(true);
  });
});

describe('a profile’s report', () => {
  const report = () => document.getElementById('report')!;

  it('shows the profiler’s own report in place of the graph, and the graph again', () => {
    mount({
      type: 'flame',
      title: 'P',
      samples: 1,
      ms: 1,
      report: 'STATISTICAL SAMPLING RESULTS',
      nodes: [{ depth: 0, total: 1, self: 1, receiver: '', name: 'the profiled code' }],
    });

    button('[data-view="report"]').click();
    const shown = [report().hidden, document.getElementById('plot')!.hidden, report().textContent];
    const saving = button('#savePng').hidden;
    button('[data-view="graph"]').click();

    expect(shown).toEqual([false, true, 'STATISTICAL SAMPLING RESULTS']);
    expect(saving).toBe(true);
    expect([report().hidden, document.getElementById('plot')!.hidden]).toEqual([true, false]);
  });

  it('starts every new chart on its graph', () => {
    mount({
      type: 'flame',
      title: 'P',
      samples: 1,
      ms: 1,
      nodes: [{ depth: 0, total: 1, self: 1, receiver: '', name: 'the profiled code' }],
    });
    button('[data-view="report"]').click();

    api.onMessage({
      data: {
        command: 'chart',
        chart: { type: 'flame', title: 'Q', samples: 1, ms: 1, nodes: [] },
      },
    });

    expect(api.state().flameView).toBe('graph');
    expect(report().hidden).toBe(true);
  });
});

describe('right-clicking a chart', () => {
  const menu = () => document.getElementById('menu')!;
  const rightClick = (target: Element) => {
    const ev = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 50,
      clientY: 60,
    });
    target.dispatchEvent(ev);
    return ev;
  };
  const label = (name: string) =>
    [...document.querySelectorAll('#plot svg text')].find((t) => t.textContent === name)!;

  beforeEach(() => mount(methods));

  it("offers Jasper's own menu on a bar's label, never the webview's cut, copy and paste", () => {
    const ev = rightClick(label('Set'));

    expect(ev.defaultPrevented).toBe(true);
    expect(menu().hidden).toBe(false);
    expect([...menu().querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Copy name',
      'Ask about this',
    ]);
  });

  it('leaves Ask about this out while the Jasper Assistant is off', () => {
    api.onMessage({ data: { command: 'chart', chart: methods, canAsk: false } });

    rightClick(label('Set'));

    expect([...menu().querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Copy name']);
  });

  it('asks Jasper to copy the name of, or ask about, the bar that was right-clicked', () => {
    rightClick(label('Set'));
    menu().querySelector<HTMLButtonElement>('[data-action="copy"]')!.click();
    rightClick(document.querySelector('#plot [data-row="1"]')!);
    menu().querySelector<HTMLButtonElement>('[data-action="ask"]')!.click();

    const sent = posted.filter((m) => m.command === 'markMenu');
    expect(sent).toEqual([
      { command: 'markMenu', action: 'copy', kind: 'row', index: 1 },
      { command: 'markMenu', action: 'ask', kind: 'row', index: 1 },
    ]);
    expect(menu().hidden).toBe(true);
  });

  it('shows no menu at all away from a bar, and closes on Escape', () => {
    rightClick(label('Set'));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    const closed = menu().hidden;

    const ev = rightClick(label('Methods per class'));

    expect(closed).toBe(true);
    expect(ev.defaultPrevented).toBe(true);
    expect(menu().hidden).toBe(true);
  });

  it('leaves the usual menu on the text of a prompt, to copy part of it', () => {
    api.onMessage({
      data: { command: 'chart', chart: methods, prompt: 'How big are these classes?' },
    });

    const ev = rightClick(document.getElementById('promptText')!);

    expect(ev.defaultPrevented).toBe(false);
  });
});

describe('the assistant prompt behind a chart', () => {
  const box = () => document.getElementById('promptBox')!;
  const button = () => document.getElementById('showPrompt')!;
  const withPrompt = (prompt: string) =>
    api.onMessage({ data: { command: 'chart', chart: methods, prompt } });

  it('keeps the prompt out of sight until its button is pressed, then shows all of it', () => {
    mount(methods);
    const long = 'How big are these classes? '.repeat(20).trim();
    withPrompt(long);
    const before = box().hidden;

    button().click();

    expect(before).toBe(true);
    expect(box().hidden).toBe(false);
    expect(document.getElementById('promptText')!.textContent).toBe(long);
    expect(button().getAttribute('aria-pressed')).toBe('true');
  });

  it('has no prompt button for a chart no prompt asked for', () => {
    mount(methods);

    expect(button().hidden).toBe(true);
  });

  it('asks Jasper to copy the prompt, or to put it in the assistant to change', () => {
    mount(methods);
    withPrompt('How big are these classes?');

    document.getElementById('copyPrompt')!.click();
    document.getElementById('editPrompt')!.click();

    expect(posted.map((m) => m.command)).toEqual(
      expect.arrayContaining(['copyPrompt', 'editPrompt']),
    );
  });

  it('keeps the prompt in a saved SVG', () => {
    mount(methods);
    withPrompt('How big are these classes?');

    document.getElementById('saveSvg')!.click();

    const saved = posted.find((m) => m.command === 'save')!.data as string;
    expect(saved).toContain('<desc>Prompt: How big are these classes?</desc>');
  });
});

describe('a timeline', () => {
  const opensSet = {
    kind: 'class' as const,
    entry: { dictIndex: 1, dictName: 'Globals', className: 'Set' },
  };
  const locks: TimelineChart = {
    type: 'timeline',
    title: 'Who held which lock',
    laneColumn: 'Session',
    timeKind: 'time',
    unit: '',
    lanes: ['Session 4', 'Session 7'],
    series: ['write lock', 'waiting', 'failed commit'],
    events: [
      {
        lane: 0,
        label: 'write lock',
        start: 0,
        end: 6500,
        series: 0,
        details: [['Object', 'Set']],
        opens: opensSet,
      },
      { lane: 0, label: 'waiting', start: 1000, end: 3000, series: 1, details: [] },
      { lane: 1, label: 'waiting', start: 2000, end: 6500, series: 1, details: [] },
      { lane: 1, label: 'write lock', start: 6500, end: 9000, series: 0, details: [] },
      { lane: 1, label: 'failed commit', start: 9500, series: 2, details: [] },
    ],
  };
  const events = () => [...document.querySelectorAll<SVGGElement>('#plot .event')];
  const top = (g: Element) => Number(g.firstElementChild!.getAttribute('y'));

  beforeEach(() => mount(locks));

  it('draws a bar for each span and a diamond for each moment, with a lane name for each lane', () => {
    const svgText = document.querySelector('#plot svg')!.textContent;

    expect(events().map((g) => g.firstElementChild!.tagName)).toEqual([
      'rect',
      'rect',
      'rect',
      'rect',
      'path',
    ]);
    expect(svgText).toContain('Session 4');
    expect(svgText).toContain('Session 7');
  });

  it('gives overlapping events in a lane rows of their own, and keeps touching ones on one row', () => {
    const [lock, wait, otherWait, nextLock] = events();

    expect(top(wait)).toBeGreaterThan(top(lock));
    expect(top(nextLock)).toBe(top(otherWait));
  });

  it('names an event, its times, how long it took and its details on hover', () => {
    events()[0].dispatchEvent(new MouseEvent('mousemove'));

    const tip = document.getElementById('tip')!;
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toMatch(/write lock.*Session 4.*Took6\.5 s.*ObjectSet/s);
  });

  it('opens what a clicked event names, and nothing for one that names nothing', () => {
    events()[0].dispatchEvent(new MouseEvent('click'));
    events()[1].dispatchEvent(new MouseEvent('click'));

    expect(posted.filter((m) => m.command === 'open')).toEqual([{ command: 'open', index: 0 }]);
  });

  it('hides the events of a kind whose legend entry is clicked', () => {
    document
      .querySelector<SVGGElement>('#plot .legend-item[data-series="1"]')!
      .dispatchEvent(new MouseEvent('click'));

    expect(events().map((g) => g.getAttribute('data-event'))).toEqual(['0', '3', '4']);
  });

  it('draws a moment that falls within a span on top of it, not on a row of its own', () => {
    mount({
      ...locks,
      lanes: ['Session 2'],
      events: [
        { lane: 0, label: 'logged in', start: 0, end: 10000, series: 0, details: [] },
        { lane: 0, label: 'last commit', start: 5000, series: 2, details: [] },
      ],
    });
    const [bar, moment] = events();

    const barMiddle = top(bar) + Number(bar.firstElementChild!.getAttribute('height')) / 2;
    const diamondTop = Number(
      /^M[\d.]+,([\d.]+)/.exec(moment.firstElementChild!.getAttribute('d')!)![1],
    );

    expect(diamondTop + 7).toBe(barMiddle);
  });

  it('zooms into a stretch dragged across, and shows it all again from Show all or a double-click', () => {
    const area = () => document.querySelector<SVGRectElement>('#plot .zoom-area')!;
    const showAll = document.getElementById('zoomAll')!;
    const drag = (fromX: number, toX: number) => {
      const y = Number(area().getAttribute('y')) + 10;
      area().dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, clientX: fromX, clientY: y }),
      );
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: toX }));
      document.dispatchEvent(new MouseEvent('mouseup'));
    };
    const x = Number(area().getAttribute('x'));
    const w = Number(area().getAttribute('width'));
    const hiddenAtFirst = showAll.hidden;

    drag(x + w * 0.5, x + w);
    const zoomed = events().map((g) => g.getAttribute('data-event'));
    const showAllWhileZoomed = !showAll.hidden;
    area().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const afterDoubleClick = events().length;
    drag(x + w * 0.75, x + w);
    showAll.click();

    expect(hiddenAtFirst).toBe(true);
    expect(zoomed).toEqual(['0', '2', '3', '4']);
    expect(showAllWhileZoomed).toBe(true);
    expect(afterDoubleClick).toBe(5);
    expect(events()).toHaveLength(5);
    expect(showAll.hidden).toBe(true);
  });

  it('zooms from a drag that starts on a bar, as well as between them', () => {
    const bar = events()[0];
    const area = document.querySelector<SVGRectElement>('#plot .zoom-area')!;
    const y = Number(area.getAttribute('y')) + 30;
    const x = Number(area.getAttribute('x'));

    bar.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: x + 20, clientY: y }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: x + 120 }));
    document.dispatchEvent(new MouseEvent('mouseup'));

    expect(document.getElementById('zoomAll')!.hidden).toBe(false);
  });

  it('dates the ticks of a span of a day or two that are hours apart, so no two read the same', () => {
    const start = Date.parse('2026-12-01T16:00:00');
    mount({
      ...locks,
      lanes: ['Session 5'],
      series: [],
      events: [
        { lane: 0, label: 'logged in', start, end: start + 40 * 3600e3, series: 0, details: [] },
      ],
    });

    const ticks = [...document.querySelectorAll('#plot svg text[text-anchor="middle"]')].map(
      (t) => t.textContent,
    );

    expect(ticks.length).toBeGreaterThan(1);
    expect(ticks.every((t) => /^[A-Z][a-z]{2} \d+ \d\d:\d\d$/.test(t))).toBe(true);
    expect(new Set(ticks).size).toBe(ticks.length);
  });

  it('makes the names column wide enough for its heading, however short the names', () => {
    mount({ ...locks, laneColumn: 'Session', lanes: ['2', '3'] });

    const texts = [...document.querySelectorAll('#plot svg text')].map((t) => t.textContent);

    expect(texts).toContain('Session');
  });

  it('treats a click on the plot as no zoom at all', () => {
    const area = document.querySelector<SVGRectElement>('#plot .zoom-area')!;
    const x = Number(area.getAttribute('x')) + 50;
    const y = Number(area.getAttribute('y')) + 10;

    area.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: x, clientY: y }));
    document.dispatchEvent(new MouseEvent('mouseup'));

    expect(document.getElementById('zoomAll')!.hidden).toBe(true);
    expect(events()).toHaveLength(5);
  });

  it('has none of the bar or line chart controls', () => {
    expect(document.getElementById('barTools')!.hidden).toBe(true);
    expect(document.getElementById('lineTools')!.hidden).toBe(true);
  });
  it('gives every lane its full name on hover, however short its column', () => {
    const titles = [...document.querySelectorAll('#plot svg > text > title')].map(
      (t) => t.textContent,
    );

    expect(titles).toEqual(['Session 4', 'Session 7']);
  });

  it('widens the names column as its edge is dragged, and fits it to the names on double-click', () => {
    const edge = () => document.querySelector<SVGRectElement>('#plot .lane-resize')!;
    const at = () => Number(edge().getAttribute('x'));
    const before = at();

    edge().dispatchEvent(new MouseEvent('mousedown', { clientX: 100 }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 180 }));
    document.dispatchEvent(new MouseEvent('mouseup'));
    const dragged = at();
    edge().dispatchEvent(new MouseEvent('dblclick'));

    expect(dragged).toBe(before + 80);
    expect(at()).toBe(before);
  });

  it('shows how long each step took when every event is the same kind', () => {
    mount({
      ...locks,
      series: [],
      lanes: ['1 build', '2 sort', '3 sum'],
      events: [
        { lane: 0, label: 'step', start: 0, end: 4000, series: 0, details: [] },
        { lane: 1, label: 'step', start: 4000, end: 7500, series: 0, details: [] },
        { lane: 2, label: 'step', start: 7500, end: 7502, series: 0, details: [] },
      ],
    });

    const said = events().map((g) => g.querySelector('text')?.textContent);
    expect(said).toEqual(['4 s', '3.5 s', '2 ms']);
  });

  it('heads the tip with the step it shows when every event is the same kind', () => {
    mount({
      ...locks,
      series: [],
      lanes: ['1 build', '2 sort'],
      events: [
        { lane: 0, label: 'step', start: 0, end: 4000, series: 0, details: [] },
        { lane: 1, label: 'step', start: 4000, end: 7500, series: 0, details: [] },
      ],
    });

    events()[1].dispatchEvent(new MouseEvent('mousemove'));

    expect(document.querySelector('#tip .tip-head')!.textContent).toBe('2 sort');
  });
});

describe('laying out a call graph', () => {
  const layout = (count: number, calls: [number, number][]) =>
    (
      chartView() as unknown as {
        graphLayout(
          n: number,
          c: { from: number; to: number }[],
        ): { layers: number[][]; layer: number[]; back: boolean[]; route: number[][] };
      }
    ).graphLayout(
      count,
      calls.map(([from, to]) => ({ from, to })),
    );

  it('puts each method one layer past the furthest caller that reaches it', () => {
    const l = layout(4, [
      [0, 1],
      [1, 2],
      [0, 2],
      [2, 3],
    ]);

    expect(l.layer.slice(0, 4)).toEqual([0, 1, 2, 3]);
  });

  it('routes a call that skips layers through a waypoint in each layer between', () => {
    const l = layout(3, [
      [0, 1],
      [1, 2],
      [0, 2],
    ]);

    expect(l.route[2]).toHaveLength(3);
    expect(l.route[2][1]).toBeGreaterThanOrEqual(3);
    expect(l.layer[l.route[2][1]]).toBe(1);
  });

  it('draws a call back to a method on the path as looping round, not as a layer', () => {
    const l = layout(3, [
      [0, 1],
      [1, 2],
      [2, 1],
      [2, 2],
    ]);

    expect(l.back).toEqual([false, false, true, true]);
    expect(l.layer.slice(0, 3)).toEqual([0, 1, 2]);
  });

  it('orders a layer by where its callers sit, so arrows do not cross', () => {
    const l = layout(4, [
      [0, 3],
      [1, 2],
    ]);

    expect(l.layers[1]).toEqual([3, 2]);
  });
});

describe('a call graph in its own tab', () => {
  const m = (className: string, selector: string) => ({
    name: `${className}>>${selector}`,
    method: {
      dictName: 'UserGlobals',
      className,
      isMeta: false,
      selector,
      category: 'x',
      environmentId: 0,
    },
  });
  const graph: Chart = {
    type: 'callGraph',
    title: 'How an order is totalled',
    nodes: [
      { ...m('Order', 'total'), note: 'sums the lines' },
      m('OrderLine', 'price'),
      m('Money', '*'),
    ],
    calls: [
      { from: 0, to: 1, note: 'each line', found: true },
      { from: 1, to: 2, found: false },
    ],
  };
  const tip = () => document.getElementById('tip')!;

  beforeEach(() => mount(graph));

  it('draws a box per method, class over selector, and an arrow per call', () => {
    const boxes = [...document.querySelectorAll('#plot [data-node]')];

    expect(boxes.map((b) => [...b.querySelectorAll('text')].map((t) => t.textContent))).toEqual([
      ['Order', 'total'],
      ['OrderLine', 'price'],
      ['Money', '*'],
    ]);
    expect(document.querySelectorAll('#plot [data-call]')).toHaveLength(2);
    expect(document.getElementById('graphTools')!.hidden).toBe(false);
    expect(document.getElementById('barTools')!.hidden).toBe(true);
  });

  it('dashes a call not found in the caller’s code, and says so in the key', () => {
    const line = (k: number) => document.querySelector(`#plot [data-call="${k}"] path`)!;

    expect(line(0).getAttribute('stroke-dasharray')).toBeNull();
    expect(line(1).getAttribute('stroke-dasharray')).toBe('5 4');
    expect(document.querySelector('#plot .graph-key')!.textContent).toContain(
      "not found in the caller's code",
    );
  });

  it('picks out the arrow under the pointer and the boxes it joins, and puts them back after', () => {
    const line = (k: number) => document.querySelector(`#plot [data-call="${k}"] path`)!;
    const look = () => [
      ...[0, 1].map((k) => [
        line(k).getAttribute('stroke-width'),
        line(k).getAttribute('opacity') ?? '1',
      ]),
      ...[0, 1, 2].map((i) =>
        document.querySelector(`#plot [data-node="${i}"] rect`)!.getAttribute('stroke-width'),
      ),
    ];
    const before = look();
    const arrow = document.querySelector('#plot [data-call="1"]')!;

    arrow.dispatchEvent(new MouseEvent('mouseenter'));
    const during = look();
    arrow.dispatchEvent(new MouseEvent('mouseleave'));

    expect(during).toEqual([['1.3', '0.35'], ['2.2', '1'], '2', '2.5', '2.5']);
    expect(look()).toEqual(before);
  });

  it('opens a method on a click', () => {
    document
      .querySelector<SVGGElement>('#plot [data-node="1"]')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(posted).toContainEqual({ command: 'open', index: 1 });
  });

  it('moves the graph when it is dragged, even from a box, and opens nothing then', () => {
    const plot = document.getElementById('plot')!;
    const box = document.querySelector('#plot [data-node="1"]')!;
    const at = (type: string, x: number, y: number, on: EventTarget) =>
      on.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y }));
    plot.scrollLeft = 100;
    plot.scrollTop = 50;

    at('mousedown', 200, 200, box);
    at('mousemove', 170, 180, document);
    at('mouseup', 170, 180, document);
    at('click', 170, 180, box);

    expect([plot.scrollLeft, plot.scrollTop]).toEqual([130, 70]);
    expect(posted.filter((m) => m.command === 'open')).toEqual([]);
  });

  describe('zooming', () => {
    const plot = () => document.getElementById('plot')!;
    const svg = () => document.querySelector<SVGSVGElement>('#plot svg')!;
    const levelBox = () => document.getElementById('zoomLevel') as HTMLInputElement;
    const level = () => levelBox().value;
    const shown = () => [parseFloat(svg().style.width), parseFloat(svg().style.height)];
    const natural = () => [
      Number(svg().getAttribute('width')),
      Number(svg().getAttribute('height')),
    ];
    const tabOf = (width: number, height: number) => {
      Object.defineProperty(plot(), 'clientWidth', { value: width, configurable: true });
      Object.defineProperty(plot(), 'clientHeight', { value: height, configurable: true });
    };
    const wheel = (deltaY: number, ctrlKey: boolean) => {
      const ev = new WheelEvent('wheel', { deltaY, ctrlKey, bubbles: true, cancelable: true });
      svg().dispatchEvent(ev);
      return ev.defaultPrevented;
    };

    it('starts a graph at full size', () => {
      expect(level()).toBe('100%');
      expect(svg().style.width).toBe('');
    });

    it('fits the whole graph inside its tab on Fit, however large it is', () => {
      const [w, h] = natural();
      tabOf(w / 4, h / 2);

      button('#zoomFit').click();

      const [sw, sh] = shown();
      expect(sw).toBeLessThanOrEqual(w / 4);
      expect(sh).toBeLessThanOrEqual(h / 2);
      expect(level()).toBe('25%');
      expect(button('#zoomFit').getAttribute('aria-pressed')).toBe('true');
    });

    it('steps the zoom in and out, and back to where it began', () => {
      const [w] = natural();

      button('#zoomIn').click();
      const bigger = shown()[0];
      button('#zoomOut').click();
      button('#zoomOut').click();
      const smaller = shown()[0];
      button('#zoomIn').click();

      expect(bigger).toBeGreaterThan(w);
      expect(smaller).toBeLessThan(w);
      expect(level()).toBe('100%');
    });

    it('never zooms out past a tenth or in past four times', () => {
      for (let i = 0; i < 40; i++) button('#zoomOut').click();
      const least = level();
      for (let i = 0; i < 60; i++) button('#zoomIn').click();

      expect(least).toBe('10%');
      expect(level()).toBe('400%');
    });

    it('zooms to the level typed in, with or without the percent sign', () => {
      button('#zoomOut').click();
      const typeIn = (text: string) => {
        levelBox().value = text;
        levelBox().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      };

      typeIn('100');
      const plain = [level(), svg().style.width];
      typeIn('50%');

      expect(plain).toEqual(['100%', '']);
      expect(level()).toBe('50%');
      expect(shown()[0]).toBe(Math.floor(natural()[0] / 2));
    });

    it('keeps typed levels within its bounds, and ignores what is not a number', () => {
      const typeIn = (text: string) => {
        levelBox().value = text;
        levelBox().dispatchEvent(new Event('change'));
      };

      typeIn('1000');
      const most = level();
      typeIn('nonsense');

      expect(most).toBe('400%');
      expect(level()).toBe('400%');
    });

    it('keeps its zoom when the graph is drawn again another way', () => {
      button('#zoomIn').click();
      const before = level();

      button('[data-graphdir="down"]').click();

      expect(level()).toBe(before);
      expect(shown()[0]).toBeGreaterThan(natural()[0]);
    });

    it('zooms with Ctrl and the mouse wheel, and leaves a plain wheel to scroll', () => {
      const plain = wheel(-100, false);
      const afterPlain = level();

      const taken = wheel(-100, true);

      expect(plain).toBe(false);
      expect(afterPlain).toBe('100%');
      expect(taken).toBe(true);
      expect(parseInt(level())).toBeGreaterThan(100);
    });

    it('saves the picture at full size whatever the zoom', () => {
      button('#zoomOut').click();

      button('#saveSvg').click();

      const saved = posted.find((m) => m.command === 'save')!.data as string;
      expect(saved).not.toMatch(/style="[^"]*width/);
      expect(saved).toContain(`width="${natural()[0]}"`);
    });

    it('is not redrawn while its tab is hidden, so it keeps its place for when it comes back', async () => {
      tabOf(600, 400);
      const drawn = svg();

      tabOf(0, 0);
      window.dispatchEvent(new Event('resize'));
      await new Promise((resolve) => setTimeout(resolve, 80));

      expect(svg()).toBe(drawn);
    });

    it('goes back to the place it was scrolled to when it is drawn again', () => {
      tabOf(600, 400);
      plot().scrollLeft = 120;
      plot().scrollTop = 60;
      plot().dispatchEvent(new Event('scroll'));
      plot().scrollLeft = 0;
      plot().scrollTop = 0;

      api.render();

      expect([plot().scrollLeft, plot().scrollTop]).toEqual([120, 60]);
    });

    it('starts the next chart at full size again', () => {
      button('#zoomIn').click();

      mount(graph);

      expect(level()).toBe('100%');
    });
  });

  it("gives a method's note and its calls on hover, and a call's note on its arrow", () => {
    document
      .querySelector('#plot [data-node="0"]')!
      .dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    const onBox = tip().textContent;
    document
      .querySelector('#plot [data-call="1"]')!
      .dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));

    expect(onBox).toContain('sums the lines');
    expect(onBox).toContain('Called by 0 here, calls 1');
    expect(tip().textContent).toContain('OrderLine>>price calls');
    expect(tip().textContent).toContain('did not find this send');
  });

  it('draws a reference graph with the lines given for each box, and says "points at"', () => {
    mount({
      type: 'callGraph',
      title: 'What points at Config',
      nodes: [
        { name: 'Order', note: '12 objects point at it', lines: ['12 objects', 'Order'] },
        { name: 'Dictionary: a Dictionary', lines: ['Dictionary', 'a Dictionary'] },
      ],
      calls: [{ from: 0, to: 1, found: true }],
      edgeWord: 'points at',
      counts: '1 class points at it',
    });
    const boxes = [...document.querySelectorAll('#plot [data-node]')];

    document
      .querySelector('#plot [data-node="0"]')!
      .dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    const onBox = tip().textContent;
    document
      .querySelector('#plot [data-call="0"]')!
      .dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));

    expect(boxes.map((b) => [...b.querySelectorAll('text')].map((t) => t.textContent))).toEqual([
      ['12 objects', 'Order'],
      ['Dictionary', 'a Dictionary'],
    ]);
    expect(document.querySelector('#plot svg')!.textContent).toContain('1 class points at it');
    expect(document.querySelector('#plot .graph-key')!.textContent).toContain('points at');
    expect(onBox).toContain('12 objects point at it');
    expect(onBox).not.toContain('Called by');
    expect(tip().textContent).toContain('Order points at');
  });

  it("says a box inspects on a click, and offers Inspect Class and Browse Class on a right-click for a referrer's class", () => {
    mount({
      type: 'callGraph',
      title: 'What points at Config',
      nodes: [
        {
          name: 'Order',
          lines: ['12 objects', 'Order'],
          opens: {
            kind: 'class',
            entry: { dictIndex: 0, dictName: 'UserGlobals', className: 'Order' },
          },
          inspects: { classOop: '5', targetOop: '77' },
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
    });
    const menuFor = (i: number) => {
      document
        .querySelector(`#plot [data-node="${i}"] rect`)!
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      return [...document.querySelectorAll('#menu button')].map((b) => b.textContent);
    };

    document
      .querySelector('#plot [data-node="0"]')!
      .dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));

    expect(tip().textContent).toContain('Click to inspect');
    expect(menuFor(0)).toEqual(['Copy name', 'Ask about this', 'Inspect Class', 'Browse Class']);
    expect(menuFor(1)).toEqual(['Copy name', 'Ask about this']);
  });

  describe('a path whose steps fold', () => {
    const path = (folded: number[]): Chart => ({
      type: 'callGraph',
      title: 'Why it is alive',
      nodes: ['A', 'B', 'C', 'D', 'E', 'F'].map((name) => ({
        name: `${name}: x`,
        lines: [name, 'x'] as [string, string],
        foldName: name,
        inspects: { oop: name },
      })),
      calls: [0, 1, 2, 3, 4].map((from) => ({ from, to: from + 1, found: true })),
      edgeWord: 'holds',
      foldable: { folded },
    });
    const drawn = () =>
      [...document.querySelectorAll('#plot g.method')].map(
        (g) => g.getAttribute('data-node') ?? g.querySelectorAll('text')[1].textContent,
      );
    const fold = () => document.querySelector('#plot g.fold')!;
    const menuFor = (i: number) => {
      document
        .querySelector(`#plot [data-node="${i}"] rect`)!
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      return [...document.querySelectorAll<HTMLButtonElement>('#menu button')];
    };
    const foldStep = (i: number) =>
      menuFor(i)
        .find((b) => b.textContent === 'Fold this step')!
        .click();

    it('draws folded steps as one box naming them, which a click unfolds', () => {
      mount(path([2, 3]));

      const before = drawn();
      const arrowsBefore = document.querySelectorAll('#plot [data-call]').length;
      fold().dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
      const tipText = tip().textContent;
      fold().dispatchEvent(new MouseEvent('click', { bubbles: true }));

      expect(before).toEqual(['0', '1', '2 more steps', '4', '5']);
      expect(arrowsBefore).toBe(4);
      expect(tipText).toContain('C, D');
      expect(tipText).toContain('Click to show them');
      expect(drawn()).toEqual(['0', '1', '2', '3', '4', '5']);
      expect(posted.filter((m) => m.command === 'open')).toEqual([]);
    });

    it('keeps the layout it chose, left to right or top down, when steps fold or unfold', () => {
      mount(path([2, 3]));
      const direction = () =>
        document
          .querySelector('[data-graphdir][aria-pressed="true"]')!
          .getAttribute('data-graphdir');

      const before = direction();
      fold().dispatchEvent(new MouseEvent('click', { bubbles: true }));
      const afterUnfold = direction();
      foldStep(1);

      expect([afterUnfold, direction()]).toEqual([before, before]);
    });

    it('folds a step back on a right-click, joining the folded steps beside it', () => {
      mount(path([]));

      foldStep(3);
      const one = drawn();
      foldStep(2);

      expect(one).toEqual(['0', '1', '2', '1 more step', '4', '5']);
      expect(drawn()).toEqual(['0', '1', '2 more steps', '4', '5']);
    });

    it('never folds the first or last step', () => {
      mount(path([]));

      const labels = (i: number) => menuFor(i).map((b) => b.textContent);

      expect(labels(0)).not.toContain('Fold this step');
      expect(labels(5)).not.toContain('Fold this step');
      expect(labels(1)).toContain('Fold this step');
    });

    it('opens the step a box stands for after folded steps, not the box drawn in its place', () => {
      mount(path([2, 3]));

      document
        .querySelector('#plot [data-node="5"]')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true }));

      expect(posted.filter((m) => m.command === 'open')).toEqual([{ command: 'open', index: 5 }]);
    });

    it('draws a new chart folded as it asks, whatever was folded or unfolded before', () => {
      mount(path([2, 3]));
      fold().dispatchEvent(new MouseEvent('click', { bubbles: true }));

      api.onMessage({ data: { command: 'chart', chart: path([2, 3]), source: 's', when: 'w' } });

      expect(drawn()).toEqual(['0', '1', '2 more steps', '4', '5']);
    });
  });

  it('keeps a call back and a call to itself inside the picture when laid out left to right', () => {
    mount({
      ...graph,
      calls: [...graph.calls, { from: 2, to: 0, found: true }, { from: 1, to: 1, found: true }],
    });
    document.querySelector<HTMLButtonElement>('[data-graphdir="across"]')!.click();
    const svg = document.querySelector('#plot svg')!;
    const width = Number(svg.getAttribute('width'));

    const xs = [...document.querySelectorAll('#plot [data-call] path')].flatMap((path) =>
      [...(path.getAttribute('d') ?? '').matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m) =>
        Number(m[1]),
      ),
    );

    expect(xs.length).toBeGreaterThan(0);
    expect(xs.filter((x) => x < 0 || x > width)).toEqual([]);
  });

  it('names a method whose selector holds a ">" by its class and its whole selector', () => {
    mount({
      ...graph,
      nodes: [m('Behavior', '>>'), m('Number', '>=')],
      calls: [{ from: 0, to: 1, found: true }],
    });

    const boxes = [...document.querySelectorAll('#plot [data-node]')];

    expect(boxes.map((b) => [...b.querySelectorAll('text')].map((t) => t.textContent))).toEqual([
      ['Behavior', '>>'],
      ['Number', '>='],
    ]);
  });

  it('runs each call back round the outside on a line of its own, in either layout', () => {
    mount({
      ...graph,
      nodes: [...graph.nodes, m('Order', 'reset')],
      calls: [
        { from: 0, to: 1, found: true },
        { from: 1, to: 2, found: true },
        { from: 2, to: 3, found: true },
        { from: 3, to: 1, found: true },
        { from: 2, to: 0, found: true },
      ],
    });
    const lanes = (dir: 'across' | 'down') => {
      document.querySelector<HTMLButtonElement>(`[data-graphdir="${dir}"]`)!.click();
      return [3, 4].map((k) => {
        const d = document.querySelector(`#plot [data-call="${k}"] path`)!.getAttribute('d')!;
        const points = [...d.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)];
        return Math.max(...points.map((p) => Number(p[dir === 'across' ? 2 : 1])));
      });
    };

    const across = lanes('across');
    const down = lanes('down');

    expect(new Set(across).size).toBe(2);
    expect(new Set(down).size).toBe(2);
  });

  it('scrolls within the tab, so its sideways scroll bar is never below the fold', () => {
    const filled = document.documentElement.classList.contains('fill-tab');
    mount(methods);

    expect(filled).toBe(true);
    expect(document.documentElement.classList.contains('fill-tab')).toBe(false);
  });

  it('lays out left to right or top down from its toggle', () => {
    document.querySelector<HTMLButtonElement>('[data-graphdir="down"]')!.click();
    const down = api.state().graphDir;
    document.querySelector<HTMLButtonElement>('[data-graphdir="across"]')!.click();

    expect(down).toBe('down');
    expect(api.state().graphDir).toBe('across');
    expect(document.querySelector('[data-graphdir="across"]')!.getAttribute('aria-pressed')).toBe(
      'true',
    );
  });
});

describe('a sequence diagram in its own tab', () => {
  const m = (className: string, selector: string) => ({
    dictName: 'UserGlobals',
    className,
    isMeta: false,
    selector,
    category: 'x',
    environmentId: 0,
  });
  const step = (
    from: number,
    to: number,
    className: string,
    selector: string,
    more: { note?: string; waits?: string; found?: boolean } = {},
  ) => ({
    from,
    to,
    name: `${className}>>${selector}`,
    selector,
    found: true,
    method: m(className, selector),
    ...more,
  });
  const story: Chart = {
    type: 'sequence',
    title: 'From an order to its payment',
    lanes: [{ name: 'Customer', outside: true }, { name: 'Order' }, { name: 'Truck' }],
    steps: [
      step(0, 1, 'Order', 'receive', { note: 'an order comes in' }),
      step(1, 1, 'Order', 'check'),
      step(1, 2, 'Truck', 'load:', { waits: 'until a truck is free' }),
      step(2, 1, 'Order', 'paid', { found: false }),
    ],
  };
  const arrows = () => [...document.querySelectorAll('#plot [data-node]')];
  const tip = () => document.getElementById('tip')!;

  beforeEach(() => mount(story));

  it('draws a column for each class, whatever starts the story first, and a numbered arrow for each step in order', () => {
    const heads = [...document.querySelectorAll('#plot .lane text')].map((t) => t.textContent);

    expect(heads).toEqual(['Customer', 'Order', 'Truck']);
    expect(arrows().map((a) => a.querySelector('.step-num')!.textContent)).toEqual([
      '1',
      '2',
      '3',
      '4',
    ]);
    expect(arrows().map((a) => a.querySelector('.step-label')!.textContent)).toEqual([
      'an order comes in',
      'check',
      'load:',
      'paid',
    ]);
  });

  it('labels a step by its note in plain words, its selector small under it', () => {
    expect(arrows()[0].querySelector('.step-selector')!.textContent).toBe('receive');
    expect(arrows()[1].querySelector('.step-selector')).toBeNull();
  });

  it('breaks a long note over two lines, cutting what is left short', () => {
    const long = 'checks the credit of the customer against every open invoice and the limit set';
    mount({
      ...story,
      steps: [{ ...story.steps[2], note: long }],
    });

    const lines = [...arrows()[0].querySelectorAll('.step-label tspan')];

    expect(lines).toHaveLength(2);
    expect(lines[1].textContent.endsWith('...')).toBe(true);
  });

  it('names the dictionary over its classes when the story crosses more than one', () => {
    const zones = () =>
      [...document.querySelectorAll('#plot .zone')].map((z) => z.getAttribute('data-zone'));
    const oneDictionary = zones();

    mount({
      ...story,
      lanes: [
        { name: 'Customer', outside: true },
        { name: 'Order', group: 'Freight' },
        { name: 'Truck', group: 'Globals' },
      ],
    });

    expect(oneDictionary).toEqual([]);
    expect(zones()).toEqual(['Freight', 'Globals']);
  });

  it('draws a loop round one step between two classes as a fan of arrows, not a box', () => {
    mount({
      ...story,
      frames: [
        { kind: 'loop' as const, sections: [{ condition: 'each line', first: 2, last: 2 }] },
      ],
    });

    expect(document.querySelector('#plot .frame')).toBeNull();
    expect(arrows()[2].querySelectorAll('.fan')).toHaveLength(4);
    expect(arrows()[2].querySelector('.step-selector')!.textContent).toBe('repeats [each line]');
  });

  it('fans the arrow of every step inside a loop of several steps, sends to itself included, keeping the box', () => {
    mount({
      ...story,
      frames: [
        { kind: 'loop' as const, sections: [{ condition: 'each line', first: 1, last: 3 }] },
      ],
    });

    const fanned = arrows().map((a) => a.querySelectorAll('.fan').length);

    expect(document.querySelector('#plot .frame[data-frame="loop"]')).not.toBeNull();
    expect(fanned).toEqual([0, 4, 4, 4]);
  });

  it('says on hover over a step inside a loop that it repeats, and on what', () => {
    mount({
      ...story,
      frames: [
        { kind: 'loop' as const, sections: [{ condition: 'each line', first: 1, last: 3 }] },
      ],
    });

    arrows()[2].dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));

    expect(tip().textContent).toContain('Repeats: each line');
  });

  it('draws the repeats of a message to itself inside a loop without arrowheads', () => {
    mount({
      ...story,
      frames: [
        { kind: 'loop' as const, sections: [{ condition: 'each line', first: 1, last: 3 }] },
      ],
    });

    const heads = (k: number) =>
      [...arrows()[k].querySelectorAll('.fan')].map((p) => p.getAttribute('marker-end'));

    expect(heads(1).every((h) => h === 'none')).toBe(true);
    expect(heads(2).some((h) => h !== 'none')).toBe(true);
  });

  it('marks where the story waits, before the step that follows the wait', () => {
    const wait = document.querySelector('#plot .wait')!;

    expect(wait.textContent).toBe('Then, until a truck is free');
    expect(Number(wait.querySelector('rect')!.getAttribute('y'))).toBeLessThan(
      Number(arrows()[2].querySelector('text')!.getAttribute('y')),
    );
  });

  it("dashes a step not found in its sender's code, and says so in the key", () => {
    const line = (k: number) => arrows()[k].querySelector('path')!;

    expect(line(0).getAttribute('stroke-dasharray')).toBeNull();
    expect(line(3).getAttribute('stroke-dasharray')).toBe('6 4');
    expect(document.querySelector('#plot .graph-key')!.textContent).toContain(
      "not found in the sender's code",
    );
  });

  it('opens the method a step runs on a click', () => {
    arrows()[2].dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(posted).toContainEqual({ command: 'open', index: 2 });
  });

  it('opens the class a column stands for on a click on its head, but not for what starts the story', () => {
    const heads = [...document.querySelectorAll('#plot .lane')];

    heads[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    heads[2].dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(posted.filter((m) => m.command === 'openLane')).toEqual([
      { command: 'openLane', index: 2 },
    ]);
  });

  it("gives a step's method, note and sender on hover", () => {
    arrows()[0].dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));

    expect(tip().textContent).toContain('Order>>receive');
    expect(tip().textContent).toContain('an order comes in');
    expect(tip().textContent).toContain('started by Customer');
  });

  it('keeps the arrow clicked lit after the pointer leaves it, until another is picked', () => {
    const width = (k: number) => arrows()[k].querySelector('path')!.getAttribute('stroke-width');

    arrows()[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    arrows()[1].dispatchEvent(new MouseEvent('mouseleave'));
    const clicked = [width(0), width(1)];
    window.dispatchEvent(new MessageEvent('message', { data: { command: 'lightStep', index: 3 } }));

    expect(clicked).toEqual(['1.25', '2.5']);
    expect([width(1), width(3)]).toEqual(['1.25', '2.5']);
  });

  it('lights no arrow when a new diagram opens', () => {
    window.dispatchEvent(new MessageEvent('message', { data: { command: 'lightStep', index: 0 } }));

    api.onMessage({ data: { command: 'chart', chart: story, source: 'DataCurator on gs64stone' } });

    expect(
      arrows().map((a) => a.querySelector('path')!.getAttribute('stroke-width')),
    ).not.toContain('2.5');
  });

  describe('with loops, branches and answers', () => {
    const framed: Chart = {
      ...story,
      steps:
        story.type === 'sequence'
          ? story.steps.map((st, i) => (i === 2 || i === 1 ? { ...st, answers: 'ok' } : st))
          : [],
      frames: [
        {
          kind: 'loop',
          sections: [{ condition: 'each line', first: 1, last: 3, codeFound: true }],
        },
        {
          kind: 'alt',
          sections: [
            { condition: 'truck free', first: 2, last: 2 },
            { condition: 'else', first: 3, last: 3, codeFound: false },
          ],
        },
      ],
    } as Chart;
    const frame = (kind: string) => document.querySelector(`#plot .frame[data-frame="${kind}"]`)!;
    const top = (kind: string) => Number(frame(kind).querySelector('rect')!.getAttribute('y'));
    const box = (kind: string) => {
      const r = frame(kind).querySelector('rect')!;
      return ['x', 'y', 'width', 'height'].map((k) => Number(r.getAttribute(k)));
    };

    beforeEach(() => mount(framed));

    it('boxes each frame with its kind and every condition', () => {
      expect([...frame('loop').querySelectorAll('text')].map((t) => t.textContent)).toEqual([
        'loop',
        '[each line]',
      ]);
      expect([...frame('alt').querySelectorAll('text')].map((t) => t.textContent)).toEqual([
        'alt',
        '[truck free]',
        '[else]',
      ]);
    });

    it('sets a break apart from every other frame, and says in the key what a break skips', () => {
      mount({
        ...framed,
        frames: [
          { kind: 'opt', sections: [{ condition: 'chilled', first: 1, last: 1 }] },
          { kind: 'break', sections: [{ condition: 'over the credit limit', first: 2, last: 2 }] },
        ],
      } as Chart);
      const outline = (kind: string) => {
        const r = frame(kind).querySelector('rect')!;
        return [r.getAttribute('stroke'), r.getAttribute('stroke-width'), r.getAttribute('fill')];
      };
      const key = [...document.querySelectorAll('#plot .graph-key text')].map((t) => t.textContent);

      const tagInk = (kind: string) =>
        frame(kind).querySelector('.frame-kind')!.getAttribute('fill');

      expect(outline('break')).not.toEqual(outline('opt'));
      expect(tagInk('break')).not.toBe(tagInk('opt'));
      expect(key).toContain('break: the rest of the enclosing fragment is skipped');
    });

    it('explains what a frame kind means when its tag is hovered, with its condition', () => {
      const hover = (kind: string) => {
        frame(kind)
          .querySelector('.frame-tag')!
          .dispatchEvent(new MouseEvent('mousemove', { clientX: 5, clientY: 5 }));
        return document.getElementById('tip')!;
      };

      const loop = hover('loop');

      expect(loop.hidden).toBe(false);
      expect(loop.textContent).toContain('loop: the steps inside repeat');
      expect(loop.textContent).toContain('[each line]');
      expect(hover('alt').textContent).toContain('alt: alternatives');
    });

    it('explains every kind of frame the Assistant can draw', () => {
      const kinds = ['loop', 'alt', 'opt', 'break'];

      const tips = kinds.map((kind) => {
        mount({
          ...framed,
          frames: [{ kind, sections: [{ condition: 'c', first: 1, last: 1 }] }],
        } as Chart);
        frame(kind)
          .querySelector('.frame-tag')!
          .dispatchEvent(new MouseEvent('mousemove', { clientX: 5, clientY: 5 }));
        return document.getElementById('tip')!.textContent;
      });

      kinds.forEach((kind, i) => expect(tips[i]).toContain(`${kind}: `));
    });

    describe('naming the method that holds each loop or choice', () => {
      const held = (elseIn: string) =>
        ({
          ...framed,
          frames: [
            {
              kind: 'loop',
              sections: [
                {
                  condition: 'each line',
                  first: 1,
                  last: 3,
                  in: 'Order>>receive',
                  code: 'lines do:',
                },
              ],
            },
            {
              kind: 'alt',
              sections: [
                {
                  condition: 'truck free',
                  first: 2,
                  last: 2,
                  in: 'Order>>load',
                },
                { condition: 'else', first: 3, last: 3, in: elseIn },
              ],
            },
          ],
        }) as Chart;
      const holders = (kind: string) =>
        [...frame(kind).querySelectorAll('.frame-holder')].map((t) => t.textContent);

      it("says after the condition which method holds it, and goes to that method's step when the name or the tag is clicked", () => {
        mount(held('Order>>load'));
        const opened = () => posted.filter((p) => p.command === 'open');

        (frame('loop').querySelector('.frame-holder') as SVGElement).dispatchEvent(
          new MouseEvent('click', { bubbles: true }),
        );
        (frame('loop').querySelector('.frame-tag') as SVGElement).dispatchEvent(
          new MouseEvent('click', { bubbles: true }),
        );

        expect(holders('loop')).toEqual(['in Order>>receive']);
        expect(opened()).toEqual([
          { command: 'open', index: 0 },
          { command: 'open', index: 0 },
        ]);
        expect(posted).not.toContainEqual(expect.objectContaining({ command: 'openHolder' }));
      });

      it('goes to the step where the holding method starts, when it runs over several steps in a row', () => {
        const steps = story.type === 'sequence' ? story.steps : [];
        mount({
          ...story,
          steps: [steps[0], { ...steps[1], name: steps[0].name }, steps[2], steps[3]],
          frames: [
            {
              kind: 'loop',
              sections: [{ condition: 'each line', first: 2, last: 3, in: steps[0].name }],
            },
          ],
        } as Chart);

        (frame('loop').querySelector('.frame-tag') as SVGElement).dispatchEvent(
          new MouseEvent('click', { bubbles: true }),
        );

        expect(posted.filter((p) => p.command === 'open')).toEqual([{ command: 'open', index: 0 }]);
      });

      it('goes to the step of a holding method that runs only after the box starts', () => {
        mount({
          ...framed,
          frames: [
            {
              kind: 'loop',
              sections: [{ condition: 'each line', first: 1, last: 1, in: 'Truck>>load:' }],
            },
          ],
        } as Chart);

        (frame('loop').querySelector('.frame-tag') as SVGElement).dispatchEvent(
          new MouseEvent('click', { bubbles: true }),
        );

        expect(posted.filter((p) => p.command === 'open')).toEqual([{ command: 'open', index: 2 }]);
      });

      it('goes nowhere on a click when no step runs the holding method', () => {
        mount({
          ...framed,
          frames: [
            {
              kind: 'loop',
              sections: [{ condition: 'each line', first: 1, last: 3, in: 'Nobody>>here' }],
            },
          ],
        } as Chart);

        (frame('loop').querySelector('.frame-tag') as SVGElement).dispatchEvent(
          new MouseEvent('click', { bubbles: true }),
        );

        expect(posted.filter((p) => p.command === 'open')).toEqual([]);
      });

      it('moves the tour, and the list of steps with it, when a holder is clicked during a tour', () => {
        const steps = story.type === 'sequence' ? story.steps : [];
        mount({
          ...held('Order>>load'),
          tour: steps.map((st, k) => ({ at: st.name, note: '', lit: [k] })),
          tourStart: 3,
        } as Chart);
        posted = [];

        (frame('loop').querySelector('.frame-tag') as SVGElement).dispatchEvent(
          new MouseEvent('click', { bubbles: true }),
        );

        expect(document.getElementById('tourCount')!.textContent).toBe('Step 1 of 4');
        expect(posted).toEqual([{ command: 'stepPicked', index: 0 }]);
      });

      it('names the method once for a choice made in one method, and per branch otherwise', () => {
        mount(held('Order>>load'));
        const once = holders('alt');
        mount(held('Order>>reroute'));

        expect(once).toEqual(['in Order>>load']);
        expect(holders('alt')).toEqual(['in Order>>load', 'in Order>>reroute']);
      });

      it('names the method in the hover over the tag', () => {
        mount(held('Order>>load'));

        frame('loop')
          .querySelector('.frame-tag')!
          .dispatchEvent(new MouseEvent('mousemove', { clientX: 5, clientY: 5 }));

        expect(document.getElementById('tip')!.textContent).toContain('In Order>>receive');
      });
    });

    it('leaves the key without a break line when the diagram has no break', () => {
      const key = [...document.querySelectorAll('#plot .graph-key text')].map((t) => t.textContent);

      expect(key.some((k) => k.startsWith('break'))).toBe(false);
    });

    it('draws a frame inside the frame that holds it, starting above its first step', () => {
      const [lx, ly, lw, lh] = box('loop');
      const [ax, ay, aw, ah] = box('alt');
      const firstStepY = Number(arrows()[1].querySelector('text')!.getAttribute('y'));

      expect(top('loop')).toBeLessThan(firstStepY);
      expect(ax).toBeGreaterThan(lx);
      expect(ay).toBeGreaterThan(ly);
      expect(ax + aw).toBeLessThan(lx + lw);
      expect(ay + ah).toBeLessThan(ly + lh);
    });

    it("gives each frame's tag a row of its own, above the words of its first step", () => {
      const tagY = (kind: string) =>
        Number(frame(kind).querySelector('.frame-kind')!.getAttribute('y'));
      const labelTop = (k: number) =>
        Number(arrows()[k].querySelector('.step-label')!.getAttribute('y')) - 12;

      expect(tagY('loop')).toBeLessThan(labelTop(1));
      expect(tagY('alt')).toBeLessThan(labelTop(2));
    });

    it("keeps a step's words inside the band of the frame round it, a message to itself's too", () => {
      mount({
        ...framed,
        steps:
          framed.type === 'sequence'
            ? framed.steps.map((st, i) =>
                i === 1 ? { ...st, note: 'checks every line of the order against stock' } : st,
              )
            : [],
        frames: [{ kind: 'opt', sections: [{ condition: 'a big order', first: 1, last: 1 }] }],
      } as Chart);
      const [x, y, w, h] = box('opt');
      const label = arrows()[1].querySelector('.step-label')!;
      const lx = Number(label.getAttribute('x'));
      const ly = Number(label.getAttribute('y'));
      const widest = Math.max(
        ...[...label.querySelectorAll('tspan')].map((t) => t.textContent.length),
      );

      expect(lx).toBeGreaterThan(x);
      expect(lx + 6.9 * widest).toBeLessThan(x + w);
      expect(ly - 12).toBeGreaterThan(y);
      expect(ly).toBeLessThan(y + h);
    });

    it('dashes a frame whose condition Jasper did not find in the code', () => {
      expect(frame('loop').querySelector('rect')!.getAttribute('stroke-dasharray')).toBe('none');
      expect(frame('alt').querySelector('rect')!.getAttribute('stroke-dasharray')).toBe('5 4');
      expect(document.querySelector('#plot .graph-key')!.textContent).toContain(
        'condition not found in the code',
      );
    });

    it('draws what a step answers as an arrow back in a colour of its own, never for a message to itself', () => {
      const answer = arrows()[2].querySelector('.answer')!;
      const send = arrows()[2].querySelector('path')!.getAttribute('stroke');

      expect(answer.textContent).toBe('ok');
      expect(answer.querySelector('path')!.getAttribute('stroke')).not.toBe(send);
      expect(arrows()[1].querySelector('.answer')).toBeNull();
      expect(arrows()[0].querySelector('.answer')).toBeNull();
    });
  });

  it('offers zoom, but not the call graph’s layouts', () => {
    expect(document.getElementById('graphTools')!.hidden).toBe(false);
    expect(document.getElementById('graphDir')!.hidden).toBe(true);
    expect(document.getElementById('zoomFit')).not.toBeNull();
  });

  it('gives the call graph its layouts back after a sequence diagram', () => {
    mount({
      type: 'callGraph',
      title: 'Calls',
      nodes: [{ name: 'A>>b' }],
      calls: [],
    });

    expect(document.getElementById('graphDir')!.hidden).toBe(false);
  });
});

describe('a class diagram in its own tab', () => {
  const box = (name: string, over: object = {}) => ({
    name,
    lines: ['subclass of Object', name] as [string, string],
    box: { vars: [] as string[], methods: [] as string[], state: 'existing' as const },
    ...over,
  });
  const diagram: Chart = {
    type: 'callGraph',
    classes: true,
    title: 'Orders',
    counts: '4 classes',
    nodes: [
      box('Order', {
        box: { vars: ['lines: Line (many)'], methods: ['add:', 'total'], state: 'new' },
        proposal: { title: 'Orders', className: 'Order' },
      }),
      box('RushOrder'),
      box('Line'),
      box('OrderTest', { test: true }),
    ],
    calls: [
      { from: 0, to: 1, found: true, link: 'inherits', says: ['RushOrder inherits from Order'] },
      { from: 0, to: 2, found: true, link: 'holds', says: ['Order holds many Line in lines'] },
      { from: 1, to: 2, found: true, link: 'uses', says: ['RushOrder uses Line in add:'] },
      { from: 3, to: 0, found: true, link: 'uses', says: ['OrderTest uses Order in testAdd'] },
    ],
  };
  const drawn = (i: number) =>
    [...document.querySelectorAll(`#plot [data-node="${i}"] text`)].map((t) => t.textContent);
  const boxes = () =>
    [...document.querySelectorAll('#plot [data-node]')].map((b) => b.getAttribute('data-node'));
  const lines = () => document.querySelectorAll('#plot [data-call]').length;
  const press = (id: string) => document.getElementById(id)!.click();
  const click = (selector: string) =>
    document.querySelector(selector)!.dispatchEvent(new MouseEvent('click', { bubbles: true }));

  beforeEach(() => mount(diagram));

  it('lists what each class holds, and its methods once they are asked for', () => {
    const before = drawn(0);
    click('[data-methods-of="0"]');

    expect(before).toEqual([
      'new',
      'subclass of Object',
      'Order',
      'lines: Line (many)',
      expect.stringContaining('2 methods'),
    ]);
    expect(drawn(0).slice(-2)).toEqual(['add:', 'total']);
    expect(posted.filter((m) => m.command === 'open')).toEqual([]);
  });

  it('puts the inheritance arrowhead at the superclass, and dashes what the Assistant says', () => {
    const line = (k: number) => document.querySelector(`#plot [data-call="${k}"] path`)!;

    expect(line(0).getAttribute('marker-start')).toContain('cg-super');
    expect(line(0).getAttribute('marker-end')).toBeNull();
    expect(line(1).getAttribute('stroke-dasharray')).toBe('5 4');
    expect(line(2).getAttribute('stroke-dasharray')).toBeNull();
    expect(document.querySelector('#plot .graph-key')!.textContent).toBe(
      'inherits fromholds oneuses in its code',
    );
  });

  it('ends a line at what it holds many of unlike one at what it holds one of, and keys both', () => {
    const [inherits, one] = diagram.calls as { from: number; to: number; found: boolean }[];
    mount({ ...diagram, calls: [inherits, one, { ...one, from: 1, many: true }] });
    const end = (k: number) =>
      document.querySelector(`#plot [data-call="${k}"] path`)!.getAttribute('marker-end');

    expect([end(1), end(2)]).toEqual(['url(#cg-arrow-unfound)', 'url(#cg-many)']);
    expect(document.querySelector('#plot .graph-key')!.textContent).toBe(
      'inherits fromholds oneholds many',
    );
  });

  it('ends every line at a place of its own on the box, so no end is drawn over another', () => {
    const ends = [1, 2].map((k) =>
      document
        .querySelector(`#plot [data-call="${k}"] path`)!
        .getAttribute('d')!
        .split(/[ ,]/)
        .slice(-2)
        .join(),
    );

    expect(new Set(ends).size).toBe(2);
  });

  it('leaves test classes out, saying so, until they are asked for', () => {
    const before = boxes();
    const said = texts().some((t) => t.includes('1 test class not shown'));
    press('showTests');

    expect(before).toEqual(['0', '1', '2']);
    expect(said).toBe(true);
    expect(boxes()).toEqual(['0', '1', '2', '3']);
    expect(lines()).toBe(4);
  });

  it('draws test classes at once when there is nothing else to draw', () => {
    mount({ ...diagram, nodes: [diagram.nodes[3]], calls: [] });

    expect(boxes()).toEqual(['0']);
    expect(document.getElementById('showTests')!.hidden).toBe(true);
  });

  it('hides the lines for what code uses, and brings them back', () => {
    press('showUses');
    const without = lines();
    press('showUses');

    expect([without, lines()]).toEqual([2, 3]);
  });

  it("keeps a test class's lines when Uses is off, since they are all that ties it to the rest", () => {
    press('showTests');
    press('showUses');

    expect(boxes()).toEqual(['0', '1', '2', '3']);
    expect(lines()).toBe(3);
  });

  it('does not offer Uses when only test classes have lines for it to hide', () => {
    const testUses = diagram.calls.filter((c) => c.link !== 'uses' || diagram.nodes[c.from].test);
    mount({ ...diagram, calls: testUses });

    expect(document.getElementById('showUses')!.hidden).toBe(true);
    expect(document.getElementById('showTests')!.hidden).toBe(false);
  });

  it('says on hover that a class is only proposed, and how it relates to the others', () => {
    document
      .querySelector('#plot [data-node="0"]')!
      .dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    const tip = document.getElementById('tip')!.textContent;

    expect(tip).toContain('not in the stone until you apply it');
    expect(tip).toContain('RushOrder inherits from Order');
    expect(tip).toContain('Click to see its changes');
  });

  it('offers neither Uses nor Tests on a call graph', () => {
    mount({ type: 'callGraph', title: 'Calls', nodes: [box('A')], calls: [] });

    expect(document.getElementById('showUses')!.hidden).toBe(true);
    expect(document.getElementById('showTests')!.hidden).toBe(true);
  });
});

describe('a diagram with a tour through the answer', () => {
  const m = (className: string, selector: string) => ({
    name: `${className}>>${selector}`,
    method: {
      dictName: 'UserGlobals',
      className,
      isMeta: false,
      selector,
      category: 'x',
      environmentId: 0,
    },
  });
  const graph: Chart = {
    type: 'callGraph',
    title: 'Where an order is saved',
    nodes: [m('Order', 'submit'), m('Order', 'save'), m('OrderRepository', 'store:')],
    calls: [
      { from: 0, to: 1, found: true },
      { from: 1, to: 2, found: true },
    ],
    tour: [
      { at: 'Order>>save', note: 'the order saves itself', lit: [1] },
      { at: 'OrderRepository', note: 'keeps every order', lit: [2] },
    ],
  };
  const bar = () => document.getElementById('tourBar')!;
  const lit = () =>
    [...document.querySelectorAll('#plot g.method')]
      .filter((g) => g.classList.contains('lit'))
      .map((g) => g.getAttribute('data-node'));
  const click = (id: string) => (document.getElementById(id) as HTMLButtonElement).click();

  it('lights the first stop, dims the rest, and says what happens there', () => {
    mount(graph);

    expect(bar().hidden).toBe(false);
    expect(document.querySelector('#plot svg')!.classList.contains('touring')).toBe(true);
    expect(lit()).toEqual(['1']);
    expect(document.getElementById('tourCount')!.textContent).toBe('Stop 1 of 2');
    expect(document.getElementById('tourText')!.textContent).toBe(
      'Order>>save: the order saves itself',
    );
    expect((document.getElementById('tourBack') as HTMLButtonElement).disabled).toBe(true);
  });

  it('steps forward and back through the stops, Next stopping at the last', () => {
    mount(graph);

    click('tourNext');
    expect(lit()).toEqual(['2']);
    expect(document.getElementById('tourCount')!.textContent).toBe('Stop 2 of 2');
    expect((document.getElementById('tourNext') as HTMLButtonElement).disabled).toBe(true);

    click('tourBack');
    expect(lit()).toEqual(['1']);
  });

  it('lights a call only when both its ends are lit', () => {
    mount(graph);
    const litCalls = () =>
      [...document.querySelectorAll('#plot g.call')].map((g) => g.classList.contains('lit'));

    expect(litCalls()).toEqual([false, false]);
    click('tourAll');
    expect(litCalls()).toEqual([false, true]);
  });

  it('lights every stop at once on Show all, and goes back to the first on a second press', () => {
    mount(graph);

    click('tourAll');
    expect(lit()).toEqual(['1', '2']);
    expect(document.getElementById('tourAll')!.getAttribute('aria-pressed')).toBe('true');
    expect(document.getElementById('tourCount')!.textContent).toBe('All 2 stops');

    click('tourAll');
    expect(lit()).toEqual(['1']);
  });

  it('keeps the stop lit when the graph is drawn again', () => {
    mount(graph);
    click('tourNext');

    api.render();

    expect(lit()).toEqual(['2']);
  });

  it('unfolds a folded box a stop lights, so the stop is seen', () => {
    mount({ ...graph, foldable: { folded: [1] } });

    expect(lit()).toEqual(['1']);
  });

  it('shows the test classes when a stop lights one, so the stop is seen', () => {
    const cls = (name: string, test = false) => ({
      name,
      lines: ['subclass of Object', name],
      box: { vars: [], methods: [], state: 'existing' },
      ...(test ? { test: true } : {}),
    });
    mount({
      type: 'callGraph',
      classes: true,
      title: 'Where an order is checked',
      nodes: [cls('Order'), cls('OrderTest', true)],
      calls: [{ from: 1, to: 0, found: true, link: 'uses' }],
      tour: [
        { at: 'Order', note: 'the order', lit: [0] },
        { at: 'OrderTest', note: 'checked here', lit: [1] },
      ],
    } as unknown as Chart);

    click('tourNext');

    expect(lit()).toEqual(['1']);
    expect(document.getElementById('showTests')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('zooms each stop of a call graph to fill the tab, never past full size', () => {
    const many = {
      ...graph,
      nodes: Array.from({ length: 12 }, (_, i) => m('Order', `step${i}`)),
      calls: Array.from({ length: 11 }, (_, i) => ({ from: i, to: i + 1, found: true })),
      tour: [
        { at: 'Order>>step0', note: '', lit: [0] },
        { at: 'Order>>step11', note: '', lit: [11] },
      ],
    } as Chart;
    mount(many);
    const plot = document.getElementById('plot')!;
    Object.defineProperty(plot, 'clientWidth', { value: 800, configurable: true });
    Object.defineProperty(plot, 'clientHeight', { value: 600, configurable: true });
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      return (
        this.id === 'plot'
          ? { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }
          : { left: 0, top: 0, right: 2000, bottom: 100, width: 2000, height: 100 }
      ) as DOMRect;
    });
    const level = () => (document.getElementById('zoomLevel') as HTMLInputElement).value;
    const before = level();

    click('tourNext');
    rect.mockRestore();

    expect(level()).not.toBe(before);
    expect(parseFloat(level())).toBeLessThanOrEqual(100);
  });

  it('lights only the column a step joins, when two columns share a class name', () => {
    mount({
      type: 'sequence',
      title: 'Where an order is saved',
      lanes: [{ name: 'Order' }, { name: 'Order' }, { name: 'Shop' }],
      steps: [
        {
          from: 2,
          to: 1,
          name: 'Order>>save',
          selector: 'save',
          found: true,
          method: m('Order', 'save').method,
        },
      ],
      tour: [{ at: 'Order>>save', note: '', lit: [0], answer: true }],
      tourStart: 0,
    });

    const litLanes = [...document.querySelectorAll('#plot g.lane')].map((g) =>
      g.classList.contains('lit'),
    );

    expect(litLanes).toEqual([false, true, true]);
  });

  it('lights the arrows of a sequence diagram and the columns they join', () => {
    const story: Chart = {
      type: 'sequence',
      title: 'Where an order is saved',
      lanes: [{ name: 'Order' }, { name: 'OrderRepository' }, { name: 'Warehouse' }],
      steps: [
        {
          from: 0,
          to: 2,
          name: 'Warehouse>>reserve:',
          selector: 'reserve:',
          found: true,
          method: m('Warehouse', 'reserve:').method,
        },
        {
          from: 0,
          to: 1,
          name: 'OrderRepository>>store:',
          selector: 'store:',
          found: true,
          method: m('OrderRepository', 'store:').method,
        },
      ],
      tour: [
        { at: 'Warehouse>>reserve:', note: '', lit: [0] },
        { at: 'OrderRepository>>store:', note: 'keeps it', lit: [1], answer: true },
      ],
      tourStart: 1,
    };
    mount(story);

    const litSteps = [...document.querySelectorAll('#plot g.step')].map((g) =>
      g.classList.contains('lit'),
    );
    const litLanes = [...document.querySelectorAll('#plot g.lane')]
      .filter((g) => g.classList.contains('lit'))
      .map((g) => g.getAttribute('data-lane-name'));
    expect(litSteps).toEqual([false, true]);
    expect(litLanes).toEqual(['Order', 'OrderRepository']);
  });

  describe('a "where" answer drawn as a sequence diagram', () => {
    const step = (k: number, className: string, selector: string) => ({
      from: 0,
      to: k,
      name: `${className}>>${selector}`,
      selector,
      found: true,
      method: m(className, selector).method,
    });
    const story: Chart = {
      type: 'sequence',
      title: 'Where a Dictionary grows',
      lanes: [{ name: 'Dictionary' }, { name: 'Dictionary' }, { name: 'Dictionary' }],
      steps: [
        step(0, 'Dictionary', 'at:put:'),
        step(1, 'Dictionary', 'addNewAssociation:hash:'),
        step(2, 'Dictionary', 'rebuild'),
      ],
      tour: [
        { at: 'Dictionary>>at:put:', note: 'a new key', lit: [0] },
        { at: 'Dictionary>>addNewAssociation:hash:', note: 'checks the room left', lit: [1] },
        { at: 'Dictionary>>rebuild', note: 'grows the table', lit: [2], answer: true },
      ],
      tourStart: 2,
    };
    const litSteps = () =>
      [...document.querySelectorAll('#plot g.step')]
        .filter((g) => g.classList.contains('lit'))
        .map((g) => g.getAttribute('data-node'));
    const count = () => document.getElementById('tourCount')!.textContent;
    const toldList = () => posted.filter((p) => p.command === 'stepPicked');

    it('opens on the step where it happens, counting steps as the list of steps does', () => {
      mount(story);

      expect(litSteps()).toEqual(['2']);
      expect(count()).toBe('Step 3 of 3');
      expect(document.getElementById('tourText')!.textContent).toBe(
        'Where it happens: Dictionary>>rebuild: grows the table',
      );
      expect(toldList()).toEqual([{ command: 'stepPicked', index: 2 }]);
    });

    it('dims the frames and dictionary names while one step is lit, but not when every step is', () => {
      const svg = () => document.querySelector('#plot svg')!;
      const css = chartHtml();
      mount({
        ...story,
        frames: [{ kind: 'opt', sections: [{ condition: 'no room left', first: 2, last: 2 }] }],
      } as Chart);

      const onOneStep = [
        svg().classList.contains('touring'),
        svg().classList.contains('all-stops'),
      ];
      click('tourAll');

      expect(onOneStep).toEqual([true, false]);
      expect(svg().classList.contains('all-stops')).toBe(true);
      expect(css).toMatch(
        /svg\.touring:not\(\.all-stops\) g\.frame, #plot svg\.touring:not\(\.all-stops\) g\.zone[^{]*\{ opacity: \.6; \}/,
      );
    });

    it('fades the rest only lightly, and brings back whatever the pointer is over', () => {
      const css = chartHtml();

      const faded = /svg\.touring g\.step:not\(\.lit\)[^{]*\{ opacity: ([.\d]+); \}/.exec(css);

      expect(Number(faded![1])).toBeGreaterThanOrEqual(0.5);
      expect(css).toMatch(/svg\.touring g\.step:hover[^{]*\{ opacity: 1; \}/);
      expect(css).toMatch(/svg\.touring g\.frame:hover[^{]*\{ opacity: 1; \}/);
    });

    it('brings back every step inside a box while the pointer is over the box', () => {
      mount({
        ...story,
        frames: [{ kind: 'loop', sections: [{ condition: 'each key', first: 0, last: 1 }] }],
      } as Chart);
      const box = document.querySelector('#plot .frame[data-frame="loop"]')!;
      const shown = () =>
        [...document.querySelectorAll('#plot g.step.hover-lit')].map((g) =>
          g.getAttribute('data-node'),
        );

      const step = document.querySelector('#plot g.step[data-node="1"]')!;

      box.dispatchEvent(new MouseEvent('mouseenter'));
      const over = shown();
      box.dispatchEvent(new MouseEvent('mouseleave', { relatedTarget: step }));
      const onAStepInside = shown();
      step.dispatchEvent(new MouseEvent('mouseleave', { relatedTarget: document.body }));

      expect(over).toEqual(['0', '1']);
      expect(onAStepInside).toEqual(['0', '1']);
      expect(shown()).toEqual([]);
    });

    it("makes a box's tag and condition stand out while the pointer is over the box", () => {
      mount({
        ...story,
        frames: [{ kind: 'loop', sections: [{ condition: 'each key', first: 0, last: 1 }] }],
      } as Chart);
      const box = document.querySelector('#plot .frame[data-frame="loop"]')!;

      box.dispatchEvent(new MouseEvent('mouseenter'));
      const over = box.classList.contains('hover-lit');
      box.dispatchEvent(new MouseEvent('mouseleave', { relatedTarget: document.body }));

      expect(over).toBe(true);
      expect(box.classList.contains('hover-lit')).toBe(false);
      expect(chartHtml()).toMatch(
        /g\.frame\.hover-lit[^{]*text\.condition[^{]*\{[^}]*font-weight: bold/,
      );
      expect(chartHtml()).toMatch(/svg\.touring g\.step\.hover-lit[^{]*\{ opacity: 1; \}/);
    });

    it('rings the number of the step where it happens, and no other', () => {
      mount(story);

      const ringed = [...document.querySelectorAll('#plot g.step')]
        .filter((g) => g.querySelector('.answer-mark'))
        .map((g) => g.getAttribute('data-node'));

      expect(ringed).toEqual(['2']);
    });

    it('moves the list of steps with it on Next and Back', () => {
      mount(story);

      click('tourBack');
      click('tourBack');
      click('tourNext');

      expect(count()).toBe('Step 2 of 3');
      expect(toldList().map((p) => p.index)).toEqual([2, 1, 0, 1]);
    });

    it('goes to the step of an arrow clicked, leaving the list to the click itself', () => {
      mount(story);
      posted = [];

      document
        .querySelectorAll('#plot g.step')[0]
        .dispatchEvent(new MouseEvent('click', { bubbles: true }));

      expect(litSteps()).toEqual(['0']);
      expect(count()).toBe('Step 1 of 3');
      expect(posted).toEqual([{ command: 'open', index: 0 }]);
    });

    it('goes to a step picked in the list, without telling the list back', () => {
      mount(story);
      posted = [];

      window.dispatchEvent(
        new MessageEvent('message', { data: { command: 'lightStep', index: 1 } }),
      );

      expect(litSteps()).toEqual(['1']);
      expect(count()).toBe('Step 2 of 3');
      expect(posted).toEqual([]);
    });

    it("keeps the user's zoom as Next moves through the steps", () => {
      mount(story);
      const plot = document.getElementById('plot')!;
      Object.defineProperty(plot, 'clientWidth', { value: 200, configurable: true });
      Object.defineProperty(plot, 'clientHeight', { value: 100, configurable: true });
      const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
        left: 0,
        top: 0,
        right: 400,
        bottom: 100,
        width: 400,
        height: 100,
      } as DOMRect);
      const level = () => (document.getElementById('zoomLevel') as HTMLInputElement).value;
      click('tourAll');
      button('#zoomOut').click();
      const zoomed = level();

      click('tourNext');
      rect.mockRestore();

      expect(level()).toBe(zoomed);
    });

    it('names every step where it happens on Show all', () => {
      mount(story);

      click('tourAll');

      expect(count()).toBe('All 3 steps');
      expect(document.getElementById('tourText')!.textContent).toBe(
        'Where it happens: step 3, Dictionary>>rebuild',
      );
    });
  });

  it('shows no tour bar, and dims nothing, for a diagram without a tour', () => {
    mount(graph);
    mount({ ...graph, tour: undefined });

    expect(bar().hidden).toBe(true);
    expect(document.querySelector('#plot svg')!.classList.contains('touring')).toBe(false);
  });
});

describe('a call graph or class diagram coloured by what the stone says', () => {
  const measured = (className: string, selector: string) => ({
    className,
    dictName: 'UserGlobals',
    isMeta: false,
    selector,
  });
  const node = (className: string, selector: string) => ({
    name: `${className}>>${selector}`,
    measured: [measured(className, selector)],
  });
  const graph: Chart = {
    type: 'callGraph',
    title: 'How an order is totalled',
    nodes: [node('Order', 'total'), node('OrderLine', 'price'), node('Money', 'times:')],
    calls: [
      { from: 0, to: 1, found: true },
      { from: 1, to: 2, found: true },
    ],
  };
  const measures = {
    'Order>>total': { lines: 12, senders: 3, versions: 9 },
    'OrderLine>>price': { lines: 4, senders: 0, versions: 1 },
    'Money>>times:': { lines: 3, senders: 40, versions: 3 },
  };
  const colourBy = (value: string) => {
    const select = document.getElementById('colourBy') as HTMLSelectElement;
    select.value = value;
    select.dispatchEvent(new Event('change'));
  };
  const asked = () => posted.filter((m) => m.command === 'measure').length;
  const shaded = () =>
    [...document.querySelectorAll('#plot [data-node]')]
      .filter((b) => b.querySelector('.heat'))
      .map((b) => b.getAttribute('data-node'));
  const send = (data: object) => api.onMessage({ data });

  it('offers to colour a graph of methods in the stone, and nothing else', () => {
    mount(graph);
    const offered = !document.getElementById('colourTools')!.hidden;
    mount({ ...graph, nodes: graph.nodes.map((n) => ({ name: n.name })) });

    expect(offered).toBe(true);
    expect(document.getElementById('colourTools')!.hidden).toBe(true);
  });

  it('reads the measures once, saying it is reading them until they come', () => {
    mount(graph);

    colourBy('changes');
    const whileReading = texts().join(' ');
    colourBy('length');
    send({ command: 'measures', measures });
    colourBy('unsent');

    expect(asked()).toBe(1);
    expect(whileReading).toContain('reading from the stone');
    expect(texts().join(' ')).not.toContain('reading from the stone');
  });

  it('shades the methods changed more than once, darker the more, and keys the scale', () => {
    mount(graph);
    colourBy('changes');

    send({ command: 'measures', measures });

    expect(shaded()).toEqual(['0', '2']);
    const fill = (i: number) =>
      document.querySelector(`#plot [data-node="${i}"] .heat`)!.getAttribute('fill');
    expect(fill(0)).not.toBe(fill(2));
    expect(texts()).toEqual(
      expect.arrayContaining(['Times changed:', '9 versions; uncoloured: 1']),
    );
  });

  it('picks out only the methods with no senders when coloured by that', () => {
    mount({ ...graph, colourBy: 'unsent', measures } as Chart);

    expect(shaded()).toEqual(['1']);
    expect(asked()).toBe(0);
  });

  it('says on hover what was read for a method', () => {
    mount({ ...graph, colourBy: 'length', measures } as Chart);

    document
      .querySelector('#plot [data-node="0"]')!
      .dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));

    expect(document.getElementById('tip')!.textContent).toContain('Length in lines: 12 lines');
  });

  it("shades a class by its methods, each method's row once its methods are shown", () => {
    const diagram = {
      type: 'callGraph',
      classes: true,
      title: 'Orders',
      nodes: [
        {
          name: 'Order',
          lines: ['subclass of Object', 'Order'],
          box: { vars: [], methods: ['total', 'printOn:'], state: 'existing' },
          measured: [measured('Order', 'total'), measured('Order', 'printOn:')],
        },
      ],
      calls: [],
      colourBy: 'unsent',
      measures: {
        'Order>>total': { lines: 2, senders: 1 },
        'Order>>printOn:': { lines: 5, senders: 0 },
      },
    } as unknown as Chart;
    mount(diagram);
    const before = document.querySelectorAll('#plot .heat').length;

    document
      .querySelector('[data-methods-of="0"]')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    document
      .querySelector('#plot [data-node="0"]')!
      .dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));

    expect(before).toBe(1);
    expect(document.querySelectorAll('#plot .heat')).toHaveLength(2);
    expect(document.getElementById('tip')!.textContent).toContain(
      '1 of its 2 methods have no senders found',
    );
  });

  it('says why the measures could not be read', () => {
    mount(graph);
    colourBy('length');

    send({ command: 'measures', error: 'the session that graph came from has logged out' });

    expect(texts().join(' ')).toContain(
      'could not be read: the session that graph came from has logged out',
    );
    expect(shaded()).toEqual([]);
  });

  it('keys the method history as unread, not every method as changed once, when it could not be read', () => {
    const noHistory = Object.fromEntries(
      Object.entries(measures).map(([k, m]) => [k, { lines: m.lines, senders: m.senders }]),
    );

    mount({ ...graph, colourBy: 'changes', measures: noHistory } as Chart);

    const key = texts().join(' ');
    expect(key).toContain('the method history could not be read');
    expect(key).not.toContain('every method has 1');
  });

  it('keys nothing as read when no method of the graph was found in the stone', () => {
    mount({ ...graph, colourBy: 'length', measures: {} } as Chart);

    expect(texts().join(' ')).toContain('nothing was read');
  });

  it('starts uncoloured when another graph replaces a coloured one', () => {
    mount({ ...graph, colourBy: 'unsent', measures } as Chart);

    send({ command: 'chart', chart: graph, source: '', when: '' });

    expect((document.getElementById('colourBy') as HTMLSelectElement).value).toBe('');
    expect(shaded()).toEqual([]);
  });
});

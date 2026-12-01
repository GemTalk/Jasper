// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { chartHtml } from '../chartPage';
import type { BarChart, Chart } from '../answerFormats';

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

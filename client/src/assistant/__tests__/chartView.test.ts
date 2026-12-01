// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { chartHtml } from '../chartPage';
import type { BarChart } from '../answerFormats';

interface ChartApi {
  onMessage(event: { data: unknown }): void;
  state(): { orientation: string; mode: string; sort: string; hidden: number[] };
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
function mount(chart: BarChart): void {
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

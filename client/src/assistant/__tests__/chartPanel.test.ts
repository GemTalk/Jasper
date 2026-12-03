import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import * as vscode from 'vscode';
import { ChartPanels } from '../chartPanel';
import type { BarChart, Chart, TableRow } from '../answerFormats';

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

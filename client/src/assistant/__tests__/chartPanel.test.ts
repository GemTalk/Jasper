import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import * as vscode from 'vscode';
import { ChartPanels } from '../chartPanel';
import type { BarChart, TableRow } from '../answerFormats';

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

  beforeEach(() => {
    vi.clearAllMocks();
    openRow = vi.fn(async () => {});
    charts = new ChartPanels({ openRow });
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
});

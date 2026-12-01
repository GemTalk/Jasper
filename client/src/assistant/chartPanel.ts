import * as vscode from 'vscode';
import type { Chart, TableRow } from './answerFormats';
import { chartHtml } from './chartPage';

export interface ChartPanelDeps {
  /** Open the class or method a bar stands for. */
  openRow(row: TableRow): Promise<void>;
}

type Inbound =
  | { command: 'ready' }
  | { command: 'open'; index: number }
  | { command: 'save'; format: 'svg' | 'png'; data: string }
  | { command: 'saveFailed' };

interface OpenChart {
  panel: vscode.WebviewPanel;
  chart: Chart;
  source: string;
  when: string;
}

/**
 * The Jasper Assistant's charts, each in an editor tab of its own, titled by the chart: the bottom
 * panel is too short for an axis. Showing a chart with a title already open redraws that tab.
 */
export class ChartPanels {
  private readonly open = new Map<string, OpenChart>();

  constructor(private readonly deps: ChartPanelDeps) {}

  /** Show `chart`, `source` naming where its numbers came from (the session) in its footer. */
  show(chart: Chart, source: string): void {
    const when = new Date().toLocaleString();
    const found = this.open.get(chart.title);
    if (found) {
      Object.assign(found, { chart, source, when });
      found.panel.reveal(undefined, true);
      this.post(found);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'jasperChart',
      chart.title,
      { viewColumn: vscode.ViewColumn.One, preserveFocus: true },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] },
    );
    const entry: OpenChart = { panel, chart, source, when };
    this.open.set(chart.title, entry);
    panel.webview.html = chartHtml();
    panel.webview.onDidReceiveMessage((m: Inbound) => void this.onMessage(entry, m));
    panel.onDidDispose(() => {
      if (this.open.get(entry.chart.title) === entry) this.open.delete(entry.chart.title);
    });
  }

  /** Bring the chart titled `title` to the front; false when none is open. */
  reveal(title: string): boolean {
    const found = this.open.get(title);
    found?.panel.reveal(undefined, true);
    return !!found;
  }

  private post(entry: OpenChart): void {
    void entry.panel.webview.postMessage({
      command: 'chart',
      chart: entry.chart,
      source: entry.source,
      when: entry.when,
    });
  }

  private async onMessage(entry: OpenChart, m: Inbound): Promise<void> {
    try {
      switch (m.command) {
        case 'ready':
          return this.post(entry);
        case 'open': {
          const row = entry.chart.type === 'line' ? undefined : entry.chart.rows[m.index];
          if (row?.opens) await this.deps.openRow({ cells: [row.label], opens: row.opens });
          return;
        }
        case 'save':
          return await save(entry.chart.title, m.format, m.data);
        case 'saveFailed':
          void vscode.window.showErrorMessage('Jasper could not draw the chart as a PNG image.');
          return;
      }
    } catch (e: unknown) {
      void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
    }
  }
}

async function save(title: string, format: 'svg' | 'png', data: string): Promise<void> {
  const name = title.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'chart';
  const uri = await vscode.window.showSaveDialog({
    title: 'Save the chart',
    defaultUri: vscode.Uri.file(`${name}.${format}`),
    filters: format === 'svg' ? { 'SVG image': ['svg'] } : { 'PNG image': ['png'] },
  });
  if (!uri) return;
  const bytes = format === 'svg' ? Buffer.from(data, 'utf8') : Buffer.from(data, 'base64');
  await vscode.workspace.fs.writeFile(uri, bytes);
}

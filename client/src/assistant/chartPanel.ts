import * as vscode from 'vscode';
import type { Chart, TableRow } from './answerFormats';
import { chartHtml } from './chartPage';

export interface ChartPanelDeps {
  /** Open the class or method a bar, frame or event stands for. */
  openRow(row: TableRow): Promise<void>;
  /** Open `code` in a new Workspace named `name`, saying it was profiled for `prompt`. */
  openWorkspace(name: string, code: string, prompt?: string): Promise<void>;
  /** Put `prompt` in the Jasper Assistant's message box, unsent, to change and send again. */
  editPrompt(prompt: string): void;
}

type Inbound =
  | { command: 'ready' }
  | { command: 'open'; index: number }
  | { command: 'save'; format: 'svg' | 'png'; data: string }
  | { command: 'saveFailed' }
  | { command: 'openCode' }
  | { command: 'copyCode' }
  | { command: 'copyPrompt' }
  | { command: 'editPrompt' };

interface OpenChart {
  panel: vscode.WebviewPanel;
  chart: Chart;
  source: string;
  when: string;
  prompt?: string;
}

/**
 * The Jasper Assistant's charts, each in an editor tab of its own, titled by the chart: the bottom
 * panel is too short for an axis. Showing a chart with a title already open redraws that tab.
 */
export class ChartPanels {
  private readonly open = new Map<string, OpenChart>();

  constructor(private readonly deps: ChartPanelDeps) {}

  /** Show `chart`, `source` naming where its numbers came from (the session) in its footer, and
   *  `prompt` the prompt to the assistant it answers, if any. */
  show(chart: Chart, source: string, prompt?: string): void {
    const when = new Date().toLocaleString();
    const found = this.open.get(chart.title);
    if (found) {
      Object.assign(found, { chart, source, when, prompt });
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
    const entry: OpenChart = { panel, chart, source, when, prompt };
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
      prompt: entry.prompt,
    });
  }

  private async onMessage(entry: OpenChart, m: Inbound): Promise<void> {
    try {
      switch (m.command) {
        case 'ready':
          return this.post(entry);
        case 'open': {
          const opens = whatOpens(entry.chart, m.index);
          if (opens) await this.deps.openRow({ cells: [], opens });
          return;
        }
        case 'save':
          return await save(entry.chart.title, m.format, m.data);
        case 'openCode':
          if (entry.chart.type === 'flame' && entry.chart.code) {
            await this.deps.openWorkspace(entry.chart.title, entry.chart.code, entry.prompt);
          }
          return;
        case 'copyCode':
          if (entry.chart.type === 'flame' && entry.chart.code) {
            await vscode.env.clipboard.writeText(entry.chart.code);
            void vscode.window.setStatusBarMessage('Copied the profiled code.', 3000);
          }
          return;
        case 'copyPrompt':
          if (entry.prompt) {
            await vscode.env.clipboard.writeText(entry.prompt);
            void vscode.window.setStatusBarMessage('Copied the prompt.', 3000);
          }
          return;
        case 'editPrompt':
          if (entry.prompt) this.deps.editPrompt(entry.prompt);
          return;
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

/** What the bar, frame or event at `index` opens, if anything: a line chart's points open nothing. */
function whatOpens(chart: Chart, index: number): TableRow['opens'] {
  if (chart.type === 'line') return undefined;
  if (chart.type === 'timeline') return chart.events[index]?.opens;
  if (chart.type === 'flame') {
    const method = chart.nodes[index]?.method;
    return method ? { kind: 'method', method } : undefined;
  }
  return chart.rows[index]?.opens;
}

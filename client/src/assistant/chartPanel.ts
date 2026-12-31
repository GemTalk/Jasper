import * as path from 'path';
import * as vscode from 'vscode';
import type { Chart, InspectWhat, TableRow } from './answerFormats';
import type { AskAbout } from './assistantPanel';
import { chartHtml } from './chartPage';
import { ASK_ABOUT_COMMAND } from '../omniSearch/assistantResultsView';
import { rememberDirectory, rememberedDirectory } from '../fileTransfer/directory';
import { type MeasuredMethod, type MethodMeasures, measureKey } from './queries/methodMeasures';
import {
  type QuickAsk,
  type QuickMessage,
  isQuickMessage,
  onQuickMessage,
  selectedLine,
} from './quickAsk';

export interface ChartPanelDeps {
  /** Open the class or method a bar, frame, event or call graph box stands for. */
  openRow(row: TableRow): Promise<void>;
  /** Open `code` in a new Workspace named `name`, saying it was profiled for `prompt`. */
  openWorkspace(name: string, code: string, prompt?: string): Promise<void>;
  /** Put `prompt` in the Jasper Assistant's message box, unsent, to change and send again. */
  editPrompt(prompt: string): void;
  /** Inspect what a reference graph's box stands for, in session `sessionId`, as `label`. */
  inspect?(sessionId: number, what: InspectWhat, label: string): Promise<void>;
  /** Show the proposal titled `title` at its changes to `className`. */
  openProposal?(title: string, className: string): Promise<void>;
  /** Show and select step `index` of the steps titled `title` in Assistant Results;
   *  false when those steps are no longer shown there. */
  showStep?(title: string, index: number): Promise<boolean>;
  /** Whether the Jasper Assistant is there to ask about a mark; without it the menu leaves
   *  Ask about this out. Absent means it is. */
  canAsk?(): boolean;
  /** Read what a graph's boxes are coloured by, for `methods`, in session `sessionId`. */
  measure?(sessionId: number, methods: MeasuredMethod[]): Promise<MethodMeasures>;
  /** What answers a question asked in the tab's Ask pop-up; undefined while the Jasper
   *  Assistant is off. */
  quickAsk?(): QuickAsk | undefined;
  /** Where the folder a chart is saved to is remembered, shared with File In and File Out. */
  store?: vscode.Memento;
}

type Inbound =
  | { command: 'ready' }
  | { command: 'open'; index: number }
  | { command: 'openLane'; index: number }
  | { command: 'stepPicked'; index: number }
  | { command: 'save'; format: 'svg' | 'png'; data: string }
  | { command: 'saveFailed' }
  | { command: 'openCode' }
  | { command: 'copyCode' }
  | { command: 'copyPrompt' }
  | { command: 'editPrompt' }
  | { command: 'measure' }
  | QuickMessage
  | {
      command: 'markMenu';
      action: 'copy' | 'ask' | 'openClass' | 'inspectClass';
      kind: MarkKind;
      index: number;
    };

/** What a right-click landed on: a bar or point's row, a flame graph's frame or a call graph's
 *  method, a timeline's event, or a timeline's lane. */
type MarkKind = 'row' | 'node' | 'event' | 'lane';

interface OpenChart {
  /** What it is about: its title, unless it was shown about something in particular. */
  subject: string;
  panel: vscode.WebviewPanel;
  chart: Chart;
  source: string;
  when: string;
  prompt?: string;
}

/**
 * The Jasper Assistant's charts, and the Inspectors' reference graphs, each in an editor tab of its
 * own, titled by the chart: the bottom panel is too short for an axis. Showing a chart about what
 * an open one is about (by default, one of the same title) redraws that tab.
 */
export class ChartPanels {
  private readonly open = new Map<string, OpenChart>();

  constructor(private readonly deps: ChartPanelDeps) {}

  /** Show `chart`, `source` naming where its numbers came from (the session) in its footer, and
   *  `prompt` the prompt to the assistant it answers, if any. `subject` says what it is about
   *  when its title alone may not, as for two objects that print alike: a chart about the same
   *  subject redraws its tab, and one about another opens its own, its title numbered. */
  show(chart: Chart, source: string, prompt?: string, subject = chart.title): void {
    const when = new Date().toLocaleString();
    const found = this.open.get(subject);
    if (found) {
      Object.assign(found, { chart, source, when, prompt });
      found.panel.reveal(undefined, true);
      this.post(found);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'jasperChart',
      this.freeTitle(chart.title),
      { viewColumn: vscode.ViewColumn.One, preserveFocus: true },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] },
    );
    const entry: OpenChart = { subject, panel, chart, source, when, prompt };
    this.open.set(subject, entry);
    panel.webview.html = chartHtml();
    panel.webview.onDidReceiveMessage((m: Inbound) => void this.onMessage(entry, m));
    panel.onDidDispose(() => {
      this.deps.quickAsk?.()?.stop(entry);
      if (this.open.get(subject) === entry) this.open.delete(subject);
    });
  }

  /** `title`, or `title (2)`, `(3)`… when an open tab already has it. */
  private freeTitle(title: string): string {
    const taken = new Set([...this.open.values()].map((e) => e.panel.title));
    if (!taken.has(title)) return title;
    let n = 2;
    while (taken.has(`${title} (${n})`)) n++;
    return `${title} (${n})`;
  }

  /** Light step `index` of the sequence diagram titled `title`, if one is open, as the user
   *  picks that step in its list of steps. */
  lightStep(title: string, index: number): void {
    const found = this.open.get(title);
    if (found?.chart.type !== 'sequence') return;
    void found.panel.webview.postMessage({ command: 'lightStep', index });
  }

  /** Bring the chart titled `title` to the front; false when none is open. */
  reveal(title: string): boolean {
    const found =
      this.open.get(title) ?? [...this.open.values()].find((e) => e.panel.title === title);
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
      canAsk: this.deps.canAsk?.() ?? true,
    });
  }

  /** Read the measures a graph is coloured by, once: they are kept with the chart, so choosing
   *  another colouring, or showing the tab again, reads nothing more. */
  private async measure(entry: OpenChart): Promise<void> {
    const { chart } = entry;
    if (chart.type !== 'callGraph') return;
    const reply = (m: { measures?: MethodMeasures; error?: string }) =>
      void entry.panel.webview.postMessage({ command: 'measures', ...m });
    if (chart.measures) return reply({ measures: chart.measures });
    const { sessionId } = chart;
    if (!this.deps.measure || sessionId === undefined) {
      return reply({ error: 'there is no session to read them from' });
    }
    const methods = new Map<string, MeasuredMethod>();
    for (const n of chart.nodes) for (const m of n.measured ?? []) methods.set(measureKey(m), m);
    try {
      chart.measures = await this.deps.measure(sessionId, [...methods.values()]);
      if (entry.chart === chart) reply({ measures: chart.measures });
    } catch (e: unknown) {
      if (entry.chart === chart) reply({ error: e instanceof Error ? e.message : String(e) });
    }
  }

  private async onMessage(entry: OpenChart, m: Inbound): Promise<void> {
    if (isQuickMessage(m)) {
      const about = m.command === 'quickStop' ? '' : chartAbout(entry, m.selection);
      return onQuickMessage(
        this.deps.quickAsk?.(),
        entry,
        m,
        about,
        entry.chart.title,
        (r) => void entry.panel.webview.postMessage(r),
      );
    }
    try {
      switch (m.command) {
        case 'ready':
          return this.post(entry);
        case 'open': {
          const { chart } = entry;
          const node = chart.type === 'callGraph' ? chart.nodes[m.index] : undefined;
          if (node?.inspects && chart.type === 'callGraph' && chart.sessionId !== undefined) {
            await this.deps.inspect?.(chart.sessionId, node.inspects, node.name);
            return;
          }
          if (chart.type === 'sequence' && (await this.deps.showStep?.(chart.title, m.index))) {
            return;
          }
          if (node?.proposal && this.deps.openProposal) {
            await this.deps.openProposal(node.proposal.title, node.proposal.className);
            return;
          }
          const opens = whatOpens(entry.chart, m.index);
          if (opens) await this.deps.openRow({ cells: [], opens });
          return;
        }
        case 'stepPicked':
          if (entry.chart.type === 'sequence')
            await this.deps.showStep?.(entry.chart.title, m.index);
          return;
        case 'openLane': {
          const lane = entry.chart.type === 'sequence' ? entry.chart.lanes[m.index] : undefined;
          if (lane && !lane.outside && lane.group !== undefined) {
            const classEntry = { dictIndex: 0, dictName: lane.group, className: lane.name };
            await this.deps.openRow({ cells: [], opens: { kind: 'class', entry: classEntry } });
          }
          return;
        }
        case 'save':
          return await save(entry.chart.title, m.format, m.data, this.deps.store);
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
        case 'measure':
          return await this.measure(entry);
        case 'markMenu': {
          if (m.action === 'inspectClass') {
            const { chart } = entry;
            const node = chart.type === 'callGraph' ? chart.nodes[m.index] : undefined;
            if (
              node?.inspectsClass &&
              chart.type === 'callGraph' &&
              chart.sessionId !== undefined
            ) {
              const { oop, name } = node.inspectsClass;
              await this.deps.inspect?.(chart.sessionId, { oop }, name);
            }
            return;
          }
          if (m.action === 'openClass') {
            const { chart } = entry;
            const opens = chart.type === 'callGraph' ? chart.nodes[m.index]?.opens : undefined;
            if (opens) await this.deps.openRow({ cells: [], opens });
            return;
          }
          const name = markName(entry.chart, m.kind, m.index);
          if (name === undefined) return;
          if (m.action === 'copy') {
            await vscode.env.clipboard.writeText(name);
            void vscode.window.setStatusBarMessage(`Copied ${name}`, 3000);
          } else {
            await vscode.commands.executeCommand(
              ASK_ABOUT_COMMAND,
              askAboutMark(entry, m.kind, m.index, name),
            );
          }
          return;
        }
        case 'saveFailed':
          void vscode.window.showErrorMessage('Jasper could not draw the chart as a PNG image.');
          return;
      }
    } catch (e: unknown) {
      void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
    }
  }
}

async function save(
  title: string,
  format: 'svg' | 'png',
  data: string,
  store: vscode.Memento | undefined,
): Promise<void> {
  const name = title.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'chart';
  const uri = await vscode.window.showSaveDialog({
    title: 'Save the chart',
    // A bare file name would be taken as one at the root of the disk.
    defaultUri: vscode.Uri.file(path.join(rememberedDirectory(store), `${name}.${format}`)),
    filters: format === 'svg' ? { 'SVG image': ['svg'] } : { 'PNG image': ['png'] },
  });
  if (!uri) return;
  const bytes = format === 'svg' ? Buffer.from(data, 'utf8') : Buffer.from(data, 'base64');
  try {
    await vscode.workspace.fs.writeFile(uri, bytes);
  } catch (e: unknown) {
    // VS Code's file system errors carry their own "Error: " at the front of the message.
    const reason = (e instanceof Error ? e.message : String(e)).replace(/^Error: /, '');
    void vscode.window.showErrorMessage(`Could not save the chart to ${uri.fsPath}: ${reason}`);
    return;
  }
  await rememberDirectory(store, path.dirname(uri.fsPath));
}

/** What the bar, frame, event or box at `index` opens, if anything: a line chart's points open
 *  nothing. */
function whatOpens(chart: Chart, index: number): TableRow['opens'] {
  if (chart.type === 'line') return undefined;
  if (chart.type === 'timeline') return chart.events[index]?.opens;
  if (chart.type === 'callGraph') {
    const node = chart.nodes[index];
    return node?.method ? { kind: 'method', method: node.method } : node?.opens;
  }
  if (chart.type === 'flame') {
    const method = chart.nodes[index]?.method;
    return method ? { kind: 'method', method } : undefined;
  }
  if (chart.type === 'sequence') {
    const method = chart.steps[index]?.method;
    return method ? { kind: 'method', method } : undefined;
  }
  return chart.rows[index]?.opens;
}

/** `Class>>selector`, or `Class class>>selector`, for a method a chart names. */
function methodName(opens: TableRow['opens']): string | undefined {
  if (opens?.kind !== 'method') return undefined;
  const m = opens.method;
  return `${m.className}${m.isMeta ? ' class' : ''}>>${m.selector}`;
}

/** The name of what a right-click landed on, in full: a method by its class and selector even
 *  where the chart shows only the selector. Undefined when it is no longer there. */
export function markName(chart: Chart, kind: MarkKind, index: number): string | undefined {
  if (kind === 'row' && chart.type === 'line') return chart.rows[index]?.label;
  if (kind === 'row' && (chart.type === undefined || chart.type === 'bar')) {
    const row = chart.rows[index];
    return row && (methodName(row.opens) ?? row.label);
  }
  if (kind === 'node' && (chart.type === 'flame' || chart.type === 'callGraph')) {
    return chart.nodes[index]?.name;
  }
  if (kind === 'node' && chart.type === 'sequence') return chart.steps[index]?.name;
  if (kind === 'event' && chart.type === 'timeline') {
    const e = chart.events[index];
    return e && (methodName(e.opens) ?? chart.lanes[e.lane]);
  }
  if (kind === 'lane' && chart.type === 'timeline') return chart.lanes[index];
  return undefined;
}

/** What the chat is told when the user asks about `name` from the chart in `entry`: the chart, the
 *  prompt that made it, and what the chart says about that one thing. */
function askAboutMark(entry: OpenChart, kind: MarkKind, index: number, name: string): AskAbout {
  const { chart } = entry;
  const facts: string[] = [];
  if (
    kind === 'row' &&
    (chart.type === undefined || chart.type === 'bar' || chart.type === 'line')
  ) {
    const row = chart.rows[index];
    const column = chart.type === 'line' ? chart.xColumn : chart.labelColumn;
    facts.push(`${column}: ${row.label}`);
    chart.series.forEach((s, k) => facts.push(`${s}: ${row.values[k]}`));
  } else if (kind === 'node' && chart.type === 'flame') {
    const n = chart.nodes[index];
    facts.push(
      `${n.total} of the run's ${chart.samples} samples (${chart.ms} ms) were in it or what it ` +
        `called, ${n.self} in it alone`,
    );
  } else if (kind === 'node' && chart.type === 'callGraph') {
    const n = chart.nodes[index];
    const names = (ends: number[]) => ends.map((i) => chart.nodes[i].name).join(', ');
    const callers = chart.calls.filter((c) => c.to === index && c.from !== index);
    const callees = chart.calls.filter((c) => c.from === index && c.to !== index);
    const word = chart.edgeWord;
    if (n.note) facts.push(`the note "${n.note}"`);
    if (chart.classes) {
      const ends = chart.calls.filter((c) => c.from === index || c.to === index);
      if (n.box && n.box.state !== 'existing') {
        facts.push(`it is ${n.box.state} by changes proposed and not applied yet`);
      }
      facts.push(...ends.flatMap((c) => c.says ?? []));
      return factsMessage(entry, name, facts);
    }
    if (callers.length) {
      const from = names(callers.map((c) => c.from));
      facts.push(word ? `${from} ${word} it` : `it is called by ${from}`);
    }
    if (callees.length) facts.push(`it ${word ?? 'calls'} ${names(callees.map((c) => c.to))}`);
  } else if (kind === 'node' && chart.type === 'sequence') {
    const step = chart.steps[index];
    const lane = (i: number) => chart.lanes[i].name;
    facts.push(`it is step ${index + 1} of ${chart.steps.length}`);
    facts.push(
      chart.lanes[step.from].outside
        ? `${lane(step.from)} starts it`
        : `${lane(step.from)} sends it to ${lane(step.to)}`,
    );
    if (step.waits) facts.push(`before it the steps wait ${step.waits}`);
    if (step.note) facts.push(`the note "${step.note}"`);
    if (!step.found) facts.push("the sender's code does not send this selector");
  } else if (kind === 'event' && chart.type === 'timeline') {
    const e = chart.events[index];
    facts.push(`${chart.laneColumn}: ${chart.lanes[e.lane]}`, `Event: ${e.label}`);
    e.details.forEach(([k, v]) => facts.push(`${k}: ${v}`));
  }
  return factsMessage(entry, name, facts);
}

/** The most of a chart's data a quick question carries. */
const CHART_DATA_LIMIT = 6000;

/** What Claude is told a chart tab shows, for a quick question asked in it. */
function chartAbout(entry: OpenChart, selection?: string): string {
  const data = JSON.stringify(entry.chart);
  const cut =
    data.length > CHART_DATA_LIMIT ? data.slice(0, CHART_DATA_LIMIT) + '... (cut short)' : data;
  const asked = entry.prompt ? `\nIt answers the prompt: ${entry.prompt}` : '';
  return `The user is looking at a ${entry.chart.type} chart titled "${entry.chart.title}", from ${entry.source}.${asked}\nIts data: ${cut}${selectedLine(selection)}`;
}

function factsMessage({ chart, prompt }: OpenChart, name: string, facts: string[]): AskAbout {
  return {
    label: `${chart.title}: ${name}`,
    context: [
      `The user is looking at the chart "${chart.title}"` +
        (prompt ? `, made for their prompt "${prompt}".` : '.'),
      `They are asking about ${name}` +
        (facts.length ? `, where the chart shows ${facts.join('; ')}.` : '.'),
    ].join('\n'),
  };
}

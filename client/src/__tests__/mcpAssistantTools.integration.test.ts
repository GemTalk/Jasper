// The assistant's display tools, end to end on a real stone: the tool handler, the Smalltalk it
// composes around the model's code, and what reaches Jasper's display. The queries have tests of
// their own; this is the layer above them, where the model's code is wrapped and the result read.
import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import { useIntegrationTest } from './useIntegrationTest';
import { GciLibrary } from '../gciLibrary';
import { testActiveSession } from './testActiveSession';
import { registerMcpTools, type McpUiHooks } from '../mcpTools';
import { answerChart, type AnswerData } from '../assistant/answerFormats';
import { executeFetchString } from '../browserQueries';

type Handler = (
  args: Record<string, unknown>,
) => Promise<{ content: Array<{ type: string; text: string }>; isError?: boolean }>;

describe("the assistant's display tools on the stone (integration)", () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
  });

  let ui: McpUiHooks;
  let tools: Map<string, Handler>;
  beforeEach(() => {
    ui = {
      showRegexSearch: vi.fn(async () => 'shown'),
      showMethodList: vi.fn(async () => 'shown'),
      showClassList: vi.fn(async () => 'shown'),
      showHierarchy: vi.fn(async () => 'shown'),
      showTrail: vi.fn(async () => 'shown'),
      showTable: vi.fn(async () => 'shown'),
      showProfile: vi.fn(async () => 'shown'),
      showCallGraph: vi.fn(async () => 'shown'),
      showCodeHighlights: vi.fn(async () => 'shown'),
      showProposal: vi.fn(async () => 'shown'),
      showClass: vi.fn(async () => 'shown'),
      showMethodHistory: vi.fn(async () => 'shown'),
      showConfiguration: vi.fn(async () => 'shown'),
      showExample: vi.fn(async () => 'shown'),
      maxMethods: () => 200,
    };
    tools = new Map();
    const server = {
      tool: (name: string, _d: string, _s: unknown, handler: Handler) => tools.set(name, handler),
    };
    registerMcpTools(
      server as unknown as Parameters<typeof registerMcpTools>[0],
      () => testActiveSession(gci, handle),
      () => {},
      ui,
    );
  });

  it("shows a table of what the model's code answers", async () => {
    const reply = await tools.get('show_table_in_jasper')!({
      title: 'Sizes',
      columns: ['Class', 'Instance variables'],
      code: '{ Set. OrderedCollection } collect: [:c | { c name. c instSize }]',
    });

    expect(reply.isError).toBeUndefined();
    const [, columns, rows] = vi.mocked(ui.showTable).mock.calls[0];
    expect(columns).toEqual(['Class', 'Instance variables']);
    expect(rows.map((r) => r.cells[0])).toEqual(['Set', 'OrderedCollection']);
  });

  it('draws a timeline from locks sampled the way its description suggests', async () => {
    const code = `| rows | rows := OrderedCollection new.
System writeLock: UserGlobals.
[3 timesRepeat: [
  System systemLocks keysAndValuesDo: [:sid :locks |
    (locks at: 2) do: [:obj | rows add: { 'Session ', sid printString. 'write lock'. DateAndTime now. nil. obj class name }]].
  (Delay forMilliseconds: 50) wait]] ensure: [System removeLock: UserGlobals].
rows`;

    const reply = await tools.get('show_timeline_in_jasper')!({
      title: 'Who held which lock',
      columns: ['Session', 'Lock', 'Start', 'End', 'Object'],
      code,
    });

    expect(reply.isError).toBeUndefined();
    const [title, columns, rows, chart] = vi.mocked(ui.showTable).mock.calls[0];
    expect(chart).toBe('timeline');
    const data: AnswerData = { kind: 'table', title, columns, rows, chart };
    const timeline = answerChart(data, 'timeline');
    expect(timeline?.type).toBe('timeline');
    expect(timeline && 'events' in timeline ? timeline.events.length : 0).toBeGreaterThanOrEqual(3);
  });

  // Profiling is several times slower on CI's machines than on a desktop: little work, and room.
  it('profiles code and hands Jasper the call tree', async () => {
    const reply = await tools.get('profile_in_jasper')!({
      title: 'Filling a Set',
      code: '| s | s := Set new. 1 to: 10000 do: [:i | s add: i printString]. s size',
    });

    expect(reply.isError).toBeUndefined();
    const [title, , profile] = vi.mocked(ui.showProfile).mock.calls[0];
    expect(title).toBe('Filling a Set');
    expect(profile.samples).toBeGreaterThan(0);
  }, 60_000);

  it('shows a trail of methods that exist, naming the step that does not', async () => {
    const reply = await tools.get('show_trail_in_search')!({
      title: 'Adding to a collection',
      steps: [
        { className: 'OrderedCollection', selector: 'add:', note: 'adds at the end' },
        { className: 'OrderedCollection', selector: 'noSuchSelectorHere', note: 'not there' },
      ],
    });

    const [, found] = vi.mocked(ui.showTrail).mock.calls[0];
    expect(found.map((s) => s.method.selector)).toEqual(['add:']);
    expect(reply.content[0].text).toContain('OrderedCollection>>noSuchSelectorHere');
  });

  it("highlights code quoted from a method's source as the stone holds it, on the lines it is on", async () => {
    // A class of the test's own: a kernel method's source differs between releases. The harness
    // aborts after each test, which takes the class away again.
    const exec = (code: string) => executeFetchString(testActiveSession(gci, handle), code);
    exec(
      `Object subclass: 'JasperHighlightDemo' instVarNames: #() classVars: #() classInstVars: #() ` +
        `poolDictionaries: #() inDictionary: UserGlobals options: #(). 'ok'`,
    );
    exec(
      `JasperHighlightDemo compileMethod: 'sumOf: anArray\n\t| total |\n\ttotal := 0.\n\t1 to: anArray size - 1 do: [:i | total := total + (anArray at: i)].\n\t^total' ` +
        `dictionaries: System myUserProfile symbolList category: #demo environmentId: 0. 'ok'`,
    );

    const reply = await tools.get('highlight_code_in_jasper')!({
      title: 'The loop that skips the last element',
      className: 'JasperHighlightDemo',
      selector: 'sumOf:',
      highlights: [
        { code: '1 to: anArray size - 1 do:', note: 'stops one short', problem: true },
        { code: 'total := 0' },
      ],
    });

    expect(reply.isError).toBeUndefined();
    const [, method, , found] = vi.mocked(ui.showCodeHighlights).mock.calls[0];
    expect([method.className, method.selector, method.dictName]).toEqual([
      'JasperHighlightDemo',
      'sumOf:',
      'UserGlobals',
    ]);
    expect(found.map((h) => h.lines)).toEqual([[[4, 4]], [[3, 3]]]);
  });

  it('reports code that does not compile as an error the model can read, showing nothing', async () => {
    const reply = await tools.get('show_table_in_jasper')!({
      title: 'Broken',
      columns: ['A'],
      code: '{ 1 + }',
    });

    expect(reply.isError).toBe(true);
    expect(ui.showTable).not.toHaveBeenCalled();
  });
});

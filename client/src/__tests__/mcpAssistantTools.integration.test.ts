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
      showSequence: vi.fn(async () => 'shown'),
      showMethodCards: vi.fn(async () => 'shown'),
      showClassDiagram: vi.fn(async () => 'diagram shown.'),
      proposals: vi.fn(() => []),
      showCodeHighlights: vi.fn(async () => 'shown'),
      showObject: vi.fn(async () => 'shown'),
      readDebuggerStack: vi.fn(async () => 'stack'),
      markDebuggerFrames: vi.fn(async () => 'shown'),
      showReferences: vi.fn(async () => 'shown'),
      afterScan: vi.fn(async () => {}),
      showRootPath: vi.fn(async () => 'shown'),
      showProposal: vi.fn(async () => 'shown'),
      showClass: vi.fn(async () => 'shown'),
      showMethodHistory: vi.fn(async () => 'shown'),
      showConfiguration: vi.fn(async () => 'shown'),
      runTests: vi.fn(async () => 'tests run'),
      debugTest: vi.fn(async () => 'test debugged'),
      showExample: vi.fn(async () => 'shown'),
      startRefactoring: vi.fn(async () => 'shown'),
      undoLast: vi.fn(async () => 'shown'),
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
[System writeLock: UserGlobals.
 3 timesRepeat: [
  ([System systemLocks] on: ImproperOperation do: [:e | e number = 2139 ifTrue: [e retry] ifFalse: [e pass]])
    keysAndValuesDo: [:sid :locks |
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

  it("shows a sequence of steps between methods that exist, checking each against its caller's code", async () => {
    const reply = await tools.get('show_sequence_diagram_in_jasper')!({
      title: 'Printing an object',
      steps: [
        { callee: 'Object>>printString', note: 'asked for its print string' },
        { caller: 'Object>>printString', callee: 'Object>>halt' },
        { caller: 'Object>>printString', callee: 'Object>>noSuchSelectorHere' },
      ],
    });

    const [, , sequence] = vi.mocked(ui.showSequence).mock.calls[0];
    expect(sequence.steps.map((st) => [st.from, st.to, st.found])).toEqual([
      [undefined, 0, true],
      [0, 1, false],
    ]);
    expect(reply.content[0].text).toContain('Object>>noSuchSelectorHere');
  });

  it("lays out method cards holding each method's code, checking each line against the sender's code", async () => {
    const reply = await tools.get('show_method_cards_in_jasper')!({
      title: 'Printing an object',
      cards: [
        { method: 'Object>>printString', note: 'asked for its print string' },
        { method: 'Object>>printOn:' },
        { method: 'Object>>noSuchSelectorHere' },
      ],
      links: [
        { from: 'Object>>printString', to: 'Object>>printOn:' },
        { from: 'Object>>printOn:', to: 'Object>>printString' },
      ],
    });

    const [, , cards] = vi.mocked(ui.showMethodCards).mock.calls[0];
    expect(cards.cards.map((c) => c.method.selector)).toEqual(['printString', 'printOn:']);
    expect(cards.cards[0].source).toContain('printString');
    expect(cards.cards[0].sends).toContain('printOn:');
    expect(cards.links.map((l) => [l.from, l.to, l.found])).toEqual([
      [0, 1, true],
      [1, 0, false],
    ]);
    expect(reply.content[0].text).toContain('Object>>noSuchSelectorHere');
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

  it('inspects what the code answers, holding it for the session, and tells the model what it holds', async () => {
    const reply = await tools.get('inspect_in_jasper')!({
      title: 'A small dictionary',
      code: "| d | d := Dictionary new. d at: 'port' put: 8080. d",
    });

    expect(reply.isError).toBeUndefined();
    const [title, object, sessionId] = vi.mocked(ui.showObject).mock.calls[0];
    expect([title, object.className, object.itemKind, object.itemCount, sessionId]).toEqual([
      'A small dictionary',
      'Dictionary',
      'entries',
      1,
      testActiveSession(gci, handle).id,
    ]);
    expect(object.items.map((r) => [r.label, r.value])).toEqual([["'port'", '8080']]);
    expect(reply.content[0].text).toContain("- 'port': 8080 (SmallInteger)");
    const held = executeFetchString(
      testActiveSession(gci, handle),
      `((SessionTemps current at: #JasperAssistantInspected) includes: (Object _objectForOop: ${object.oop})) printString`,
    );
    expect(held).toBe('true');
  });

  it("inspects an object's instance variables, and nil", async () => {
    await tools.get('inspect_in_jasper')!({ title: 'An association', code: '#a -> 1' });
    await tools.get('inspect_in_jasper')!({ title: 'Nothing', code: 'nil' });

    const [[, assoc], [, nothing]] = vi.mocked(ui.showObject).mock.calls;
    expect(assoc.slots.map((r) => r.label)).toEqual(['key', 'value']);
    expect([nothing.className, nothing.printString]).toEqual(['UndefinedObject', 'nil']);
  });

  it('shows what points at an object, with the object as the stone prints it', async () => {
    const reply = await tools.get('show_references_in_jasper')!({
      title: 'What points at Array',
      code: 'Globals at: #Array',
    });

    expect(reply.isError).toBeUndefined();
    const [, found] = vi.mocked(ui.showReferences).mock.calls[0];
    expect([found.target.className, found.target.printString]).toEqual(['Array class', 'Array']);
    expect(found.groups.length).toBeGreaterThan(0);
    expect(reply.content[0].text).toMatch(/\d+ class(es)? points? at it/);
  });

  it('shows the path from a root to an object, ending at the object', async () => {
    const reply = await tools.get('show_path_to_root_in_jasper')!({
      title: "Why Array's entry in Globals is alive",
      code: 'Globals associationAt: #Array',
    });

    expect(reply.isError).toBeUndefined();
    const [, found] = vi.mocked(ui.showRootPath).mock.calls[0];
    expect(found.steps.at(-1)?.className).toBe('SymbolAssociation');
    expect(found.steps.length).toBeGreaterThan(1);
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

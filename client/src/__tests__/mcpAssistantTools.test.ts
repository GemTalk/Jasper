import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));
vi.mock('../browserQueries', () => {
  const executeFetchString = vi.fn((_session: unknown, _code: string) => '');
  return {
    executeFetchString,
    queuedNbQueryExecutorUsing: vi.fn(
      (session: unknown) => (code: string) => Promise.resolve(executeFetchString(session, code)),
    ),
    getMethodSource: vi.fn(() => ''),
    BrowserQueryError: class BrowserQueryError extends Error {},
  };
});

import { z } from 'zod';
import * as queries from '../browserQueries';
import { AssistantConnection, McpUiHooks, registerMcpTools, timesItself } from '../mcpTools';
import type { Proposal } from '../assistant/proposedChanges';
import { fakeActiveSession } from './fakeActiveSession';

type Handler = (
  args: Record<string, unknown>,
) => Promise<{ content: Array<{ type: string; text: string }>; isError?: boolean }>;

const transactionMayHaveMoved = vi.fn();

const descriptions = new Map<string, string>();

function register(ui: McpUiHooks | undefined, assistant?: AssistantConnection) {
  const tools = new Map<string, Handler>();
  const server = {
    tool: (name: string, description: string, _schema: unknown, handler: Handler) => {
      descriptions.set(name, description);
      tools.set(name, handler);
    },
  };
  registerMcpTools(
    server as unknown as Parameters<typeof registerMcpTools>[0],
    () => fakeActiveSession({ id: 1, gci: {}, handle: {}, stoneVersion: '3.7.4' }),
    transactionMayHaveMoved,
    ui,
    assistant,
  );
  return tools;
}

function fakeUi(): McpUiHooks {
  return {
    showRegexSearch: vi.fn(async () => 'regex shown'),
    showMethodList: vi.fn(async () => 'methods shown.'),
    showClassList: vi.fn(async () => 'classes shown.'),
    showHierarchy: vi.fn(async () => 'hierarchy shown.'),
    showTrail: vi.fn(async () => 'trail shown.'),
    showTable: vi.fn(async () => 'table shown.'),
    showProfile: vi.fn(async () => 'profile shown.'),
    showCallGraph: vi.fn(async () => 'graph shown.'),
    showSequence: vi.fn(async () => 'sequence shown.'),
    showMethodCards: vi.fn(async () => 'cards shown.'),
    showClassDiagram: vi.fn(async () => 'diagram shown.'),
    proposals: vi.fn(() => []),
    showCodeHighlights: vi.fn(async () => 'highlights shown.'),
    showObject: vi.fn(async () => 'object shown.'),
    readDebuggerStack: vi.fn(async () => 'stack: 7'),
    markDebuggerFrames: vi.fn(async () => 'frames marked.'),
    showReferences: vi.fn(async () => 'references shown.'),
    showRootPath: vi.fn(async () => 'path shown.'),
    afterScan: vi.fn(async () => {}),
    showProposal: vi.fn(async () => 'proposal shown.'),
    showClass: vi.fn(async () => 'class shown'),
    showMethodHistory: vi.fn(async () => 'history shown'),
    showConfiguration: vi.fn(async () => 'configuration shown'),
    runTests: vi.fn(async () => 'tests run'),
    debugTest: vi.fn(async () => 'test debugged'),
    showExample: vi.fn(async () => 'example shown'),
    startRefactoring: vi.fn(async () => 'refactoring opened'),
    undoLast: vi.fn(async () => 'undo opened'),
    maxMethods: () => 200,
  };
}

/** What the stone answers each query the tools send, told apart by a phrase of its code. */
function stoneAnswers(answers: Array<[RegExp, string]>): void {
  vi.mocked(queries.executeFetchString).mockImplementation((_session, code: string) => {
    const hit = answers.find(([re]) => re.test(code));
    return hit ? hit[1] : '';
  });
}

const CLASSES = /seen := IdentitySet new/;
const METHODS = /respondsTo: #inClass/;
const CHAINS = /k := k superclass/;
const TABLE = /tableRows := \[/;
const TRAIL = /found doWithIndex:/;
const method = (cls: string, sel: string) => `UserGlobals\t${cls}\t0\t${sel}\taccessing\t0`;

const UI_TOOLS = [
  'read_debugger_stack',
  'mark_frames_in_jasper',
  'highlight_code_in_jasper',
  'inspect_in_jasper',
  'show_references_in_jasper',
  'show_path_to_root_in_jasper',
  'profile_in_jasper',
  'propose_changes_in_jasper',
  'show_bar_chart_in_jasper',
  'show_call_graph_in_jasper',
  'show_sequence_diagram_in_jasper',
  'show_method_cards_in_jasper',
  'show_class_diagram_in_jasper',
  'show_classes_in_search',
  'show_configuration_in_jasper',
  'run_tests_in_jasper',
  'debug_test_in_jasper',
  'show_example_in_workspace',
  'show_hierarchy_in_search',
  'show_line_chart_in_jasper',
  'show_method_history_in_jasper',
  'show_methods_in_search',
  'show_regex_source_search',
  'show_table_in_jasper',
  'show_timeline_in_jasper',
  'show_trail_in_search',
  'rename_method_in_jasper',
  'rename_instance_variable_in_jasper',
  'push_methods_in_jasper',
  'move_methods_in_jasper',
  'move_class_in_jasper',
  'move_instance_variable_in_jasper',
  'rename_class_in_jasper',
  'change_method_signature_in_jasper',
  'rename_class_variable_in_jasper',
  'add_instance_variable_in_jasper',
  'remove_instance_variable_in_jasper',
  'extract_superclass_in_jasper',
  'split_class_in_jasper',
  'undo_last_change_in_jasper',
];

describe('what a hierarchy tab holds', () => {
  it('the model is told to return the subclasses it talks about, so they appear in the tree', () => {
    register(fakeUi());

    expect(descriptions.get('show_hierarchy_in_search')).toContain(
      'Return every class your answer names: when you mention the subclasses of the classes you show, return them too, or they appear only in the chat.',
    );
  });
});

describe('what a lock timeline is told', () => {
  it('the model is told to retry reading the locks when a session logs out under it', () => {
    register(fakeUi());

    expect(descriptions.get('show_timeline_in_jasper')).toContain(
      '`[System systemLocks] on: ImproperOperation do: [:e | e number = 2139 ifTrue: [e retry] ifFalse: [e pass]]`',
    );
  });
});

describe('what a sequence diagram is told', () => {
  it('the model is told to draw a step that can end the story as a break frame, not in its note', () => {
    register(fakeUi());

    expect(descriptions.get('show_sequence_diagram_in_jasper')).toContain(
      'Where the story can end early (a refusal, an error signalled, an early ^), draw what happens instead as its own steps inside a break frame with that condition; when the method sends nothing on the way out, put the break around the step whose method ends it. The note of the step before says only what happens on the path drawn, never "refuse if" or "unless".',
    );
  });
});

describe("the assistant's tools that show answers in Jasper", () => {
  let ui: McpUiHooks;
  let tools: Map<string, Handler>;

  beforeEach(() => {
    vi.clearAllMocks();
    ui = fakeUi();
    tools = register(ui);
  });

  it('are offered only to a window that can show them', () => {
    const without = [...register(undefined).keys()];

    expect(UI_TOOLS.filter((t) => tools.has(t))).toEqual(UI_TOOLS);
    expect(UI_TOOLS.filter((t) => without.includes(t))).toEqual([]);
  });

  it("open a method's history, on the class side when asked, and answer what it shows", async () => {
    const reply = await tools.get('show_method_history_in_jasper')!({
      className: 'OrderLine',
      selector: 'new',
      classSide: true,
    });

    expect(ui.showMethodHistory).toHaveBeenCalledWith('OrderLine', 'new', true, undefined);
    expect(reply.content[0].text).toBe('history shown');
  });

  it('open the session configuration, filtered to the parameters asked about', async () => {
    await tools.get('show_configuration_in_jasper')!({ filter: 'Cache' });

    expect(ui.showConfiguration).toHaveBeenCalledWith('Cache');
  });

  it('run the named tests in the Test Explorer, each in the dictionary it was named with', async () => {
    const reply = await tools.get('run_tests_in_jasper')!({
      title: 'Order tests',
      tests: [
        { className: 'OrderTest' },
        { className: 'LineTest', selectors: ['testTotal'], dictionary: 'Sales' },
      ],
    });

    expect(ui.runTests).toHaveBeenCalledWith('Order tests', [
      { className: 'OrderTest', selectors: undefined, dictName: undefined },
      { className: 'LineTest', selectors: ['testTotal'], dictName: 'Sales' },
    ]);
    expect(reply.content[0].text).toBe('tests run');
  });

  it('debug the named test in the Debugger, in the dictionary it was named with', async () => {
    const reply = await tools.get('debug_test_in_jasper')!({
      className: 'OrderTest',
      selector: 'testTotal',
      dictionary: 'Sales',
    });

    expect(ui.debugTest).toHaveBeenCalledWith({
      className: 'OrderTest',
      selector: 'testTotal',
      dictName: 'Sales',
    });
    expect(reply.content[0].text).toBe('test debugged');
  });

  it('show a method list under its title, in the shared method order', async () => {
    stoneAnswers([[METHODS, [method('Library', 'lend:to:'), method('Book', 'title')].join('\n')]]);

    await tools.get('show_methods_in_search')!({ title: 'Lending', code: 'x' });

    const [title, methods] = vi.mocked(ui.showMethodList).mock.calls[0];
    expect(title).toBe('Lending');
    expect(methods.map((m) => `${m.className}>>${m.selector}`)).toEqual([
      'Library>>lend:to:',
      'Book>>title',
    ]);
  });

  it('say so, and show nothing, when the code finds no methods', async () => {
    stoneAnswers([]);

    const result = await tools.get('show_methods_in_search')!({ title: 'None', code: 'x' });

    expect(result.content[0].text).toContain('nothing was shown');
    expect(ui.showMethodList).not.toHaveBeenCalled();
  });

  it('show a class list', async () => {
    stoneAnswers([[CLASSES, '1\tUserGlobals\tLibrary\n1\tUserGlobals\tBook\n']]);

    await tools.get('show_classes_in_search')!({ title: 'Classes', code: 'x' });

    const [, classes] = vi.mocked(ui.showClassList).mock.calls[0];
    expect(classes.map((c) => c.className)).toEqual(['Library', 'Book']);
  });

  it('show a hierarchy with each class’s superclasses', async () => {
    stoneAnswers([
      [CLASSES, '2\tGlobals\tSet\n'],
      [CHAINS, '2\tGlobals\tObject\t2\tGlobals\tCollection\t2\tGlobals\tSet\n'],
    ]);

    await tools.get('show_hierarchy_in_search')!({ title: 'Hierarchy of Set', code: 'x' });

    const [title, classes, chains] = vi.mocked(ui.showHierarchy).mock.calls[0];
    expect([title, classes.length]).toEqual(['Hierarchy of Set', 1]);
    expect(chains[0].map((c) => c.className)).toEqual(['Object', 'Collection', 'Set']);
  });

  it('show a trail, each step with its note, and name the steps that do not exist', async () => {
    stoneAnswers([[TRAIL, `${method('Library', 'lend:to:')}\t1`]]);

    const result = await tools.get('show_trail_in_search')!({
      title: 'How lending works',
      steps: [
        { className: 'Library', selector: 'lend:to:', note: 'checks the book is in' },
        { className: 'Library', selector: 'ghost', note: 'is not there' },
      ],
    });

    const [, found] = vi.mocked(ui.showTrail).mock.calls[0];
    expect(found.map((s) => s.note)).toEqual(['checks the book is in']);
    expect(result.content[0].text).toContain(
      'Left out, since no such method exists: Library>>ghost',
    );
  });

  it("highlight the code quoted from a method's source, each with its lines, and name the quotes not in it", async () => {
    const source = 'addAll: items\n\titems do: [:each | self add: each].\n\t^items';
    stoneAnswers([[TRAIL, `${method('Bag', 'addAll:')}\t1`]]);
    vi.mocked(queries.getMethodSource).mockReturnValue(source);

    const result = await tools.get('highlight_code_in_jasper')!({
      title: 'Where addAll: adds',
      className: 'Bag',
      selector: 'addAll:',
      highlights: [
        { code: 'self add: each', note: 'adds one at a time' },
        { code: 'coll removeAll', note: 'is not there' },
      ],
    });

    const [title, shownMethod, shownSource, found] = vi.mocked(ui.showCodeHighlights).mock.calls[0];
    expect([title, shownMethod.selector, shownSource]).toEqual([
      'Where addAll: adds',
      'addAll:',
      source,
    ]);
    expect(found).toEqual([
      { code: 'self add: each', note: 'adds one at a time', lines: [[2, 2]] },
    ]);
    expect(result.content[0].text).toBe(
      'highlights shown. Not in its source, so not highlighted: "coll removeAll".',
    );
  });

  it('look the method up on the class side, in the dictionary named, when asked', async () => {
    stoneAnswers([[TRAIL, `${method('Bag', 'new')}\t1`]]);
    vi.mocked(queries.getMethodSource).mockReturnValue('new\n\t^super new init');

    await tools.get('highlight_code_in_jasper')!({
      title: 'T',
      className: 'Bag',
      classSide: true,
      dictionary: 'Shapes',
      selector: 'new',
      highlights: [{ code: 'super new' }],
    });

    const lookup = vi
      .mocked(queries.executeFetchString)
      .mock.calls.map(([, code]) => code)
      .find((code) => TRAIL.test(code))!;
    expect(lookup).toContain('ifNotNil: [:c | c class]');
    expect(lookup).toContain('Shapes');
  });

  it('highlight an inherited method where it is defined, reading the source from there', async () => {
    stoneAnswers([[TRAIL, `${method('Collection', 'addAll:')}\t1`]]);
    vi.mocked(queries.getMethodSource).mockReturnValue('addAll: c\n\tc do: [:e | self add: e]');

    await tools.get('highlight_code_in_jasper')!({
      title: 'T',
      className: 'Bag',
      selector: 'addAll:',
      highlights: [{ code: 'self add: e' }],
    });

    const [, shownMethod] = vi.mocked(ui.showCodeHighlights).mock.calls[0];
    expect(shownMethod.className).toBe('Collection');
    expect(vi.mocked(queries.getMethodSource).mock.calls[0][1]).toBe('Collection');
  });

  it('read the source from the dictionary the method was found in, not the first class of its name', async () => {
    stoneAnswers([[TRAIL, `${method('Bag', 'new').replace('UserGlobals', 'Shapes')}\t1`]]);
    vi.mocked(queries.getMethodSource).mockReturnValue('new\n\t^super new init');

    await tools.get('highlight_code_in_jasper')!({
      title: 'T',
      className: 'Bag',
      dictionary: 'Shapes',
      selector: 'new',
      highlights: [{ code: 'super new' }],
    });

    expect(vi.mocked(queries.getMethodSource).mock.calls[0][5]).toBe('Shapes');
  });

  it('show the highlights in the session the source was read from', async () => {
    stoneAnswers([[TRAIL, `${method('Bag', 'new')}\t1`]]);
    vi.mocked(queries.getMethodSource).mockReturnValue('new\n\t^super new init');

    await tools.get('highlight_code_in_jasper')!({
      title: 'T',
      className: 'Bag',
      selector: 'new',
      highlights: [{ code: 'super new' }],
    });

    expect(vi.mocked(ui.showCodeHighlights).mock.calls[0][4]).toBe(1);
  });

  it('show nothing, and say why, when the session has uncommitted changes or the stone cannot scan', async () => {
    const run = async (scan: string) => {
      stoneAnswers([
        [/answer asOop printString/, '123'],
        [/allReferencesByParentClass/, scan],
      ]);
      return (await tools.get('show_references_in_jasper')!({ title: 'T', code: 'x' })).content[0]
        .text;
    };

    const dirty = await run('needsCommit');
    const refused = await run('unavailable\nnot a Pom oop');
    const none = await run('ok\t5\nend\t0\n');

    expect(ui.showReferences).not.toHaveBeenCalled();
    expect(dirty).toContain('uncommitted changes');
    expect(dirty).toContain('commit or abort first');
    expect(refused).toContain('not a Pom oop');
    expect(none).toBe('Nothing in the repository points at it, so nothing was shown.');
  });

  it('show what points at the object, and tell the model each class and count', async () => {
    stoneAnswers([
      [/answer asOop printString/, '123'],
      [/allReferencesByParentClass/, 'ok\t5\nOrder\t202\tUserGlobals\t12\t0\t\nend\t1\n'],
    ]);

    const reply = await tools.get('show_references_in_jasper')!({ title: 'Refs', code: 'x' });

    const [title, found] = vi.mocked(ui.showReferences).mock.calls[0];
    expect([title, found.groups.map((g) => [g.referrerClass, g.count])]).toEqual([
      'Refs',
      [['Order', 12]],
    ]);
    expect(reply.content[0].text).toBe(
      'references shown.\n1 class points at it, the most objects first:\n- Order: 12 objects',
    );
  });

  it('show no path to a root, and say why, when the session is dirty, the object is garbage, or the stone cannot scan', async () => {
    const run = async (scan: string) => {
      stoneAnswers([
        [/answer asOop printString/, '123'],
        [/GsSingleRefPathFinder/, scan],
      ]);
      return (await tools.get('show_path_to_root_in_jasper')!({ title: 'T', code: 'x' })).content[0]
        .text;
    };

    const dirty = await run('needsCommit');
    const garbage = await run('unreachable');
    const refused = await run('unavailable\nno repository');

    expect(ui.showRootPath).not.toHaveBeenCalled();
    expect(dirty).toContain('commit or abort first');
    expect(garbage).toContain('garbage');
    expect(refused).toContain('no repository');
  });

  it("refresh Jasper's views after each scan, which aborts the session, even one the stone refused", async () => {
    stoneAnswers([
      [/answer asOop printString/, '123'],
      [/allReferencesByParentClass|GsSingleRefPathFinder/, 'unavailable\nno repository'],
    ]);

    await tools.get('show_references_in_jasper')!({ title: 'Refs', code: 'x' });
    await tools.get('show_path_to_root_in_jasper')!({ title: 'Why', code: 'x' });

    expect(vi.mocked(ui.afterScan).mock.calls.length).toBe(2);
  });

  it('show a root as a path of the one object, and tell the model it is a root', async () => {
    stoneAnswers([
      [/answer asOop printString/, '7'],
      [/GsSingleRefPathFinder/, 'ok\t\n7\tUserProfile\t-\tanUserProfile\nend\t1\n'],
    ]);

    const reply = await tools.get('show_path_to_root_in_jasper')!({ title: 'Why', code: 'x' });

    const [, found] = vi.mocked(ui.showRootPath).mock.calls[0];
    expect(found.steps.map((s) => s.className)).toEqual(['UserProfile']);
    expect(reply.content[0].text).toContain('shows as a root of its own');
  });

  it('show the path to a root, and tell the model each step', async () => {
    stoneAnswers([
      [/answer asOop printString/, '123'],
      [
        /GsSingleRefPathFinder/,
        'ok\t\n5\tSet\t(element)\ta Set\n123\tOrder\t-\tan Order\nend\t2\n',
      ],
    ]);

    const reply = await tools.get('show_path_to_root_in_jasper')!({ title: 'Why', code: 'x' });

    const [title, found] = vi.mocked(ui.showRootPath).mock.calls[0];
    expect([title, found.steps.map((s) => [s.className, s.via])]).toEqual([
      'Why',
      [
        ['Set', '(element)'],
        ['Order', ''],
      ],
    ]);
    expect(reply.content[0].text).toBe(
      'path shown.\n1. Set: a Set, holding Order as an element\n2. Order: an Order',
    );
  });

  it('take at most a hundred pieces of code in one call', () => {
    const schemas = new Map<string, z.ZodRawShape>();
    registerMcpTools(
      {
        tool: (name: string, _d: string, schema: z.ZodRawShape) => schemas.set(name, schema),
      } as unknown as Parameters<typeof registerMcpTools>[0],
      () => undefined,
      () => {},
      ui,
    );
    const args = (n: number) => ({
      title: 'T',
      className: 'Bag',
      selector: 'addAll:',
      highlights: Array.from({ length: n }, (_, i) => ({ code: `x${i}` })),
    });
    const schema = z.object(schemas.get('highlight_code_in_jasper'));

    expect(schema.safeParse(args(100)).success).toBe(true);
    expect(schema.safeParse(args(101)).success).toBe(false);
  });

  it("read the Debugger's stack of the selected session, or one frame of it", async () => {
    const ui = fakeUi();
    const tools = register(ui);

    const whole = await tools.get('read_debugger_stack')!({});
    await tools.get('read_debugger_stack')!({ stack: '7', frame: 3 });

    expect(whole.content[0].text).toBe('stack: 7');
    expect(vi.mocked(ui.readDebuggerStack).mock.calls).toEqual([
      [1, undefined, undefined],
      [1, '7', 3],
    ]);
  });

  it('mark frames in the stack they were read from', async () => {
    const ui = fakeUi();
    const frames = [{ frame: 4, note: 'total was never set' }];

    await register(ui).get('mark_frames_in_jasper')!({ title: 'Why nil', stack: '7', frames });

    expect(ui.markDebuggerFrames).toHaveBeenCalledWith('Why nil', '7', frames, 1);
  });

  it("say why when the Debugger's stack cannot be read or marked", async () => {
    const ui = fakeUi();
    vi.mocked(ui.readDebuggerStack).mockRejectedValue(new Error('No Debugger is open'));
    vi.mocked(ui.markDebuggerFrames).mockRejectedValue(new Error('The Debugger has moved on'));
    const tools = register(ui);

    const read = await tools.get('read_debugger_stack')!({});
    const marked = await tools.get('mark_frames_in_jasper')!({
      title: 'Why nil',
      stack: '7',
      frames: [{ frame: 1, note: 'here' }],
    });

    expect(read).toMatchObject({ isError: true });
    expect(read.content[0].text).toContain('No Debugger is open');
    expect(marked).toMatchObject({ isError: true });
    expect(marked.content[0].text).toContain('The Debugger has moved on');
  });

  it('highlight nothing in a method that does not exist, or when none of the quotes is in it', async () => {
    stoneAnswers([]);
    vi.mocked(queries.getMethodSource).mockReturnValue('addAll: items\n\t^items');

    const missingMethod = await tools.get('highlight_code_in_jasper')!({
      title: 'T',
      className: 'Bag',
      selector: 'ghost',
      highlights: [{ code: '^items' }],
    });
    stoneAnswers([[TRAIL, `${method('Bag', 'addAll:')}\t1`]]);
    const missingCode = await tools.get('highlight_code_in_jasper')!({
      title: 'T',
      className: 'Bag',
      selector: 'addAll:',
      highlights: [{ code: 'self remove: x' }],
    });

    expect(ui.showCodeHighlights).not.toHaveBeenCalled();
    expect(missingMethod.content[0].text).toBe(
      'There is no method Bag>>ghost, so nothing was highlighted.',
    );
    expect(missingCode.content[0].text).toBe(
      'Nothing was highlighted. Not in its source, so not highlighted: "self remove: x".',
    );
  });

  it('show a call graph of the methods that exist, naming dashed calls and missing methods', async () => {
    stoneAnswers([
      [/_selectorPool/, '10'],
      [
        TRAIL,
        [
          `${method('Order', 'total')}\t1`,
          `${method('OrderLine', 'price')}\t2`,
          `${method('Money', '*')}\t3`,
        ].join('\n'),
      ],
    ]);

    const result = await tools.get('show_call_graph_in_jasper')!({
      title: 'How an order is totalled',
      calls: [
        { caller: 'Order>>total', callee: 'OrderLine>>price' },
        { caller: 'OrderLine>>price', callee: 'Money>>*' },
        { caller: 'Money>>*', callee: 'Ghost>>boo' },
      ],
      notes: [{ method: 'OrderLine>>price', note: 'quantity times unit price' }],
    });

    const [title, , graph] = vi.mocked(ui.showCallGraph).mock.calls[0];
    expect(title).toBe('How an order is totalled');
    expect(graph.methods.map((m) => m.note)).toEqual([
      undefined,
      'quantity times unit price',
      undefined,
    ]);
    expect(graph.calls.map((c) => c.found)).toEqual([true, false]);
    expect(result.content[0].text).toBe(
      'graph shown. Left out, since no such method exists: Ghost>>boo. ' +
        "Drawn dashed, since the caller's code does not send the selector: " +
        'OrderLine>>price -> Money>>*.',
    );
  });

  it('passes on only the tour stops on the call graph, naming the ones left out', async () => {
    stoneAnswers([
      [/_selectorPool/, '10'],
      [TRAIL, [`${method('Order', 'total')}\t1`, `${method('OrderLine', 'price')}\t2`].join('\n')],
    ]);
    const tour = [
      { at: 'OrderLine>>price', note: 'each line prices itself' },
      { at: 'Ghost', note: 'not drawn' },
    ];

    const result = await tools.get('show_call_graph_in_jasper')!({
      title: 'Where an order is priced',
      calls: [{ caller: 'Order>>total', callee: 'OrderLine>>price' }],
      tour,
    });

    const [, , graph] = vi.mocked(ui.showCallGraph).mock.calls[0];
    expect(graph.tour).toEqual([tour[0]]);
    expect(result.content[0].text).toBe(
      'graph shown. Tour stops left out, since nothing on the diagram is that class or method: Ghost.',
    );
  });

  it('marks on the sequence diagram the steps where what was asked about happens', async () => {
    stoneAnswers([
      [/_selectorPool/, '10'],
      [TRAIL, [`${method('Order', 'receive')}\t1`, `${method('Truck', 'load:')}\t2`].join('\n')],
    ]);

    await tools.get('show_sequence_diagram_in_jasper')!({
      title: 'Where an order is loaded',
      steps: [
        { callee: 'Order>>receive' },
        { caller: 'Order>>receive', callee: 'Truck>>load:', answersQuestion: true },
      ],
    });

    const [, , sequence] = vi.mocked(ui.showSequence).mock.calls[0];
    expect(sequence.steps.map((st) => st.answersQuestion)).toEqual([undefined, true]);
  });

  it('lays out method cards with their code, naming what is not a method and the sends not found', async () => {
    stoneAnswers([
      [/withValue: 30/, 'check\nreceive\n\tself check\u001e\ncheck\n\t^true'],
      [/_selectorPool/, '0'],
      [TRAIL, [`${method('Order', 'receive')}\t1`, `${method('Order', 'check')}\t2`].join('\n')],
    ]);

    const result = await tools.get('show_method_cards_in_jasper')!({
      title: 'Receiving an order',
      cards: [
        { method: 'Order>>receive', note: 'takes it in', focus: 'self check' },
        { method: 'Order>>check' },
        { method: 'not a method' },
      ],
      links: [{ from: 'Order>>check', to: 'Order>>receive' }],
    });

    const [title, , cards, sessionId] = vi.mocked(ui.showMethodCards).mock.calls[0];
    expect(title).toBe('Receiving an order');
    expect(sessionId).toBe(1);
    expect(cards.cards.map((c) => [c.method.selector, c.sends, c.note])).toEqual([
      ['receive', ['check'], 'takes it in'],
      ['check', [], undefined],
    ]);
    expect(
      cards.cards[0].source.slice(cards.cards[0].focus!.start, cards.cards[0].focus!.end),
    ).toBe('self check');
    expect(result.content[0].text).toBe(
      'cards shown. Left out, since no such method exists: not a method. Drawn dashed, since ' +
        "the first card's code does not send the second one's selector: Order>>check -> Order>>receive.",
    );
  });

  it('colour a call graph by what the stone says when asked, giving the graph what was read', async () => {
    stoneAnswers([
      [/h keyFor: b selector:/, `12\u00013\u00012\u0002\u0002`],
      [/_selectorPool/, '1'],
      [TRAIL, [`${method('Order', 'total')}\t1`, `${method('OrderLine', 'price')}\t2`].join('\n')],
    ]);

    await tools.get('show_call_graph_in_jasper')!({
      title: 'How an order is totalled',
      calls: [{ caller: 'Order>>total', callee: 'OrderLine>>price' }],
      colourBy: 'changes',
    });

    const [, , , colouring] = vi.mocked(ui.showCallGraph).mock.calls[0];
    expect(colouring).toEqual({
      colourBy: 'changes',
      measures: { 'Order>>total': { lines: 12, senders: 3, versions: 2 } },
      sessionId: 1,
    });
  });

  it('show a call graph uncoloured when what it is coloured by cannot be read, saying why', async () => {
    stoneAnswers([
      [/_selectorPool/, '1'],
      [TRAIL, [`${method('Order', 'total')}\t1`, `${method('OrderLine', 'price')}\t2`].join('\n')],
    ]);
    const answer = vi.mocked(queries.executeFetchString).getMockImplementation()!;
    vi.mocked(queries.executeFetchString).mockImplementation((session, code: string) => {
      if (/h keyFor: b selector:/.test(code)) throw new Error('the stone is busy');
      return answer(session, code);
    });

    const result = await tools.get('show_call_graph_in_jasper')!({
      title: 'How an order is totalled',
      calls: [{ caller: 'Order>>total', callee: 'OrderLine>>price' }],
      colourBy: 'length',
    });

    expect(vi.mocked(ui.showCallGraph).mock.calls[0][3]).toEqual({
      colourBy: 'length',
      sessionId: 1,
    });
    expect(result.content[0].text).toContain('The colouring could not be read: the stone is busy');
  });

  it('read nothing more for a call graph not asked to be coloured, naming the session to read from later', async () => {
    stoneAnswers([
      [/_selectorPool/, '1'],
      [TRAIL, [`${method('Order', 'total')}\t1`, `${method('OrderLine', 'price')}\t2`].join('\n')],
    ]);

    await tools.get('show_call_graph_in_jasper')!({
      title: 'How an order is totalled',
      calls: [{ caller: 'Order>>total', callee: 'OrderLine>>price' }],
    });

    const codes = vi.mocked(queries.executeFetchString).mock.calls.map(([, code]) => code);
    expect(codes.some((code) => /h keyFor: b selector:/.test(code))).toBe(false);
    expect(vi.mocked(ui.showCallGraph).mock.calls[0][3]).toEqual({ sessionId: 1 });
  });

  it('show a sequence diagram of the steps in their order, naming dashed steps and missing methods', async () => {
    stoneAnswers([
      [/_selectorPool/, '10'],
      [TRAIL, [`${method('Order', 'receive')}\t1`, `${method('Truck', 'load:')}\t2`].join('\n')],
    ]);

    const result = await tools.get('show_sequence_diagram_in_jasper')!({
      title: 'From an order to its truck',
      startedBy: 'Customer',
      steps: [
        { callee: 'Order>>receive', note: 'an order comes in' },
        { caller: 'Order>>receive', callee: 'Truck>>load:', waits: 'until a truck is free' },
        { caller: 'Truck>>load:', callee: 'Order>>receive' },
        { caller: 'Order>>receive', callee: 'Ghost>>boo' },
      ],
    });

    const [title, , sequence] = vi.mocked(ui.showSequence).mock.calls[0];
    expect(title).toBe('From an order to its truck');
    expect(sequence.startedBy).toBe('Customer');
    expect(sequence.steps.map((st) => [st.from, st.to, st.found])).toEqual([
      [undefined, 0, true],
      [0, 1, true],
      [1, 0, false],
    ]);
    expect(result.content[0].text).toBe(
      'sequence shown. Not methods, so their steps were left out (a caller that is not one is ' +
        'drawn as from outside): Ghost>>boo. ' +
        "Drawn dashed, since the caller's code does not send the selector: steps 3.",
    );
  });

  it('frame steps of a sequence diagram, naming frames left out and conditions not in the code', async () => {
    stoneAnswers([
      [/_selectorPool/, '1'],
      [/sourceString/, 'receive\n  lines do: [:l | truck load: l]'],
      [TRAIL, [`${method('Order', 'receive')}\t1`, `${method('Truck', 'load:')}\t2`].join('\n')],
    ]);

    const result = await tools.get('show_sequence_diagram_in_jasper')!({
      title: 'Loading',
      steps: [
        { callee: 'Order>>receive' },
        { caller: 'Order>>receive', callee: 'Truck>>load:', answers: 'the truck' },
      ],
      frames: [
        {
          kind: 'loop',
          sections: [{ condition: 'each line', code: 'lines do:', firstStep: 2, lastStep: 2 }],
        },
        {
          kind: 'opt',
          sections: [{ condition: 'rush', code: 'isRush', firstStep: 2, lastStep: 2 }],
        },
        { kind: 'break', sections: [{ condition: 'gone', firstStep: 7, lastStep: 9 }] },
      ],
    });

    const [, , sequence] = vi.mocked(ui.showSequence).mock.calls[0];
    expect(sequence.frames?.map((f) => [f.kind, f.sections[0].codeFound])).toEqual([
      ['loop', true],
      ['opt', false],
    ]);
    expect(sequence.steps[1].answers).toBe('the truck');
    expect(result.content[0].text).toBe(
      'sequence shown. Left out, since they hold no step drawn or cross another frame: ' +
        'break [gone]. Drawn dashed, since its code is not in the method that sends its first ' +
        'step: opt [rush].',
    );
  });

  it('show no sequence diagram when no step names a method that exists', async () => {
    stoneAnswers([[TRAIL, '']]);

    const result = await tools.get('show_sequence_diagram_in_jasper')!({
      title: 'Nothing',
      steps: [{ callee: 'Ghost>>boo' }],
    });

    expect(ui.showSequence).not.toHaveBeenCalled();
    expect(result.content[0].text).toBe(
      'None of the steps names a method that exists, so nothing was shown. Not methods: Ghost>>boo.',
    );
  });

  it('propose changes against what the stone has, for the session it read them from, naming the ones it cannot make', async () => {
    const F = '\u0001';
    const R = '\u0002';
    stoneAnswers([
      [
        /dictionaryAndSymbolOf/,
        [
          `2${F}UserGlobals${F}accessing${F}total\n\t^x`,
          `0${F}${F}${F}`,
          `1${F}UserGlobals${F}${F}`,
        ].join(R),
      ],
    ]);

    const result = await tools.get('propose_changes_in_jasper')!({
      title: 'Fix rounding',
      changes: [
        { kind: 'method', className: 'Order', source: 'total\n\t^x rounded', why: 'rounds' },
        { kind: 'method', className: 'Ghost', source: 'boo\n\t^1' },
        { kind: 'deleteMethod', className: 'Order', selector: 'gone' },
        { kind: 'method', className: 'Order', source: '^3' },
      ],
    });

    const [proposal, sessionId] = vi.mocked(ui.showProposal).mock.calls[0];
    expect(sessionId).toBe(1);
    expect(proposal.changes).toEqual([
      {
        kind: 'method',
        className: 'Order',
        isMeta: false,
        dictName: 'UserGlobals',
        selector: 'total',
        category: 'accessing',
        oldSource: 'total\n\t^x',
        newSource: 'total\n\t^x rounded',
        why: 'rounds',
      },
    ]);
    expect(result.content[0].text).toBe(
      'proposal shown. Left out: source for Order that does not start with a selector; ' +
        'Ghost>>boo, since there is no class Ghost; the deletion of Order>>gone, which does not exist.',
    );
  });

  it('propose a new class with its comment and an example of using it', async () => {
    const F = '\u0001';
    const R = '\u0002';
    stoneAnswers([[/dictionaryAndSymbolOf/, [`0${F}${F}${F}`, `0${F}${F}${F}`].join(R)]]);

    const result = await tools.get('propose_changes_in_jasper')!({
      title: 'Order lines',
      changes: [
        {
          kind: 'classDefinition',
          definition: "Object subclass: 'Line' instVarNames: #(qty) inDictionary: UserGlobals",
        },
        { kind: 'classComment', className: 'Line', comment: 'One line of an order.' },
      ],
      example: { className: 'Line', code: '"Display It: a Line"\nLine new' },
    });

    const [proposal] = vi.mocked(ui.showProposal).mock.calls[0];
    expect(
      proposal.changes.map((c) => [c.kind, c.className, 'newSource' in c && c.newSource]),
    ).toEqual([
      ['classDefinition', 'Line', expect.stringContaining("subclass: 'Line'")],
      ['classComment', 'Line', 'One line of an order.'],
    ]);
    expect(proposal.example).toEqual({ className: 'Line', code: '"Display It: a Line"\nLine new' });
    expect(result.content[0].text).toBe('proposal shown.');
  });

  it('join the parts of one proposal, a later part adding to a class an earlier one creates', async () => {
    const F = '\u0001';
    stoneAnswers([[/dictionaryAndSymbolOf/, `0${F}${F}${F}`]]);
    const propose = tools.get('propose_changes_in_jasper')!;

    const first = await propose({
      title: 'Orders',
      part: { number: 1, of: 2, name: 'classes' },
      changes: [
        {
          kind: 'classDefinition',
          definition: "Object subclass: 'Line' instVarNames: #(qty) inDictionary: UserGlobals",
        },
      ],
    });
    vi.mocked(ui.proposals).mockReturnValue([vi.mocked(ui.showProposal).mock.calls[0][0]]);
    const second = await propose({
      title: 'Orders',
      part: { number: 2, of: 2, name: 'methods' },
      changes: [{ kind: 'method', className: 'Line', source: 'qty\n\t^qty' }],
    });

    const joined = vi.mocked(ui.showProposal).mock.calls[1][0];
    expect(joined.changes.map((c) => [c.kind, c.part])).toEqual([
      ['classDefinition', 1],
      ['method', 2],
    ]);
    expect(first.content[0].text).toBe('proposal shown. Still to send: part 2.');
    expect(second.content[0].text).toBe('proposal shown. All 2 parts are in it.');
  });

  it('leave out an example of a class the proposal does not create, saying so', async () => {
    const F = '\u0001';
    stoneAnswers([[/dictionaryAndSymbolOf/, `2${F}UserGlobals${F}accessing${F}total\n\t^x`]]);

    const result = await tools.get('propose_changes_in_jasper')!({
      title: 'Fix',
      changes: [{ kind: 'method', className: 'Order', source: 'total\n\t^x rounded' }],
      example: { className: 'Order', code: 'Order new total' },
    });

    const [proposal] = vi.mocked(ui.showProposal).mock.calls[0];
    expect(proposal.example).toBeUndefined();
    expect(result.content[0].text).toBe(
      'proposal shown. Left out: the example, since the changes do not create Order.',
    );
  });

  it('show a class move as its definition before and after, for the user to apply', async () => {
    const F = '\u0001';
    stoneAnswers([
      [
        /dictionaryAndSymbolOf/,
        `1${F}UserGlobals${F}Orders${F}Object subclass: 'Order'\n  inDictionary: UserGlobals`,
      ],
      [/each name = #'Sales'/, '1'],
    ]);

    await tools.get('move_class_in_jasper')!({
      className: 'Order',
      toDictionary: 'Sales',
      toCategory: 'Selling',
    });

    const [proposal] = vi.mocked(ui.showProposal).mock.calls[0];
    expect(proposal.title).toBe("Move class Order to Sales, under 'Selling'");
    expect(proposal.changes[0]).toMatchObject({
      kind: 'moveClass',
      dictName: 'UserGlobals',
      toDictName: 'Sales',
      toCategory: 'Selling',
      newSource: "Object subclass: 'Order'\n  inDictionary: Sales\n  category: 'Selling'\n",
    });
  });

  it('propose a class move along with the code that goes with it, in one proposal', async () => {
    const F = '\u0001';
    stoneAnswers([
      [/shelve/, `1${F}UserGlobals${F}${F}`],
      [
        /dictionaryAndSymbolOf/,
        `1${F}UserGlobals${F}Library${F}Object subclass: 'Catalog'\n  inDictionary: UserGlobals`,
      ],
    ]);

    const result = await tools.get('propose_changes_in_jasper')!({
      title: 'Branch rules',
      changes: [
        { kind: 'method', className: 'Catalog', source: 'shelve\n\t^1', category: 'shelving' },
        { kind: 'moveClass', className: 'Catalog', toCategory: 'Library-Catalog' },
        { kind: 'moveClass', toCategory: 'Nowhere' },
      ],
    });

    const [proposal] = vi.mocked(ui.showProposal).mock.calls[0];
    expect(proposal.changes.map((c) => c.kind)).toEqual(['method', 'moveClass']);
    expect(proposal.changes[1]).toMatchObject({
      className: 'Catalog',
      toCategory: 'Library-Catalog',
      newSource:
        "Object subclass: 'Catalog'\n  inDictionary: UserGlobals\n  category: 'Library-Catalog'\n",
    });
    expect(result.content[0].text).toBe('proposal shown. Left out: a move that names no class.');
  });

  it('leave out of a proposal a class move that cannot be made, saying why', async () => {
    stoneAnswers([[/./, `0\u0001\u0001\u0001`]]);

    const result = await tools.get('propose_changes_in_jasper')!({
      title: 'Branch rules',
      changes: [{ kind: 'moveClass', className: 'Ghost', toCategory: 'Library' }],
    });

    expect(ui.showProposal).not.toHaveBeenCalled();
    expect(result.content[0].text).toBe(
      'Nothing was proposed. Left out: moving Ghost: There is no class Ghost.',
    );
  });

  it('show no class move that cannot be made, saying why', async () => {
    const F = '\u0001';
    stoneAnswers([
      [/dictionaryAndSymbolOf/, `1${F}UserGlobals${F}${F}Object subclass: 'Order'`],
      [/each name = #'Sales'/, '2'],
    ]);

    const result = await tools.get('move_class_in_jasper')!({
      className: 'Order',
      toDictionary: 'Sales',
    });

    expect(ui.showProposal).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Sales already has something named Order.');
  });

  it('draw a class diagram of the proposals named, whatever the case of their titles', async () => {
    const made = (title: string, className: string): Proposal => ({
      title,
      changes: [
        {
          kind: 'classDefinition',
          className,
          dictName: 'UserGlobals',
          oldSource: '',
          newSource: `Object subclass: '${className}' instVarNames: #(next)`,
          holds: [{ variable: 'next', className }],
        },
      ],
    });
    vi.mocked(ui.proposals).mockReturnValueOnce([made('Orders', 'Order'), made('Fruit', 'Pear')]);
    stoneAnswers([[/./, '']]);

    const result = await tools.get('show_class_diagram_in_jasper')!({
      title: 'The order classes',
      proposals: ['orders'],
      notes: [{ className: 'Order', note: 'what is bought' }],
    });

    const [title, , diagram] = vi.mocked(ui.showClassDiagram).mock.calls[0];
    expect(title).toBe('The order classes');
    expect(diagram.classes.map((c) => [c.className, c.state, c.note])).toEqual([
      ['Order', 'new', 'what is bought'],
    ]);
    expect(diagram.links).toEqual([
      { kind: 'holds', from: 0, to: 0, variable: 'next', many: false },
    ]);
    expect(result.content[0].text).toBe('diagram shown.');
  });

  it('colour a class diagram without reading a class that is only proposed', async () => {
    vi.mocked(ui.proposals).mockReturnValueOnce([
      {
        title: 'Orders',
        changes: [
          {
            kind: 'classDefinition',
            className: 'Order',
            dictName: 'UserGlobals',
            oldSource: '',
            newSource: "Object subclass: 'Order' instVarNames: #()",
          },
        ],
      },
    ]);
    stoneAnswers([[/./, '']]);

    await tools.get('show_class_diagram_in_jasper')!({
      title: 'The order classes',
      proposals: ['Orders'],
      colourBy: 'unsent',
    });

    const codes = vi.mocked(queries.executeFetchString).mock.calls.map(([, code]) => code);
    expect(codes.some((code) => /h keyFor: b selector:/.test(code))).toBe(false);
    expect(vi.mocked(ui.showClassDiagram).mock.calls[0][3]).toEqual({
      colourBy: 'unsent',
      measures: {},
      sessionId: 1,
    });
  });

  it('passes on only the tour stops on the class diagram, naming the ones left out', async () => {
    vi.mocked(ui.proposals).mockReturnValueOnce([
      {
        title: 'Orders',
        changes: [
          {
            kind: 'classDefinition',
            className: 'Order',
            dictName: 'UserGlobals',
            oldSource: '',
            newSource: "Object subclass: 'Order' instVarNames: #()",
          },
        ],
      },
    ]);
    stoneAnswers([[/./, '']]);
    const tour = [
      { at: 'Order', note: 'what is bought' },
      { at: 'Ghost', note: 'not drawn' },
    ];

    const result = await tools.get('show_class_diagram_in_jasper')!({
      title: 'Where an order lives',
      proposals: ['Orders'],
      tour,
    });

    const [, , diagram] = vi.mocked(ui.showClassDiagram).mock.calls[0];
    expect(diagram.tour).toEqual([tour[0]]);
    expect(result.content[0].text).toBe(
      'diagram shown. Tour stops left out, since nothing on the diagram is that class or method: Ghost.',
    );
  });

  it('name the proposals there are when asked to draw one that was not made', async () => {
    vi.mocked(ui.proposals).mockReturnValueOnce([{ title: 'Orders', changes: [] }]);

    const result = await tools.get('show_class_diagram_in_jasper')!({
      title: 'X',
      proposals: ['Warehouse'],
    });

    expect(ui.showClassDiagram).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('No proposal titled "Warehouse"');
    expect(result.content[0].text).toContain('Those made: "Orders".');
  });

  it('show no call graph when no call joins two methods that exist', async () => {
    stoneAnswers([[TRAIL, '']]);

    const result = await tools.get('show_call_graph_in_jasper')!({
      title: 'Nothing',
      calls: [{ caller: 'Ghost>>boo', callee: 'Not a method' }],
    });

    expect(ui.showCallGraph).not.toHaveBeenCalled();
    expect(result.content[0].text).toBe(
      'No call joins two methods that exist, so nothing was shown. Not methods: Not a method, Ghost>>boo.',
    );
  });

  it('pair a step with its own method, not a later step with the same selector', async () => {
    stoneAnswers([[TRAIL, `${method('Order', 'initialize')}\t2`]]);

    const result = await tools.get('show_trail_in_search')!({
      title: 'Making an order',
      steps: [
        { className: 'Ordr', selector: 'initialize', note: 'a misspelt class' },
        { className: 'Order', selector: 'initialize', note: 'sets up the lines' },
      ],
    });

    const [, found] = vi.mocked(ui.showTrail).mock.calls[0];
    expect(found.map((s) => [s.method.className, s.note])).toEqual([
      ['Order', 'sets up the lines'],
    ]);
    expect(result.content[0].text).toContain('no such method exists: Ordr>>initialize');
  });

  it("re-read the session's transaction state after running the model's code, even when it fails", async () => {
    stoneAnswers([[TABLE, '']]);
    vi.mocked(queries.executeFetchString).mockImplementationOnce(() => {
      throw new Error('a compile error');
    });

    await tools.get('show_table_in_jasper')!({ title: 'T', columns: ['A'], code: 'x' });

    expect(transactionMayHaveMoved).toHaveBeenCalledWith(1);
  });

  it('report a failure to show as an error the assistant can read', async () => {
    stoneAnswers([[CLASSES, '1\tUserGlobals\tLibrary\n']]);
    vi.mocked(ui.showClassList).mockRejectedValueOnce(new Error('No Assistant Results view'));

    const result = await tools.get('show_classes_in_search')!({ title: 'C', code: 'x' });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('No Assistant Results view');
  });

  it('show a table, naming a column the assistant left without a heading', async () => {
    stoneAnswers([[TABLE, '0\t\t\t0\tgem 4\tidle\textra\nMETHODS\nTOTAL\t1\n']]);

    await tools.get('show_table_in_jasper')!({
      title: 'Sessions',
      columns: ['Gem', 'State'],
      code: 'x',
    });

    const [title, columns, rows] = vi.mocked(ui.showTable).mock.calls[0];
    expect([title, columns]).toEqual(['Sessions', ['Gem', 'State', 'Column 3']]);
    expect(rows[0].cells).toEqual(['gem 4', 'idle', 'extra']);
  });

  it('say when a table holds only the first of more rows', async () => {
    stoneAnswers([[TABLE, '0\t\t\t0\ta\nMETHODS\nTOTAL\t5000\n']]);

    const result = await tools.get('show_table_in_jasper')!({
      title: 'Many',
      columns: ['A'],
      code: 'x',
    });

    expect(result.content[0].text).toContain('Only the first 1 of 5000 rows are shown.');
  });

  it('show a bar chart laid out as the assistant asks', async () => {
    stoneAnswers([[TABLE, '0\t\t\t0\tSet\t30\nMETHODS\nTOTAL\t1\n']]);

    await tools.get('show_bar_chart_in_jasper')!({
      title: 'Instances',
      columns: ['Class', 'Instances'],
      code: 'x',
      subtitle: 'Instances of each class',
      orientation: 'horizontal',
    });

    const [, columns, rows, chart, layout] = vi.mocked(ui.showTable).mock.calls[0];
    expect([columns, rows[0].cells, chart]).toEqual([['Class', 'Instances'], ['Set', '30'], 'bar']);
    expect(layout).toEqual({ subtitle: 'Instances of each class', orientation: 'horizontal' });
  });

  it('show a line chart from rows whose first column is x', async () => {
    stoneAnswers([[TABLE, '0\t\t\t0\t1000\t12\nMETHODS\nTOTAL\t1\n']]);

    await tools.get('show_line_chart_in_jasper')!({
      title: 'Time to add',
      columns: ['Elements', 'Milliseconds'],
      code: 'x',
    });

    const [, columns, , chart] = vi.mocked(ui.showTable).mock.calls[0];
    expect([columns, chart]).toEqual([['Elements', 'Milliseconds'], 'line']);
  });

  it('show a timeline from rows of lane, kind of event, start and end', async () => {
    stoneAnswers([[TABLE, '0\t\t\t0\tSession 4\twrite lock\t0\t50\nMETHODS\nTOTAL\t1\n']]);

    await tools.get('show_timeline_in_jasper')!({
      title: 'Locks',
      columns: ['Session', 'Event', 'Start (ms)', 'End (ms)'],
      code: 'x',
      subtitle: 'Sampled every 100 ms',
    });

    const [, columns, rows, chart, layout] = vi.mocked(ui.showTable).mock.calls[0];
    expect([columns, rows[0].cells, chart, layout?.subtitle]).toEqual([
      ['Session', 'Event', 'Start (ms)', 'End (ms)'],
      ['Session 4', 'write lock', '0', '50'],
      'timeline',
      'Sampled every 100 ms',
    ]);
  });

  it('show a profile of the code as a flame graph', async () => {
    stoneAnswers([
      [
        /ProfMonitorTree/,
        'PROFILE\t40\t12\t\n0\t40\t5\t\t\t0\t\t1\tExecBlock0\t\nREPORT\nSAMPLING RESULTS\n\n 40 100.00 Total',
      ],
    ]);

    const result = await tools.get('profile_in_jasper')!({ title: 'Filling a Set', code: 'x' });

    expect(result.content[0].text).toContain('the profiled code 12.5% / 100.0%');
    const [title, , profile, code] = vi.mocked(ui.showProfile).mock.calls[0];
    expect(code).toBe('x');
    expect([title, profile.samples, profile.ms, profile.nodes.length]).toEqual([
      'Filling a Set',
      40,
      12,
      1,
    ]);
  });

  it('steer code that times itself toward a profile', async () => {
    stoneAnswers([[/millisecondsToRun/, '52']]);

    const result = await tools.get('execute_code')!({
      code: 'System millisecondsToRun: [Object sendersOf: #printOn:]',
    });

    expect(result.content[0].text).toMatch(/^52\n.*profile_in_jasper/s);
  });

  it('leave code that times itself but fails as it answered', async () => {
    stoneAnswers([[/millisecondsToRun/, 'Error: a MessageNotUnderstood']]);

    const result = await tools.get('execute_code')!({
      code: 'System millisecondsToRun: [nil foo]',
    });

    expect(result.content[0].text).toBe('Error: a MessageNotUnderstood');
  });

  it('leave other code run by hand as it answered', async () => {
    stoneAnswers([[/3 \+ 4/, '7']]);

    const result = await tools.get('execute_code')!({ code: '3 + 4' });

    expect(result.content[0].text).toBe('7');
  });

  it('say so, and show nothing, when the code ran too quickly to sample', async () => {
    stoneAnswers([[/ProfMonitorTree/, 'PROFILE\t0\t0\t\n']]);

    const result = await tools.get('profile_in_jasper')!({ title: 'Quick', code: 'x' });

    expect(result.content[0].text).toContain('took no samples');
    expect(ui.showProfile).not.toHaveBeenCalled();
  });
});

describe("the assistant's own connection", () => {
  it('offers no tool that compiles or comments code without a preview', () => {
    const tools = register(fakeUi(), { askApproval: async (items) => items.map(() => true) });

    expect(
      ['compile_method', 'compile_class_definition', 'set_class_comment'].filter((t) =>
        tools.has(t),
      ),
    ).toEqual([]);
    expect(tools.has('propose_changes_in_jasper')).toBe(true);
  });
});

describe('code that times itself', () => {
  it.each([
    'System millisecondsToRun: [100 factorial]',
    'Time millisecondsToRun: [x]',
    't := Time millisecondClockValue. x. Time millisecondClockValue - t',
    'Time millisecondsElapsedTime: t',
    'Time microsecondClock',
    'start := DateAndTime now. x. DateAndTime now - start',
    'start := Time now. x. (Time now subtractTime: start)',
    'Benchmark run: [x]',
    'self runBenchmark',
  ])('is recognised in any stopwatch idiom: %s', (code) => {
    expect(timesItself(code)).toBe(true);
  });

  it.each([
    '3 + 4',
    'order placedAt: DateAndTime now',
    'Time now hours',
    'Object sendersOf: #now',
    'Workbench new open',
  ])('is not code that only reads the clock or does other work: %s', (code) => {
    expect(timesItself(code)).toBe(false);
  });
});

describe('running code by hand, in a window without the profiler', () => {
  it('leaves code that times itself as it answered', async () => {
    stoneAnswers([[/millisecondsToRun/, '52']]);

    const result = await register(undefined).get('execute_code')!({
      code: 'System millisecondsToRun: [x]',
    });

    expect(result.content[0].text).toBe('52');
  });

  it('does not point at the profiler, which that window lacks', () => {
    const descriptions = new Map<string, string>();
    const server = {
      tool: (name: string, description: string) => descriptions.set(name, description),
    };
    const describeTools = (ui: McpUiHooks | undefined) => {
      descriptions.clear();
      registerMcpTools(
        server as unknown as Parameters<typeof registerMcpTools>[0],
        () => undefined,
        () => {},
        ui,
      );
      return descriptions.get('execute_code');
    };

    const without = describeTools(undefined);
    const withProfiler = describeTools(fakeUi());

    expect(without).not.toContain('profile_in_jasper');
    expect(withProfiler).toContain('profile_in_jasper');
  });
});

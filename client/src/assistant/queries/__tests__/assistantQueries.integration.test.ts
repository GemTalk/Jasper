// The Smalltalk behind the Jasper Assistant's tools that show answers in Jasper: only a real stone
// shows the code compiles and answers what the tools parse.
import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => import('../../../__mocks__/vscode.js'));

import { useIntegrationTest } from '../../../__tests__/useIntegrationTest';
import { testActiveSession } from '../../../__tests__/testActiveSession';
import { GciLibrary } from '../../../gciLibrary';
import * as q from '../../../browserQueries';
import { QueryExecutor } from '../../../queries/types';
import { classesFromCode } from '../classesFromCode';
import { methodsFromCode } from '../methodsFromCode';
import { classMethodsCode } from '../classMethodsCode';
import { matchTrail, trailMethods } from '../trail';
import { superclassChains } from '../hierarchy';
import { startingPoints } from '../startingPoints';
import { checkExample } from '../checkExample';
import { tableFromCode } from '../tableFromCode';
import { cellTime } from '../../answerFormats';
import { callGraphFromCalls } from '../callGraph';
import {
  classOop,
  copyMethodsForward,
  currentSources,
  readProposal,
  rereadProposal,
} from '../proposalSources';
import { applyMethodSlotOps, captureMethodSlots } from '../../../undo/queries/methodSlotQueries';
import { planReversal } from '../../../undo/methodSlotPlan';

describe("the assistant's queries (integration)", () => {
  let gci: GciLibrary;
  let handle: unknown;
  let execute: QueryExecutor;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
    execute = (code) => gci.executeAndFetchString(handle, code);
  });

  const CLS = 'AssistantQueriesDemo';

  /** A transient fixture, rolled back by the harness's abort: `run` sends `step`, so only `run`
   *  and the class-side `new` are where reading starts. */
  function defineFixture(): void {
    const session = testActiveSession(gci, handle);
    q.compileClassDefinition(
      session,
      `Object subclass: '${CLS}' instVarNames: #() classVars: #() ` +
        'classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals',
    );
    q.compileMethod(session, CLS, false, 'running', 'run\n\t^self step');
    q.compileMethod(session, CLS, false, 'running', 'step\n\t^1');
    q.compileMethod(session, CLS, true, 'instance creation', 'make\n\t^self new run');
  }

  it('finds classes from code, each once, a metaclass standing for its class', () => {
    const classes = classesFromCode(execute, '{ Set. OrderedCollection. Set class. 3 }');

    expect(classes.map((c) => [c.dictName, c.className])).toEqual([
      ['Globals', 'Set'],
      ['Globals', 'OrderedCollection'],
    ]);
  });

  it('finds methods from code, and says when more match than are shown', () => {
    const one = methodsFromCode(execute, '{ OrderedCollection compiledMethodAt: #add: }', 10);
    const capped = methodsFromCode(
      execute,
      'OrderedCollection selectors asArray collect: [:s | OrderedCollection compiledMethodAt: s]',
      2,
    );

    expect(one.methods.map((m) => `${m.className}>>${m.selector}`)).toEqual([
      'OrderedCollection>>add:',
    ]);
    expect([capped.methods.length, capped.more]).toEqual([2, true]);
  });

  it("lists a class's methods on both sides", () => {
    defineFixture();
    const [entry] = classesFromCode(execute, `{ ${CLS} }`);

    const { methods } = methodsFromCode(execute, classMethodsCode([entry]), 50);

    expect(methods.map((m) => `${m.isMeta ? 'class ' : ''}${m.selector}`).sort()).toEqual([
      'class make',
      'run',
      'step',
    ]);
  });

  it('finds where reading a class starts', () => {
    defineFixture();

    const found = startingPoints(execute, CLS, 'UserGlobals');

    expect(found?.starts.map((s) => `${s.isMeta ? 'class ' : ''}${s.selector}`)).toEqual([
      'class make',
    ]);
  });

  it('finds each step of a trail where it is defined, and leaves out one that is not there', () => {
    const steps = [
      { className: 'OrderedCollection', selector: 'add:', note: 'adds at the end' },
      { className: 'Set', selector: 'printString', note: 'inherited' },
      { className: 'Set', selector: 'noSuchSelectorHere', note: 'not there' },
    ];
    // Where Set inherits printString from differs by release (Object, or Collection on 3.7.5).
    const definer = execute(`(Set whichClassIncludesSelector: #printString) name asString`);

    const { found, missing } = matchTrail(steps, trailMethods(execute, steps));

    expect(found.map((s) => `${s.method.className}>>${s.method.selector}`)).toEqual([
      'OrderedCollection>>add:',
      `${definer}>>printString`,
    ]);
    expect(definer).not.toBe('Set');
    expect(missing.map((s) => s.selector)).toEqual(['noSuchSelectorHere']);
  });

  it('keeps a missing step from taking a later step with the same selector', () => {
    const steps = [
      { className: 'NoSuchClassHere', selector: 'add:', note: 'a misspelt class' },
      { className: 'OrderedCollection', selector: 'add:', note: 'adds at the end' },
    ];

    const { found, missing } = matchTrail(steps, trailMethods(execute, steps));

    expect(found.map((s) => [s.method.className, s.note])).toEqual([
      ['OrderedCollection', 'adds at the end'],
    ]);
    expect(missing.map((s) => s.className)).toEqual(['NoSuchClassHere']);
  });

  it("answers each class's superclasses from Object down, leaving out a class that is gone", async () => {
    const chains = await superclassChains(
      async (code) => execute(code),
      [
        { dictIndex: 0, dictName: 'Globals', className: 'Set' },
        { dictIndex: 0, dictName: 'Globals', className: 'NoSuchClassHere' },
      ],
    );

    expect(chains.map((chain) => chain.map((c) => c.className))).toHaveLength(1);
    expect(chains[0][0].className).toBe('Object');
    expect(chains[0][chains[0].length - 1]).toMatchObject({
      dictName: 'Globals',
      className: 'Set',
    });
  });

  it('accepts an example that compiles, and names what is wrong with one that does not', () => {
    const good = checkExample(execute, '"Display It: a Set"\nSet new add: 3; yourself');
    const bad = checkExample(execute, 'Set new add: 3;;\n\nSet new noSuchMessageAnywhere');

    expect(good).toEqual([]);
    expect(bad).toHaveLength(2);
  });

  it('answers a table row by row, each cell as text, opening the method or class a row holds', () => {
    const { rows, total } = tableFromCode(
      execute,
      `{ { Set. 3. nil }.
         { OrderedCollection compiledMethodAt: #add:. 'tab\there' }.
         #symbol -> 4.
         42 }`,
    );

    expect(total).toBe(4);
    expect(rows.map((r) => r.cells)).toEqual([
      ['Set', '3', ''],
      ['OrderedCollection>>add:', 'tab here'],
      ['symbol', '4'],
      ['42'],
    ]);
    expect(rows.map((r) => r.opens?.kind)).toEqual(['class', 'method', undefined, undefined]);
    expect(rows[1].opens).toMatchObject({
      method: { className: 'OrderedCollection', selector: 'add:' },
    });
  });

  it('stops a table at its limit, counting the rows past it', () => {
    const { rows, total } = tableFromCode(execute, '(1 to: 30) asArray', 10);

    expect([rows.length, total]).toEqual([10, 30]);
  });

  it('prints a time in a table cell as a line chart can read it', () => {
    const { rows } = tableFromCode(execute, '{ { DateAndTime now. 1 } }');

    const ms = cellTime(rows[0].cells[0]);

    expect(ms).toBeDefined();
    expect(Math.abs(ms! - Date.now())).toBeLessThan(24 * 3600 * 1000);
  });

  it("checks each call of a call graph against the caller's compiled code", () => {
    defineFixture();
    const session = testActiveSession(gci, handle);
    q.compileMethod(session, CLS, false, 'running', 'later\n\t^self perform: #step');
    q.compileMethod(session, CLS, false, 'running', 'check: x\n\t^x == nil');

    const { graph, unknown } = callGraphFromCalls(execute, [
      { caller: `${CLS} class>>make`, callee: `${CLS}>>run` },
      { caller: `${CLS}>>run`, callee: `${CLS}>>step` },
      { caller: `${CLS}>>later`, callee: `${CLS}>>step` },
      { caller: `${CLS}>>step`, callee: `${CLS}>>run` },
      { caller: `${CLS}>>check:`, callee: 'Object>>==' },
      { caller: `${CLS}>>run`, callee: `${CLS}>>noSuchMethod` },
    ]);

    const name = (i: number) => {
      const m = graph.methods[i].method;
      return `${m.className}${m.isMeta ? ' class' : ''}>>${m.selector}`;
    };
    expect(graph.calls.map((c) => [name(c.from), name(c.to), c.found])).toEqual([
      [`${CLS} class>>make`, `${CLS}>>run`, true],
      [`${CLS}>>run`, `${CLS}>>step`, true],
      [`${CLS}>>later`, `${CLS}>>step`, true],
      [`${CLS}>>step`, `${CLS}>>run`, false],
      [`${CLS}>>check:`, 'Object>>==', true],
    ]);
    expect(unknown).toEqual([`${CLS}>>noSuchMethod`]);
  });

  it('finds the sends the compiler treats specially, sends in blocks and to super', () => {
    defineFixture();
    const session = testActiveSession(gci, handle);
    const sources = [
      'add: x\n\t^x + 1',
      'test: x\n\t^x ifTrue: [1]',
      'loop\n\t[false] whileTrue: [nil]',
      'each: c\n\t^c do: [:e | e printString]',
      'reset\n\tsuper initialize',
      'computed: x\n\t^x perform: (#print , #String) asSymbol',
    ];
    for (const source of sources) q.compileMethod(session, CLS, false, 'probe', source);

    const { graph } = callGraphFromCalls(execute, [
      { caller: `${CLS}>>add:`, callee: 'SmallInteger>>+' },
      { caller: `${CLS}>>test:`, callee: 'Boolean>>ifTrue:' },
      { caller: `${CLS}>>loop`, callee: 'ExecBlock>>whileTrue:' },
      { caller: `${CLS}>>each:`, callee: 'Object>>printString' },
      { caller: `${CLS}>>reset`, callee: 'Object>>initialize' },
      { caller: `${CLS}>>computed:`, callee: 'Object>>printString' },
    ]);

    expect(graph.calls.map((c) => c.found)).toEqual([true, true, true, true, true, false]);
  });

  it('reads what a proposed change would replace: a method, a missing one, and a definition', () => {
    defineFixture();

    const [run, missing, noClass, definition] = currentSources(execute, [
      { kind: 'method', className: CLS, isMeta: false, selector: 'run' },
      { kind: 'method', className: CLS, isMeta: true, selector: 'nothingHere' },
      { kind: 'method', className: 'NoSuchClassAnywhere', isMeta: false, selector: 'x' },
      { kind: 'classDefinition', className: CLS },
    ]);

    expect(run).toEqual({
      classFound: true,
      found: true,
      dictName: 'UserGlobals',
      category: 'running',
      source: 'run\n\t^self step',
    });
    expect([missing.classFound, missing.found, missing.source]).toEqual([true, false, '']);
    expect([noClass.classFound, noClass.found]).toEqual([false, false]);
    expect(definition.found).toBe(true);
    expect(definition.source).toContain(`subclass: '${CLS}'`);
  });

  it('copies every method forward when a definition makes a new version of a class', () => {
    const session = testActiveSession(gci, handle);
    const define = (ivars: string) =>
      q.compileClassDefinition(
        session,
        `Object subclass: '${CLS}' instVarNames: #(${ivars}) classVars: #() ` +
          'classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals',
      );
    const selectors = (side: string) =>
      execute(`(${CLS}${side} selectors asSortedCollection: [:a :b | a <= b]) asArray printString`);
    define('x');
    q.compileMethod(session, CLS, false, 'accessing', 'x\n\t^x');
    q.compileMethod(session, CLS, false, 'running', 'run\n\t^3');
    q.compileMethod(session, CLS, true, 'instance creation', 'make\n\t^self new');
    const before = classOop(execute, CLS);

    define('x y');
    const result = copyMethodsForward(execute, CLS, undefined, before);

    expect(result).toEqual({ copied: 3, failed: [], subclasses: [] });
    expect(selectors('')).toBe("anArray( #'run', #'x')");
    expect(selectors(' class')).toBe("anArray( #'make')");
    expect(execute(`(${CLS} categoryOfSelector: #x) asString`)).toBe('accessing');
  });

  it('names the methods a new shape cannot compile, and keeps every other one', () => {
    const session = testActiveSession(gci, handle);
    const define = (ivars: string) =>
      q.compileClassDefinition(
        session,
        `Object subclass: '${CLS}' instVarNames: #(${ivars}) classVars: #() ` +
          'classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals',
      );
    define('x');
    q.compileMethod(session, CLS, false, 'accessing', 'x\n\t^x');
    q.compileMethod(session, CLS, false, 'running', 'run\n\t^3');
    const before = classOop(execute, CLS);

    define('');
    const result = copyMethodsForward(execute, CLS, undefined, before);

    expect(result).toEqual({ copied: 1, failed: [`${CLS}>>x`], subclasses: [] });
    expect(execute(`(${CLS} includesSelector: #run) printString`)).toBe('true');
  });

  it('names the subclasses a new version leaves descending from the old one', () => {
    const session = testActiveSession(gci, handle);
    const define = (ivars: string) =>
      q.compileClassDefinition(
        session,
        `Object subclass: '${CLS}' instVarNames: #(${ivars}) classVars: #() ` +
          'classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals',
      );
    define('x');
    q.compileClassDefinition(
      session,
      `${CLS} subclass: '${CLS}Sub' instVarNames: #() classVars: #() ` +
        'classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals',
    );
    const before = classOop(execute, CLS);

    define('x y');

    expect(copyMethodsForward(execute, CLS, undefined, before).subclasses).toEqual([`${CLS}Sub`]);
  });

  it('copies nothing when a definition kept the same class', () => {
    defineFixture();
    const before = classOop(execute, CLS);
    defineFixture();

    expect(copyMethodsForward(execute, CLS, undefined, before)).toEqual({
      copied: 0,
      failed: [],
      subclasses: [],
    });
  });

  it('reads a proposal against the stone: changed, new and deleted methods, and a new class', () => {
    defineFixture();
    const NEW = `${CLS}Added`;

    const { proposal, problems } = readProposal(execute, 'Rework', undefined, [
      { kind: 'method', className: CLS, source: 'run\n\t^self step + 1' },
      { kind: 'method', className: CLS, category: 'extra', source: 'twice\n\t^2' },
      { kind: 'deleteMethod', className: CLS, selector: 'step' },
      {
        kind: 'classDefinition',
        definition:
          `Object subclass: '${NEW}' instVarNames: #() classVars: #() classInstVars: #() ` +
          'poolDictionaries: #() inDictionary: UserGlobals',
      },
      { kind: 'method', className: NEW, source: 'hello\n\t^1' },
      { kind: 'deleteMethod', className: CLS, selector: 'neverThere' },
    ]);

    expect(
      proposal.changes.map((c) => [
        c.kind,
        c.className,
        c.dictName,
        c.kind === 'classDefinition' ? '' : c.category,
        c.oldSource,
      ]),
    ).toEqual([
      ['method', CLS, 'UserGlobals', 'running', 'run\n\t^self step'],
      ['method', CLS, 'UserGlobals', 'extra', ''],
      ['deleteMethod', CLS, 'UserGlobals', 'running', 'step\n\t^1'],
      ['classDefinition', NEW, 'UserGlobals', '', ''],
      ['method', NEW, 'UserGlobals', 'as yet unclassified', ''],
    ]);
    expect(problems).toEqual([`the deletion of ${CLS}>>neverThere, which does not exist`]);
  });

  it("keeps the class's category in a proposed definition that leaves it out, unless it names one", () => {
    defineFixture();
    execute(`(UserGlobals at: #${CLS}) category: 'Demo Things'. 'ok'`);
    const definition = (category: string) =>
      `Object subclass: '${CLS}'\n  instVarNames: #( tax )\n  classVars: #()\n  classInstVars: #()\n` +
      `  poolDictionaries: #()\n  inDictionary: UserGlobals\n${category}  options: #()`;

    const { proposal } = readProposal(execute, 'Shape', undefined, [
      { kind: 'classDefinition', definition: definition('') },
      { kind: 'classDefinition', definition: definition("  category: 'Elsewhere'\n") },
    ]);

    expect(proposal.changes.map((c) => c.kind === 'classDefinition' && c.newSource)).toEqual([
      definition("  category: 'Demo Things'\n"),
      definition("  category: 'Elsewhere'\n"),
    ]);
  });

  it('puts back a class-side method that Apply deleted, from the slot Apply records', () => {
    defineFixture();
    const slot = {
      dict: 'UserGlobals',
      className: CLS,
      isMeta: true,
      selector: 'make',
      environmentId: 0,
    };
    const before = captureMethodSlots(execute, [slot]);
    q.deleteMethod(testActiveSession(gci, handle), CLS, true, 'make', 'UserGlobals');

    applyMethodSlotOps(execute, planReversal([slot], before, captureMethodSlots(execute, [slot])));

    expect([before[0].exists, captureMethodSlots(execute, [slot])[0]]).toEqual([true, before[0]]);
  });

  it('reads a proposal again against the stone as it is after a change landed', () => {
    defineFixture();
    const { proposal } = readProposal(execute, 'Rework', undefined, [
      { kind: 'method', className: CLS, source: 'run\n\t^7' },
    ]);
    q.compileMethod(testActiveSession(gci, handle), CLS, false, 'running', 'run\n\t^7');

    expect(rereadProposal(execute, proposal).changes[0].oldSource).toBe('run\n\t^7');
  });
});

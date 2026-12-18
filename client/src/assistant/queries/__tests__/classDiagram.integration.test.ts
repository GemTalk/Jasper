// Class diagrams read from a real stone: only it shows what its compiled code refers to, and that
// a class drawn from a proposal is the one GemStone makes once the proposal is applied.
import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => import('../../../__mocks__/vscode.js'));

import { useIntegrationTest } from '../../../__tests__/useIntegrationTest';
import { testActiveSession } from '../../../__tests__/testActiveSession';
import { GciLibrary } from '../../../gciLibrary';
import * as q from '../../../browserQueries';
import type { NbQueryExecutor, QueryExecutor } from '../../../queries/types';
import type { Proposal } from '../../proposedChanges';
import { ClassDiagram, readClassDiagram } from '../classDiagram';
import { readProposal, rereadProposalNb, type ChangeSpec } from '../proposalSources';
import { classDiagramExecutor } from '../scanExecutor';

const definition = (name: string, ivars: string, superclass = 'Object') =>
  `${superclass} subclass: '${name}' instVarNames: #(${ivars}) classVars: #() ` +
  'classInstVars: #() poolDictionaries: #() inDictionary: UserGlobals';

/** The links as sentences, so a failure reads as what the diagram says. */
function said({ classes, links }: ClassDiagram): string[] {
  const name = (i: number) => classes[i].className;
  return links
    .map((l) => {
      if (l.kind === 'inherits') return `${name(l.from)} < ${name(l.to)}`;
      if (l.kind === 'uses') return `${name(l.from)} uses ${name(l.to)} in ${l.methods.join(', ')}`;
      return `${name(l.from)}.${l.variable} holds ${l.many ? 'many ' : ''}${name(l.to)}`;
    })
    .sort();
}

describe('class diagrams read from the stone (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  let execute: QueryExecutor;
  let readDiagram: NbQueryExecutor;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
    execute = (code) => gci.executeAndFetchString(handle, code);
    readDiagram = classDiagramExecutor(testActiveSession(gci, handle));
  });

  const define = (text: string) => q.compileClassDefinition(testActiveSession(gci, handle), text);
  const compile = (cls: string, source: string, meta = false) =>
    q.compileMethod(testActiveSession(gci, handle), cls, meta, 'demo', source, 0, 'UserGlobals');

  const specs: ChangeSpec[] = [
    {
      kind: 'classDefinition',
      definition: definition('JdgOrder', 'lines'),
      holds: [{ variable: 'lines', className: 'JdgLine', many: true }],
    },
    { kind: 'classDefinition', definition: definition('JdgRush', 'fee', 'JdgOrder') },
    { kind: 'classDefinition', definition: definition('JdgLine', 'price') },
    { kind: 'classDefinition', definition: definition('JdgOrderTest', '', 'TestCase') },
    {
      kind: 'method',
      className: 'JdgOrder',
      source: 'add: p\n\tlines add: (JdgLine new price: p)',
    },
    { kind: 'method', className: 'JdgLine', source: 'price: p\n\tprice := p' },
    { kind: 'method', className: 'JdgRush', classSide: true, source: 'demo\n\t^self new' },
    { kind: 'method', className: 'JdgOrderTest', source: 'testAdd\n\tJdgOrder new add: 3' },
  ];
  const links = [
    'JdgOrder uses JdgLine in add:',
    'JdgOrder.lines holds many JdgLine',
    'JdgOrderTest uses JdgOrder in testAdd',
    'JdgRush < JdgOrder',
  ];

  it('draws the same relationships for classes before they are applied as after', async () => {
    const { proposal, problems } = readProposal(execute, 'Orders', undefined, specs);
    const before = await readClassDiagram(readDiagram, { classNames: [], proposals: [proposal] });
    for (const s of specs) {
      if (s.kind === 'classDefinition') define(s.definition);
      if (s.kind === 'method') compile(s.className, s.source, s.classSide);
    }
    const reread: Proposal = await rereadProposalNb(readDiagram, proposal);
    const after = await readClassDiagram(readDiagram, { classNames: [], proposals: [reread] });

    expect(problems).toEqual([]);
    expect(said(before.diagram)).toEqual(links);
    expect(said(after.diagram)).toEqual(links);
    expect(before.diagram.classes.map((c) => [c.className, c.state, c.isTest])).toEqual([
      ['JdgOrder', 'new', false],
      ['JdgRush', 'new', false],
      ['JdgLine', 'new', false],
      ['JdgOrderTest', 'new', true],
    ]);
    expect(after.diagram.classes.map((c) => c.state)).toEqual(Array(4).fill('existing'));
    const shape = (d: ClassDiagram) =>
      d.classes.map((c) => [c.className, c.superclassName, c.instVars, c.methods]);
    expect(shape(after.diagram)).toEqual(shape(before.diagram));
  });

  it('shows a class in the stone with the proposed changes over what its code does now', async () => {
    define(definition('JdgLine', ''));
    define(definition('JdgMoney', ''));
    define(definition('JdgOrder', 'lines'));
    compile('JdgOrder', 'old\n\t^JdgMoney new');
    compile('JdgOrder', 'gone\n\t^JdgMoney new');
    compile('JdgOrder', 'kept\n\t^#JdgMoney -> "JdgMoney" \'JdgMoney\'');
    const { proposal } = readProposal(execute, 'Fix', undefined, [
      { kind: 'method', className: 'JdgOrder', source: 'old\n\t^JdgLine new' },
      { kind: 'deleteMethod', className: 'JdgOrder', selector: 'gone' },
    ]);

    const now = await readClassDiagram(readDiagram, {
      classNames: ['JdgOrder', 'JdgLine', 'JdgMoney'],
    });
    const then = await readClassDiagram(readDiagram, {
      classNames: ['JdgLine', 'JdgMoney'],
      proposals: [proposal],
    });

    expect(said(now.diagram)).toEqual(['JdgOrder uses JdgMoney in gone, old']);
    expect(said(then.diagram)).toEqual(['JdgOrder uses JdgLine in old']);
    expect(then.diagram.classes.find((c) => c.className === 'JdgOrder')).toMatchObject({
      state: 'changed',
      methods: ['kept', 'old'],
    });
  });

  it('accepts a held variable the class inherits, and refuses one it does not have', async () => {
    define(definition('JdgLine', ''));
    define(definition('JdgOrder', 'lines'));
    define(definition('JdgRush', '', 'JdgOrder'));

    const { diagram, problems } = await readClassDiagram(readDiagram, {
      classNames: ['JdgRush', 'NoSuchClassHere'],
      holds: [
        { holder: 'JdgRush', variable: 'lines', className: 'JdgLine' },
        { holder: 'JdgRush', variable: 'boxes', className: 'JdgLine' },
      ],
    });

    expect(said(diagram)).toEqual(['JdgRush.lines holds JdgLine']);
    expect(problems).toEqual([
      'not classes: NoSuchClassHere',
      'JdgRush has no instance variable boxes',
    ]);
  });

  it("finds inheritance and uses among GemStone's own classes, test classes told apart", async () => {
    const { diagram } = await readClassDiagram(readDiagram, {
      classNames: ['TestCase', 'TestResult', 'TestSuite', 'TestAsserter'],
    });

    expect(diagram.classes[0]).toMatchObject({ dictName: 'Globals', state: 'existing' });
    expect(said(diagram).some((s) => /^TestCase uses TestResult in /.test(s))).toBe(true);
    expect(diagram.classes.find((c) => c.className === 'TestResult')?.isTest).toBe(false);
  });
});

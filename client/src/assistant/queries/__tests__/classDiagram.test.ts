import { describe, it, expect, vi } from 'vitest';
import type { Proposal, ProposedChange } from '../../proposedChanges';
import {
  CLASS_DIAGRAM_LIMIT,
  connectedTo,
  globalsNamed,
  readClassDiagram,
  shapeOfDefinition,
} from '../classDiagram';

const define = (className: string, ivars = '', over: Partial<ProposedChange> = {}) =>
  ({
    kind: 'classDefinition',
    className,
    dictName: 'UserGlobals',
    oldSource: '',
    newSource: `Object subclass: '${className}' instVarNames: #(${ivars}) inDictionary: UserGlobals`,
    ...over,
  }) as ProposedChange;
const method = (className: string, newSource: string): ProposedChange => ({
  kind: 'method',
  className,
  isMeta: false,
  dictName: 'UserGlobals',
  selector: newSource.split('\n')[0],
  category: 'x',
  oldSource: '',
  newSource,
});
const proposal = (title: string, ...changes: ProposedChange[]): Proposal => ({ title, changes });
const emptyStone = async () => '';

describe('reading a class diagram', () => {
  it('joins classes proposed in one part of a model to those in another', async () => {
    const { diagram } = await readClassDiagram(emptyStone, {
      classNames: [],
      proposals: [
        proposal('Part 1', define('Order', 'lines'), define('Line')),
        proposal('Part 2', method('Order', 'add\n\t^Line new')),
      ],
    });

    expect(diagram.classes.map((c) => [c.className, c.state, c.proposalTitle])).toEqual([
      ['Order', 'new', 'Part 1'],
      ['Line', 'new', 'Part 1'],
    ]);
    expect(diagram.links).toEqual([{ kind: 'uses', from: 0, to: 1, methods: ['add'] }]);
  });

  it('draws at most the classes that stay readable, and names the rest', async () => {
    const names = Array.from({ length: CLASS_DIAGRAM_LIMIT + 1 }, (_, i) => `C${i}`);

    const { diagram, problems } = await readClassDiagram(emptyStone, {
      classNames: [],
      proposals: [proposal('Many', ...names.map((n) => define(n)))],
    });

    expect(diagram.classes).toHaveLength(CLASS_DIAGRAM_LIMIT);
    expect(problems).toEqual([`past the ${CLASS_DIAGRAM_LIMIT} a diagram draws: C40`]);
  });

  it('asks the stone nothing when there is nothing to draw', async () => {
    const execute = vi.fn(emptyStone);

    const { diagram } = await readClassDiagram(execute, { classNames: [] });

    expect(diagram.classes).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
  });

  it('survives two proposed classes that each name the other as superclass', async () => {
    const loop = (name: string, sup: string) =>
      define(name, '', { newSource: `${sup} subclass: '${name}' instVarNames: #()` });

    const { diagram } = await readClassDiagram(emptyStone, {
      classNames: [],
      proposals: [proposal('Loop', loop('A', 'B'), loop('B', 'A'))],
    });

    expect(diagram.links.map((l) => l.kind)).toEqual(['inherits', 'inherits']);
  });

  it('keeps only the classes joined to the ones asked about, through however many links', async () => {
    const { diagram } = await readClassDiagram(emptyStone, {
      classNames: [],
      proposals: [
        proposal('Unrelated', define('Apple'), define('Pear'), method('Apple', 'p\n\t^Pear')),
        proposal(
          'Orders',
          define('Order'),
          define('Line'),
          define('Money'),
          method('Order', 'l\n\t^Line'),
          method('Line', 'm\n\t^Money'),
        ),
      ],
    });

    const kept = connectedTo(diagram, ['Money']);

    expect(kept.classes.map((c) => c.className)).toEqual(['Order', 'Line', 'Money']);
    expect(kept.links.map((l) => [l.from, l.to])).toEqual([
      [0, 1],
      [1, 2],
    ]);
  });
});

describe('reading a class from its source', () => {
  it('reads the superclass and variables of each way a definition is written', () => {
    const shape = (source: string) => {
      const { superclassName, instVars } = shapeOfDefinition(source);
      return [superclassName, ...instVars];
    };

    expect(shape("Object subclass: 'A' instVarNames: #(one two)")).toEqual([
      'Object',
      'one',
      'two',
    ]);
    expect(shape("B\n  subclass: 'A'\n  instVarNames: #( 'one' 'two')")).toEqual([
      'B',
      'one',
      'two',
    ]);
    expect(shape("Object subclass: #A instanceVariableNames: 'one two'")).toEqual([
      'Object',
      'one',
      'two',
    ]);
    expect(shape("Object indexableSubclass: 'A' instVarNames: #()")).toEqual(['Object']);
    expect(shape("nil subclass: 'A' instVarNames: #()")).toEqual(['']);
  });

  it('finds class names in code, not in comments, strings, symbols, characters or keywords', () => {
    const source =
      "m: x\n\t\"Comment\" ^x Keyword: 'String' with: #Symbol and: $C and: #'Odd' and: Real new; yes: Other";

    expect([...globalsNamed(source)]).toEqual(['Real', 'Other']);
    expect([...globalsNamed('m\n\tCache := Real new')]).toEqual(['Cache', 'Real']);
  });
});

import { describe, it, expect, vi } from 'vitest';
import {
  CALL_GRAPH_LIMIT,
  CallGraph,
  callGraphFromCalls,
  callTree,
  graphRoots,
  parseMethodRef,
  sendsCode,
} from '../callGraph';
import type { MethodSearchResult } from '../../../queries/methodSearch';

const method = (className: string, selector: string, isMeta = false): MethodSearchResult => ({
  dictName: 'UserGlobals',
  className,
  isMeta,
  selector,
  category: 'x',
  environmentId: 0,
});

/** A stone that knows `known` methods (as `Class>>selector`) and answers `sends` for the check. */
function stone(known: string[], sends: string) {
  return vi.fn((code: string) => {
    if (code.includes('_selectorPool')) return sends;
    // The trail query numbers its rows by step: one per step whose class and selector it names.
    const steps = [
      ...code.matchAll(
        /objectNamed: #'([^']+)'\)( ifNotNil: \[:c \| c class\])?\)[^#]*#'([^']+)'/g,
      ),
    ];
    return steps
      .map((st, k) => {
        const name = `${st[1]}${st[2] ? ' class' : ''}>>${st[3]}`;
        if (!known.includes(name)) return '';
        return `UserGlobals\t${st[1]}\t${st[2] ? 1 : 0}\t${st[3]}\tx\t0\t${k + 1}`;
      })
      .filter(Boolean)
      .join('\n');
  });
}

const graph = (calls: [number, number][], count: number): CallGraph => ({
  methods: Array.from({ length: count }, (_, i) => ({ method: method(`C${i}`, 'm') })),
  calls: calls.map(([from, to]) => ({ from, to, found: true })),
});

describe('naming a method in a call graph', () => {
  it('reads an instance-side and a class-side method, with or without backticks', () => {
    expect(parseMethodRef('Order>>priceWith:')).toEqual({
      className: 'Order',
      classSide: false,
      selector: 'priceWith:',
    });
    expect(parseMethodRef('`Order class >> new`')).toEqual({
      className: 'Order',
      classSide: true,
      selector: 'new',
    });
  });

  it("reads a method written Pharo's way, its selector as a Symbol", () => {
    expect(parseMethodRef('Order>>#priceWith:')).toEqual({
      className: 'Order',
      classSide: false,
      selector: 'priceWith:',
    });
  });

  it('reads a selector holding ">>" by its first ">>"', () => {
    expect(parseMethodRef('Integer>>>>')).toEqual({
      className: 'Integer',
      classSide: false,
      selector: '>>',
    });
  });

  it('refuses text that does not name a method', () => {
    expect(parseMethodRef('Order priceWith:')).toBeUndefined();
    expect(parseMethodRef('>>new')).toBeUndefined();
  });
});

describe('building a call graph from the calls the assistant names', () => {
  it('places each method once and keeps each call between two that exist', () => {
    const execute = stone(['Order>>total', 'OrderLine>>price', 'Money>>*'], '10');

    const { graph: g, unknown } = callGraphFromCalls(execute, [
      { caller: 'Order>>total', callee: 'OrderLine>>price', note: 'each line' },
      { caller: 'OrderLine>>price', callee: 'Money>>*' },
      { caller: 'Order>>total', callee: 'OrderLine>>price' },
      { caller: 'Order>>total', callee: 'Order>>nothing' },
    ]);

    expect(g.methods.map((m) => `${m.method.className}>>${m.method.selector}`)).toEqual([
      'Order>>total',
      'OrderLine>>price',
      'Money>>*',
    ]);
    expect(g.calls).toEqual([
      { from: 0, to: 1, note: 'each line', found: true },
      { from: 1, to: 2, found: false },
    ]);
    expect(unknown).toEqual(['Order>>nothing']);
  });

  it("gives each method the assistant's note on it", () => {
    const execute = stone(['Order>>total', 'OrderLine>>price'], '1');

    const { graph: g } = callGraphFromCalls(
      execute,
      [{ caller: 'Order>>total', callee: 'OrderLine>>price' }],
      new Map([['OrderLine>>price', 'quantity times unit price']]),
    );

    expect(g.methods.map((m) => m.note)).toEqual([undefined, 'quantity times unit price']);
  });

  it('places no more than the limit, and says so', () => {
    const names = Array.from({ length: CALL_GRAPH_LIMIT + 2 }, (_, i) => `C${i}>>m`);
    const execute = stone(names, '1'.repeat(CALL_GRAPH_LIMIT));

    const { graph: g, overLimit } = callGraphFromCalls(
      execute,
      names.slice(1).map((n, i) => ({ caller: names[i], callee: n })),
    );

    expect(g.methods).toHaveLength(CALL_GRAPH_LIMIT);
    expect(overLimit).toBe(true);
  });

  it('asks the stone nothing about sends when no call joins two methods', () => {
    const execute = stone([], '');

    const { graph: g } = callGraphFromCalls(execute, [{ caller: 'A>>b', callee: 'C>>d' }]);

    expect(g.calls).toEqual([]);
    expect(execute.mock.calls.some(([code]) => code.includes('_selectorPool'))).toBe(false);
  });

  it("looks in a method's literals too, for a send the compiler inlines or a perform:", () => {
    const code = sendsCode([[method('Order', 'total', true), 'price']]);

    expect(code).toContain("_selectorPool includes: #'price'");
    expect(code).toContain("_literalsIncludesValue: #'price'");
    expect(code).toContain('c class compiledMethodAt:');
  });
});

describe('reading a call graph from where its chains start', () => {
  it('starts from the methods nothing in the graph calls', () => {
    expect(
      graphRoots(
        graph(
          [
            [0, 1],
            [2, 1],
            [1, 1],
          ],
          3,
        ),
      ),
    ).toEqual([0, 2]);
  });

  it('starts from the first method when every one is called', () => {
    expect(
      graphRoots(
        graph(
          [
            [0, 1],
            [1, 0],
          ],
          2,
        ),
      ),
    ).toEqual([0]);
  });

  it('lists each method once with its callees under it, marking one met again', () => {
    const tree = callTree(
      graph(
        [
          [0, 1],
          [0, 2],
          [1, 2],
          [2, 0],
        ],
        3,
      ),
    );

    expect(tree.map((t) => [t.at, t.depth, t.again])).toEqual([
      [0, 0, false],
      [1, 1, false],
      [2, 2, false],
      [0, 3, true],
      [2, 1, true],
    ]);
  });
});

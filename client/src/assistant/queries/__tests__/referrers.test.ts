import { describe, expect, it } from 'vitest';
import {
  parseReferrers,
  pathToRoot,
  referencesReply,
  referrerObjects,
  referrersCode,
  rootPathReply,
  slotPhrase,
} from '../referrers';

const reply = (...rows: string[]) => ['ok\t24', ...rows, `end\t${rows.length}`, ''].join('\n');

describe('reading what points at an object', () => {
  it('reads each class with its dictionary and count, the biggest first', () => {
    const result = parseReferrers(
      reply('Association\t101\tGlobals\t1\t555\tArray->Array', 'Order\t202\tUserGlobals\t12\t0\t'),
    );

    expect(result).toEqual({
      kind: 'ok',
      scanMillis: 24,
      groups: [
        { referrerClass: 'Order', referrerClassOop: '202', dictName: 'UserGlobals', count: 12 },
        {
          referrerClass: 'Association',
          referrerClassOop: '101',
          dictName: 'Globals',
          count: 1,
          soleOop: '555',
          solePrintString: 'Array->Array',
        },
      ],
    });
  });

  it('refuses a reply cut short, rather than show a smaller answer as the whole one', () => {
    const cut = ['ok\t24', 'Order\t202\tUserGlobals\t12\t0\t'].join('\n');
    const miscounted = ['ok\t24', 'Order\t202\tUserGlobals\t12\t0\t', 'end\t2'].join('\n');

    expect(parseReferrers(cut).kind).toBe('unavailable');
    expect(parseReferrers(miscounted).kind).toBe('unavailable');
  });

  it("passes on the stone's refusal for a dirty session, and its reason for any other", () => {
    expect(parseReferrers('needsCommit')).toEqual({ kind: 'needsCommit' });
    expect(parseReferrers('unavailable\nnot a Pom oop')).toEqual({
      kind: 'unavailable',
      reason: 'not a Pom oop',
    });
  });

  it('skips a row whose class OOP is not a number', () => {
    const result = parseReferrers(reply('Order\tx\tUserGlobals\t12\t0\t'));

    expect(result).toEqual({ kind: 'ok', scanMillis: 24, groups: [] });
  });

  it('checks for uncommitted changes before it scans', () => {
    const code = referrersCode(42n);

    expect(code.indexOf('System needsCommit')).toBeLessThan(
      code.indexOf('allReferencesByParentClass'),
    );
    expect(code).toContain('Object objectForOop: 42');
  });
});

describe('what the assistant is told points at the object', () => {
  it('counts the classes and lists each, naming the one object of a class that has one', () => {
    const text = referencesReply([
      { referrerClass: 'Order', referrerClassOop: '1', dictName: '', count: 12 },
      {
        referrerClass: 'Association',
        referrerClassOop: '2',
        dictName: '',
        count: 1,
        soleOop: '3',
        solePrintString: '#Config->a Dictionary',
      },
    ]);

    expect(text.split('\n')).toEqual([
      '2 classes point at it, the most objects first:',
      '- Order: 12 objects',
      '- Association: one object, #Config->a Dictionary',
    ]);
  });
});

describe('the chain from a root to an object', () => {
  it('reads each step with its class, the slot holding the next, and its printString', async () => {
    const raw = [
      'ok\t',
      '10\tSymbolDictionary\t[7]\taSymbolDictionary',
      '20\tSymbolAssociation\tvalue\t#Array->Array',
      '30\tArray class\t-\tArray',
      'end\t3',
      '',
    ].join('\n');

    expect(await pathToRoot(async () => raw, 30n)).toEqual({
      kind: 'ok',
      steps: [
        { oop: '10', className: 'SymbolDictionary', via: '[7]', printString: 'aSymbolDictionary' },
        { oop: '20', className: 'SymbolAssociation', via: 'value', printString: '#Array->Array' },
        { oop: '30', className: 'Array class', via: '', printString: 'Array' },
      ],
    });
  });

  it('answers a root as a path of the one object, since nothing needs to hold it', async () => {
    const raw = ['ok\t', '7\tUserProfile\t-\tanUserProfile', 'end\t1', ''].join('\n');

    expect(await pathToRoot(async () => raw, 7n)).toEqual({
      kind: 'ok',
      steps: [{ oop: '7', className: 'UserProfile', via: '', printString: 'anUserProfile' }],
    });
  });

  it('says when nothing reaches the object, and when the session is dirty', async () => {
    expect(await pathToRoot(async () => 'unreachable', 1n)).toEqual({ kind: 'unreachable' });
    expect(await pathToRoot(async () => 'needsCommit', 1n)).toEqual({ kind: 'needsCommit' });
  });
});

describe("a class's objects that point at an object", () => {
  it('reads the total and each object, and refuses a reply cut short', async () => {
    const rows = ['ok\t250', '40\tOrder\tcustomer\tan Order'];

    expect(await referrerObjects(async () => [...rows, 'end\t1', ''].join('\n'), 1n, 2n)).toEqual({
      kind: 'ok',
      total: 250,
      objects: [{ oop: '40', className: 'Order', via: 'customer', printString: 'an Order' }],
    });
    expect((await referrerObjects(async () => rows.join('\n'), 1n, 2n)).kind).toBe('unavailable');
  });
});

describe('where a step of a path holds the next', () => {
  it('reads an instance variable, an index and a set member as plain words, and an unknown slot as nothing', () => {
    expect(['value', '[3]', '(element)', '?', ''].map(slotPhrase)).toEqual([
      'in value',
      'at [3]',
      'as an element',
      '',
      '',
    ]);
  });

  it('tells the assistant each step, root first, and the class it holds and where', () => {
    const row = (className: string, via: string) => ({
      oop: '1',
      className,
      via,
      printString: `a ${className}`,
    });

    expect(rootPathReply([row('Set', '(element)'), row('Order', '')])).toBe(
      '1. Set: a Set, holding Order as an element\n2. Order: a Order',
    );
  });
});

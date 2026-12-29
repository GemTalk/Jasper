import { describe, it, expect, vi } from 'vitest';
import { SEQUENCE_LIMIT, sequenceFromSteps } from '../sequence';

/** A stone that knows `known` methods (as `Class>>selector`) and answers `sends` for the check,
 *  `source` for any method's source, and `exceptions` for which classes are exceptions. */
function stone(known: string[], sends: string, source = '', exceptions = '') {
  return vi.fn((code: string) => {
    if (code.includes('AbstractException')) return exceptions;
    if (code.includes('_selectorPool')) return sends;
    if (code.includes('sourceString')) return source;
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

describe('the steps of a sequence diagram, checked on the stone', () => {
  it('still draws the story when the stone cannot say which classes are exceptions', () => {
    const known = stone(['Order>>receive'], '');
    const execute = vi.fn((code: string) => {
      if (code.includes('AbstractException')) throw new Error('a doesNotUnderstand');
      return known(code);
    });

    const { sequence } = sequenceFromSteps(execute, [{ callee: 'Order>>receive' }]);

    expect(sequence.steps).toHaveLength(1);
    expect(sequence.exceptions).toBeUndefined();
  });

  it('names the classes in the story that are exceptions, each once', () => {
    const execute = stone(['Order>>receive', 'Refused>>signal', 'Order>>check'], '11', '', '01');

    const { sequence } = sequenceFromSteps(execute, [
      { callee: 'Order>>receive' },
      { caller: 'Order>>receive', callee: 'Refused>>signal' },
      { caller: 'Order>>receive', callee: 'Order>>check' },
    ]);

    expect(sequence.exceptions).toEqual([{ className: 'Refused', dictName: 'UserGlobals' }]);
    expect(execute.mock.calls.filter(([c]) => c.includes('AbstractException'))).toHaveLength(1);
  });

  it('keeps every step in the order given, a method that runs twice included', () => {
    const execute = stone(['Order>>receive', 'Order>>check', 'Truck>>load:'], '111');

    const { sequence } = sequenceFromSteps(execute, [
      { callee: 'Order>>receive', note: 'an order comes in' },
      { caller: 'Order>>receive', callee: 'Order>>check' },
      { caller: 'Order>>receive', callee: 'Truck>>load:', waits: 'until a truck is free' },
      { caller: 'Order>>receive', callee: 'Order>>check' },
    ]);

    expect(sequence.methods.map((m) => m.method.selector)).toEqual(['receive', 'check', 'load:']);
    expect(sequence.steps).toEqual([
      { to: 0, note: 'an order comes in', found: true },
      { from: 0, to: 1, found: true },
      { from: 0, to: 2, waits: 'until a truck is free', found: true },
      { from: 0, to: 1, found: true },
    ]);
  });

  it("marks a step whose caller's code does not send it", () => {
    const execute = stone(['Order>>receive', 'Truck>>load:'], '0');

    const { sequence } = sequenceFromSteps(execute, [
      { caller: 'Order>>receive', callee: 'Truck>>load:' },
    ]);

    expect(sequence.steps[0].found).toBe(false);
  });

  it('leaves out a step whose method does not exist, and names it', () => {
    const execute = stone(['Order>>receive'], '');

    const { sequence, unknown } = sequenceFromSteps(execute, [
      { callee: 'Order>>receive' },
      { caller: 'Order>>receive', callee: 'Order>>vanish' },
    ]);

    expect(sequence.steps).toHaveLength(1);
    expect(unknown).toEqual(['Order>>vanish']);
  });

  it('keeps a step whose caller does not exist as one from outside', () => {
    const execute = stone(['Order>>receive'], '');

    const { sequence, unknown } = sequenceFromSteps(execute, [
      { caller: 'Ghost>>run', callee: 'Order>>receive' },
    ]);

    expect(sequence.steps).toEqual([{ to: 0, found: true }]);
    expect(unknown).toEqual(['Ghost>>run']);
  });

  it('draws at most its limit of steps, and says so', () => {
    const execute = stone(['Order>>tick'], '1'.repeat(SEQUENCE_LIMIT));
    const many = Array.from({ length: SEQUENCE_LIMIT + 5 }, () => ({
      caller: 'Order>>tick',
      callee: 'Order>>tick',
    }));

    const { sequence, overLimit } = sequenceFromSteps(execute, many);

    expect(sequence.steps).toHaveLength(SEQUENCE_LIMIT);
    expect(overLimit).toBe(true);
  });
});

describe('the loops, branches and exits around steps', () => {
  const known = ['Order>>ship', 'Order>>pack:', 'Van>>load:', 'Order>>bill'];
  const steps = [
    { callee: 'Order>>ship' },
    { caller: 'Order>>ship', callee: 'Order>>pack:' },
    { caller: 'Order>>ship', callee: 'Ghost>>boo' },
    { caller: 'Order>>ship', callee: 'Van>>load:' },
    { caller: 'Order>>ship', callee: 'Order>>bill', answers: 'the invoice' },
  ];

  it('frames the steps kept, counting the steps as they were given', () => {
    const execute = stone(known, '1111');

    const { sequence } = sequenceFromSteps(execute, steps, [
      { kind: 'loop', sections: [{ condition: 'each line', firstStep: 2, lastStep: 4 }] },
    ]);

    expect(sequence.frames).toEqual([
      { kind: 'loop', sections: [{ condition: 'each line', first: 1, last: 2, holder: 0 }] },
    ]);
    expect(sequence.steps[3].answers).toBe('the invoice');
  });

  it('keeps every branch of a choice, and one section of anything else', () => {
    const execute = stone(known, '1111');

    const { sequence } = sequenceFromSteps(execute, steps, [
      {
        kind: 'alt',
        sections: [
          { condition: 'van free', firstStep: 2, lastStep: 2 },
          { condition: 'else', firstStep: 4, lastStep: 5 },
        ],
      },
      {
        kind: 'opt',
        sections: [
          { condition: 'rush', firstStep: 2, lastStep: 2 },
          { condition: 'ignored', firstStep: 4, lastStep: 4 },
        ],
      },
    ]);

    expect(sequence.frames!.map((f) => f.sections.map((sec) => [sec.first, sec.last]))).toEqual([
      [
        [1, 1],
        [2, 3],
      ],
      [[1, 1]],
    ]);
  });

  it('leaves out a frame that crosses another, or holds no step kept, and names it', () => {
    const execute = stone(known, '1111');

    const { sequence, badFrames } = sequenceFromSteps(execute, steps, [
      { kind: 'loop', sections: [{ condition: 'each line', firstStep: 1, lastStep: 2 }] },
      { kind: 'opt', sections: [{ condition: 'rush', firstStep: 2, lastStep: 4 }] },
      { kind: 'break', sections: [{ condition: 'nothing', firstStep: 3, lastStep: 3 }] },
    ]);

    expect(sequence.frames!.map((f) => f.kind)).toEqual(['loop']);
    expect(badFrames).toEqual(['opt [rush]', 'break [nothing]']);
  });

  it('leaves out a frame that runs across the line between two branches of a choice', () => {
    const execute = stone(known, '1111');
    const choice = {
      kind: 'alt' as const,
      sections: [
        { condition: 'van free', firstStep: 1, lastStep: 2 },
        { condition: 'else', firstStep: 4, lastStep: 5 },
      ],
    };
    const across = {
      kind: 'loop' as const,
      sections: [{ condition: 'each line', firstStep: 2, lastStep: 4 }],
    };
    const inside = {
      kind: 'opt' as const,
      sections: [{ condition: 'rush', firstStep: 4, lastStep: 5 }],
    };

    const after = sequenceFromSteps(execute, steps, [choice, across, inside]);
    const before = sequenceFromSteps(execute, steps, [across, choice]);

    expect(after.sequence.frames!.map((f) => f.kind)).toEqual(['alt', 'opt']);
    expect(after.badFrames).toEqual(['loop [each line]']);
    expect(before.sequence.frames!.map((f) => f.kind)).toEqual(['loop']);
    expect(before.badFrames).toEqual(['alt [van free]']);
  });

  it('checks a condition given as code against the code of the method that decides it', () => {
    const execute = stone(known, '1111', 'ship\n  lines   do: [:l | self pack: l].\n  van isFull');

    const { sequence } = sequenceFromSteps(execute, steps, [
      {
        kind: 'loop',
        sections: [{ condition: 'each line', code: 'lines do:', firstStep: 2, lastStep: 2 }],
      },
      {
        kind: 'opt',
        sections: [{ condition: 'rush', code: 'order isRush', firstStep: 4, lastStep: 4 }],
      },
      { kind: 'break', sections: [{ condition: 'no code', firstStep: 5, lastStep: 5 }] },
    ]);

    expect(sequence.frames!.map((f) => f.sections[0].codeFound)).toEqual([true, false, undefined]);
  });

  it('names the method that holds each loop or choice, with the code quoted for it', () => {
    const execute = stone(known, '1111', 'ship\n  lines do: [:l | self pack: l]');

    const { sequence } = sequenceFromSteps(execute, steps, [
      {
        kind: 'loop',
        sections: [{ condition: 'each line', code: 'lines do:', firstStep: 2, lastStep: 2 }],
      },
      { kind: 'break', sections: [{ condition: 'no code', firstStep: 5, lastStep: 5 }] },
    ]);
    const holders = sequence.frames!.map((f) => {
      const sec = f.sections[0];
      const m = sec.holder === undefined ? undefined : sequence.methods[sec.holder].method;
      return [m && `${m.className}>>${m.selector}`, sec.code];
    });

    expect(holders).toEqual([
      ['Order>>ship', 'lines do:'],
      ['Order>>ship', undefined],
    ]);
  });
});

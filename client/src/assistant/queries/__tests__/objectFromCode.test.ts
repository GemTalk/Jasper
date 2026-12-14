import { describe, expect, it, vi } from 'vitest';
import { INSPECTED_HOLD, InspectedObject, inspectedReply, objectFromCode } from '../objectFromCode';

const row = (label: string, value: string, className: string) => ({
  label,
  value,
  className,
  oop: '1',
  index: 0,
});

const order: InspectedObject = {
  oop: '123',
  className: 'Order',
  printString: 'an Order',
  slots: [
    row('customer', "'Ann'", 'String'),
    row('lines', 'an OrderedCollection', 'OrderedCollection'),
  ],
  items: [],
  itemKind: 'none',
  itemCount: 0,
};

describe("running the assistant's code for an object to inspect", () => {
  it('runs the code as a block, holds what it answers for the session, and answers its OOP', async () => {
    const execute = vi.fn((_code: string) => Promise.resolve('20482561\n'));

    const oop = await objectFromCode(execute, 'UserGlobals at: #Config');

    const code = execute.mock.calls[0][0];
    expect(oop).toBe(20482561n);
    expect(code).toContain('[\nUserGlobals at: #Config\n] value');
    expect(code).toContain(`SessionTemps current at: #${INSPECTED_HOLD}`);
    expect(code).toContain('answer isNil ifFalse: [held add: answer]');
  });

  it('refuses an answer that is not an OOP, rather than inspecting some other object', async () => {
    await expect(objectFromCode(() => Promise.resolve(''), 'nil')).rejects.toThrow(
      'no object to inspect',
    );
  });
});

describe('what the assistant is told of the object it opened', () => {
  it('names its class, how it prints, and each instance variable with its value and class', () => {
    expect(inspectedReply(order).split('\n')).toEqual([
      'An Order, which prints as: an Order',
      'Instance variables:',
      "- customer: 'Ann' (String)",
      '- lines: an OrderedCollection (OrderedCollection)',
    ]);
  });

  it('lists the elements, saying when they are only the first of more', () => {
    const list: InspectedObject = {
      ...order,
      className: 'Array',
      slots: [],
      items: [row('[1]', '3', 'SmallInteger'), row('[2]', '4', 'SmallInteger')],
      itemKind: 'items',
      itemCount: 50,
    };

    expect(inspectedReply(list).split('\n').slice(1)).toEqual([
      'Elements, the first 2 of 50:',
      '- [1]: 3 (SmallInteger)',
      '- [2]: 4 (SmallInteger)',
    ]);
  });

  it("calls a dictionary's contents entries, all of them when every one is listed", () => {
    const dict: InspectedObject = {
      ...order,
      slots: [],
      items: [row('#a', '1', 'SmallInteger')],
      itemKind: 'entries',
      itemCount: 1,
    };

    expect(inspectedReply(dict)).toContain('Entries, 1:\n- #a: 1 (SmallInteger)');
  });
});

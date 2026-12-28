import { describe, expect, it, vi } from 'vitest';
import {
  measureValue,
  measureWords,
  methodMeasuresCode,
  readMethodMeasures,
  type MeasuredMethod,
} from '../methodMeasures';

const F = '\u0001';
const R = '\u0002';
const total: MeasuredMethod = {
  className: 'Order',
  dictName: 'UserGlobals',
  isMeta: false,
  selector: 'total',
};
const example: MeasuredMethod = { ...total, isMeta: true, selector: 'example' };
const ghost: MeasuredMethod = { ...total, selector: 'ghost' };

describe('the measures a diagram is coloured by', () => {
  it('reads every method in one round trip, each selector looked for once', async () => {
    const execute = vi.fn(async () => '');

    await readMethodMeasures(execute, [total, { ...total, className: 'Invoice' }, example]);

    expect(execute).toHaveBeenCalledTimes(1);
    const code = String(execute.mock.calls[0]);
    expect(code.match(/#'total'/g)).toHaveLength(3);
    expect(code).toContain("#(#'total' #'example')");
  });

  it('reads nothing for no methods', async () => {
    const execute = vi.fn(async () => '');

    const measures = await readMethodMeasures(execute, []);

    expect(measures).toEqual({});
    expect(execute).not.toHaveBeenCalled();
  });

  it('names each method by class and selector, a class-side one with "class"', async () => {
    const execute = vi.fn(async () => `14${F}2${F}5${R}3${F}0${F}${R}${R}`);

    const measures = await readMethodMeasures(execute, [total, example, ghost]);

    expect(measures).toEqual({
      'Order>>total': { lines: 14, senders: 2, versions: 5 },
      'Order class>>example': { lines: 3, senders: 0 },
    });
  });

  it('looks a class up in its own dictionary when the diagram knows it', () => {
    const code = methodMeasuresCode([total, { ...total, dictName: '' }]);

    expect(code).toContain("objectNamed: #'UserGlobals'");
    expect(code).toContain("System myUserProfile symbolList objectNamed: #'Order'");
  });

  it('colours no senders as a yes or no, and the others by their count', () => {
    const read = { lines: 9, senders: 0, versions: 4 };

    expect(measureValue(read, 'unsent')).toBe(1);
    expect(measureValue({ ...read, senders: 3 }, 'unsent')).toBe(0);
    expect(measureValue(read, 'changes')).toBe(4);
    expect(measureValue(read, 'length')).toBe(9);
    expect(measureValue(undefined, 'length')).toBeUndefined();
  });

  it('says each measure in words, a method never changed as such', () => {
    const read = { lines: 1, senders: 1, versions: 1 };

    expect(measureWords(read, 'changes')).toBe('not changed since it was first recorded');
    expect(measureWords({ ...read, versions: 6 }, 'changes')).toBe('6 versions');
    expect(measureWords({ lines: 1, senders: 1 }, 'changes')).toBe(
      'its method history could not be read',
    );
    expect(measureWords(read, 'length')).toBe('1 line');
    expect(measureWords(read, 'unsent')).toBe('1 sender');
    expect(measureWords({ ...read, senders: 0 }, 'unsent')).toBe('no senders found');
  });
});

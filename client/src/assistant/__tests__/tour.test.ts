import { describe, expect, it } from 'vitest';
import { lightTour, missedSentence, tourPhrase } from '../tour';

const methodBoxes = [
  { className: 'Order', method: 'Order>>save' },
  { className: 'Order', method: 'Order>>total' },
  { className: 'Order', method: 'Order class>>new' },
  { className: 'OrderRepository', method: 'OrderRepository>>store:' },
];
const classBoxes = [{ className: 'Order' }, { className: 'OrderRepository' }];

describe('a tour through a diagram', () => {
  it('lights the one box of a method the stop names', () => {
    const { steps } = lightTour([{ at: 'Order>>save', note: 'saves itself' }], methodBoxes);

    expect(steps).toEqual([{ at: 'Order>>save', note: 'saves itself', lit: [0] }]);
  });

  it('tells a class-side method from the instance side of the same name', () => {
    const { steps } = lightTour([{ at: 'Order class>>new', note: 'makes one' }], methodBoxes);

    expect(steps[0].lit).toEqual([2]);
  });

  it('lights every box of a class the stop names, on a graph of methods', () => {
    const { steps } = lightTour([{ at: 'Order', note: 'all of it' }], methodBoxes);

    expect(steps[0].lit).toEqual([0, 1, 2]);
  });

  it("lights a method's class on a diagram of classes", () => {
    const { steps } = lightTour([{ at: 'Order>>save', note: 'saves itself' }], classBoxes);

    expect(steps[0].lit).toEqual([0]);
  });

  it('reads a method written with backticks and spaces as the assistant may write it', () => {
    const { steps } = lightTour(
      [{ at: '`OrderRepository >> store:`', note: 'keeps it' }],
      methodBoxes,
    );

    expect(steps[0].lit).toEqual([3]);
  });

  it('leaves out a stop that names nothing on the diagram, and names it, keeping the order', () => {
    const { steps, missed } = lightTour(
      [
        { at: 'Order>>save', note: 'one' },
        { at: 'Ghost>>boo', note: 'two' },
        { at: 'Nowhere', note: 'three' },
        { at: 'OrderRepository', note: 'four' },
      ],
      methodBoxes,
    );

    expect(steps.map((s) => s.note)).toEqual(['one', 'four']);
    expect(missed).toEqual(['Ghost>>boo', 'Nowhere']);
  });

  it('says which stops were left out, and nothing when none was', () => {
    expect(missedSentence(['Ghost>>boo'])).toBe(
      ' Tour stops left out, since nothing on the diagram is that class or method: Ghost>>boo.',
    );
    expect(missedSentence([])).toBe('');
  });

  it('counts the stops in words for the reply, and says nothing without a tour', () => {
    expect(tourPhrase([{ at: 'Order', note: 'x' }])).toBe(
      ', with a tour of 1 stop to step through',
    );
    expect(tourPhrase(undefined)).toBe('');
  });
});

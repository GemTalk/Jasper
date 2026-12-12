import { describe, expect, it } from 'vitest';
import {
  findPlaces,
  highlightsReply,
  linesLabel,
  locateHighlights,
  placeLines,
} from '../highlightPlaces';

const SOURCE =
  'addAll: items\n\titems do: [:each |\n\t\tself add: each].\n\tself add: nil.\n\t^items';

describe('finding the code the assistant quoted', () => {
  it('finds every place the quote is, in order', () => {
    const places = findPlaces(SOURCE, 'self add:');

    expect(places.map((p) => SOURCE.slice(p.start, p.end))).toEqual(['self add:', 'self add:']);
    expect(places[0].start).toBeLessThan(places[1].start);
  });

  it('matches a quote whose spaces and line breaks differ from the source', () => {
    const [place] = findPlaces(SOURCE, 'items do: [:each | self add: each]');

    expect(SOURCE.slice(place.start, place.end)).toBe('items do: [:each |\n\t\tself add: each]');
  });

  it('treats the quote as plain text, not a pattern', () => {
    expect(findPlaces('a ^ b', '^')).toHaveLength(1);
    expect(findPlaces(SOURCE, 'self add: .*')).toEqual([]);
  });

  it('finds nothing for a quote that is only spaces', () => {
    expect(findPlaces(SOURCE, '  \n ')).toEqual([]);
  });
});

describe('the lines a highlight is on', () => {
  it('counts lines from 1, and a quote across lines covers each', () => {
    const [across] = findPlaces(SOURCE, 'items do: [:each | self add: each]');
    const [last] = findPlaces(SOURCE, '^items');

    expect(placeLines(SOURCE, across)).toEqual([2, 3]);
    expect(placeLines(SOURCE, last)).toEqual([5, 5]);
  });

  it('names one line or a range of lines', () => {
    expect(linesLabel([4, 4])).toBe('line 4');
    expect(linesLabel([2, 3])).toBe('lines 2-3');
  });
});

describe('locating several highlights', () => {
  it('keeps the ones found, with their lines, and names the ones that are not in the source', () => {
    const { found, missing } = locateHighlights(SOURCE, [
      { code: 'self add:', note: 'adds directly' },
      { code: 'coll removeAll' },
    ]);

    expect(found).toEqual([
      {
        code: 'self add:',
        note: 'adds directly',
        lines: [
          [3, 3],
          [4, 4],
        ],
      },
    ]);
    expect(missing).toEqual([{ code: 'coll removeAll' }]);
  });
});

describe('what the assistant is told it highlighted', () => {
  it('counts every place, and lists each highlight with its lines, whether a problem, and its note', () => {
    const reply = highlightsReply('Bag>>addAll:', [
      {
        code: 'self add:',
        note: 'adds directly',
        lines: [
          [3, 3],
          [4, 4],
        ],
      },
      { code: '^items', problem: true, note: 'answers the argument', lines: [[5, 5]] },
      { code: 'items do:', lines: [[2, 3]] },
    ]);

    expect(reply.what).toBe('4 places in Bag>>addAll:, in its editor');
    expect(reply.listed.split('\n')).toEqual([
      '- line 3, line 4: adds directly',
      '- line 5 (problem): answers the argument',
      '- lines 2-3',
    ]);
  });

  it('says one place in the singular', () => {
    expect(highlightsReply('Bag>>addAll:', [{ code: '^items', lines: [[5, 5]] }]).what).toBe(
      '1 place in Bag>>addAll:, in its editor',
    );
  });
});

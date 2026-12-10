import { describe, expect, it } from 'vitest';
import { findPlaces, linesLabel, locateHighlights, placeLines } from '../highlightPlaces';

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

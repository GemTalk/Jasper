/** Where code the Jasper Assistant quoted is in a method's source, and on which lines. */

/** The most pieces of code one call highlights. */
export const HIGHLIGHT_LIMIT = 100;

export interface CodeHighlight {
  /** Code copied from the method's source. */
  code: string;
  note?: string;
  /** Something wrong with this code, rather than just code worth seeing. */
  problem?: boolean;
}

/** A highlight found in the source, with the 1-based lines of each place it is, in order. */
export interface LocatedHighlight extends CodeHighlight {
  lines: [number, number][];
}

export interface Place {
  start: number;
  end: number;
}

/** Every place `code` is in `source`, as UTF-16 offsets, in order and not overlapping. Spaces and
 *  line breaks may differ, since a copy rarely keeps the indentation. */
export function findPlaces(source: string, code: string): Place[] {
  const words = code.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(escaped.join('\\s+'), 'g');
  return [...source.matchAll(pattern)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
  }));
}

/** The 1-based lines a place covers, as `[first, last]`. */
export function placeLines(source: string, place: Place): [number, number] {
  const lineAt = (offset: number) => source.slice(0, offset).split('\n').length;
  return [lineAt(place.start), lineAt(Math.max(place.start, place.end - 1))];
}

/** "line 4" or "lines 7-9". */
export function linesLabel([first, last]: readonly [number, number]): string {
  return first === last ? `line ${first}` : `lines ${first}-${last}`;
}

/** The highlights found in `source`, each with its lines, and those whose code is not in it. */
export function locateHighlights(
  source: string,
  highlights: readonly CodeHighlight[],
): { found: LocatedHighlight[]; missing: CodeHighlight[] } {
  const found: LocatedHighlight[] = [];
  const missing: CodeHighlight[] = [];
  for (const h of highlights) {
    const places = findPlaces(source, h.code);
    if (places.length === 0) missing.push(h);
    else found.push({ ...h, lines: places.map((p) => placeLines(source, p)) });
  }
  return { found, missing };
}

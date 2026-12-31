import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { BOOKMARK_FILLED_SVG, BOOKMARK_OUTLINE_SVG } from '../bookmarkIcons';

const pathOf = (svg: string) => [...svg.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]);
const resource = (name: string) =>
  fs.readFileSync(path.resolve(__dirname, '../../../../resources/icons', name), 'utf8');

describe('the bookmark icons', () => {
  it('draw in the text colour, so they follow the theme', () => {
    expect(
      [BOOKMARK_OUTLINE_SVG, BOOKMARK_FILLED_SVG].map((s) => s.includes('currentColor')),
    ).toEqual([true, true]);
  });

  it('fill the same outline the open bookmark draws, so the two differ only by the fill', () => {
    const outer = pathOf(BOOKMARK_OUTLINE_SVG)[0].split('Z')[0];

    expect(pathOf(BOOKMARK_FILLED_SVG)).toEqual([`${outer}Z`]);
  });

  it('draw the same filled bookmark on a title bar or row button, in light and dark themes', () => {
    const shape = pathOf(BOOKMARK_FILLED_SVG);

    expect(
      ['bookmark-filled-light.svg', 'bookmark-filled-dark.svg'].map((f) => pathOf(resource(f))),
    ).toEqual([shape, shape]);
  });
});

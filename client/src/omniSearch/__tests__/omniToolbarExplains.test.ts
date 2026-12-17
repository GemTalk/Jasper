// @vitest-environment jsdom
/**
 * GemStone Search explains its own controls without a hover: the `?` legend names every control in
 * the search bar, the line under the search box says what the match algorithm does in the selected
 * scope, and the case and match chips have their real tooltips from the moment the panel opens.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { loadOmniView, mountOmniView } from './omniViewHarness';
import { renderOmniHtml, tabCategoriesFrom } from '../omniSearchShared';
import { OMNI_CATEGORIES } from '../omniTypes';

beforeAll(loadOmniView);

const CATEGORIES = tabCategoriesFrom(OMNI_CATEGORIES.map((c) => c.id));

const hint = () => document.getElementById('scopehint') as HTMLElement;
const chip = (id: string) => document.getElementById(id) as HTMLButtonElement;

/** A results reply from the engine, scoped to `scopeId`, with `term` typed in the box. */
function searchIn(
  view: ReturnType<typeof mountOmniView>['view'],
  scopeId: string | null,
  extra: Record<string, unknown> = {},
  term = 'oc',
) {
  (document.getElementById('query') as HTMLInputElement).value = term;
  view.onMessage({
    data: {
      command: 'results',
      rows: [],
      shownCount: 0,
      hasMore: false,
      exact: true,
      truncations: [],
      categories: CATEGORIES,
      scopeId,
      matchMode: 'fuzzy',
      ...extra,
    },
  });
}

describe('the line under the search box', () => {
  it('says what the match algorithm does in a scope that matches names', () => {
    const { view } = mountOmniView({ categories: CATEGORIES, scopeId: 'classes' });
    searchIn(view, 'classes');
    expect(hint().style.display).toBe('block');
    expect(hint().textContent).toMatch(/^Fuzzy: .*OrderedCollection/);
  });

  it('follows the match algorithm when it changes', () => {
    const { view } = mountOmniView({ categories: CATEGORIES, scopeId: 'classes' });
    searchIn(view, 'classes', { matchMode: 'prefix' });
    expect(hint().textContent).toBe('Prefix: names that start with what you type.');
  });

  it('gives Source its own reading of each match algorithm', () => {
    const { view } = mountOmniView({ categories: CATEGORIES, scopeId: 'source' });
    searchIn(view, 'source', { matchMode: 'prefix' });
    expect(hint().textContent).toMatch(/^Prefix, in Source: .*starts a word in the method text/);
  });

  it('says the match algorithm has no effect in Literals and Settings', () => {
    const { view } = mountOmniView({ categories: CATEGORIES, scopeId: 'literals' });
    searchIn(view, 'literals', {}, '#at:put:');
    expect(hint().textContent).toMatch(/exact #symbol .*has no effect here/);
    searchIn(view, 'settings', {}, 'auto commit');
    expect(hint().textContent).toMatch(/^Settings finds each word .*has no effect here/);
  });

  it('says so on the match chip too, where the algorithm has no effect', () => {
    const { view } = mountOmniView({ categories: CATEGORIES, scopeId: 'literals' });
    searchIn(view, 'literals', {}, '#at:put:');
    expect(chip('matchMode').title).toBe('Fuzzy has no effect in Literals — click to change');
    searchIn(view, 'classes');
    expect(chip('matchMode').title).toMatch(/^Fuzzy — letters in order/);
  });

  it('says a regular expression ignores the match algorithm', () => {
    const { view } = mountOmniView({ categories: CATEGORIES, scopeId: 'source' });
    searchIn(view, 'source', { regex: true, regexAvailable: true }, 'at:\\s*put:');
    expect(hint().textContent).toMatch(/regular expression search ignores the match algorithm/);
  });

  it('stays hidden in a scope while nothing is typed, where the placeholder speaks instead', () => {
    const { view } = mountOmniView({ categories: CATEGORIES, scopeId: 'classes' });
    searchIn(view, 'classes', {}, '');
    expect(hint().style.display).toBe('none');
  });

  it('still lists the scopes All skips, under the All tab', () => {
    const { view } = mountOmniView({ categories: CATEGORIES, scopeId: null });
    searchIn(view, null);
    expect(hint().textContent).toMatch(/^Not searched here: Source/);
  });
});

describe('the case and match chips before the host first replies', () => {
  it('already say what they do, on hover and to a screen reader', () => {
    mountOmniView();
    expect(chip('case').title).toBe('Case-sensitive matching: OFF');
    expect(chip('case').getAttribute('aria-label')).toBe('Case-sensitive matching: OFF');
    expect(chip('matchMode').title).toMatch(/^Fuzzy — letters in order/);
    expect(chip('matchMode').getAttribute('aria-label')).toBe('Match algorithm: Fuzzy');
  });

  it('keep the screen-reader label in step with the state', () => {
    const { view } = mountOmniView({ categories: CATEGORIES, scopeId: 'classes' });
    searchIn(view, 'classes', { caseSensitive: true, matchMode: 'substring' });
    expect(chip('case').getAttribute('aria-label')).toBe('Case-sensitive matching: ON');
    expect(chip('matchMode').getAttribute('aria-label')).toBe('Match algorithm: Substring');
  });
});

describe('the ? legend in the GemStone Search footer', () => {
  const legend = (html: string) => html.split('<span class="symbol-legend">')[1];

  it('names every control in the search bar, then the symbols', () => {
    const html = legend(renderOmniHtml({ showPin: false }));
    for (const name of [
      'Rebuild',
      'Match case',
      'Regular expression',
      'Preview',
      'Scopes',
      'Match algorithm',
      'References',
      'On a row',
    ]) {
      expect(html).toContain(`<th scope="row">${name}</th>`);
    }
    expect(html).toContain('>GemStone Search legend<');
    expect(html.indexOf('>Buttons<')).toBeLessThan(html.indexOf('>Symbols<'));
    expect(html).not.toContain('Keep open');
  });

  it('names the pin only where there is a tab to pin', () => {
    expect(legend(renderOmniHtml({ showPin: true }))).toContain('<th scope="row">Keep open</th>');
  });

  it('lists only symbols in the Assistant Results view, which has no search bar', () => {
    const html = legend(renderOmniHtml({ showPin: false, resultsOnly: true }));
    expect(html).not.toContain('>Buttons<');
    expect(html).toContain('aria-label="Symbols in GemStone Search"');
  });
});

describe('the references button on a result row', () => {
  it('is outlined, so it reads as a button rather than part of the row text', () => {
    const rule = /\.refbtn \{([^}]*)\}/.exec(renderOmniHtml({ showPin: false }))![1];
    expect(rule).toMatch(/border: 1px solid/);
  });
});

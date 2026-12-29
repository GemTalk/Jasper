// Integration test for the RELEVANCE of the Methods-scope selector scan against a live stone, over the
// release matrix. Base-image reflection only — no server plugin, no fixture — so it runs in both the
// bare and plugin CI passes.
//
// Regression guard for issue #517: typing `at:` returned no `Array>>at:` anywhere in the results. The
// old scan collected the first `limit` selectors CONTAINING the term, walking the symbol list in
// dictionary-hash order, and a term as common as `at:` filled that slice with `instVarAt:put:` /
// `floatAt:put:` from whichever couple of classes the walk happened to reach first. Measured on a
// 3.6.2 base image: 1142 selectors contain `at:` and only 31 ARE `at:`, so the exact implementors —
// the rows anybody typing `at:` wants — sat far past a cutoff of 80 and never reached the client.
//
// The fix ranks on the SERVER (exact selector, then prefix, then substring elsewhere), so the cut-off
// falls on the least relevant tail. That cannot be tested with fakes: it only shows up against an
// image big enough for the scan to give up, walked in an order nobody controls. Hence a live stone,
// asserting on `Array>>at:` — which every GemStone image has, on a class whose name sorts early enough
// that the tie-break puts it on the first page.
import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import { useIntegrationTest } from '../../__tests__/useIntegrationTest';
import { GciLibrary } from '../../gciLibrary';
import { searchSelectorsAsync } from '../../queries/searchSelectors';
import { nbQueryExecutorUsing } from '../../browserQueries';
import { createMethodsProvider, SERVER_OVERFETCH } from '../providers/methodsProvider';
import { OMNI_DEFAULTS } from '../omniConfig';
import { NEVER_CANCELLED, OmniConfig } from '../omniTypes';
import type { ActiveSession } from '../../sessionManager';
import { testActiveSession } from '../../__tests__/testActiveSession';

// How far down the first page `Array>>at:` is allowed to sit. Nothing in the image fixes the exact
// index — the ranking only promises that `at:` implementors come first, and how many there are (31 on a
// 3.6.2 base image) and how their class names sort are both image facts we do not want to pin. So the
// bound is a readability claim, not a measurement: half of `maxResultsPerCategory` is "near the top of
// the page you are looking at", which is what the bug took away and what the fix has to give back.
const NEAR_TOP_OF_PAGE = OMNI_DEFAULTS.maxResultsPerCategory / 2;

describe('methods search relevance (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
  });

  const session = (): ActiveSession => testActiveSession(gci, handle);
  const cfg = (over: Partial<OmniConfig> = {}): OmniConfig => ({ ...OMNI_DEFAULTS, ...over });

  it('returns the exact implementors of a common selector even though the scan is bounded', async () => {
    const exec = nbQueryExecutorUsing(session());
    const limit = OMNI_DEFAULTS.maxResultsPerCategory * SERVER_OVERFETCH;

    const rows = await searchSelectorsAsync(exec, 'at:', { limit, ignoreCase: true });

    // The scan really is up against its bound — this is the condition under which the bug appeared.
    expect(rows).toHaveLength(limit);
    // Yet the exact implementors are what came back, `Array>>at:` among them.
    expect(rows.some((r) => r.className === 'Array' && r.selector === 'at:')).toBe(true);
    // And they LEAD: everything before the first non-exact row is an `at:` implementor. Assert the
    // index was found first — `findIndex` answering -1 would turn the `slice` below into `slice(0, -1)`
    // and pass vacuously — and then that the exact tier is more than a single row, since one leading hit
    // would also be true of a scan that merely stumbled on `at:` early.
    const firstInexact = rows.findIndex((r) => r.selector !== 'at:');
    expect(firstInexact).not.toBe(-1);
    expect(firstInexact).toBeGreaterThan(1);
    expect(rows.slice(0, firstInexact).every((r) => r.selector === 'at:')).toBe(true);
  });

  it('puts Array>>at: on the first page of the Methods results for the term `at:`', async () => {
    const provider = createMethodsProvider(1, (term, limit, ignoreCase) =>
      searchSelectorsAsync(nbQueryExecutorUsing(session()), term, { limit, ignoreCase }),
    );

    const shown = await provider.search('at:', cfg(), NEVER_CANCELLED);
    const labels = shown.map((r) => r.label);

    // The reported bug, in one assertion.
    expect(labels).toContain('Array>>at:');
    // The rows are ranked, so the exact hits fill the top of the page rather than merely appearing
    // somewhere in it — see NEAR_TOP_OF_PAGE for why the bound is a readability claim, not a measurement.
    expect(labels.indexOf('Array>>at:')).toBeLessThan(NEAR_TOP_OF_PAGE);
    expect(labels[0].endsWith('>>at:')).toBe(true);
  });

  it('still finds a selector the term only appears INSIDE, once the better tiers run out', async () => {
    // The tiers must not become a filter: a term with no exact and no prefix match has to fall through
    // to plain substring hits, which is the only thing the old scan did.
    const rows = await searchSelectorsAsync(nbQueryExecutorUsing(session()), 'VarAt:pu', {
      limit: 40,
      ignoreCase: true,
    });

    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.selector.toLowerCase().includes('varat:pu'))).toBe(true);
    expect(rows.some((r) => r.selector === 'instVarAt:put:')).toBe(true);
  });
});

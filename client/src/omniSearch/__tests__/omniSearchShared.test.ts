import { describe, it, expect, vi } from 'vitest';
import { dispatchEngineMessage, resultsMessage } from '../omniSearchShared';
import { OMNI_DEFAULTS } from '../omniConfig';
import { OmniEngine, OmniViewData } from '../omniEngine';

const chrome = {
  config: OMNI_DEFAULTS,
  scopeId: null,
  caseSensitive: false,
  pinned: false,
  excludedFromAll: OMNI_DEFAULTS.excludedFromAll,
  matchMode: OMNI_DEFAULTS.matchMode,
  regex: false,
  regexAvailable: true,
  term: 'Object>>printString',
};

/**
 * A view with EVERY field populated, so a dropped field is detectable. Typed `Required<OmniViewData>`
 * on purpose: that makes TypeScript force each future field — **optional ones included** — into this
 * fixture, so the forwarding guard below covers it without anyone remembering to. A base typed
 * `OmniViewData` would let a new optional field (the shape `pivotTitle` has) slip past `Object.keys`,
 * which is exactly the kind of remembering the missing truncation notice proved we can't count on.
 */
function viewData(over: Partial<OmniViewData> = {}): Required<OmniViewData> {
  return {
    rows: [],
    shownCount: 200,
    hasMore: false,
    exact: false,
    truncations: [
      {
        categoryId: 'methods',
        categoryLabel: 'Methods',
        scanned: 200,
        ceiling: 200,
        atCeiling: true,
      },
    ],
    pivot: false,
    pivotTitle: 'Senders of foo',
    pivotTarget: 'foo',
    pivotHint: 'Esc to go back',
    notice: 'Press Enter to search.',
    noticeIsError: false,
    regexPending: true,
    moreMatch: false,
    columns: ['Class', 'Instances'],
    ...over,
  };
}

describe('resultsMessage', () => {
  it('carries the term the rows answer, so an early Enter can wait for them', () => {
    expect(resultsMessage(viewData(), chrome).term).toBe('Object>>printString');
  });

  it('carries the pivot target, which the preview needs to mark the send', () => {
    // Without it the preview pane falls back to marking the TYPED term, and a keyword selector never
    // appears in source as one token — so a pivot on `on:do:` would highlight nothing at all.
    const msg = resultsMessage(viewData({ pivot: true, pivotTarget: 'on:do:' }), chrome);
    expect(msg.pivotTarget).toBe('on:do:');
  });

  it('carries whether a regex search stopped with more matching, which the count needs', () => {
    expect(resultsMessage(viewData({ moreMatch: true }), chrome).moreMatch).toBe(true);
  });

  it('carries the truncation list to the webview', () => {
    const msg = resultsMessage(viewData(), chrome);
    expect(msg.truncations).toEqual([
      {
        categoryId: 'methods',
        categoryLabel: 'Methods',
        scanned: 200,
        ceiling: 200,
        atCeiling: true,
      },
    ]);
  });

  it('carries an empty truncation list rather than dropping the field', () => {
    // `undefined` on the webview side is falsy in exactly the same way as "nothing was capped", so a
    // dropped field fails silently — the distinction has to survive the boundary explicitly.
    const msg = resultsMessage(viewData({ truncations: [] }), chrome);
    expect(msg.truncations).toEqual([]);
  });

  // This payload lists its fields one at a time instead of spreading the view, so a NEW OmniViewData
  // field reaches the engine but never the footer. That is precisely how the truncation notice first
  // shipped broken: the engine computed the flag, `resultsMessage` didn't forward it, the webview read
  // `undefined`, and the count still said "200 results". This guard fails the moment another field is
  // added to OmniViewData without being forwarded here.
  it('forwards every OmniViewData field, so a new field cannot be silently dropped', () => {
    // The base fixture is `Required<OmniViewData>`, so every field — `pivotTitle` included — is present
    // here and the loop below checks each one is forwarded.
    const view = viewData();
    const msg = resultsMessage(view, chrome);
    for (const key of Object.keys(view)) {
      expect(msg, `OmniViewData.${key} is missing from the results message`).toHaveProperty(key);
    }
  });
});

describe('dispatchEngineMessage', () => {
  const engineWith = () => {
    const submit = vi.fn(async () => null);
    const toggleRegex = vi.fn(async () => null);
    return { engine: { submit, toggleRegex } as unknown as OmniEngine, submit, toggleRegex };
  };

  it("hands Enter's value to the engine as a submit", () => {
    const { engine, submit } = engineWith();

    void dispatchEngineMessage(engine, { command: 'submit', value: 'foo.*bar' });

    expect(submit).toHaveBeenCalledWith('foo.*bar');
  });

  it('submits an empty pattern when Enter carries no value', () => {
    const { engine, submit } = engineWith();

    void dispatchEngineMessage(engine, { command: 'submit' });

    expect(submit).toHaveBeenCalledWith('');
  });

  it('hands the .* click to the engine', () => {
    const { engine, toggleRegex } = engineWith();

    void dispatchEngineMessage(engine, { command: 'toggleRegex' });

    expect(toggleRegex).toHaveBeenCalledOnce();
  });

  it('passes on the tab a .* toggle should land on', () => {
    const { engine, toggleRegex } = engineWith();

    void dispatchEngineMessage(engine, { command: 'toggleRegex', scopeId: 'methods' });

    expect(toggleRegex).toHaveBeenCalledWith('methods');
  });
});

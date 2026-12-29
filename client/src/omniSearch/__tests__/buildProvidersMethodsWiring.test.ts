/**
 * Production wiring guard: the Methods provider's reference path is unit-tested with a fake lookup
 * in providers.test.ts; this proves buildProviders hands it the real one. Without it, a pasted
 * `Class>>selector` silently falls through to the selector scan and finds nothing. The same holds
 * for a search inside one class (`Object>>add`) and its class-selectors query.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../../__mocks__/vscode.js'));
vi.mock('../queries/lookupMethod', () => ({
  lookupMethodAsync: vi.fn(async () => [
    {
      dictName: 'Globals',
      className: 'Object',
      isMeta: false,
      selector: 'printString',
      category: 'printing',
    },
  ]),
}));
vi.mock('../../queries/searchSelectors', () => ({ searchSelectorsAsync: vi.fn(async () => []) }));
vi.mock('../queries/classSelectors', () => ({ classSelectorsAsync: vi.fn(async () => []) }));

import { OMNI_DEFAULTS } from '../omniConfig';
import { NEVER_CANCELLED } from '../omniTypes';
import { buildProviders } from '../omniSearchCommand';
import { lookupMethodAsync as lookupMethod } from '../queries/lookupMethod';
import { searchSelectorsAsync as searchSelectors } from '../../queries/searchSelectors';
import { classSelectorsAsync as classSelectors } from '../queries/classSelectors';
import type { ActiveSession } from '../../sessionManager';

describe('buildProviders wires the Methods provider to the method lookup', () => {
  it('looks a pasted reference up instead of scanning selectors', async () => {
    const [methods] = buildProviders({ id: 1 } as ActiveSession, ['methods']);

    const results = await methods.search('Object>>printString', OMNI_DEFAULTS, NEVER_CANCELLED);

    expect(vi.mocked(lookupMethod)).toHaveBeenCalledWith(
      expect.any(Function),
      'Object',
      false,
      'printString',
    );
    expect(vi.mocked(searchSelectors)).not.toHaveBeenCalled();
    expect(results).toHaveLength(1);
  });

  it("lists one class's methods for a search inside that class, without a scan", async () => {
    vi.mocked(searchSelectors).mockClear();
    const [methods] = buildProviders({ id: 1 } as ActiveSession, ['methods']);

    await methods.search('Object class>>ne', OMNI_DEFAULTS, NEVER_CANCELLED);

    expect(vi.mocked(classSelectors)).toHaveBeenCalledWith(expect.any(Function), 'Object', true);
    expect(vi.mocked(searchSelectors)).not.toHaveBeenCalled();
  });
});

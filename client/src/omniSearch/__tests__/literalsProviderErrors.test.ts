/**
 * The Literals provider must not let a REAL runner failure (a GCI drop, an aborted
 * transaction) masquerade as "no results". A well-formed literal that reaches the server-side runner
 * and throws is reported through the injected error sink; the "still typing / not a literal" cases
 * stay silent (they never touch the server). The provider then returns [], since the sync API has no
 * error row. The exception is a refusal the results list reports itself (a run holding the session),
 * which the provider passes on.
 *
 * Kept in its own file (not providers.test.ts) so this runs clear of parallel edits to
 * providers.test.ts.
 */
import { describe, it, expect, vi } from 'vitest';
import { OMNI_DEFAULTS } from '../omniConfig';
import { NEVER_CANCELLED, OmniConfig } from '../omniTypes';
import { createLiteralsProvider } from '../providers/literalsProvider';

const cfg = (over: Partial<OmniConfig> = {}): OmniConfig => ({ ...OMNI_DEFAULTS, ...over });
const boom = () => {
  throw new Error('GCI connection dropped');
};

describe('literalsProvider surfaces real runner failures via onError', () => {
  it('reports a throwing symbol runner (well-formed #symbol) and returns []', async () => {
    const onError = vi.fn();
    const p = createLiteralsProvider(1, boom, vi.fn(), onError);

    const results = await p.search('#at:put:', cfg(), NEVER_CANCELLED);

    expect(results).toEqual([]);
    expect(onError).toHaveBeenCalledTimes(1);
    const msg = String(onError.mock.calls[0][0]);
    expect(msg).toContain('#at:put:');
    expect(msg).toContain('GCI connection dropped');
  });

  it('reports a throwing string runner (well-formed string literal) and returns []', async () => {
    const onError = vi.fn();
    const p = createLiteralsProvider(1, vi.fn(), boom, onError);

    const results = await p.search("'oops'", cfg(), NEVER_CANCELLED);

    expect(results).toEqual([]);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(String(onError.mock.calls[0][0])).toContain('GCI connection dropped');
  });

  it('does NOT report the "still typing / not a literal" cases (they never hit the server)', async () => {
    const onError = vi.fn();
    // A runner that would throw if it were ever called — proves these terms bail out before the try.
    const p = createLiteralsProvider(1, boom, boom, onError);

    for (const term of ['#', '#foo. System abortTransaction', '42', '$a', "'unterminated", '   ']) {
      expect(await p.search(term, cfg(), NEVER_CANCELLED)).toEqual([]);
    }
    expect(onError).not.toHaveBeenCalled();
  });

  it('does not throw when no error sink is wired (onError is optional)', async () => {
    const p = createLiteralsProvider(1, boom, vi.fn()); // no onError

    await expect(p.search('#at:put:', cfg(), NEVER_CANCELLED)).resolves.toEqual([]);
    expect(await p.search('#at:put:', cfg(), NEVER_CANCELLED)).toEqual([]);
  });
});

describe('literalsProvider passes on a refusal the results list reports itself', () => {
  const refused = new Error('session busy');
  const isRefusal = (e: unknown) => e === refused;
  const refuse = () => {
    throw refused;
  };

  it('throws a refused #symbol search on, without reporting it as a failure', async () => {
    const onError = vi.fn();
    const p = createLiteralsProvider(1, refuse, vi.fn(), onError, isRefusal);

    await expect(p.search('#at:put:', cfg(), NEVER_CANCELLED)).rejects.toBe(refused);
    expect(onError).not.toHaveBeenCalled();
  });

  it('throws a refused string search on too', async () => {
    const p = createLiteralsProvider(1, vi.fn(), refuse, vi.fn(), isRefusal);

    await expect(p.search("'oops'", cfg(), NEVER_CANCELLED)).rejects.toBe(refused);
  });

  it('still answers no rows for any other failure', async () => {
    const onError = vi.fn();
    const p = createLiteralsProvider(1, boom, vi.fn(), onError, isRefusal);

    expect(await p.search('#at:put:', cfg(), NEVER_CANCELLED)).toEqual([]);
    expect(onError).toHaveBeenCalledTimes(1);
  });
});

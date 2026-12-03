// GemStone's profiler, on a real stone: only it shows the tree is read the way the flame graph
// draws it.
import { beforeAll, describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => import('../../../__mocks__/vscode.js'));

import { useIntegrationTest } from '../../../__tests__/useIntegrationTest';
import { GciLibrary } from '../../../gciLibrary';
import { QueryExecutor } from '../../../queries/types';
import { Profile, profileFromCode, profileNodeName } from '../profileFromCode';

describe('profiling code on the stone (integration)', () => {
  let execute: QueryExecutor;
  useIntegrationTest((testContext) => {
    const gci: GciLibrary = testContext.gciLibrary;
    execute = (code) => gci.executeAndFetchString(testContext.session, code);
  });

  // Measured on 3.6.2: about 2 s under the profiler and 10,000 samples, 97% of them in Set>>add:,
  // so no run misses it; several times slower on CI's machines, hence the time limits. Profiled
  // once for the tests that only read the result.
  const work = '| s | s := Set new. 1 to: 100000 do: [:i | s add: i printString]. s size';
  let profile: Profile;
  beforeAll(() => {
    profile = profileFromCode(execute, work);
  }, 60_000);

  it('answers the call tree from the code down, leaving out the profiler’s own frames', () => {
    expect(profile.samples).toBeGreaterThan(0);
    expect(profile.nodes[0]).toMatchObject({ depth: 0 });
    expect(profileNodeName(profile.nodes[0])).toBe('the profiled code');
    expect(profile.nodes.map(profileNodeName)).toContain('Set>>add:');
    expect(profile.nodes.map(profileNodeName).join(' ')).not.toContain('ProfMonitor');
    expect(profile.nodes.map(profileNodeName)).not.toContain('ExecBlock>>on:do:');
  });

  it('counts each node’s own time apart from what it called', () => {
    const { nodes } = profile;

    for (const [i, n] of nodes.entries()) {
      const kids = nodes
        .slice(i + 1)
        .filter(
          (k, j, rest) =>
            k.depth === n.depth + 1 && rest.slice(0, j).every((m) => m.depth > n.depth),
        );
      expect(n.self).toBeLessThanOrEqual(n.total);
      expect(kids.reduce((a, k) => a + k.total, 0)).toBeLessThanOrEqual(n.total);
    }
  });

  it('names a method it can open', () => {
    const add = profile.nodes.find((n) => profileNodeName(n) === 'Set>>add:');

    expect(add?.method).toMatchObject({ dictName: 'Globals', className: 'Set', selector: 'add:' });
  });

  it('reports what the code signalled, with what was sampled until then', () => {
    const failed = profileFromCode(
      execute,
      '| s | s := Set new. 1 to: 10000 do: [:i | s add: i printString]. nil foo',
    );

    expect(failed.error).toContain('foo');
    expect(failed.nodes.length).toBeGreaterThan(0);
  }, 60_000);

  it('brings back the profiler’s own printed report as well', () => {
    const { report } = profile;

    expect(report).toContain('STATISTICAL SAMPLING RESULTS');
  });
});

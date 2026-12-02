// GemStone's profiler, on a real stone: only it shows the tree is read the way the flame graph
// draws it.
import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => import('../../../__mocks__/vscode.js'));

import { useIntegrationTest } from '../../../__tests__/useIntegrationTest';
import { GciLibrary } from '../../../gciLibrary';
import { QueryExecutor } from '../../../queries/types';
import { profileFromCode, profileNodeName } from '../profileFromCode';

describe('profiling code on the stone (integration)', () => {
  let execute: QueryExecutor;
  useIntegrationTest((testContext) => {
    const gci: GciLibrary = testContext.gciLibrary;
    execute = (code) => gci.executeAndFetchString(testContext.session, code);
  });

  const work = '| s | s := Set new. 1 to: 100000 do: [:i | s add: i printString]. s size';

  it('answers the call tree from the code down, leaving out the profiler’s own frames', () => {
    const profile = profileFromCode(execute, work);

    expect(profile.samples).toBeGreaterThan(0);
    expect(profile.nodes[0]).toMatchObject({ depth: 0 });
    expect(profileNodeName(profile.nodes[0])).toBe('the profiled code');
    expect(profile.nodes.map(profileNodeName)).toContain('Set>>add:');
    expect(profile.nodes.map(profileNodeName).join(' ')).not.toContain('ProfMonitor');
    expect(profile.nodes.map(profileNodeName)).not.toContain('ExecBlock>>on:do:');
  });

  it('counts each node’s own time apart from what it called', () => {
    const { nodes } = profileFromCode(execute, work);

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
    const add = profileFromCode(execute, work).nodes.find(
      (n) => profileNodeName(n) === 'Set>>add:',
    );

    expect(add?.method).toMatchObject({ dictName: 'Globals', className: 'Set', selector: 'add:' });
  });

  it('reports what the code signalled, with what was sampled until then', () => {
    const profile = profileFromCode(execute, `${work}. nil foo`);

    expect(profile.error).toContain('foo');
    expect(profile.nodes.length).toBeGreaterThan(0);
  });

  it('brings back the profiler’s own printed report as well', () => {
    const { report } = profileFromCode(execute, work);

    expect(report).toContain('STATISTICAL SAMPLING RESULTS');
  });
});

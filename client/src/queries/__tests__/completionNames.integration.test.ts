// The names autocomplete offers, read from a live stone. The fixture is made inside each test's
// transaction, so the harness's per-test abort removes it.

import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('vscode', () => import('../../__mocks__/vscode.js'));

import { useIntegrationTest } from '../../__tests__/useIntegrationTest';
import { GciLibrary } from '../../gciLibrary';
import * as q from '../../browserQueries';
import type { ActiveSession } from '../../sessionManager';
import { testActiveSession } from '../../__tests__/testActiveSession';
import { getSelectorsStartingWith } from '../getSelectorsStartingWith';
import { getAllGlobalNames } from '../getAllGlobalNames';
import { getDictionaryNames } from '../getDictionaryNames';

const PROBE = 'JasperCompletionProbe';

const FIXTURE = `[| cls |
cls := Object subclass: '${PROBE}' instVarNames: #() classVars: #() classInstVars: #()
  poolDictionaries: #() inDictionary: UserGlobals.
cls compileMethod: 'jasperProbeInstanceSide  ^ 1' dictionaries: System myUserProfile symbolList category: 'probe'.
cls class compileMethod: 'jasperProbeClassSide  ^ 2' dictionaries: System myUserProfile symbolList category: 'probe'.
UserGlobals at: #JasperProbeGlobal put: 3.
'ok'] value`;

describe('names for autocomplete on a live stone (integration)', () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
  });

  const session = (): ActiveSession => testActiveSession(gci, handle);
  const exec = (code: string): string => q.executeFetchString(session(), code);

  beforeEach(() => {
    expect(exec(FIXTURE)).toBe('ok');
  });

  it('finds method names by their first letters, on both sides of a class', () => {
    const { selectors, total } = getSelectorsStartingWith(exec, 'jasperProbe', 100);

    expect(selectors).toEqual(['jasperProbeClassSide', 'jasperProbeInstanceSide']);
    expect(total).toBe(2);
  });

  it('finds a kernel method such as allInstances', () => {
    expect(getSelectorsStartingWith(exec, 'allInst', 100).selectors).toContain('allInstances');
  });

  it('matches the case typed', () => {
    expect(getSelectorsStartingWith(exec, 'JasperProbe', 100).selectors).toEqual([]);
  });

  it('returns at most the limit, and says how many there were', () => {
    const { selectors, total } = getSelectorsStartingWith(exec, 'a', 5);

    expect(selectors).toHaveLength(5);
    expect(total).toBeGreaterThan(5);
  });

  it('keeps the alphabetically first names when it cuts the list off', () => {
    const all = getSelectorsStartingWith(exec, 'a', 100000).selectors;

    expect(getSelectorsStartingWith(exec, 'a', 5).selectors).toEqual(all.slice(0, 5));
  });

  it('lists the symbol-list dictionaries and a global that is not a class', () => {
    expect(getDictionaryNames(exec)).toContain('UserGlobals');
    expect(getAllGlobalNames(exec).map((g) => g.name)).toContain('JasperProbeGlobal');
  });
});

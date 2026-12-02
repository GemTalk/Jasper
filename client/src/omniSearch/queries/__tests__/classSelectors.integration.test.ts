// Integration test for `classSelectors`, the query behind a search inside one class in GemStone
// Search (`Object>>add`). Base-image classes only, so it runs in both the bare and plugin CI passes.
import { describe, it, expect, vi } from 'vitest';
vi.mock('vscode', () => import('../../../__mocks__/vscode.js'));

import { useIntegrationTest } from '../../../__tests__/useIntegrationTest';
import { GciLibrary } from '../../../gciLibrary';
import { defaultQueryExecutorUsing } from '../../../browserQueries';
import { classSelectors } from '../classSelectors';
import { testActiveSession } from '../../../__tests__/testActiveSession';

describe("listing one class's own methods on a live stone", () => {
  let gci: GciLibrary;
  let handle: unknown;
  useIntegrationTest((testContext) => {
    gci = testContext.gciLibrary;
    handle = testContext.session;
  });

  const exec = (code: string): string =>
    defaultQueryExecutorUsing(testActiveSession(gci, handle))(code);

  it('lists the methods a class defines itself, with their dictionary and category', () => {
    const rows = classSelectors(exec, 'Object', false);

    const printString = rows.find((r) => r.selector === 'printString');
    expect(printString).toMatchObject({ dictName: 'Globals', className: 'Object', isMeta: false });
    expect(printString?.category).not.toBe('');
    expect(rows.every((r) => r.className === 'Object' && !r.isMeta)).toBe(true);
  });

  it('leaves out inherited methods', () => {
    const rows = classSelectors(exec, 'OrderedCollection', false);

    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((r) => r.selector === 'printString')).toBe(false);
  });

  it('lists the class side on its own', () => {
    const rows = classSelectors(exec, 'String', true);

    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.isMeta)).toBe(true);
  });

  it('answers nothing for a class name the stone does not know', () => {
    expect(classSelectors(exec, 'NoSuchClassAnywhere377', false)).toEqual([]);
  });
});

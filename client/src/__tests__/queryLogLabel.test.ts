import { describe, it, expect, vi } from 'vitest';

vi.mock('vscode', () => import('../__mocks__/vscode.js'));

import { codeLabel } from '../browserQueries';

describe('how a query is named in the GCI log', () => {
  it('names a query by its first statement, past its temporaries', () => {
    const code = '| cls m |\ncls := Object.\nm := cls compiledMethodAt: #printString.';

    expect(codeLabel(code)).toBe('cls := Object.');
  });

  it('names a query with no temporaries by its first line', () => {
    expect(codeLabel('\n  Object name\n')).toBe('Object name');
  });

  it('cuts a long first statement short', () => {
    const label = codeLabel(`^'${'x'.repeat(300)}'`);

    expect(label.length).toBeLessThanOrEqual(101);
    expect(label.endsWith('…')).toBe(true);
  });
});

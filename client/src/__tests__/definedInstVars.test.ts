import { describe, it, expect, vi } from 'vitest';
import { getDefinedInstVarNames } from '../queries/getDefinedInstVarNames';

describe("a class's locally-defined instance variable names", () => {
  it('lists one variable per line, in declared order', () => {
    const execute = vi.fn().mockReturnValue('x\ny\nz\n');

    expect(getDefinedInstVarNames(execute, 'Point')).toEqual(['x', 'y', 'z']);
  });

  it("asks for the class's own variables, not the inherited ones", () => {
    const execute = vi.fn().mockReturnValue('');

    getDefinedInstVarNames(execute, 'Point');

    const code = execute.mock.calls[0][0];
    // Resolves the class (dict-scoped/quoted via classLookupExpr) then reads its own
    // instVarNames — not allInstVarNames (which would include inherited ones).
    expect(code).toContain("objectNamed: #'Point'");
    expect(code).toContain('instVarNames');
    expect(code).not.toContain('allInstVarNames');
  });

  it('resolves the class scoped to a 1-based dictionary index when given one', () => {
    const execute = vi.fn().mockReturnValue('');

    getDefinedInstVarNames(execute, 'Point', 5);

    expect(execute.mock.calls[0][0]).toContain('symbolList at: 5');
  });

  it('returns nothing for a class that defines no variables', () => {
    const execute = vi.fn().mockReturnValue('');

    expect(getDefinedInstVarNames(execute, 'Object')).toEqual([]);
  });
});

import { describe, it, expect, vi } from 'vitest';
import { getDefinedClassVarNames } from '../queries/getDefinedClassVarNames';

describe('getDefinedClassVarNames', () => {
  it('splits the newline-separated names the stone returns', () => {
    const execute = vi.fn().mockReturnValue('Alpha\nBeta\n');

    expect(getDefinedClassVarNames(execute, 'Account')).toEqual(['Alpha', 'Beta']);
  });

  it('returns an empty list when the class defines none', () => {
    const execute = vi.fn().mockReturnValue('');

    expect(getDefinedClassVarNames(execute, 'Account')).toEqual([]);
  });

  it('resolves the class scoped to a 1-based dictionary index (and guards nil)', () => {
    const execute = vi.fn().mockReturnValue('');

    getDefinedClassVarNames(execute, 'Account', 5);

    const code = execute.mock.calls[0][0];
    expect(code).toContain('symbolList at: 5');
    expect(code).toContain('ifNil: [#()]');
    expect(code).toContain('classVarNames');
  });

  it('resolves unscoped by name when no dictionary is given, quoting the class name', () => {
    const execute = vi.fn().mockReturnValue('');

    getDefinedClassVarNames(execute, 'Account');

    expect(execute.mock.calls[0][0]).toContain("objectNamed: #'Account'");
  });
});

import { describe, it, expect, vi } from 'vitest';
import { buildClassSelectorsCode, classSelectors } from '../classSelectors';
import { homeDictionaryNameExpr } from '../../../queries/util';

describe('buildClassSelectorsCode', () => {
  it('looks the class up as an existing symbol, so a half-typed name never creates one', () => {
    const code = buildClassSelectorsCode('Object', false);
    expect(code).toContain("Symbol _existingWithAll: 'Object'");
    expect(code).not.toContain("#'");
  });

  it('reads the metaclass for the class side, and marks its rows as class side', () => {
    expect(buildClassSelectorsCode('Object', true)).toContain('cls := v class.');
    expect(buildClassSelectorsCode('Object', true)).toContain("nextPutAll: '1'");
    expect(buildClassSelectorsCode('Object', false)).toContain('cls := v.');
    expect(buildClassSelectorsCode('Object', false)).toContain("nextPutAll: '0'");
  });

  it("names the class's dictionary through the shared home-dictionary helper", () => {
    expect(buildClassSelectorsCode('Object', false)).toContain(homeDictionaryNameExpr('v'));
  });

  it('compares class identity, not names, so Unicode7 literals never meet a String', () => {
    expect(buildClassSelectorsCode('Object', false)).not.toMatch(/ = '/);
  });
});

describe('classSelectors', () => {
  it('asks the stone nothing for a name that is not a class', () => {
    const execute = vi.fn(() => '');
    expect(classSelectors(execute, "Ob'ject", false)).toEqual([]);
    expect(classSelectors(execute, 'Foo Bar', false)).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
  });

  it('reads one row per method', () => {
    const execute = vi.fn(() => 'Globals\tObject\t0\taddDependent:\tdependents\n');
    expect(classSelectors(execute, 'Object', false)).toEqual([
      {
        dictName: 'Globals',
        className: 'Object',
        isMeta: false,
        selector: 'addDependent:',
        category: 'dependents',
      },
    ]);
  });
});

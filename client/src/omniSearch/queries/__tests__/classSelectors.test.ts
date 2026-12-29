import { describe, it, expect, vi } from 'vitest';
import { buildClassSelectorsCode, classSelectorsAsync } from '../classSelectors';
import { homeDictionaryNameExpr } from '../../../queries/util';

describe("the query that lists one class's own methods", () => {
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

describe("listing one class's own methods", () => {
  it('asks the stone nothing for a name that is not a class', async () => {
    const execute = vi.fn(async (_code: string) => '');

    const quoted = await classSelectorsAsync(execute, "Ob'ject", false);
    const twoWords = await classSelectorsAsync(execute, 'Foo Bar', false);

    expect(quoted).toEqual([]);
    expect(twoWords).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
  });

  it('reads one row per method', async () => {
    const execute = vi.fn(
      async (_code: string) => 'Globals\tObject\t0\taddDependent:\tdependents\n',
    );

    const rows = await classSelectorsAsync(execute, 'Object', false);

    expect(rows).toEqual([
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

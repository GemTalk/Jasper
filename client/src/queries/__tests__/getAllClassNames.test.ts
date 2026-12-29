import { describe, it, expect, vi } from 'vitest';
import { getClassNameEntriesForAsync } from '../getAllClassNames';
import { isAscii } from '../util';

describe('looking up one class name in every dictionary', () => {
  it('parses the tab-separated dictionary/index/name rows the stone returns', async () => {
    const exec = vi.fn(async (_code: string) => '1\tUserGlobals\tFoo\n42\tPython\tFoo\n');

    const entries = await getClassNameEntriesForAsync(exec, 'Foo');

    expect(entries).toEqual([
      { dictIndex: 1, dictName: 'UserGlobals', className: 'Foo' },
      { dictIndex: 42, dictName: 'Python', className: 'Foo' },
    ]);
  });

  it('returns nothing when the name resolves to no class', async () => {
    const exec = vi.fn(async (_code: string) => '');

    expect(await getClassNameEntriesForAsync(exec, 'Nope')).toEqual([]);
  });

  it('looks the name up as an interned symbol key, not a string compare (Unicode7-safe)', async () => {
    const exec = vi.fn(async (_code: string) => '');

    await getClassNameEntriesForAsync(exec, 'Foo');

    const code = exec.mock.calls[0][0];
    expect(code).toContain('target := #Foo.');
    expect(code).toContain('dict at: target otherwise: nil');
    expect(code).not.toMatch(/= 'Foo'/);
  });

  it('sends a non-ASCII class name as ASCII source, which the 3.6.x compiler needs', async () => {
    const exec = vi.fn(async (_code: string) => '');

    await getClassNameEntriesForAsync(exec, 'Café');

    const code = exec.mock.calls[0][0];
    expect(isAscii(code)).toBe(true);
    expect(code).toContain('target := ((String withAll: (#(67 97 102 233)');
  });

  it('escapes a quote in the class name', async () => {
    const exec = vi.fn(async (_code: string) => '');

    await getClassNameEntriesForAsync(exec, "O'Hara");

    expect(exec.mock.calls[0][0]).toContain("#'O''Hara'");
  });
});

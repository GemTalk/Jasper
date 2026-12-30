import { describe, it, expect, vi } from 'vitest';
import { getDictionaryListingAsync } from '../getDictionaryListing';

// What the stone writes for one class: name, comment flag, defined instance and class
// variable counts, version position and count, then the category.
const answering = (...lines: string[]) =>
  getDictionaryListingAsync(async () => lines.join('\n'), 1);

describe('a dictionary listing', () => {
  it('gives each class its category, comment flag, variable counts and version', async () => {
    const listing = await answering('Widget\t1\t2\t1\t2\t3\tKernel-Widgets');

    expect(listing.entries).toEqual([
      { className: 'Widget', category: 'Kernel-Widgets', hasComment: true },
    ]);
    expect(listing.definedIvarCounts.get('Widget')).toBe(2);
    expect(listing.definedClassVarCounts.get('Widget')).toBe(1);
    expect(listing.classVersions.get('Widget')).toEqual({ current: 2, total: 3 });
  });

  it('gives a class with only one version no version tag', async () => {
    const listing = await answering('Widget\t0\t0\t0\t0\t0\tKernel');

    expect(listing.classVersions.has('Widget')).toBe(false);
    expect(listing.definedIvarCounts.get('Widget')).toBe(0);
  });

  it('keeps a tab inside a category as part of the category', async () => {
    const listing = await answering('Widget\t0\t1\t0\t0\t0\tOdd\tCategory');

    expect(listing.entries).toEqual([
      { className: 'Widget', category: 'Odd\tCategory', hasComment: false },
    ]);
    expect(listing.definedIvarCounts.get('Widget')).toBe(1);
  });

  it('skips a line too short to hold every field', async () => {
    const listing = await answering('Broken\t1\t2', 'Widget\t0\t0\t0\t0\t0\tKernel');

    expect(listing.entries.map((e) => e.className)).toEqual(['Widget']);
    expect(listing.definedIvarCounts.has('Broken')).toBe(false);
  });

  it('lists nothing for a dictionary that is not there', async () => {
    const listing = await answering('');

    expect(listing.entries).toEqual([]);
    expect(listing.definedIvarCounts.size).toBe(0);
  });

  it('counts a variable count it cannot read as 0', async () => {
    const listing = await answering('Widget\t0\tx\t?\t0\t0\tKernel');

    expect(listing.definedIvarCounts.get('Widget')).toBe(0);
    expect(listing.definedClassVarCounts.get('Widget')).toBe(0);
  });
});

describe('the code a dictionary listing runs', () => {
  const codeFor = async (dict: number | string) => {
    const execute = vi.fn(async (_code: string) => '');
    await getDictionaryListingAsync(execute, dict);
    return execute.mock.calls[0][0];
  };

  it('finds the dictionary by its 1-based position, or by name', async () => {
    expect(await codeFor(3)).toContain('System myUserProfile symbolList at: 3');
    expect(await codeFor('UserGlobals')).toContain("objectNamed: #'UserGlobals'");
  });

  it("counts each class's own variables, not the ones it inherits", async () => {
    const code = await codeFor(1);

    expect(code).toContain('instVarNames size');
    expect(code).toContain('classVarNames size');
    expect(code).not.toContain('allInstVarNames');
  });

  it("reads a class's place in its class history only when it has more than one version", async () => {
    const code = await codeFor(1);

    expect(code).toContain('classHistory');
    expect(code).toContain('n > 1');
    expect(code).toContain('hist indexOf: v');
  });
});
